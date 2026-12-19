/** 新建知识库分步向导：选择来源 → 配置信息 → 导入内容（有明确顺序，避免一次性堆决策） */
import { useEffect, useState } from 'react'
import {
  X, ArrowLeft, ArrowRight, Check, UploadCloud, FolderOpen, Code2, GitBranch, GitFork, Cloud,
  Loader2, Sparkles, CheckCircle2, Info,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Textarea } from '@/renderer/components/ui/textarea'
import { Label } from '@/renderer/components/ui/label'
import { api, errorMessage, unwrap, type GithubImportProgress, type GithubRepo, type S3ImportProgress } from '../../api'
import type { GitRepoSelection, KnowledgeSourceType } from '@/shared/types'
import GitHubPanel from './GitHubPanel'
import GitImportPanel from './GitImportPanel'
import S3Panel from './S3Panel'

export const SOURCE_OPTIONS: {
  value: KnowledgeSourceType
  label: string
  desc: string
  detail: string
  formats: string
  icon: typeof UploadCloud
}[] = [
  {
    value: 'manual', label: '手动上传', desc: '拖拽或选择文件', icon: UploadCloud,
    detail: '创建后随时拖入 Markdown / Word 文档或源码文件，适合零散资料与逐步补充。',
    formats: '.md / .markdown / .docx / 源码',
  },
  {
    value: 'local-docs', label: '本地文档目录', desc: '遍历文件夹内文档', icon: FolderOpen,
    detail: '指定一个文件夹，递归收录其中的 Markdown、Word 与源码、配置文件。',
    formats: '自动忽略 node_modules / .git / dist',
  },
  {
    value: 'code', label: '工程文档', desc: '遍历工程内文档', icon: Code2,
    detail: '选择工程根目录，按代码工程收录：README、设计说明等文档与源码、配置都进检索。',
    formats: '.md / .docx / .java / .vue / .js / .ts / .py 等',
  },
  {
    value: 'github', label: 'GitHub 仓库', desc: '登录后导入', icon: GitBranch,
    detail: '登录 GitHub（支持私人仓库），整包导入仓库中的 Markdown / Word 与源码文件。',
    formats: '设备码登录 或 个人访问令牌',
  },
  {
    value: 'git', label: '通用 Git 仓库', desc: '账号密码 / 令牌导入', icon: GitFork,
    detail: '用 git 浅克隆任意平台仓库（GitHub / GitLab / Gitee / Gitea / Bitbucket / 自建），账号密码或访问令牌鉴权，支持私人仓库。',
    formats: 'HTTPS 账号密码 / 令牌，SSH 本机密钥',
  },
  {
    value: 's3', label: 'S3 对象存储', desc: '按目录拉取', icon: Cloud,
    detail: '配置 S3 兼容存储（AWS / MinIO / OSS / COS），按目录前缀拉取 Markdown / Word 与源码文件。',
    formats: 'Endpoint / Bucket / AK / SK',
  },
]

export const SOURCE_LABEL: Record<KnowledgeSourceType, string> = {
  manual: '手动上传', 'local-docs': '本地文档目录', code: '工程文档', github: 'GitHub 仓库', git: '通用 Git 仓库', s3: 'S3 对象存储',
}

const STEPS = ['选择来源', '配置信息', '导入内容'] as const

interface Props {
  onClose: () => void
  onCreated: (kbId: string) => void
  notify: (msg: string, kind?: 'ok' | 'err') => void
}

function SummaryRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start gap-4 py-2.5">
      <span className="w-20 shrink-0 text-[11px] text-muted-foreground">{label}</span>
      <span className={cn('min-w-0 flex-1 break-all text-[11px] font-medium', mono && 'font-mono text-[10px]')}>{value}</span>
    </div>
  )
}

