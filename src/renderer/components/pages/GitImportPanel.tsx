import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  GitBranch, Loader2, LockKeyhole, Save, Trash2, CheckCircle2, Search, X, Check, RefreshCw, Link2,
} from 'lucide-react'
import { Button } from '@/renderer/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Input } from '@/renderer/components/ui/input'
import { Label } from '@/renderer/components/ui/label'
import { cn } from '@/lib/utils'
import { api, errorMessage, unwrap, type GitPlatformRepo, type GitRepoSelection } from '../../api'

interface Props {
  /** panel = 知识库详情内嵌，直接导入到 kbId；picker = 新建向导里配置，回传给外层 */
  mode?: 'panel' | 'picker'
  kbId?: string
  onImported?: (stat?: { total: number; imported: number }) => void
  /** picker 模式：配置变化时回传 */
  onSelectionChange?: (sel: GitRepoSelection | null) => void
  notify: (msg: string, kind?: 'ok' | 'err') => void
}

const PLATFORMS = [
  { value: 'auto', label: '自动检测', hint: '按地址识别平台类型' },
  { value: 'github', label: 'GitHub', hint: '密码位填个人访问令牌（PAT）' },
  { value: 'gitlab', label: 'GitLab', hint: '密码位填访问令牌（PAT）' },
  { value: 'gitee', label: 'Gitee（码云）', hint: '密码位填私人令牌' },
  { value: 'gitea', label: 'Gitea / 自建', hint: '账号密码或令牌均可' },
  { value: 'bitbucket', label: 'Bitbucket', hint: '密码位填 App Password' },
]

