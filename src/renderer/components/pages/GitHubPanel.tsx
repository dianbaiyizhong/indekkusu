import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { GitBranch, LogIn, LogOut, RefreshCw, Loader2, KeyRound, ExternalLink, FolderGit2, LockKeyhole, Check, CheckSquare, Square, Download, Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useImeGuard } from '@/lib/ime'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Label } from '@/renderer/components/ui/label'
import { Badge } from '@/renderer/components/ui/badge'
import { api, errorMessage, unwrap, type DeviceCodeInfo, type GithubImportProgress, type GithubRepo } from '../../api'

interface Props {
  /** panel = 知识库详情内嵌完整面板；picker = 新建向导里勾选仓库（可多选） */
  mode?: 'panel' | 'picker'
  kbId?: string
  onImported?: (stat?: { total: number; imported: number; skipped?: number }) => void
  /** picker 模式：勾选集合变化时回传完整的仓库对象 */
  onSelectionChange?: (repos: GithubRepo[]) => void
  notify: (msg: string, kind?: 'ok' | 'err') => void
}

export default function GitHubPanel({
  mode = 'panel', kbId, onImported, onSelectionChange, notify,
}: Props) {
  const isPicker = mode === 'picker'
  const [status, setStatus] = useState<{ loggedIn: boolean; hasClientId: boolean }>({ loggedIn: false, hasClientId: false })
  const [loading, setLoading] = useState(false)
  const [clientId, setClientId] = useState('')
  const [tokenInput, setTokenInput] = useState('')
  const [device, setDevice] = useState<DeviceCodeInfo | null>(null)
  const [deviceMsg, setDeviceMsg] = useState('')
  const [repos, setRepos] = useState<GithubRepo[]>([])
  /** 仓库列表搜索词：按仓库名 / owner / 描述过滤，避免几百个仓库里翻找 */
  const [repoQuery, setRepoQuery] = useState('')
  const ime = useImeGuard()
  const [importing, setImporting] = useState<string | null>(null)
  /** panel 模式下勾选要批量导入的仓库（fullName 列表） */
  const [selected, setSelected] = useState<string[]>([])
  const [batch, setBatch] = useState<{ done: number; total: number; current: string } | null>(null)
  /** 主进程发来的导入进度（下载归档 / 解压 / 解析分块 / 入库） */
  const [progress, setProgress] = useState<GithubImportProgress | null>(null)
  const pollTimer = useRef<number | null>(null)

  useEffect(() => api.github.onImportProgress(setProgress), [])

  /** 勾选的完整仓库对象（勾选先落 fullName，等仓库列表就绪后才有对象） */
  const selectedRepos = useMemo(
    () => repos.filter((r) => selected.includes(r.fullName)),
    [repos, selected],
  )
  useEffect(() => {
    // panel 模式没传回调，noop
    onSelectionChange?.(selectedRepos)
  }, [selectedRepos])  // eslint-disable-line react-hooks/exhaustive-deps

  const refreshStatus = useCallback(async () => {
    const s = unwrap(await api.github.status())
    setStatus(s)
  }, [])

  useEffect(() => { void refreshStatus() }, [refreshStatus]) // eslint-disable-line react-hooks/exhaustive-deps

  // 登录态变为已登录时自动拉取仓库，向导内嵌的 picker 模式无需手动点「刷新」
  useEffect(() => { if (status.loggedIn) void loadRepos() }, [status.loggedIn]) // eslint-disable-line react-hooks/exhaustive-deps

  // 卸载时清理轮询定时器
  useEffect(() => () => { if (pollTimer.current) window.clearInterval(pollTimer.current) }, [])

  async function saveClientId() {
    try {
      unwrap(await api.github.setClientId(clientId))
      await refreshStatus()
      notify('Client ID 已保存', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function saveToken() {
    if (ime.isComposingNow()) return
    if (!tokenInput.trim()) { notify('请输入个人访问令牌', 'err'); return }
    try {
      unwrap(await api.github.setToken(tokenInput))
      setTokenInput('')
      await refreshStatus()
      notify('GitHub 已登录', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function logout() {
    try {
      unwrap(await api.github.logout())
      setRepos([])
      await refreshStatus()
      notify('已退出 GitHub', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function startDevice() {
    setLoading(true)
    setDeviceMsg('')
    try {
      const info = unwrap(await api.github.deviceStart())
      setDevice(info)
      // 按服务端 interval 轮询授权结果
      if (pollTimer.current) window.clearInterval(pollTimer.current)
      let elapsed = 0
      pollTimer.current = window.setInterval(async () => {
        elapsed += info.interval
        if (elapsed > info.expiresIn) {
          if (pollTimer.current) window.clearInterval(pollTimer.current)
          setDeviceMsg('授权已超时，请重新开始')
          return
        }
        try {
          const r = unwrap(await api.github.devicePoll(info.deviceCode))
          if (r.status === 'success') {
            if (pollTimer.current) window.clearInterval(pollTimer.current)
            setDevice(null)
            await refreshStatus()
            notify('GitHub 登录成功', 'ok')
          } else if (r.status === 'expired') {
            if (pollTimer.current) window.clearInterval(pollTimer.current)
            setDeviceMsg('授权码已过期，请重新开始')
          } else if (r.status === 'denied') {
            if (pollTimer.current) window.clearInterval(pollTimer.current)
            setDeviceMsg('已拒绝授权')
          } else if (r.status === 'error') {
            setDeviceMsg(r.message)
          }
          // pending / slow_down 继续轮询
        } catch { /* 网络抖动忽略，继续轮询 */ }
      }, info.interval * 1000)
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setLoading(false) }
  }

  async function loadRepos() {
    setLoading(true)
    try {
      setRepos(unwrap(await api.github.repos()))
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setLoading(false) }
  }

  /** silent = 批量导入时用：不在每个仓库后都刷一遍列表与提示，结束时统一刷新 */
  async function importRepo(repo: GithubRepo, silent = false, namePrefix?: string) {
    if (!kbId) { notify('请先选择知识库', 'err'); return }
    setImporting(repo.fullName)
    try {
      const r = unwrap(await api.github.importRepo({
        kbId, owner: repo.owner, repo: repo.name, branch: repo.defaultBranch,
        // 同一个知识库导入多个仓库时给文档名加「仓库名/」前缀，避免同名文件互相去重
        namePrefix,
      }))
      if (!silent) {
        // 空仓库：明确提示，不给「已导入 0 / 0」的迷惑统计
        if (r.mode === 'empty') notify('该仓库为空，没有可导入的文件', 'err')
        else onImported?.(r)
      }
      return r
    } catch (error) {
      notify(errorMessage(error), 'err')
      return null
    } finally { setImporting(null) }
  }

  function toggleSelect(fullName: string) {
    setSelected((prev) => prev.includes(fullName) ? prev.filter((x) => x !== fullName) : [...prev, fullName])
  }

  // 全选只作用于当前筛选出的仓库，避免搜索后一点全选把几百个仓库都勾上
  /** 按仓库名 / owner / 描述 / 分支模糊匹配（大小写不敏感） */
  const filteredRepos = useMemo(() => {
    const q = repoQuery.trim().toLowerCase()
    if (!q) return repos
    return repos.filter((r) =>
      r.fullName.toLowerCase().includes(q) ||
      r.name.toLowerCase().includes(q) ||
      r.owner.toLowerCase().includes(q) ||
      r.description.toLowerCase().includes(q) ||
      r.defaultBranch.toLowerCase().includes(q),
    )
  }, [repos, repoQuery])

  const allFilteredSelected = filteredRepos.length > 0 && filteredRepos.every((r) => selected.includes(r.fullName))
  function toggleSelectAll() {
    const filteredNames = filteredRepos.map((r) => r.fullName)
    setSelected((prev) => allFilteredSelected
      ? prev.filter((name) => !filteredNames.includes(name))
      : [...new Set([...prev, ...filteredNames])])
  }

  /** 批量导入：逐个仓库串行导入（整包归档 + 批量入库已经很快，串行更稳），实时显示进度 */
  async function importSelected() {
    if (!kbId) { notify('请先选择知识库', 'err'); return }
    const queue = repos.filter((r) => selected.includes(r.fullName))
    if (queue.length === 0) { notify('请先勾选要导入的仓库', 'err'); return }
    let ok = 0
    let failed = 0
    let empty = 0
    let files = 0
    for (let i = 0; i < queue.length; i += 1) {
      const repo = queue[i]
      setBatch({ done: i, total: queue.length, current: repo.fullName })
      const r = await importRepo(repo, true, queue.length > 1 ? repo.name : undefined)
      if (r) { ok += 1; if (r.mode === 'empty') empty += 1; files += r.imported } else { failed += 1 }
    }
    setBatch(null)
    setSelected([])
    setProgress(null)
    onImported?.() // 统一刷新一次文档列表（不带统计，避免逐条提示）
    notify(
      `批量导入完成：成功 ${ok} 个仓库${empty > 0 ? `（其中空仓库 ${empty} 个）` : ''}${failed > 0 ? `，失败 ${failed} 个` : ''}，共入库 ${files} 个文件`,
      failed > 0 ? 'err' : 'ok',
    )
  }

  return (
    <div className="space-y-4">
      {/* 登录状态 */}
      <div className="flex items-center justify-between rounded-lg border border-border/60 bg-background/40 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <GitBranch className="size-4 text-primary" />
          <span className="text-xs font-medium">GitHub 账号</span>
          {status.loggedIn
            ? <Badge variant="success" className="gap-1"><span className="size-1.5 rounded-full bg-emerald-400" />已登录</Badge>
            : <Badge variant="secondary">未登录</Badge>}
        </div>
        {status.loggedIn && (
          <Button size="sm" variant="ghost" className="h-7 text-[11px]" onClick={() => void logout()}>
            <LogOut className="size-3" />退出
          </Button>
        )}
      </div>

      {status.loggedIn ? (
        /* 已登录：仓库列表（panel 直接导入；picker 单选后回传给向导） */
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <FolderGit2 className="size-3.5 text-primary" />
              {isPicker ? '选择要导入的仓库' : '选择仓库导入'}
              {repos.length > 0 && (
                <span className="text-[10px] font-normal text-muted-foreground">
                  · {repoQuery.trim() ? `筛出 ${filteredRepos.length} / ${repos.length}` : `共 ${repos.length}`} 个
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {repos.length > 0 && (
                <>
                  <Button
                    size="sm" variant="ghost" className="h-7 text-[11px]"
                    onClick={toggleSelectAll} disabled={!!batch}
                  >
                    {allFilteredSelected ? <CheckSquare className="size-3" /> : <Square className="size-3" />}
                    {allFilteredSelected ? '取消全选' : '全选'}
                  </Button>
                  {!isPicker && (
                    <Button
                      size="sm" className="h-7 text-[11px]"
                      onClick={() => void importSelected()}
                      disabled={!!batch || selected.length === 0 || !kbId}
                    >
                      {batch ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
                      {batch ? `${batch.done + 1}/${batch.total}` : `批量导入${selected.length ? `（${selected.length}）` : ''}`}
                    </Button>
                  )}
                </>
              )}
              <Button size="sm" variant="ghost" className="h-7 text-[11px]" onClick={() => void loadRepos()} disabled={loading || !!batch}>
                {loading ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}刷新
              </Button>
            </div>
          </div>
          {repos.length > 0 && (
            <div className="relative mb-2">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={repoQuery}
                onChange={(e) => setRepoQuery(e.target.value)}
                placeholder="搜索仓库名 / 描述 / 分支…"
                className="h-8 pl-8 pr-8 text-xs"
                aria-label="搜索仓库"
              />
              {repoQuery && (
                <button
                  onClick={() => setRepoQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                  title="清除搜索"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          )}
          {!isPicker && (batch || importing) && (() => {
            const title = batch
              ? <>正在导入 <span className="font-medium text-foreground">{batch.current}</span>（{batch.done + 1} / {batch.total}）</>
              : <>正在导入 <span className="font-medium text-foreground">{progress?.repo ?? importing}</span></>
            // 各阶段文案与百分比；下载归档可能没有 content-length，走不定态
            const p = progress
            const fmtMB = (n: number) => (n / 1024 / 1024).toFixed(1) + 'MB'
            const stageText = !p ? '准备中…'
              : p.stage === 'download' ? `下载归档 ${fmtMB(p.done)}${p.total ? ` / ${fmtMB(p.total)}` : ''}`
              : p.stage === 'extract' ? `解压文件 ${p.done} / ${p.total}`
              : p.stage === 'files' ? `逐文件获取 ${p.done} / ${p.total}`
              : p.stage === 'parse' ? `解析分块 ${p.done} / ${p.total}`
              : `写入索引 ${p.done} / ${p.total}`
            const percent = p && p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null
            return (
              <div className="mb-2 rounded-md border border-primary/30 bg-primary/8 px-2.5 py-2 text-[11px] text-muted-foreground">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 truncate">{title}</div>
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
          <div className="max-h-[280px] space-y-1.5 overflow-y-auto pr-1">
            {repos.length === 0 && !loading && (
              <div className="rounded-lg border border-dashed border-border/70 p-5 text-center text-[11px] text-muted-foreground">
                未找到仓库。确认令牌具备 repo 权限后点「刷新」。
              </div>
            )}
            {repos.length > 0 && filteredRepos.length === 0 && (
              <div className="rounded-lg border border-dashed border-border/70 p-5 text-center text-[11px] text-muted-foreground">
                没有匹配「{repoQuery.trim()}」的仓库。
              </div>
            )}
            {filteredRepos.map((repo) => {
              const checked = selected.includes(repo.fullName)
              return (
                <div
                  key={repo.fullName}
                  onClick={() => { if (!batch) toggleSelect(repo.fullName) }}
                  className={cn(
                    'flex items-center gap-2.5 rounded-lg border px-3 py-2 transition-colors',
                    checked ? 'border-primary/50 bg-primary/10' : 'border-border/50 bg-background/40',
                    !batch && 'cursor-pointer hover:border-primary/30 hover:bg-primary/5',
                  )}
                >
                  <div className={cn(
                    'flex size-4 shrink-0 items-center justify-center rounded border',
                    checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border',
                  )}>
                    {checked && <Check className="size-3" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 truncate text-xs font-medium">
                      {repo.private && <LockKeyhole className="size-3 shrink-0 text-amber-500" />}
                      <span className="truncate">{repo.fullName}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-muted-foreground">
                      {repo.description || `分支：${repo.defaultBranch}`}
                    </div>
                  </div>
                  {!isPicker && (
                    <Button
                      size="sm" className="h-7 shrink-0 text-[11px]"
                      disabled={!!importing || !!batch || !kbId}
                      onClick={(e) => { e.stopPropagation(); void importRepo(repo) }}
                    >
                      {importing === repo.fullName
                        ? <><Loader2 className="size-3 animate-spin" />导入中</>
                        : '导入'}
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        /* 未登录：两种登录方式 */
        <div className="space-y-4">
          {/* 方式一：Device Flow */}
          <div className="rounded-lg border border-border/60 bg-background/40 p-3.5">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-medium">
              <LogIn className="size-3.5 text-primary" />方式一：设备码登录
            </div>
            {!status.hasClientId && (
              <div className="mb-2.5 space-y-1.5">
                <Label className="text-[11px] text-muted-foreground">OAuth App Client ID（在 GitHub 开发者设置中创建）</Label>
                <div className="flex gap-1.5">
                  <Input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Iv1.xxxxxxxx" className="h-8 flex-1 text-xs" />
                  <Button size="sm" className="h-8" onClick={() => void saveClientId()}>保存</Button>
                </div>
              </div>
            )}
            {device ? (
              <div className="space-y-2 rounded-md border border-primary/30 bg-primary/8 p-3">
                <div className="text-[11px] text-muted-foreground">在浏览器打开下方地址，输入设备码完成授权：</div>
                <a
                  href={device.verificationUri} target="_blank" rel="noreferrer"
                  className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  {device.verificationUri} <ExternalLink className="size-3" />
                </a>
                <div className="flex items-center gap-2">
                  <code className="rounded bg-background px-3 py-1.5 text-lg font-bold tracking-widest text-foreground">{device.userCode}</code>
                  <span className="flex items-center gap-1 text-[10px] text-muted-foreground"><Loader2 className="size-3 animate-spin" />等待授权…</span>
                </div>
                {deviceMsg && <div className="text-[11px] text-destructive">{deviceMsg}</div>}
              </div>
            ) : (
              <Button size="sm" className="w-full" onClick={() => void startDevice()} disabled={loading || !status.hasClientId}>
                {loading ? <Loader2 className="size-3 animate-spin" /> : <LogIn className="size-3" />}
                {status.hasClientId ? '使用设备码登录' : '请先填写 Client ID'}
              </Button>
            )}
          </div>

          {/* 方式二：PAT */}
          <div className="rounded-lg border border-border/60 bg-background/40 p-3.5">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-medium">
              <KeyRound className="size-3.5 text-primary" />方式二：个人访问令牌（推荐，支持私人仓库）
            </div>
            <div className="flex gap-1.5">
              <Input
                type="password" value={tokenInput}
                {...ime.imeProps}
                onChange={(e) => setTokenInput(e.target.value)}
                onKeyDown={(e) => { if (ime.shouldSubmitOnEnter(e)) void saveToken() }}
                placeholder="ghp_... 或 github_pat_..."
                className="h-8 flex-1 text-xs"
              />
              <Button size="sm" className="h-8" onClick={() => void saveToken()} disabled={loading}>登录</Button>
            </div>
            <div className="mt-1.5 text-[10px] leading-relaxed text-muted-foreground">
              在 GitHub → Settings → Developer settings → Personal access tokens 创建，勾选 <code className="text-primary">repo</code> 权限即可读取私人仓库。令牌仅保存在本机数据库。
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
