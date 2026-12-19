/**
 * 通用 Git 平台仓库列表：用账号密码 / 访问令牌调各平台 REST API，列出账号可见的仓库，
 * 供「像 GitHub 面板那样勾选仓库导入」的交互使用。clone 仍走 git-import.ts 的 git CLI。
 *
 * 各平台鉴权方式差异（都是业界现实，不是我们能统一的）：
 * - GitHub：Basic Auth（密码位填 PAT）
 * - GitLab：API 不收 Basic Auth，用 `PRIVATE-TOKEN` 头（密码位填 PAT / 访问令牌）
 * - Gitee：API 用 `access_token` 参数（密码位填私人令牌）
 * - Gitea：原生支持 Basic Auth（密码或令牌均可）
 * - Bitbucket：Basic Auth（密码位填 App Password）
 */
import { safeStorage } from 'electron'
import { getSetting, setSetting } from './db'

export type GitPlatform = 'auto' | 'github' | 'gitlab' | 'gitee' | 'gitea' | 'bitbucket'

export interface PlatformRepo {
  /** 仓库名，如 indekkusu */
  name: string
  /** 全名，如 owner/indekkusu */
  fullName: string
  /** HTTPS clone 地址（git clone 用） */
  cloneUrl: string
  /** 是否私有 */
  private: boolean
  description: string
  defaultBranch: string
  /** 最后更新时间（ISO，可能为空） */
  updatedAt: string
}

export interface ListReposResult {
  /** 实际探测/命中的平台 */
  platform: Exclude<GitPlatform, 'auto'>
  repos: PlatformRepo[]
}

/** 凭据附带平台与服务器地址，保存后下次免填 */
export interface PlatformCredentials {
  username: string
  password: string
  platform?: GitPlatform
  baseUrl?: string
}

/* ------------------------- 平台凭据存储（复用 settings，与 git-import 同 key 不同后缀） ------------------------- */
const PLAT_CRED_KEY = 'gitPlatformCredentials'

export function savePlatformCredentials(cred: PlatformCredentials): { encrypted: boolean } {
  const payload = JSON.stringify(cred)
  if (safeStorage.isEncryptionAvailable()) {
    setSetting(PLAT_CRED_KEY, `enc:${safeStorage.encryptString(payload).toString('base64')}`)
    return { encrypted: true }
  }
  setSetting(PLAT_CRED_KEY, `b64:${Buffer.from(payload, 'utf8').toString('base64')}`)
  return { encrypted: false }
}

export function loadPlatformCredentials(): PlatformCredentials | null {
  const raw = getSetting(PLAT_CRED_KEY) ?? ''
  try {
    const json = raw.startsWith('enc:')
      ? safeStorage.decryptString(Buffer.from(raw.slice(4), 'base64'))
      : raw.startsWith('b64:') ? Buffer.from(raw.slice(4), 'base64').toString('utf8') : null
    if (!json) return null
    const obj = JSON.parse(json)
    if (!obj?.username || !obj?.password) return null
    return { username: obj.username, password: obj.password, platform: obj.platform ?? 'auto', baseUrl: obj.baseUrl ?? '' }
  } catch {
    return null
  }
}

export function clearPlatformCredentials(): void {
  setSetting(PLAT_CRED_KEY, '')
}

/* ------------------------- 内部工具 ------------------------- */

const UA = 'Indekkusu'
const TIMEOUT = 15_000

/** 归一化服务器地址：补协议、去尾部斜杠 */
function normalizeBase(baseUrl: string): string {
  let b = (baseUrl || '').trim()
  if (!b) return ''
  if (!/^https?:\/\//i.test(b)) b = `https://${b}`
  return b.replace(/\/+$/, '')
}

function authHeader(cred: PlatformCredentials): string {
  return `Basic ${Buffer.from(`${cred.username}:${cred.password}`).toString('base64')}`
}

/** 脱敏错误信息里的令牌，避免泄漏到渲染层 */
function sanitize(msg: string, cred: PlatformCredentials): string {
  let out = msg
  if (cred.password) out = out.split(cred.password).join('***')
  return out.replace(/(token|access_token|PRIVATE-TOKEN)[=:\s]+\S+/gi, '$1***')
}

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(TIMEOUT),
    redirect: 'follow',
  })
  if (res.status === 401 || res.status === 403) {
    throw new Error('鉴权失败：用户名或令牌不正确 / 权限不足（401/403）')
  }
  if (!res.ok) throw new Error(`请求失败 HTTP ${res.status}: ${url.replace(/access_token=[^&]+/g, 'access_token=***')}`)
  return res.json()
}