export default function CreateKnowledgeWizard({ onClose, onCreated, notify }: Props) {
  const [step, setStep] = useState(1)
  const [source, setSource] = useState<KnowledgeSourceType | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [dirPath, setDirPath] = useState('')
  /** GitHub 多选：勾选的仓库集合（多仓库合并进同一个知识库，文档名带「仓库名/」前缀区分） */
  const [repos, setRepos] = useState<GithubRepo[]>([])
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [createdKbId, setCreatedKbId] = useState<string | null>(null)
  const [done, setDone] = useState<{ kbId: string; imported: number; total?: number } | null>(null)
  /** GitHub 批量导入中失败被跳过的仓库（完成页展示警示） */
  const [failedRepos, setFailedRepos] = useState<string[]>([])
  /** GitHub 导入实时进度（仅创建/导入过程中展示） */
  const [progress, setProgress] = useState<GithubImportProgress | null>(null)
  /** S3 源选择：桶 + 前缀 + 勾选对象（空=整目录）+ 配置快照；导入在 finish 里完成 */
  type S3Selection = { bucket: string; prefix: string; keys: string[]; config: import('@/shared/types').S3Config }
  const [s3Sel, setS3Sel] = useState<S3Selection | null>(null)
  /** 通用 Git 源选择：仓库地址 + 凭据 + 分支；导入在 finish 里完成 */
  const [gitSel, setGitSel] = useState<GitRepoSelection | null>(null)
  /** S3 导入实时进度 */
  const [s3Progress, setS3Progress] = useState<S3ImportProgress | null>(null)

  useEffect(() => api.github.onImportProgress(setProgress), [])
  useEffect(() => api.s3.onImportProgress(setS3Progress), [])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape' && !creating) onClose() }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [creating, onClose])

  // 第 1 步只校验来源；第 2、3 步共用同一份配置完整性校验
  const configReady = (source === 'github'
    ? repos.length > 0 && !!name.trim()
    : source === 's3'
      ? !!name.trim() && !!s3Sel
      : source === 'git'
        ? !!name.trim() && !!gitSel
        : !!name.trim() && (source === 'manual' || !!dirPath))
  const canNext = step === 1 ? !!source : configReady

  async function pickDir() {
    try {
      const p = unwrap(await api.dialog.pickDirectory(
        source === 'code' ? '选择工程根目录（文档 + 源码都收录）' : '选择本地文档目录',
      ))
      if (p) setDirPath(p)
    } catch (e) { notify(errorMessage(e), 'err') }
  }

  async function finish() {
    if (!source) return
    if (!name.trim()) return
    setCreating(true)
    setError('')
    setFailedRepos([])
    try {
      // GitHub：多个仓库合并进同一个知识库，逐个导入（文档名加「仓库名/」前缀避免同名冲突）
      if (source === 'github') {
        let kbId = createdKbId
        if (!kbId) {
          const single = repos.length === 1
            ? { owner: repos[0].owner, repo: repos[0].name, branch: repos[0].defaultBranch, fullName: repos[0].fullName }
            : null
          const sourceMeta = single
            ? JSON.stringify(single)
            : JSON.stringify({
                repos: repos.map((r) => ({ owner: r.owner, repo: r.name, branch: r.defaultBranch, fullName: r.fullName })),
              })
          const kb = unwrap(await api.kb.create(name.trim(), description.trim(), 'github', '', sourceMeta))
          kbId = kb.id
          setCreatedKbId(kb.id)
        }
        let imported = 0
        let total = 0
        const failed: string[] = []
        for (const r of repos) {
          try {
            const res = unwrap(await api.github.importRepo({
              kbId, owner: r.owner, repo: r.name, branch: r.defaultBranch,
              // 多仓库时给文档名加前缀，区分不同仓库的同名文件（如 README.md）；已导入的会被跳过
              namePrefix: repos.length > 1 ? r.name : undefined,
            }))
            imported += res.imported
            total += res.total
          } catch (err) {
            // 单个仓库失败（网络、权限、体积超限等）不中断批量：跳过继续下一个
            failed.push(`${r.fullName}：${errorMessage(err)}`)
          }
        }
        // 全军覆没才算失败（错误信息展示后可点「创建并导入」重试，复用已建的库）
        if (imported === 0 && failed.length > 0) {
          throw new Error(`全部仓库导入失败：\n${failed.join('\n')}`)
        }
        setDone({ kbId, imported, total })
        setFailedRepos(failed)
        if (failed.length > 0) {
          notify(`已导入 ${imported} 个文件；${failed.length} 个仓库导入失败已跳过：${failed.map((f) => f.split('：')[0]).join('、')}`, 'err')
        } else {
          notify(repos.length > 1
            ? `已创建知识库「${name.trim()}」，${repos.length} 个仓库共导入 ${imported} 个文件`
            : `已创建并导入 ${imported} 个文件`, 'ok')
        }
        return
      }

      // 通用 Git：先建库，再逐仓浅克隆导入（文档名带仓库名前缀），最后把仓库清单写进 sourceMeta
      if (source === 'git') {
        if (!gitSel) throw new Error('请先配置 Git 仓库并勾选要导入的仓库')
        let kbId = createdKbId
        if (!kbId) {
          const host = (() => { try { return new URL(gitSel.repos[0]?.cloneUrl || gitSel.baseUrl).hostname } catch { return '' } })()
          const meta = JSON.stringify({
            url: gitSel.repos[0]?.cloneUrl ?? gitSel.baseUrl,
            host,
            fullName: gitSel.repos.map((r) => r.fullName).join(', '),
            branch: 'default',
            platform: gitSel.platform,
            baseUrl: gitSel.baseUrl,
          })
          const kb = unwrap(await api.kb.create(name.trim(), description.trim(), 'git', '', meta))
          kbId = kb.id
          setCreatedKbId(kb.id)
        }
        let total = 0
        let imported = 0
        for (let i = 0; i < gitSel.repos.length; i++) {
          const repo = gitSel.repos[i]
          const r = unwrap(await api.git.importRepo({
            kbId, url: repo.cloneUrl, username: gitSel.username, password: gitSel.password,
            useSaved: gitSel.useSaved,
            // 与 GitHub 一致：文档名带「仓库名/」前缀，区分不同仓库的同名文件
            namePrefix: repo.name,
          }))
          total += r.total
          imported += r.imported
        }
        setDone({ kbId, imported, total })
        notify(`已创建知识库「${name.trim()}」，从 ${gitSel.repos.length} 个仓库导入 ${imported} 个文件`, imported ? 'ok' : 'err')
        return
      }

      // S3：先建库（sourceMeta 存桶 + 前缀），再从选定目录拉取文档，文档名带前缀避免同名冲突
      if (source === 's3') {
        if (!s3Sel) throw new Error('请先配置 S3 并选择目录')
        let kbId = createdKbId
        if (!kbId) {
          const meta = JSON.stringify({ bucket: s3Sel.bucket, prefix: s3Sel.prefix })
          const kb = unwrap(await api.kb.create(name.trim(), description.trim(), 's3', '', meta))
          kbId = kb.id
          setCreatedKbId(kb.id)
        }
        const r = unwrap(await api.s3.import({
          kbId, bucket: s3Sel.bucket, prefix: s3Sel.prefix,
          keys: s3Sel.keys.length > 0 ? s3Sel.keys : undefined,
        }))
        setDone({ kbId, imported: r.imported, total: r.total })
        notify(`已创建知识库「${name.trim()}」，从 S3 导入 ${r.imported} 个文件`, r.imported ? 'ok' : 'err')
        return
      }

      let kbId = createdKbId
      if (!kbId) {
        const kb = unwrap(await api.kb.create(name.trim(), description.trim(), source, dirPath, ''))
        kbId = kb.id
        setCreatedKbId(kb.id)
      }
      let imported = 0
      let total: number | undefined
      if ((source === 'local-docs' || source === 'code') && dirPath) {
        imported = unwrap(await api.documents.importPaths(kbId, [dirPath])).length
      }
      setDone({ kbId, imported, total })
      notify(source === 'manual' ? `知识库「${name.trim()}」已创建` : `已创建并导入 ${imported} 个文件`, 'ok')
    } catch (e) {
      // 创建成功但导入失败时保留 createdKbId，重试不会重复建库
      setError(errorMessage(e))
    } finally { setCreating(false); setProgress(null); setS3Progress(null) }
  }

  function complete() {
    if (done) onCreated(done.kbId)
    onClose()
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !creating) onClose() }}
    >
      <div className="surface flex max-h-[88vh] w-[760px] flex-col overflow-hidden rounded-2xl border border-border/70">
        {/* 标题 */}
        <div className="flex items-start justify-between border-b border-border/60 px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="size-4 text-primary" />
              <h2 className="text-base font-semibold">新建知识库</h2>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">按三步完成：选择来源 → 配置信息 → 导入内容</p>
          </div>
          <button
            onClick={onClose} disabled={creating}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* 步骤条 */}
        <div className="flex items-center gap-2 border-b border-border/60 px-6 py-3">
          {STEPS.map((label, i) => {
            const n = i + 1
            const active = step === n
            const passed = step > n || !!done
            return (
              <div key={label} className="flex flex-1 items-center gap-2">
                <button
                  onClick={() => { if (passed && !done && !creating) setStep(n) }}
                  className={cn(
                    'flex shrink-0 items-center gap-2 text-[11px] font-medium transition-colors',
                    active && !done ? 'text-foreground' : passed ? 'cursor-pointer text-primary' : 'text-muted-foreground',
                  )}
                >
                  <span className={cn(
                    'flex size-6 items-center justify-center rounded-full border text-[11px]',
                    active && !done ? 'border-primary bg-primary text-primary-foreground'
                      : passed ? 'border-primary/50 bg-primary/15 text-primary' : 'border-border bg-muted/40',
                  )}>
                    {passed ? <Check className="size-3" /> : n}
                  </span>
                  <span>{label}</span>
                </button>
                {i < STEPS.length - 1 && (
                  <div className={cn('h-px flex-1', passed ? 'bg-primary/50' : 'bg-border')} />
                )}
              </div>
            )
          })}
        </div>

        {/* 内容 */}
        <div className="min-h-[340px] flex-1 overflow-y-auto px-6 py-5">
          {/* ---------- 步骤 1：选择来源 ---------- */}
          {step === 1 && !done && (
            <div>
              <h3 className="text-sm font-semibold">这个知识库的内容从哪里来？</h3>
              <p className="mt-1 text-[11px] text-muted-foreground">先选择一种来源，后续步骤会据此展开对应的配置。</p>
              <div className="mt-4 grid grid-cols-2 gap-3">
                {SOURCE_OPTIONS.map((opt) => {
                  const Icon = opt.icon
                  const selected = source === opt.value
                  return (
                    <button
                      key={opt.value}
                      onClick={() => setSource(opt.value)}
                      className={cn(
                        'relative flex flex-col items-start gap-2.5 rounded-xl border p-4 text-left transition-all',
                        selected
                          ? 'border-primary/60 bg-primary/10 shadow-sm'
                          : 'border-border/70 bg-background/40 hover:border-primary/30 hover:bg-accent/40',
                      )}
                    >
                      {selected && (
                        <span className="absolute right-3 top-3 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                          <Check className="size-2.5" />
                        </span>
                      )}
                      <div className={cn(
                        'flex size-9 items-center justify-center rounded-lg',
                        selected ? 'bg-primary/20 text-primary' : 'bg-muted text-muted-foreground',
                      )}>
                        <Icon className="size-[18px]" />
                      </div>
                      <div>
                        <div className="text-xs font-semibold">{opt.label}</div>
                        <div className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{opt.detail}</div>
                      </div>
                      <div className="text-[10px] text-muted-foreground/70">{opt.formats}</div>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* ---------- 步骤 2：配置信息 ---------- */}
          {step === 2 && !done && (
            <div className="space-y-5">
              <div>
                <h3 className="text-sm font-semibold">基本信息</h3>
                <p className="mt-1 text-[11px] text-muted-foreground">给知识库起个名字，便于在列表中识别。</p>
                <div className="mt-3 space-y-3">
                  <div>
                    <Label className="mb-1.5 block text-[11px]">
                      知识库名称
                      {source === 'github' && repos.length > 1
                        ? <span className="ml-1.5 text-[10px] text-muted-foreground">选中的 {repos.length} 个仓库将合并进这一个知识库</span>
                        : <span className="text-destructive"> *</span>}
                    </Label>
                    <Input
                      value={name} onChange={(e) => setName(e.target.value)}
                      placeholder="例如：产品文档库" className="h-9 text-xs"
                    />
                  </div>
                  <div>
                    <Label className="mb-1.5 block text-[11px]">描述（选填）</Label>
                    <Textarea
                      value={description} onChange={(e) => setDescription(e.target.value)}
                      placeholder="简单说明这个知识库的用途" rows={2} className="resize-none text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="h-px bg-border/60" />

              <div>
                <h3 className="text-sm font-semibold">配置「{source ? SOURCE_LABEL[source] : ''}」</h3>
                <p className="mt-1 text-[11px] text-muted-foreground">这一项决定创建后从哪里导入内容。</p>

                <div className="mt-3">
                  {source === 'manual' && (
                    <div className="rounded-lg border border-border/60 bg-background/40 p-4">
                      <div className="flex items-start gap-2.5">
                        <Info className="mt-0.5 size-4 shrink-0 text-primary" />
                        <div className="text-[11px] leading-relaxed text-muted-foreground">
                          手动上传无需额外配置。创建完成后，在知识库页面直接
                          <span className="font-medium text-foreground">拖拽文件 / 文件夹</span>，或点击「选择文件」导入。
                          <div className="mt-2">支持 .docx / .md / .txt / 常见源码与配置文件。</div>
                        </div>
                      </div>
                    </div>
                  )}

                  {(source === 'local-docs' || source === 'code') && (
                    <div className="rounded-lg border border-border/60 bg-background/40 p-4">
                      <div className="mb-2.5 flex items-center justify-between">
                        <div className="text-[11px] font-medium">来源目录 <span className="text-destructive">*</span></div>
                        <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => void pickDir()}>
                          <FolderOpen className="size-3.5" />{dirPath ? '重新选择' : '选择目录'}
                        </Button>
                      </div>
                      {dirPath ? (
                        <div className="flex items-center gap-2 rounded-md border border-primary/30 bg-primary/8 px-3 py-2">
                          <FolderOpen className="size-3.5 shrink-0 text-primary" />
                          <span className="min-w-0 flex-1 truncate text-[11px] font-medium">{dirPath}</span>
                          <Check className="size-3.5 shrink-0 text-primary" />
                        </div>
                      ) : (
                        <div className="rounded-md border border-dashed border-border/70 px-3 py-4 text-center text-[11px] text-muted-foreground">
                          尚未选择目录。将递归遍历其中的文档，自动忽略 node_modules / .git / dist 等目录。
                        </div>
                      )}
                      <div className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
                        {source === 'code'
                          ? '工程模式按代码工程处理：Markdown / Word 文档与源码、配置文件都参与检索（自动跳过 node_modules、.git、dist 等目录与锁文件）。'
                          : '文档目录模式收录目录内的 Markdown / Word 文档与源码、配置文件。'}
                      </div>
                    </div>
                  )}

                  {source === 'github' && (
                    <div className="rounded-lg border border-border/60 bg-background/40 p-3.5">
                      <div className="mb-2.5 text-[11px] font-medium">
                        登录并勾选要导入的仓库（可多选） <span className="text-destructive">*</span>
                      </div>
                      <GitHubPanel mode="picker" onSelectionChange={setRepos} notify={notify} />
                    </div>
                  )}

                  {source === 'git' && (
                    <div className="rounded-lg border border-border/60 bg-background/40 p-3.5">
                      <div className="mb-2.5 text-[11px] font-medium">
                        配置 Git 平台与账号，勾选要导入的仓库 <span className="text-destructive">*</span>
                      </div>
                      <GitImportPanel mode="picker" onSelectionChange={setGitSel} notify={notify} />
                    </div>
                  )}

                  {source === 's3' && (
                    <div className="rounded-lg border border-border/60 bg-background/40 p-3.5">
                      <div className="mb-2.5 text-[11px] font-medium">
                        配置 S3 连接并列出要导入的目录 <span className="text-destructive">*</span>
                      </div>
                      <S3Panel mode="picker" onSelectionChange={setS3Sel} notify={notify} />
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ---------- 步骤 3：确认并导入 ---------- */}
          {step === 3 && !done && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold">确认信息</h3>
                <p className="mt-1 text-[11px] text-muted-foreground">确认无误后开始创建，系统会自动解析、分块并建立检索索引。</p>
              </div>
              <div className="divide-y divide-border/60 rounded-xl border border-border/70 bg-background/40 px-4">
                <SummaryRow label="数据来源" value={source ? SOURCE_LABEL[source] : ''} />
                <SummaryRow label="知识库名称" value={name} />
                {description && <SummaryRow label="描述" value={description} />}
                {(source === 'local-docs' || source === 'code') && <SummaryRow label="来源目录" value={dirPath} mono />}
                {source === 'github' && repos.length > 0 && (
                  <SummaryRow
                    label={repos.length > 1 ? `GitHub 仓库（合并建 1 个知识库）` : 'GitHub 仓库'}
                    value={repos.length > 1
                      ? `${repos.length} 个：${repos.map((r) => r.fullName).join('、')}`
                      : repos[0].fullName}
                  />
                )}
                {source === 'git' && gitSel && (
                  <>
                    <SummaryRow label="Git 平台" value={gitSel.platform === 'auto' ? '自动检测' : gitSel.platform} mono />
                    <SummaryRow label="仓库" value={gitSel.repos.length === 1 ? gitSel.repos[0].fullName : `已勾选 ${gitSel.repos.length} 个仓库`} mono />
                    {gitSel.repos.length > 1 && (
                      <SummaryRow label="清单" value={gitSel.repos.map((r) => r.fullName).join('、').slice(0, 120)} mono />
                    )}
                    <SummaryRow label="鉴权" value={gitSel.useSaved ? '已保存的凭据' : (gitSel.username ? `账号 ${gitSel.username}` : '未填写凭据')} />
                  </>
                )}
                {source === 's3' && s3Sel && (
                  <>
                    <SummaryRow label="S3 桶" value={s3Sel.bucket} mono />
                    <SummaryRow label="目录前缀" value={s3Sel.prefix || '（桶根目录）'} mono />
                    <SummaryRow label="导入范围" value={s3Sel.keys.length > 0 ? `勾选的 ${s3Sel.keys.length} 个对象` : '整个目录'} />
                  </>
                )}
              </div>
              <div className="rounded-lg border border-border/60 bg-background/40 p-3.5">
                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium">
                  <Sparkles className="size-3.5 text-primary" />接下来会发生什么
                </div>
                <ol className="space-y-1.5 text-[11px] leading-relaxed text-muted-foreground">
                  <li>1. 创建知识库记录并保存来源配置</li>
                  <li>2. {source === 'manual'
                    ? '跳过自动导入，创建后由你手动拖拽 / 选择文件'
                        : source === 'github'
                          ? repos.length > 1
                            ? `创建 1 个知识库，依次整包拉取 ${repos.length} 个仓库的源码与文档合并入库（文档名带仓库名前缀）`
                            : '通过 GitHub API 拉取仓库内可识别的文本文件'
                        : source === 'git'
                          ? gitSel && gitSel.repos.length > 1
                            ? `创建 1 个知识库，用 git 依次浅克隆 ${gitSel.repos.length} 个仓库的最新快照合并入库（文档名带仓库名前缀）`
                            : `用 git 浅克隆 ${gitSel?.repos[0]?.fullName || ''} 的最新快照，导入可识别文件`
                        : source === 's3'
                          ? `从 S3 桶 ${s3Sel?.bucket || ''} 的「${s3Sel?.prefix || '/'}」目录拉取可识别文件`
                          : '递归遍历所选目录并读取全部可识别文件'}</li>
                  <li>3. 解析文本、按段落分块、建立 MiniSearch 检索索引</li>
                </ol>
              </div>
              {creating && progress && (() => {
                const p = progress
                const fmtMB = (n: number) => (n / 1024 / 1024).toFixed(1) + 'MB'
                const stageText = p.stage === 'download' ? `下载归档 ${fmtMB(p.done)}${p.total ? ` / ${fmtMB(p.total)}` : ''}`
                  : p.stage === 'extract' ? `解压文件 ${p.done} / ${p.total}`
                  : p.stage === 'files' ? `逐文件获取 ${p.done} / ${p.total}`
                  : p.stage === 'parse' ? `解析分块 ${p.done} / ${p.total}`
                  : `写入索引 ${p.done} / ${p.total}`
                const percent = p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null
                return (
                  <div className="rounded-lg border border-primary/30 bg-primary/8 px-3.5 py-2.5 text-[11px] text-muted-foreground">
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate">正在导入 <span className="font-medium text-foreground">{p.repo}</span></span>
                      <span className="shrink-0 tabular-nums">{percent !== null ? `${percent}%` : ''}</span>
                    </div>
                    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
                      {percent !== null ? (
                        <div className="h-full rounded-full bg-primary transition-[width] duration-200" style={{ width: `${percent}%` }} />
                      ) : (
                        <div className="h-full w-1/3 animate-pulse rounded-full bg-primary/60" />
                      )}
                    </div>
                    <div className="mt-1">{stageText}</div>
                  </div>
                )
              })()}
              {creating && s3Progress && (() => {
                const p = s3Progress
                const stageText = p.stage === 'list' ? `列出目录 ${p.done} / ${p.total}`
                  : p.stage === 'download' ? `下载对象 ${p.done} / ${p.total}`
                  : p.stage === 'parse' ? `解析分块 ${p.done} / ${p.total}`
                  : `写入索引 ${p.done} / ${p.total}`
                const percent = p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null
                return (
                  <div className="rounded-lg border border-primary/30 bg-primary/8 px-3.5 py-2.5 text-[11px] text-muted-foreground">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground">正在从 S3 导入</span>
                      <span className="shrink-0 tabular-nums">{percent !== null ? `${percent}%` : ''}</span>
                    </div>
                    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
                      {percent !== null
                        ? <div className="h-full rounded-full bg-primary transition-[width] duration-200" style={{ width: `${percent}%` }} />
                        : <div className="h-full w-1/3 animate-pulse rounded-full bg-primary/60" />}
                    </div>
                    <div className="mt-1">{stageText}</div>
                  </div>
                )
              })()}
              {error && (
                <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-[11px] text-destructive">
                  {error}（可直接点「创建并导入」重试，不会重复建库）
                </div>
              )}
            </div>
          )}

          {/* ---------- 完成态 ---------- */}
          {done && (
            <div className="flex flex-col items-center py-10 text-center">
              <div className="flex size-14 items-center justify-center rounded-full bg-emerald-500/12 text-emerald-400">
                <CheckCircle2 className="size-7" />
              </div>
              <h3 className="mt-4 text-base font-semibold">知识库已就绪</h3>
              <p className="mt-1.5 max-w-[420px] text-[11px] leading-relaxed text-muted-foreground">
                「{name}」已创建
                {source === 'manual'
                  ? '，现在可以拖拽文件开始导入内容。'
                  : `，已导入 ${done.imported} 个文件${done.total !== undefined ? ` / 共 ${done.total} 个可识别文件` : ''}并建立检索索引。`}
              </p>
              <div className="mt-5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <Check className="size-3 text-emerald-400" />配置已保存，下次打开自动恢复
              </div>
              {failedRepos.length > 0 && (
                <div className="mt-4 w-full max-w-[420px] rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-left text-[11px] leading-relaxed text-amber-500">
                  {failedRepos.length} 个仓库导入失败已跳过：
                  <div className="mt-1 space-y-0.5">
                    {failedRepos.map((f) => <div key={f} className="break-all">{f}</div>)}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 底部操作 */}
        <div className="flex items-center justify-between border-t border-border/60 px-6 py-3.5">
          <div className="text-[10px] text-muted-foreground">
            {done ? '已完成' : `第 ${step} 步 / 共 3 步`}
          </div>
          <div className="flex gap-2">
            {!done && step > 1 && (
              <Button variant="ghost" size="sm" className="text-[11px]" onClick={() => setStep(step - 1)} disabled={creating}>
                <ArrowLeft className="size-3.5" />上一步
              </Button>
            )}
            {!done && step < 3 && (
              <Button size="sm" className="text-[11px]" onClick={() => setStep(step + 1)} disabled={!canNext}>
                下一步<ArrowRight className="size-3.5" />
              </Button>
            )}
            {!done && step === 3 && (
              <Button size="sm" className="text-[11px]" onClick={() => void finish()} disabled={creating || !canNext}>
                {creating ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                {creating ? '正在解析导入…' : '创建并导入'}
              </Button>
            )}
            {done && (
              <Button size="sm" className="text-[11px]" onClick={complete}>
                <Check className="size-3.5" />完成
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
