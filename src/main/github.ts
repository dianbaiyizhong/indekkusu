/**
 * GitHub 集成：OAuth Device Flow 登录（桌面应用标准做法）+ Personal Access Token 双通道。
 * token 与 Client ID 存 settings 表；后续列仓库、拉文件树、下载内容共用 REST API。
 * 私人仓库需 token 具备 repo 权限。
 */
import { net } from 'electron'
import { getSetting, setSetting } from './db'
import { detectDocType, isIgnoredPath } from './documents'

const TOKEN_KEY = 'githubToken'
const CLIENT_ID_KEY = 'githubClientId'

const API = 'https://api.github.com'
const OAUTH = 'https://github.com/login'

function headers(token?: string): Record<string, string> {
  const h: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Indekkusu',
  }
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

async function requestJson(url: string, init?: RequestInit): Promise<any> {
  const res = await fetch(url, {
    ...init,
    headers: { ...headers(), ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(20000),
  })
  let body: any = null
  try { body = await res.json() } catch { /* 部分响应无 JSON */ }
  if (!res.ok) {
    const message = body?.message ?? `请求失败 (HTTP ${res.status})`
    throw new Error(message)
  }
  return body
}

/* ------------------------------- 凭据管理 ------------------------------- */

export function getToken(): string {
  return getSetting(TOKEN_KEY) ?? ''
}

export function setToken(token: string): void {
  setSetting(TOKEN_KEY, token.trim())
}

export function clearToken(): void {
  setSetting(TOKEN_KEY, '')
}

export function hasToken(): boolean {
  return getToken().length > 0
}

/** OAuth App Client ID：用户可在设置中填自己的，Device Flow 必需 */
export function getClientId(): string {
  return getSetting(CLIENT_ID_KEY) ?? ''
}

export function setClientId(id: string): void {
  setSetting(CLIENT_ID_KEY, id.trim())
}

/* ------------------------------ Device Flow ------------------------------ */

export interface DeviceCodeInfo {
  deviceCode: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
}

/** 第一步：申请设备码，渲染进程把 userCode + verificationUri 展示给用户 */
export async function startDeviceFlow(): Promise<DeviceCodeInfo> {
  const clientId = getClientId()
  if (!clientId) {
    throw new Error('请先在 GitHub 设置中填写 OAuth App 的 Client ID，或改用个人访问令牌登录')
  }
  const res = await fetch(`${OAUTH}/device/code`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'Indekkusu' },
    body: JSON.stringify({ client_id: clientId, scope: 'repo read:user' }),
    signal: AbortSignal.timeout(20000),
  })
  const body: any = await res.json().catch(() => null)
  if (!res.ok) throw new Error(body?.error_description ?? body?.error ?? `申请设备码失败 (HTTP ${res.status})`)
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUri: body.verification_uri,
    expiresIn: body.expires_in ?? 900,
    interval: body.interval ?? 5,
  }
}

export type PollResult =
  | { status: 'success'; token: string }
  | { status: 'pending' }
  | { status: 'slow_down' }
  | { status: 'expired' }
  | { status: 'denied' }
  | { status: 'error'; message: string }