/* ------------------------- 各平台实现 ------------------------- */

async function listGithub(cred: PlatformCredentials): Promise<PlatformRepo[]> {
  const headers = { Authorization: authHeader(cred), Accept: 'application/vnd.github+json' }
  const out: PlatformRepo[] = []
  for (let page = 1; page <= 50; page++) {
    const data = await getJson(`https://api.github.com/user/repos?per_page=100&page=${page}&sort=updated`, headers) as Array<Record<string, unknown>>
    for (const r of data) {
      out.push({
        name: String(r.name ?? ''),
        fullName: String(r.full_name ?? ''),
        cloneUrl: String(r.clone_url ?? ''),
        private: !!r.private,
        description: String(r.description ?? ''),
        defaultBranch: String(r.default_branch ?? 'main'),
        updatedAt: String(r.updated_at ?? ''),
      })
    }
    if (data.length < 100) break
  }
  return out
}

async function listGitlab(cred: PlatformCredentials, baseUrl: string): Promise<PlatformRepo[]> {
  const base = baseUrl || 'https://gitlab.com'
  const headers = { 'PRIVATE-TOKEN': cred.password }
  const out: PlatformRepo[] = []
  for (let page = 1; page <= 50; page++) {
    const data = await getJson(`${base}/api/v4/projects?membership=true&per_page=100&page=${page}&order_by=updated_at`, headers) as Array<Record<string, unknown>>
    for (const r of data) {
      const httpUrl = String(r.http_url_to_repo ?? '')
      out.push({
        name: String(r.name ?? ''),
        fullName: String(r.path_with_namespace ?? ''),
        cloneUrl: httpUrl,
        private: r.visibility !== 'public',
        description: String(r.description ?? ''),
        defaultBranch: String(r.default_branch ?? 'main'),
        updatedAt: String(r.last_activity_at ?? ''),
      })
    }
    if (data.length < 100) break
  }
  return out
}

async function listGitee(cred: PlatformCredentials): Promise<PlatformRepo[]> {
  const out: PlatformRepo[] = []
  for (let page = 1; page <= 50; page++) {
    const data = await getJson(
      `https://gitee.com/api/v5/user/repos?access_token=${encodeURIComponent(cred.password)}&per_page=100&page=${page}&sort=updated`,
    ) as Array<Record<string, unknown>>
    for (const r of data) {
      out.push({
        name: String(r.name ?? ''),
        fullName: String(r.full_name ?? ''),
        cloneUrl: String(r.html_url ?? '').replace(/\/$/, '') + '.git',
        private: r.private === true || r.visibility === 'private',
        description: String(r.description ?? ''),
        defaultBranch: String(r.default_branch ?? 'master'),
        updatedAt: String(r.updated_at ?? ''),
      })
    }
    if (data.length < 100) break
  }
  return out
}

async function listGitea(cred: PlatformCredentials, baseUrl: string): Promise<PlatformRepo[]> {
  const base = normalizeBase(baseUrl)
  if (!base) throw new Error('Gitea 需要填写服务器地址（如 https://git.example.com）')
  const headers = { Authorization: authHeader(cred) }
  const out: PlatformRepo[] = []
  for (let page = 1; page <= 50; page++) {
    // Gitea 分页用 limit/page；uid 参数可省（Basic auth 自动限定当前用户可见仓库）
    const data = await getJson(`${base}/api/v1/repos/search?limit=50&page=${page}`, headers) as { ok?: boolean; data?: Array<Record<string, unknown>> }
    const list = data.data ?? []
    for (const r of list) {
      out.push({
        name: String(r.name ?? ''),
        fullName: String(r.full_name ?? ''),
        cloneUrl: String(r.clone_url ?? ''),
        private: !!r.private,
        description: String(r.description ?? ''),
        defaultBranch: String(r.default_branch ?? 'main'),
        updatedAt: String(r.updated_at ?? ''),
      })
    }
    if (list.length < 50) break
  }
  return out
}