export default function GitImportPanel({
  mode = 'panel', kbId, onImported, onSelectionChange, notify,
}: Props) {
  const isPicker = mode === 'picker'
  const [platform, setPlatform] = useState('auto')
  const [baseUrl, setBaseUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [saveCred, setSaveCred] = useState(true)
  const [saved, setSaved] = useState<{ username: string; saved: boolean; platform: string; baseUrl: string }>({ username: '', saved: false, platform: 'auto', baseUrl: '' })

  const [loadingRepos, setLoadingRepos] = useState(false)
  const [repos, setRepos] = useState<GitPlatformRepo[]>([])
  const [detected, setDetected] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [repoQuery, setRepoQuery] = useState('')

  const [importing, setImporting] = useState(false)
  const [batch, setBatch] = useState<{ done: number; total: number; current: string } | null>(null)
  const [progress, setProgress] = useState<{ stage: string; detail: string } | null>(null)

  const needsBase = platform === 'gitea' || platform === 'auto' || platform === 'gitlab'

  useEffect(() => api.git.onImportProgress(setProgress), [])

  const loadSaved = useCallback(async () => {
    try {
      const c = unwrap(await api.git.platformCredentialsGet())
      setSaved(c)
      if (c.username) setUsername(c.username)
      if (c.platform && c.platform !== 'auto') setPlatform(c.platform)
      if (c.baseUrl) setBaseUrl(c.baseUrl)
    } catch { /* 忽略 */ }
  }, [])
  useEffect(() => { void loadSaved() }, [loadSaved])

  // picker 模式：把「账号 + 勾选的仓库」回传给向导
  useEffect(() => {
    if (!isPicker) return
    const picked = repos.filter((r) => selected.includes(r.fullName))
    const credReady = !!username.trim() && (!!password || (saveCred && saved.saved))
    onSelectionChange?.(
      picked.length > 0 && credReady
        ? { platform, baseUrl, username: username.trim(), password, useSaved: saveCred && !password, repos: picked }
        : null,
    )
  }, [isPicker, repos, selected, platform, baseUrl, username, password, saveCred, saved.saved]) // eslint-disable-line react-hooks/exhaustive-deps

  async function saveCredentials() {
    if (!username.trim() || !password) { notify('请输入用户名和密码/令牌', 'err'); return }
    try {
      const r = unwrap(await api.git.platformCredentialsSet({ username: username.trim(), password, platform, baseUrl }))
      await loadSaved()
      notify(r.encrypted ? '凭据已加密保存到本机' : '凭据已保存（系统不支持加密，仅做混淆）', 'ok')
    } catch (e) { notify(errorMessage(e), 'err') }
  }

  async function clearCredentials() {
    try {
      unwrap(await api.git.credentialsClear())
      await loadSaved()
      notify('已清除保存的凭据', 'ok')
    } catch (e) { notify(errorMessage(e), 'err') }
  }

  async function loadRepos() {
    if (!username.trim() && !saved.saved) { notify('请输入用户名', 'err'); return }
    setLoadingRepos(true); setRepos([]); setSelected([])
    try {
      const r = unwrap(await api.git.listRepos({
        platform,
        baseUrl: baseUrl.trim(),
        username: username.trim(),
        password,
        useSaved: saveCred && !password,
      }))
      setRepos(r.repos)
      setDetected(r.platform)
      if (r.repos.length === 0) notify('账号下没有可见仓库', 'err')
      else notify(`已获取 ${r.repos.length} 个仓库（${r.platform}）`, 'ok')
    } catch (e) { notify(errorMessage(e), 'err') }
    finally { setLoadingRepos(false) }
  }

  function toggleSelect(fullName: string) {
    setSelected((prev) => (prev.includes(fullName) ? prev.filter((f) => f !== fullName) : [...prev, fullName]))
  }

  const filteredRepos = useMemo(() => {
    const q = repoQuery.trim().toLowerCase()
    if (!q) return repos
    return repos.filter((r) =>
      r.fullName.toLowerCase().includes(q) || r.description.toLowerCase().includes(q) || r.defaultBranch.toLowerCase().includes(q))
  }, [repos, repoQuery])

  const allFilteredSelected = filteredRepos.length > 0 && filteredRepos.every((r) => selected.includes(r.fullName))
  function toggleAllFiltered() {
    setSelected((prev) => (allFilteredSelected
      ? prev.filter((f) => !filteredRepos.some((r) => r.fullName === f))
      : [...new Set([...prev, ...filteredRepos.map((r) => r.fullName)])]))
  }

  /** panel 模式：把勾选的仓库逐个克隆导入 */
  async function importSelected() {
    if (!kbId) { notify('请先选择知识库', 'err'); return }
    const picked = repos.filter((r) => selected.includes(r.fullName))
    if (picked.length === 0) { notify('请先勾选要导入的仓库', 'err'); return }
    setImporting(true)
    let total = 0
    try {
      for (let i = 0; i < picked.length; i++) {
        const repo = picked[i]
        setBatch({ done: i, total: picked.length, current: repo.fullName })
        const r = unwrap(await api.git.importRepo({
          kbId,
          url: repo.cloneUrl,
          username: username.trim(),
          password,
          useSaved: saveCred && !password,
          namePrefix: repo.fullName,
        }))
        total += r.imported
      }
      notify(`已导入 ${picked.length} 个仓库，共 ${total} 个文件`, 'ok')
      onImported?.({ total, imported: total })
    } catch (e) { notify(errorMessage(e), 'err') }
    finally { setImporting(false); setBatch(null); setProgress(null) }
  }

  return (
    <div className="space-y-3.5">
      {/* 平台与服务器地址 */}
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1.5">
          <Label className="text-[11px]">Git 平台</Label>
          <Select value={platform} onValueChange={(v) => setPlatform(v)}>
            <SelectTrigger className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs" title="Git 平台"><SelectValue /></SelectTrigger>
            <SelectContent>{PLATFORMS.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label className="text-[11px]">服务器地址（自建必填）</Label>
          <Input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={platform === 'gitea' ? 'https://git.example.com' : '知名平台可留空'}
            disabled={!needsBase || ['github', 'gitee', 'bitbucket'].includes(platform)}
            className="h-8 text-xs"
          />
        </div>
      </div>
      <div className="text-[10px] text-muted-foreground">
        {PLATFORMS.find((p) => p.value === platform)?.hint}
        {' · '}自动检测：填自建地址后按 Gitea / GitLab API 探测
      </div>

      {/* 账号凭据 */}
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1.5">
          <Label className="text-[11px]">用户名</Label>
          <Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="username" className="h-8 text-xs" autoComplete="off" />
        </div>
        <div className="space-y-1.5">
          <Label className="text-[11px]">密码 / 访问令牌</Label>
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={saved.saved ? '已保存，留空即用' : 'password / token'} className="h-8 text-xs" autoComplete="off" />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-muted-foreground">
          <input type="checkbox" checked={saveCred} onChange={(e) => setSaveCred(e.target.checked)} className="size-3 accent-primary" />
          加密保存凭据到本机
        </label>
        {saved.saved && (
          <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="size-3" />已存：{saved.username}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          {saved.saved && (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-[10px]" onClick={() => void clearCredentials()}>
              <Trash2 className="mr-1 size-3" />清除
            </Button>
          )}
          <Button variant="outline" size="sm" className="h-7 px-2 text-[10px]" onClick={() => void saveCredentials()} disabled={!username.trim() || !password}>
            <Save className="mr-1 size-3" />保存凭据
          </Button>
        </div>
      </div>

      {/* 获取仓库列表 */}
      <div className="flex items-center gap-2">
        <Button size="sm" className="h-8 text-xs" onClick={() => void loadRepos()} disabled={loadingRepos || (!username.trim() && !saved.saved) || importing}>
          {loadingRepos ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 size-3.5" />}
          {repos.length > 0 ? '刷新仓库列表' : '获取仓库列表'}
        </Button>
        {detected && (
          <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="size-3" />平台：{detected}
          </span>
        )}
      </div>

      {/* 仓库列表 */}
      {repos.length > 0 && (
        <div className="space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={repoQuery}
              onChange={(e) => setRepoQuery(e.target.value)}
              placeholder="搜索仓库名 / 描述…"
              className="h-8 pl-8 pr-8 text-xs"
            />
            {repoQuery && (
              <button onClick={() => setRepoQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground">
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>已选 <span className="font-medium text-foreground">{selected.length}</span> · {repoQuery.trim() ? `筛出 ${filteredRepos.length} / ${repos.length}` : `共 ${repos.length}`} 个</span>
            <button onClick={toggleAllFiltered} className="text-[11px] text-primary hover:underline">
              {allFilteredSelected ? '取消全选' : '全选'}
            </button>
          </div>
          <div className="max-h-[240px] space-y-1.5 overflow-y-auto pr-1">
            {filteredRepos.length === 0 && (
              <div className="rounded-lg border border-dashed border-border/70 p-4 text-center text-[11px] text-muted-foreground">
                没有匹配「{repoQuery.trim()}」的仓库。
              </div>
            )}
            {filteredRepos.map((repo) => {
              const checked = selected.includes(repo.fullName)
              return (
                <div
                  key={repo.fullName}
                  onClick={() => { if (!importing) toggleSelect(repo.fullName) }}
                  className={cn(
                    'flex items-center gap-2.5 rounded-lg border px-3 py-2 transition-colors',
                    checked ? 'border-primary/50 bg-primary/10' : 'border-border/50 bg-background/40',
                    !importing && 'cursor-pointer hover:border-primary/30 hover:bg-primary/5',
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
                </div>
              )
            })}
          </div>
          {!isPicker && (
            <Button size="sm" className="h-8 w-full text-xs" onClick={() => void importSelected()} disabled={importing || selected.length === 0}>
              {importing
                ? <><Loader2 className="mr-1.5 size-3.5 animate-spin" />导入中{batch ? `（${batch.done + 1} / ${batch.total}）` : ''}</>
                : <><GitBranch className="mr-1.5 size-3.5" />导入所选 {selected.length} 个仓库</>}
            </Button>
          )}
        </div>
      )}

      {repos.length === 0 && !loadingRepos && (
        <div className="flex items-start gap-1.5 rounded-md border border-dashed border-border/60 px-2.5 py-2 text-[10px] leading-relaxed text-muted-foreground">
          <Link2 className="mt-0.5 size-3 shrink-0" />
          <span>填好平台与账号后点「获取仓库列表」，即可像 GitHub 导入一样勾选仓库批量导入；私有仓库需要对应令牌权限。</span>
        </div>
      )}

      {progress && (
        <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />{progress.detail || progress.stage}
        </div>
      )}

      <div className="flex items-start gap-1.5 text-[10px] leading-relaxed text-muted-foreground">
        <LockKeyhole className="mt-0.5 size-3 shrink-0" />
        <span>凭据经系统钥匙串加密后存本机，克隆时以 Basic Auth 注入，不写入命令行或日志。GitHub / GitLab / Gitee / Bitbucket 的 API 不接受账号密码，请在密码位填对应的访问令牌。</span>
      </div>
    </div>
  )
}