/** 第二步：轮询授权结果。渲染进程按 interval 秒定时调用。 */
export async function pollDeviceToken(deviceCode: string): Promise<PollResult> {
  const clientId = getClientId()
  if (!clientId) return { status: 'error', message: '缺少 Client ID' }
  try {
    const res = await fetch(`${OAUTH}/oauth/access_token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'Indekkusu' },
      body: JSON.stringify({
        client_id: clientId,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
      signal: AbortSignal.timeout(20000),
    })
    const body: any = await res.json().catch(() => null)
    if (body?.access_token) {
      setToken(body.access_token)
      return { status: 'success', token: body.access_token }
    }
    switch (body?.error) {
      case 'authorization_pending': return { status: 'pending' }
      case 'slow_down': return { status: 'slow_down' }
      case 'expired_token': return { status: 'expired' }
      case 'access_denied': return { status: 'denied' }
      default: return { status: 'error', message: body?.error_description ?? body?.error ?? '轮询授权失败' }
    }
  } catch (error) {
    return { status: 'error', message: error instanceof Error ? error.message : String(error) }
  }
}

/* --------------------------------- API --------------------------------- */

export interface RepoInfo {
  fullName: string
  name: string
  owner: string
  private: boolean
  defaultBranch: string
  description: string
}

/** 列出当前 token 可访问的仓库（含私人仓库，取决于 token 权限） */
/**
 * 列出当前账号全部仓库：跟随 Link 响应头翻页拉取（每页 100），
 * 直到没有 rel="next" 为止，而不是只拿第一页。
 */
export async function listRepos(): Promise<RepoInfo[]> {
  const token = getToken()
  if (!token) throw new Error('请先登录 GitHub')

  const repos: RepoInfo[] = []
  const seen = new Set<string>()
  let url: string | null = `${API}/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member`
  // 硬上限 50 页（5000 个仓库），防止异常响应导致死循环
  for (let page = 0; url && page < 50; page += 1) {
    const res = await ghApi(url, token)
    const data = (await res.json().catch(() => null)) as any[] | null
    if (!Array.isArray(data)) throw new Error('获取仓库列表失败：响应格式异常')
    for (const r of data) {
      if (!r.full_name || seen.has(r.full_name)) continue
      seen.add(r.full_name)
      repos.push({
        fullName: r.full_name,
        name: r.name,
        owner: r.owner?.login ?? '',
        private: !!r.private,
        defaultBranch: r.default_branch ?? 'main',
        description: r.description ?? '',
      })
    }
    // Link: <https://api.github.com/user/repos?...&page=2>; rel="next"
    const link = res.headers.get('link') ?? ''
    url = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null
  }
  return repos
}

/** API GET：走 Electron 网络栈（遵循系统代理），失败退回全局 fetch；返回原始 Response 以便读取 Link 头 */
async function ghApi(url: string, token: string): Promise<Response> {
  const init: RequestInit = { headers: headers(token) }
  try {
    const res = await net.fetch(url, { ...init, signal: AbortSignal.timeout(30000) })
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string } | null
      throw new Error(body?.message ?? `请求失败 (HTTP ${res.status})`)
    }
    return res
  } catch (error) {
    if (error instanceof Error && !/aborted|timeout/i.test(error.message) && /请求失败/.test(error.message)) throw error
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30000), redirect: 'follow' })
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string } | null
      throw new Error(body?.message ?? `请求失败 (HTTP ${res.status})`)
    }
    return res
  }
}

export interface RepoFile {
  path: string
  size: number
}

/**
 * 通过 Git Trees API 拉取仓库文件树，筛出 Markdown / Word / 源码与配置文件。
 * 限制 2000 个文件、单文件 1MB，避免触发 API 限流与超大文件。
 * （整包归档下载失败时的兜底路径；正常导入走 fetchRepoArchive）
 */
export async function listRepoFiles(owner: string, repo: string, branch: string): Promise<RepoFile[]> {
  const token = getToken()
  if (!token) throw new Error('请先登录 GitHub')
  const data: any = await requestJson(
    `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    { headers: headers(token) },
  )
  const files: RepoFile[] = []
  for (const item of (data.tree ?? []) as any[]) {
    if (item.type !== 'blob') continue
    if (item.size > 1024 * 1024) continue
    // 忽略依赖/构建/版本控制目录，避免 dist 等产物里的压缩 js/css 进入索引
    if (isIgnoredPath(item.path)) continue
    if (!detectDocType(item.path)) continue
    files.push({ path: item.path, size: item.size ?? 0 })
    if (files.length >= 2000) break
  }
  return files
}

/** 下载单个仓库文件的原始字节（contents API 返回 base64，docx 等二进制不能按 utf-8 文本读） */
export async function fetchRepoFileBuffer(owner: string, repo: string, filePath: string, branch: string): Promise<Buffer> {
  const token = getToken()
  if (!token) throw new Error('请先登录 GitHub')
  const data: any = await requestJson(
    `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${filePath.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(branch)}`,
    { headers: headers(token) },
  )
  if (data.encoding === 'base64' && typeof data.content === 'string') {
    return Buffer.from(data.content.replace(/\s/g, ''), 'base64')
  }
  if (typeof data.content === 'string') return Buffer.from(data.content, 'utf-8')
  throw new Error(`文件 ${filePath} 无文本内容`)
}

/**
 * 按文件树直链下载单个文件（raw.githubusercontent.com，CDN 分发、无 API 限流压力）。
 * 用于「按需下载」模式：只拉可识别的文本文件，图片 / 二进制一个字节都不下载。
 */
export async function fetchRepoRawBuffer(owner: string, repo: string, branch: string, filePath: string): Promise<Buffer> {
  const token = getToken()
  const reqHeaders: Record<string, string> = { 'User-Agent': 'Indekkusu' }
  if (token) reqHeaders.Authorization = `Bearer ${token}`
  const url = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${filePath.split('/').map(encodeURIComponent).join('/')}`
  let res: Response
  try {
    res = await net.fetch(url, { headers: reqHeaders, signal: AbortSignal.timeout(30000), redirect: 'follow' })
  } catch (error) {
    if (error instanceof Error && /aborted|timeout/i.test(error.message)) throw error
    res = await fetch(url, { headers: reqHeaders, signal: AbortSignal.timeout(30000), redirect: 'follow' })
  }
  if (!res.ok) throw new Error(`下载文件 ${filePath} 失败（HTTP ${res.status}）`)
  return Buffer.from(await res.arrayBuffer())
}

/**
 * 下载仓库整包归档（codeload zip）。
 * 代码工程有上千个文件时，逐个走 contents API 既慢又容易触发限流；整包一次请求搞定。
 * 走 Electron 的 Chromium 网络栈，遵循系统代理设置。
 */
export async function fetchRepoArchive(
  owner: string,
  repo: string,
  ref: string,
  onProgress?: (loaded: number, total: number) => void,
): Promise<Buffer> {
  const token = getToken()
  const headers: Record<string, string> = { 'User-Agent': 'Indekkusu' }
  if (token) headers.Authorization = `Bearer ${token}`
  const url = `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/zip/${encodeURIComponent(ref)}`
  let res: Response
  try {
    res = await net.fetch(url, { headers, signal: AbortSignal.timeout(180000) })
  } catch (error) {
    if (error instanceof Error && /aborted|timeout/i.test(error.message)) throw error
    res = await fetch(url, { headers, signal: AbortSignal.timeout(180000), redirect: 'follow' })
  }
  if (!res.ok) throw new Error(`下载仓库归档失败（HTTP ${res.status}）`)
  const total = Number(res.headers.get('content-length') ?? '0')
  if (total > 200 * 1024 * 1024) throw new Error('仓库体积超过 200MB，请改用本地导入或拆分仓库')

  // 流式读取：下载进度实时回调（codeload 通常带 content-length，缺失时进度条走不定态）
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer())
    onProgress?.(buf.length, total)
    return buf
  }
  const chunks: Buffer[] = []
  let loaded = 0
  let lastEmit = 0
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(Buffer.from(value))
    loaded += value.length
    const now = Date.now()
    if (onProgress && now - lastEmit > 150) { lastEmit = now; onProgress(loaded, total) }
  }
  onProgress?.(loaded, total)
  return Buffer.concat(chunks)
}
