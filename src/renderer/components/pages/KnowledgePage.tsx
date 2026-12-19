/** 知识库页：侧栏只做导航/选择，主区按「来源 → 内容 → 下一步」分层，新建走分步向导 */
import { useEffect, useRef, useState } from 'react'
import {
  Plus, LibraryBig, FileText, UploadCloud, Trash2, FileType2, Database, Loader2,
  FolderOpen, MousePointerClick, Sparkles, GitBranch, GitFork, Cloud, Check, ListFilter, Save, EyeOff,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { fileIconUrl } from '@/lib/file-icons'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Badge } from '@/renderer/components/ui/badge'
import { Switch } from '@/renderer/components/ui/switch'
import { Card, CardContent } from '@/renderer/components/ui/card'
import { api, errorMessage, unwrap } from '../../api'
import type { DocumentInfo, KnowledgeBase, KnowledgeSourceType, SearchIndexStatus } from '@/shared/types'
import { parseGithubMetas, parseGitMetas, parseS3Meta } from '@/shared/types'
import { IndexStatusBar } from '@/renderer/components/search/SearchLab'
import SearchLab from '@/renderer/components/search/SearchLab'
import GitHubPanel from './GitHubPanel'
import GitImportPanel from './GitImportPanel'
import S3Panel from './S3Panel'
import CreateKnowledgeWizard, { SOURCE_OPTIONS, SOURCE_LABEL } from './CreateKnowledgeWizard'

interface Props {
  kbId: string | null
  onSelectKb: (id: string) => void
  notify: (msg: string, kind?: 'ok' | 'err') => void
  onAskQuestion: (question: string) => void
}

/**
 * 参与检索的文档类型，镜像 documents.ts 的 INDEXABLE_DOC_TYPES（渲染层无法直接导入主进程模块）。
 * docx / markdown / code 都进检索；只有历史遗留的其它类型（如 text）才是不参与检索的旧格式。
 */
const INDEXABLE_DOC_TYPES = new Set(['docx', 'markdown', 'code'])

const SOURCE_HINT: Record<KnowledgeSourceType, string> = {
  manual: '随时拖拽 Markdown / Word / 源码文件到页面内导入',
  'local-docs': '自动遍历目录下的 Markdown / Word 与源码、配置文件，忽略依赖与构建目录',
  code: '按代码工程收录：Markdown / Word 与源码、配置都进检索',
  github: '整包拉取仓库中的 Markdown / Word 与源码文件，令牌仅存本机',
  git: '用 git 浅克隆任意平台仓库，账号密码 / 令牌鉴权，凭据加密存本机',
  s3: '配置 S3 兼容存储后按目录前缀拉取文档，密钥仅存本机',
}

function sourceIcon(type: KnowledgeSourceType) {
  return SOURCE_OPTIONS.find((o) => o.value === type)?.icon ?? Database
}

/** 从 sourceMeta 里读出 GitHub 仓库全名（多仓库合并时用「、」连接），用于来源信息条展示 */
function githubRepoName(kb: KnowledgeBase): string {
  const metas = parseGithubMetas(kb.sourceMeta || '')
  return metas.map((m) => m.fullName || `${m.owner}/${m.repo}`).join('、')
}