async function listBitbucket(cred: PlatformCredentials): Promise<PlatformRepo[]> {
  const headers = { Authorization: authHeader(cred) }
  const out: PlatformRepo[] = []
  let next: string | null = `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(cred.username)}?role=contributor&pagelen=100&sort=-updated_on`
  for (let i = 0; i < 20 && next; i++) {
    const data = await getJson(next, headers) as { values?: Array<Record<string, unknown>>; next?: string }
    for (const r of data.values ?? []) {
      const links = r.links as Record<string, Array<{ href?: string }>> | undefined
      out.push({
        name: String(r.name ?? ''),
        fullName: String(r.full_name ?? ''),
        cloneUrl: links?.clone?.find((c) => c.href?.includes('https'))?.href ?? '',
        private: !!r.is_private,
        description: String(r.description ?? ''),
        defaultBranch: String((r.mainbranch as Record<string, unknown> | undefined)?.name ?? 'master'),
        updatedAt: String(r.updated_on ?? ''),
      })
    }
    next = data.next ?? null
  }
  return out
}

/* ------------------------- 自动探测与统一入口 ------------------------- */

const HOST_PLATFORM: Record<string, Exclude<GitPlatform, 'auto'>> = {
  'github.com': 'github',
  'gitlab.com': 'gitlab',
  'gitee.com': 'gitee',
  'bitbucket.org': 'bitbucket',
}

/** 自建服务器按 API 形态探测：先试 Gitea（/api/v1），再试 GitLab（/api/v4） */
async function detectPlatform(cred: PlatformCredentials, baseUrl: string): Promise<Exclude<GitPlatform, 'auto'>> {
  const base = normalizeBase(baseUrl)
  if (!base) throw new Error('自建 Git 服务需要填写服务器地址（如 https://git.example.com）')
  const probes: Array<Exclude<GitPlatform, 'auto'>> = ['gitea', 'gitlab']
  let lastErr: Error | null = null
  for (const p of probes) {
    try {
      if (p === 'gitea') await getJson(`${base}/api/v1/repos/search?limit=1`, { Authorization: authHeader(cred) })
      else await getJson(`${base}/api/v4/projects?membership=true&per_page=1`, { 'PRIVATE-TOKEN': cred.password })
      return p
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
    }
  }
  throw new Error(`无法识别服务器类型（已尝试 Gitea / GitLab API）：${lastErr ? sanitize(lastErr.message, cred) : '未知错误'}`)
}

/** 列出账号可见的仓库。platform=auto 时按域名映射，未知域名走自建探测。 */
export async function listRepos(cred: PlatformCredentials): Promise<ListReposResult> {
  if (!cred.username?.trim()) throw new Error('请输入用户名')
  if (!cred.password) throw new Error('请输入密码或访问令牌')

  let platform: Exclude<GitPlatform, 'auto'>
  const baseUrl = normalizeBase(cred.baseUrl || '')

  if (cred.platform === 'auto' || !cred.platform) {
    // 按域名映射已知平台；未知域名（自建）走 API 形态探测
    const host = baseUrl ? (() => { try { return new URL(baseUrl).hostname } catch { return '' } })() : ''
    const mapped = host ? HOST_PLATFORM[host] : undefined
    platform = mapped ?? await detectPlatform(cred, baseUrl)
  } else {
    platform = cred.platform
  }

  try {
    let repos: PlatformRepo[]
    switch (platform) {
      case 'github': repos = await listGithub(cred); break
      case 'gitlab': repos = await listGitlab(cred, baseUrl || ''); break
      case 'gitee': repos = await listGitee(cred); break
      case 'gitea': repos = await listGitea(cred, baseUrl); break
      case 'bitbucket': repos = await listBitbucket(cred); break
    }
    // 过滤无效项并按更新时间倒序（API 已排序的保持原序）
    repos = repos.filter((r) => r.fullName && r.cloneUrl)
    return { platform, repos }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    throw new Error(sanitize(msg, cred))
  }
}

/** 平台的展示名 */
export function platformLabel(platform: string): string {
  switch (platform) {
    case 'github': return 'GitHub'
    case 'gitlab': return 'GitLab'
    case 'gitee': return 'Gitee（码云）'
    case 'gitea': return 'Gitea'
    case 'bitbucket': return 'Bitbucket'
    case 'auto': return '自动检测'
    default: return platform
  }
}