export default function KnowledgePage({ kbId, onSelectKb, notify, onAskQuestion }: Props) {
  const [bases, setBases] = useState<KnowledgeBase[]>([])
  const [docs, setDocs] = useState<DocumentInfo[]>([])
  const [indexStatus, setIndexStatus] = useState<SearchIndexStatus | null>(null)
  const [wizardOpen, setWizardOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [rebuilding, setRebuilding] = useState(false)
  const [view, setView] = useState<'docs' | 'search'>('docs')
  const [dragOver, setDragOver] = useState(false)
  /** 侧栏勾选待批量删除的知识库 id 集合 */
  const [selected, setSelected] = useState<string[]>([])
  const [batchRemoving, setBatchRemoving] = useState(false)
  /** 文档列表分页与名称过滤：文档多时全量渲染会卡，每页只画一页 */
  const [docPage, setDocPage] = useState(1)
  const [docFilter, setDocFilter] = useState('')
  /** 是否显示被忽略规则命中的文档（默认显示，可关掉只看参与检索的） */
  const [showIgnored, setShowIgnored] = useState(true)
  /** 分页器「跳至第 N 页」输入框 */
  const [jumpPage, setJumpPage] = useState('')
  /** 忽略规则编辑：当前文本、已保存基线、命中预览、展开状态 */
  const [ignoreRules, setIgnoreRules] = useState('')
  const [savedRules, setSavedRules] = useState('')
  const [ignorePreview, setIgnorePreview] = useState<Array<{ name: string; relPath: string }>>([])
  const [rulesOpen, setRulesOpen] = useState(false)
  const [rulesSaving, setRulesSaving] = useState(false)
  const dragDepth = useRef(0)

  const loadBases = async () => {
    try {
      const list = unwrap(await api.kb.list())
      setBases(list)
      if (!kbId && list.length > 0) onSelectKb(list[0].id)
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  const loadDocs = async () => {
    if (!kbId) { setDocs([]); return }
    try { setDocs(unwrap(await api.documents.list(kbId))) }
    catch (error) { notify(errorMessage(error), 'err') }
  }

  /** 索引状态与文档同步刷新：导入/删除后会显示「待首次检索重建」 */
  const loadIndexStatus = async () => {
    if (!kbId) { setIndexStatus(null); return }
    try { setIndexStatus(unwrap(await api.search.status(kbId))) } catch { /* 状态条允许失败 */ }
  }

  async function rebuild() {
    if (!kbId) return
    setRebuilding(true)
    try {
      setIndexStatus(unwrap(await api.search.rebuild(kbId)))
      notify('索引后台重建已启动（异步分批，不影响其它操作）', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setRebuilding(false) }
  }

  /** 载入当前知识库的忽略规则 */
  const loadRules = async () => {
    if (!kbId) { setIgnoreRules(''); setSavedRules(''); setIgnorePreview([]); return }
    try {
      const text = unwrap(await api.kb.ignoreRules.get(kbId))
      setIgnoreRules(text)
      setSavedRules(text)
      if (text.trim()) {
        try { setIgnorePreview(unwrap(await api.kb.ignoreRules.preview(kbId, text))) }
        catch { setIgnorePreview([]) }
      } else setIgnorePreview([])
    } catch { /* 规则允许失败为空 */ }
  }

  /** 规则文本变化时预览命中文档（防抖 350ms） */
  const previewRules = async (text: string) => {
    if (!kbId) return
    try { setIgnorePreview(unwrap(await api.kb.ignoreRules.preview(kbId, text))) }
    catch { setIgnorePreview([]) }
  }
  useEffect(() => {
    if (!rulesOpen || !kbId) return
    if (ignoreRules === savedRules) { return }
    const t = setTimeout(() => { void previewRules(ignoreRules) }, 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ignoreRules, rulesOpen, kbId])

  /** 保存忽略规则：主进程会重建索引，被忽略文档不再参与检索 */
  async function saveRules() {
    if (!kbId || rulesSaving) return
    setRulesSaving(true)
    try {
      await unwrap(await api.kb.ignoreRules.set(kbId, ignoreRules))
      setSavedRules(ignoreRules)
      await Promise.all([loadIndexStatus(), loadDocs()])
      notify('忽略规则已保存，索引正在后台重建', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setRulesSaving(false) }
  }

  // 索引后台构建期间轮询进度，建完自动变「已就绪」
  const indexBuilding = indexStatus?.building?.running ?? false
  useEffect(() => {
    if (!indexBuilding || !kbId) return
    const timer = setInterval(() => {
      void api.search.status(kbId).then((r) => { if (r.ok && r.data) setIndexStatus(r.data) }).catch(() => {})
    }, 800)
    return () => clearInterval(timer)
  }, [kbId, indexBuilding])

  useEffect(() => { void loadBases() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void loadDocs(); void loadIndexStatus(); void loadRules() }, [kbId]) // eslint-disable-line react-hooks/exhaustive-deps

  async function removeKb(kb: KnowledgeBase) {
    if (!window.confirm(`确定删除知识库「${kb.name}」及其全部文档吗？此操作不可恢复。`)) return
    try {
      await api.kb.remove(kb.id)
      setSelected((prev) => prev.filter((id) => id !== kb.id))
      await loadBases()
      if (kbId === kb.id) onSelectKb('')
      notify('知识库已删除', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  function toggleSelect(id: string) {
    setSelected((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])
  }

  const allSelected = bases.length > 0 && selected.length === bases.length
  function toggleSelectAll() {
    setSelected(allSelected ? [] : bases.map((b) => b.id))
  }

  /** 批量删除勾选的知识库：逐个删除（单库事务，互不影响），结束后统一刷新 */
  async function removeSelected() {
    const targets = bases.filter((b) => selected.includes(b.id))
    if (targets.length === 0) return
    const names = targets.map((t) => `· ${t.name}`).join('\n')
    if (!window.confirm(`确定删除选中的 ${targets.length} 个知识库及其全部文档吗？此操作不可恢复。\n\n${names}`)) return
    setBatchRemoving(true)
    let ok = 0
    let failed = 0
    for (const kb of targets) {
      try { await api.kb.remove(kb.id); ok += 1 } catch { failed += 1 }
    }
    setSelected([])
    try {
      const list = unwrap(await api.kb.list())
      setBases(list)
      // 当前选中的库被删掉了就切到剩余的第一个
      if (kbId && !list.some((b) => b.id === kbId)) onSelectKb(list[0]?.id ?? '')
    } catch { /* 刷新失败不阻断提示 */ }
    finally { setBatchRemoving(false) }
    notify(
      failed > 0 ? `批量删除完成：成功 ${ok} 个，失败 ${failed} 个` : `已删除 ${ok} 个知识库`,
      failed > 0 ? 'err' : 'ok',
    )
  }

  async function afterImport(count: number) {
    await loadDocs()
    await loadIndexStatus()
    await loadBases()
    notify(count ? `已导入 ${count} 个文件，检索索引已更新` : '未导入可识别的文件', count ? 'ok' : 'err')
  }

  async function upload() {
    if (!kbId) { notify('请先创建或选择一个知识库', 'err'); return }
    setBusy(true)
    try { await afterImport(unwrap(await api.documents.pick(kbId)).length) }
    catch (error) { notify(errorMessage(error), 'err') }
    finally { setBusy(false) }
  }

  async function importDirectory() {
    if (!kbId) { notify('请先创建或选择一个知识库', 'err'); return }
    setBusy(true)
    try { await afterImport(unwrap(await api.documents.importDirectory(kbId)).length) }
    catch (error) { notify(errorMessage(error), 'err') }
    finally { setBusy(false) }
  }

  /* ------------------------------ 拖拽处理 ------------------------------ */
  function onDragEnter(e: React.DragEvent) {
    e.preventDefault()
    dragDepth.current += 1
    setDragOver(true)
  }
  function onDragLeave(e: React.DragEvent) {
    e.preventDefault()
    dragDepth.current -= 1
    if (dragDepth.current <= 0) { dragDepth.current = 0; setDragOver(false) }
  }
  function onDragOver(e: React.DragEvent) {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }
  async function onDrop(e: React.DragEvent) {
    e.preventDefault()
    dragDepth.current = 0
    setDragOver(false)
    if (!kbId) { notify('请先创建或选择一个知识库', 'err'); return }
    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return
    const paths = files.map((f) => api.getPathForFile(f)).filter(Boolean)
    if (paths.length === 0) { notify('无法获取拖入文件的路径', 'err'); return }
    setBusy(true)
    try { await afterImport(unwrap(await api.documents.importPaths(kbId, paths)).length) }
    catch (error) { notify(errorMessage(error), 'err') }
    finally { setBusy(false) }
  }

  async function removeDoc(doc: DocumentInfo) {
    try {
      await api.documents.remove(doc.id, doc.kbId)
      await loadDocs()
      await loadIndexStatus()
      notify('文档已删除，检索索引已更新', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  const active = bases.find((b) => b.id === kbId)
  const isGithub = active?.sourceType === 'github'
  const isGit = active?.sourceType === 'git'
  const isS3 = active?.sourceType === 's3'
  const SourceIcon = active ? sourceIcon(active.sourceType) : Database
  const repoName = active && isGithub ? githubRepoName(active) : ''
  const gitMetas = active && isGit ? parseGitMetas(active.sourceMeta || '') : []
  const gitMetaName = gitMetas.map((m) => m.fullName).join(', ')
  const s3Meta = active && isS3 ? parseS3Meta(active.sourceMeta || '') : null

  /* 文档列表分页：切换知识库时回到第 1 页并清空过滤 */
  const DOC_PAGE_SIZE = 50
  useEffect(() => { setDocPage(1); setDocFilter(''); setShowIgnored(true); setJumpPage('') }, [kbId])
  const ignoredCount = docs.filter((d) => d.ignored).length
  /** 当前搜索作用的文档基数：隐藏已忽略时不把它们算进去 */
  const searchBaseCount = showIgnored ? docs.length : docs.length - ignoredCount
  const filteredDocs = docs.filter((d) => {
    if (!showIgnored && d.ignored) return false
    return !docFilter.trim() || d.name.toLowerCase().includes(docFilter.trim().toLowerCase())
  })
  const docPageCount = Math.max(1, Math.ceil(filteredDocs.length / DOC_PAGE_SIZE))
  const safeDocPage = Math.min(docPage, docPageCount)
  const pagedDocs = filteredDocs.slice((safeDocPage - 1) * DOC_PAGE_SIZE, safeDocPage * DOC_PAGE_SIZE)

  /** 生成分页器要显示的页码：首尾必显，当前页附近展开，其余用省略号 */
  function pageTokens(current: number, total: number): Array<number | '…'> {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
    const tokens: Array<number | '…'> = [1]
    if (current > 3) tokens.push('…')
    const start = Math.max(2, current - 1)
    const end = Math.min(total - 1, current + 1)
    for (let i = start; i <= end; i += 1) tokens.push(i)
    if (current < total - 2) tokens.push('…')
    tokens.push(total)
    return tokens
  }

  const guideText = isGithub
    ? '登录 GitHub 后，在下方选择一个仓库即可导入其代码与文档。'
    : isGit
      ? '在下方「从 Git 仓库导入」中填写地址与凭据，即可拉取文档并自动建索引。'
      : isS3
        ? '在下方「从 S3 导入」中配置连接并列出目录，即可拉取文档并自动建索引。'
      : active?.sourceType === 'manual'
        ? '拖拽文件、文件夹到此处，或点击「选择文件」开始导入。'
        : '点击「导入文件夹」选择一个本地目录，系统会递归遍历并导入可识别文件。'

  return (
    <>
      <div className="flex h-full min-h-0 gap-5">
        {/* ---------------- 侧栏：只做导航与选择 ---------------- */}
        <div className="w-[268px] shrink-0 overflow-y-auto pr-1">
          <div className="mb-4">
            <div className="flex items-center gap-2">
              <LibraryBig className="size-[18px] text-primary" />
              <h2 className="text-base font-semibold">知识库</h2>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
              文档会被解析、分块并建立检索索引。
            </p>
          </div>

          <Button className="mb-4 w-full justify-center text-xs bg-primary/70 hover:bg-primary/85" onClick={() => setWizardOpen(true)}>
            <Plus className="size-4" />新建知识库
          </Button>

          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-[10px] font-medium tracking-wide text-muted-foreground">
              全部知识库{selected.length > 0 ? ` · 已选 ${selected.length}` : ''}
            </span>
            <div className="flex items-center gap-1.5">
              {bases.length > 0 && (
                <button
                  onClick={toggleSelectAll}
                  className="text-[10px] text-muted-foreground transition-colors hover:text-foreground"
                >
                  {allSelected ? '取消全选' : '全选'}
                </button>
              )}
              <span className="text-[10px] text-muted-foreground/70">{bases.length}</span>
            </div>
          </div>
          {selected.length > 0 && (
            <Button
              variant="outline"
              className="mb-2 w-full justify-center gap-1.5 border-destructive/40 text-[11px] text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={() => void removeSelected()}
              disabled={batchRemoving}
            >
              {batchRemoving ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
              {batchRemoving ? '正在删除…' : `批量删除（${selected.length}）`}
            </Button>
          )}
          <div className="space-y-1.5">
            {bases.length === 0 && (
              <div className="rounded-lg border border-dashed border-border/70 px-3 py-6 text-center text-[11px] leading-relaxed text-muted-foreground">
                还没有知识库<br />点击上方按钮开始创建
              </div>
            )}
            {bases.map((kb) => {
              const Icon = sourceIcon(kb.sourceType)
              const checked = selected.includes(kb.id)
              return (
                <div
                  key={kb.id}
                  onClick={() => onSelectKb(kb.id)}
                  className={cn(
                    'group flex cursor-pointer items-center justify-between rounded-lg border px-2.5 py-2.5 transition-all',
                    kbId === kb.id
                      ? 'border-primary/30 bg-primary/10 shadow-sm'
                      : 'border-transparent bg-card/40 hover:border-border/60 hover:bg-card/70',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {/* 复选框：勾选进入批量删除集合，不触发选中 */}
                    <button
                      onClick={(e) => { e.stopPropagation(); toggleSelect(kb.id) }}
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center rounded border transition-colors',
                        checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background/60 hover:border-primary/50',
                      )}
                      aria-label={checked ? '取消勾选' : '勾选知识库'}
                    >
                      {checked && <Check className="size-3" />}
                    </button>
                    <div className={cn(
                      'flex size-7 shrink-0 items-center justify-center rounded-md',
                      kbId === kb.id ? 'bg-primary/20 text-primary' : 'bg-muted text-muted-foreground',
                    )}>
                      <Icon className="size-3.5" />
                    </div>
                    <div className="min-w-0">
                      <div className={cn('truncate text-xs font-medium', kbId === kb.id ? 'text-foreground' : 'text-muted-foreground')}>
                        {kb.name}
                      </div>
                      <div className="mt-0.5 text-[10px] text-muted-foreground/70">
                        {SOURCE_LABEL[kb.sourceType]} · {kb.docCount ?? 0} 文档
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); void removeKb(kb) }}
                    className="shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                    aria-label="删除知识库"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              )
            })}
          </div>
        </div>

        {/* ---------------- 主区：来源 → 内容 → 下一步 ---------------- */}
        <div
          className="relative min-h-0 flex-1 overflow-y-auto pr-1"
          onDragEnter={onDragEnter}
          onDragLeave={onDragLeave}
          onDragOver={onDragOver}
          onDrop={(e) => void onDrop(e)}
        >
          {dragOver && (
            <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-primary/70 bg-primary/10 backdrop-blur-sm">
              <UploadCloud className="size-10 text-primary" />
              <div className="mt-3 text-sm font-semibold text-foreground">松开以导入文件 / 文件夹</div>
              <div className="mt-1 text-[11px] text-muted-foreground">支持文档、源码文件与整个目录</div>
            </div>
          )}

          {/* 头部 */}
          <div className="mb-4 flex items-end justify-between">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-semibold">{active?.name ?? '未选择知识库'}</h3>
                {active && <Badge variant="secondary">{docs.length} 文档</Badge>}
                {active && <Badge variant="outline" className="gap-1"><Sparkles className="size-3" />{SOURCE_LABEL[active.sourceType]}</Badge>}
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {active?.description || '拖拽文件 / 文件夹到页面内，或用下方按钮导入。支持 .docx / .md / .txt / 常见源码与配置文件。'}
              </p>
            </div>
            {active && (
              <div className="flex shrink-0 items-center gap-2">
                <div className="flex items-center gap-0.5 rounded-lg border border-border/70 bg-background/40 p-0.5" title="切换内容视图">
                  <button
                    onClick={() => setView('docs')}
                    className={cn('rounded-md px-2 py-1 text-[10px] transition-colors', view === 'docs' ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground')}
                  >文档内容</button>
                  <button
                    onClick={() => setView('search')}
                    className={cn('rounded-md px-2 py-1 text-[10px] transition-colors', view === 'search' ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground')}
                  >检索测试</button>
                </div>
                {!isGithub && (
                  <>
                    <Button variant="outline" onClick={() => void importDirectory()} disabled={busy}>
                      <FolderOpen className="size-4" />{active.sourceType === 'code' ? '导入工程目录' : '导入文件夹'}
                    </Button>
                    <Button onClick={() => void upload()} disabled={busy}>
                      {busy ? <Loader2 className="size-4 animate-spin" /> : <UploadCloud className="size-4" />}
                      {busy ? '解析中…' : '选择文件'}
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>

          {!active ? (
            <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border/70 text-center">
              <LibraryBig className="size-8 text-muted-foreground/50" />
              <div className="mt-3 text-xs font-medium">尚未选择知识库</div>
              <div className="mt-1 text-[11px] text-muted-foreground">从左侧选择一个，或新建一个知识库开始</div>
              <Button size="sm" className="mt-4 text-[11px] bg-primary/70 hover:bg-primary/85" onClick={() => setWizardOpen(true)}>
                <Plus className="size-3.5" />新建知识库
              </Button>
            </div>
          ) : view === 'search' && kbId ? (
            <SearchLab kbId={kbId} kbName={active.name} notify={notify} onAsk={onAskQuestion} />
          ) : (
            <>
              {/* 第 1 层：来源信息 —— 先说明"这个库是什么" */}
              <div className="mb-4 flex items-center gap-3 rounded-lg border border-border/60 bg-card/30 px-3.5 py-2.5">
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/12 text-primary">
                  <SourceIcon className="size-3.5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-medium">数据来源 · {SOURCE_LABEL[active.sourceType]}</div>
                  <div className="mt-0.5 truncate text-[10px] text-muted-foreground">
                    {isGithub && repoName ? `仓库 ${repoName} · ` : ''}{isGit && gitMetaName ? `仓库 ${gitMetaName} · ` : ''}{isS3 && s3Meta ? `桶 ${s3Meta.bucket}${s3Meta.prefix ? `/${s3Meta.prefix}` : ''} · ` : ''}{SOURCE_HINT[active.sourceType]}
                  </div>
                </div>
                {(active.sourcePath || repoName || (isGit && gitMetaName) || (isS3 && s3Meta)) && (
                  <Badge variant="outline" className="max-w-[220px] shrink-0 truncate font-mono text-[10px]">
                    {isGithub ? repoName : isGit && gitMetaName ? gitMetaName : isS3 && s3Meta ? `${s3Meta.bucket}/${s3Meta.prefix || ''}` : active.sourcePath}
                  </Badge>
                )}
              </div>

              {/* 索引状态：导入后立刻能看到分块与索引状态，验证 MiniSearch 已接管 */}
              <div className="mb-3">
                <IndexStatusBar status={indexStatus} busy={rebuilding} onRebuild={() => void rebuild()} compact />
              </div>

              {/* 忽略规则：gitignore 风格，命中的文档不进检索索引 */}
              <div className="mb-3 overflow-hidden rounded-lg border border-border/60 bg-card/30">
                <button
                  onClick={() => setRulesOpen((v) => !v)}
                  className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-background/40"
                >
                  <ListFilter className="size-3.5 shrink-0 text-primary" />
                  <span className="text-[11px] font-medium">忽略规则</span>
                  {ignorePreview.length > 0 && (
                    <Badge variant="outline" className="border-amber-500/40 text-[9px] text-amber-500/90">
                      忽略 {ignorePreview.length} 个文档
                    </Badge>
                  )}
                  {ignoreRules !== savedRules && (
                    <span className="text-[9px] text-amber-500/90">未保存</span>
                  )}
                  <span className="ml-auto text-[10px] text-muted-foreground">{rulesOpen ? '收起' : '展开'}</span>
                </button>
                {rulesOpen && (
                  <div className="border-t border-border/50 px-3.5 py-3">
                    <p className="mb-2 text-[10px] leading-relaxed text-muted-foreground">
                      每行一条 gitignore 风格规则，命中的文档在建索引时跳过、不参与检索问答（文档本身仍保留，可查看与删除）。
                      支持 <code className="rounded bg-muted/60 px-1">*.log</code> 通配符、
                      <code className="rounded bg-muted/60 px-1">src/generated/*.ts</code> 路径、
                      <code className="rounded bg-muted/60 px-1">dist/</code> 目录、
                      <code className="rounded bg-muted/60 px-1">!keep.ts</code> 反选；<code className="rounded bg-muted/60 px-1">#</code> 开头为注释。
                    </p>
                    <textarea
                      value={ignoreRules}
                      onChange={(e) => setIgnoreRules(e.target.value)}
                      spellCheck={false}
                      rows={5}
                      placeholder={'# 示例：\n*.log\ntest_*.ts\nsrc/generated/*.ts\ndist/\n# !src/generated/keep.ts'}
                      className="w-full resize-y rounded-md border border-border/70 bg-background/50 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-primary/60"
                    />
                    {ignorePreview.length > 0 && (
                      <div className="mt-2 rounded-md border border-amber-500/25 bg-amber-500/5 px-2.5 py-2">
                        <div className="mb-1 text-[10px] font-medium text-amber-500/90">将忽略以下 {ignorePreview.length} 个文档：</div>
                        <div className="flex flex-wrap gap-1">
                          {ignorePreview.slice(0, 12).map((d) => (
                            <span key={`${d.relPath || d.name}`} className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-[9px] text-muted-foreground" title={d.relPath || d.name}>
                              {d.relPath || d.name}
                            </span>
                          ))}
                          {ignorePreview.length > 12 && (
                            <span className="px-1 py-0.5 text-[9px] text-muted-foreground">… 等 {ignorePreview.length} 个</span>
                          )}
                        </div>
                      </div>
                    )}
                    <div className="mt-2 flex items-center gap-2">
                      <Button size="sm" className="h-7 text-[11px]" onClick={() => void saveRules()} disabled={rulesSaving || ignoreRules === savedRules}>
                        {rulesSaving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
                        保存并重建索引
                      </Button>
                      {ignoreRules !== savedRules && (
                        <button onClick={() => { setIgnoreRules(savedRules); setIgnorePreview([]) }} className="text-[10px] text-muted-foreground hover:text-foreground">撤销修改</button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 第 2 层：内容 —— 有文档看列表，没文档给「下一步」引导 */}
              <Card className="border-border/70 bg-card/40">
                <CardContent className="p-4">
                  {docs.length === 0 ? (
                    <div className="flex flex-col items-center rounded-xl border border-dashed border-border/70 bg-background/25 px-6 py-8 text-center">
                      <div className="mb-3 flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-[10px] font-medium text-primary">
                        <Sparkles className="size-3" />下一步 · 导入内容
                      </div>
                      <div className="flex size-12 items-center justify-center rounded-xl border border-dashed border-border bg-muted/30">
                        <FileType2 className="size-5 text-muted-foreground/60" strokeWidth={1.6} />
                      </div>
                      <div className="mt-3 text-xs font-medium">还没有任何文档</div>
                      <p className="mt-1 max-w-[380px] text-[11px] leading-relaxed text-muted-foreground">{guideText}</p>
                      <div className="mt-4 flex items-center gap-2">
                        {!isGithub && !isGit && !isS3 && (
                          <>
                            <Button size="sm" className="text-[11px]" onClick={() => void upload()} disabled={busy}>
                              <UploadCloud className="size-3.5" />选择文件
                            </Button>
                            <Button size="sm" variant="outline" className="text-[11px]" onClick={() => void importDirectory()} disabled={busy}>
                              <FolderOpen className="size-3.5" />导入文件夹
                            </Button>
                          </>
                        )}
                        {isGithub && (
                          <span className="text-[11px] text-muted-foreground">请在下方「从 GitHub 导入」中登录并选择仓库</span>
                        )}
                        {isGit && (
                          <span className="text-[11px] text-muted-foreground">请在下方「从 Git 仓库导入」中填写地址与凭据</span>
                        )}
                        {isS3 && (
                          <span className="text-[11px] text-muted-foreground">请在下方「从 S3 导入」中配置连接并列出目录</span>
                        )}
                      </div>
                      <div className="mt-3 flex items-center gap-1 text-[10px] text-muted-foreground/70">
                        <MousePointerClick className="size-3" />也可以直接把文件 / 文件夹拖到页面任意位置
                      </div>
                    </div>
                  ) : (
                    <div>
                      {/* 文档多时先过滤，再分页渲染，避免一次画几百行卡顿 */}
                      {(docs.length > 10 || ignoredCount > 0) && (
                        <div className="mb-2.5 flex flex-wrap items-center gap-2">
                          <Input
                            value={docFilter}
                            onChange={(e) => { setDocFilter(e.target.value); setDocPage(1) }}
                            placeholder={`在 ${searchBaseCount} 个文档中搜索名称…`}
                            className="h-8 min-w-[160px] flex-1 text-xs"
                          />
                          {ignoredCount > 0 && (
                            <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[10px] text-muted-foreground">
                              <Switch
                                checked={showIgnored}
                                onCheckedChange={(v) => { setShowIgnored(v); setDocPage(1) }}
                              />
                              显示已忽略（{ignoredCount}）
                            </label>
                          )}
                          {docFilter && (
                            <button
                              onClick={() => { setDocFilter(''); setDocPage(1) }}
                              className="shrink-0 text-[10px] text-muted-foreground hover:text-foreground"
                            >清除</button>
                          )}
                        </div>
                      )}
                      <div className="space-y-2">
                        {pagedDocs.map((doc) => {
                          const isLegacy = !INDEXABLE_DOC_TYPES.has(doc.type)
                          const docIcon = fileIconUrl(doc.name)
                          return (
                            <div
                              key={doc.id}
                              className={cn(
                                'group flex items-center gap-3 rounded-lg border border-border/50 bg-background/40 px-3.5 py-2.5 transition-colors hover:border-border hover:bg-background/70',
                                doc.ignored && 'opacity-60',
                              )}
                            >
                              {docIcon ? (
                                <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted/40">
                                  <img src={docIcon} alt="" draggable={false} className="size-5" />
                                </div>
                              ) : (
                                <div className={cn(
                                  'flex size-8 shrink-0 items-center justify-center rounded-md text-[10px] font-bold text-white',
                                  doc.type === 'docx' ? 'bg-blue-600' : isLegacy ? 'bg-emerald-600' : 'bg-violet-600',
                                )}>
                                  {doc.type === 'docx' ? 'W' : isLegacy ? 'C' : 'M'}
                                </div>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 truncate text-xs font-medium">
                                  <FileText className="size-3 shrink-0 text-muted-foreground" />
                                  <span className="truncate">{doc.name}</span>
                                  {doc.ignored && (
                                    <Badge variant="outline" className="h-4 shrink-0 gap-1 border-amber-500/40 px-1.5 text-[9px] font-normal text-amber-500/90">
                                      <EyeOff className="size-2.5" />已忽略
                                    </Badge>
                                  )}
                                </div>
                                <div className="mt-0.5 text-[10px] text-muted-foreground">
                                  {doc.chunkCount} 个分块 · {(doc.size / 1024).toFixed(1)} KB
                                  {isLegacy && <span className="ml-1.5 text-amber-500/90">旧格式，不参与检索</span>}
                                  {doc.ignored && <span className="ml-1.5 text-amber-500/90">命中忽略规则，不参与检索</span>}
                                </div>
                              </div>
                              <button
                                onClick={() => void removeDoc(doc)}
                                className="shrink-0 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground opacity-0 transition-all hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
                              >
                                删除
                              </button>
                            </div>
                          )
                        })}
                        {pagedDocs.length === 0 && (
                          <div className="rounded-lg border border-dashed border-border/70 px-4 py-6 text-center text-[11px] text-muted-foreground">
                            {docFilter.trim()
                              ? `没有匹配「${docFilter}」的文档`
                              : !showIgnored && ignoredCount > 0
                                ? '全部文档都被忽略了，打开上方「显示已忽略」即可查看'
                                : '没有文档'}
                          </div>
                        )}
                      </div>
                      {filteredDocs.length > DOC_PAGE_SIZE && (
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                          <span className="text-[10px] text-muted-foreground">
                            共 {filteredDocs.length} 个文档 · 第 {safeDocPage} / {docPageCount} 页
                          </span>
                          <div className="flex items-center gap-1">
                            <Button
                              size="sm" variant="outline" className="h-7 px-2 text-[11px]"
                              disabled={safeDocPage <= 1}
                              onClick={() => setDocPage(1)}
                            >首页</Button>
                            <Button
                              size="sm" variant="outline" className="h-7 px-2 text-[11px]"
                              disabled={safeDocPage <= 1}
                              onClick={() => setDocPage(safeDocPage - 1)}
                            >上一页</Button>
                            {pageTokens(safeDocPage, docPageCount).map((tok, idx) =>
                              tok === '…'
                                ? <span key={`gap-${idx}`} className="px-1 text-[10px] text-muted-foreground">…</span>
                                : (
                                  <Button
                                    key={tok}
                                    size="sm"
                                    variant={tok === safeDocPage ? 'default' : 'outline'}
                                    className="h-7 min-w-7 px-1.5 text-[11px]"
                                    onClick={() => setDocPage(tok)}
                                  >{tok}</Button>
                                ),
                            )}
                            <Button
                              size="sm" variant="outline" className="h-7 px-2 text-[11px]"
                              disabled={safeDocPage >= docPageCount}
                              onClick={() => setDocPage(safeDocPage + 1)}
                            >下一页</Button>
                            <Button
                              size="sm" variant="outline" className="h-7 px-2 text-[11px]"
                              disabled={safeDocPage >= docPageCount}
                              onClick={() => setDocPage(docPageCount)}
                            >末页</Button>
                            <span className="ml-1 flex items-center gap-1 text-[10px] text-muted-foreground">
                              跳至
                              <Input
                                type="number"
                                min={1}
                                max={docPageCount}
                                value={jumpPage}
                                onChange={(e) => setJumpPage(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    const n = Number(jumpPage)
                                    if (Number.isFinite(n) && n >= 1 && n <= docPageCount) { setDocPage(Math.floor(n)); setJumpPage('') }
                                  }
                                }}
                                className="h-7 w-12 px-1.5 text-center text-[11px]"
                              />
                              页
                              <button
                                onClick={() => {
                                  const n = Number(jumpPage)
                                  if (Number.isFinite(n) && n >= 1 && n <= docPageCount) { setDocPage(Math.floor(n)); setJumpPage('') }
                                }}
                                className="text-[10px] text-primary hover:underline"
                              >跳转</button>
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* 第 3 层：GitHub 来源的继续导入入口（文档列表照常显示在上面） */}
              {isGithub && kbId && (
                <div className="mt-4">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-medium">
                    <GitBranch className="size-3.5 text-primary" />从 GitHub 导入
                    <span className="text-[10px] font-normal text-muted-foreground">登录并选择仓库，可继续添加内容</span>
                  </div>
                  <Card className="border-border/70 bg-card/40">
                    <CardContent className="p-4">
                      <GitHubPanel
                        kbId={kbId}
                        mode="panel"
                        onImported={(stat) => {
                          void loadDocs().then(() => void loadBases())
                          if (stat) {
                            const skipped = stat.skipped ? `，跳过 ${stat.skipped} 个已存在` : ''
                            notify(`已导入 ${stat.imported} / ${stat.total} 个文件${skipped}`, stat.imported ? 'ok' : 'err')
                          }
                        }}
                        notify={notify}
                      />
                    </CardContent>
                  </Card>
                  <div className="mt-2 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                    <GitBranch className="size-3" />导入由 GitHub REST API 完成，令牌仅存本机。
                  </div>
                </div>
              )}

              {/* 第 3 层：通用 Git 来源的继续导入入口 */}
              {isGit && kbId && (
                <div className="mt-4">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-medium">
                    <GitFork className="size-3.5 text-primary" />从 Git 仓库导入
                    <span className="text-[10px] font-normal text-muted-foreground">可继续添加仓库或分支的内容</span>
                  </div>
                  <Card className="border-border/70 bg-card/40">
                    <CardContent className="p-4">
                      <GitImportPanel
                        kbId={kbId}
                        mode="panel"
                        onImported={(stat) => {
                          void loadDocs().then(() => void loadBases())
                          if (stat) notify(`已导入 ${stat.imported} / ${stat.total} 个文件`, stat.imported ? 'ok' : 'err')
                        }}
                        notify={notify}
                      />
                    </CardContent>
                  </Card>
                  <div className="mt-2 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                    <GitFork className="size-3" />{gitMetaName ? `当前来源：${gitMetaName}` : '通过 git 浅克隆导入，凭据加密存本机。'}
                  </div>
                </div>
              )}

              {/* 第 3 层：S3 来源的继续导入入口 */}
              {isS3 && kbId && (
                <div className="mt-4">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-medium">
                    <Cloud className="size-3.5 text-primary" />从 S3 导入
                    <span className="text-[10px] font-normal text-muted-foreground">按目录前缀拉取文档，可继续添加内容</span>
                  </div>
                  <Card className="border-border/70 bg-card/40">
                    <CardContent className="p-4">
                      <S3Panel
                        kbId={kbId}
                        mode="panel"
                        onImported={(stat) => {
                          void loadDocs().then(() => void loadBases())
                          if (stat) {
                            const skipped = stat.skipped ? `，跳过 ${stat.skipped} 个已存在` : ''
                            const truncated = stat.truncated ? '（已达导入上限）' : ''
                            notify(`已导入 ${stat.imported} / ${stat.total} 个对象${skipped}${truncated}`, stat.imported ? 'ok' : 'err')
                          }
                        }}
                        notify={notify}
                      />
                    </CardContent>
                  </Card>
                  <div className="mt-2 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                    <Cloud className="size-3" />导入由 S3 兼容协议完成，凭据仅存本机。
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {wizardOpen && (
        <CreateKnowledgeWizard
          onClose={() => setWizardOpen(false)}
          onCreated={(id) => {
            void loadBases().then(() => onSelectKb(id))
            notify('知识库已就绪', 'ok')
          }}
          notify={notify}
        />
      )}
    </>
  )
}
