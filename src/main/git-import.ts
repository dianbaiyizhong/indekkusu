/**
 * 通用 Git 仓库导入：用 git CLI 浅克隆任意 Git 平台（GitHub / GitLab / Gitee / Gitea /
 * Bitbucket / 自建），凭据通过环境变量注入，全程不写入命令行、日志或异常信息。
 *
 * 为什么用 git clone 而不是各平台 REST API：
 * - 各平台 API 形态各异（tree / archive / raw 直链不通用），而 git 协议是统一标准；
 * - 账号密码 / 令牌的 Basic Auth 在 git 层天然支持，公私仓库一视同仁；
 * - 浅克隆（--depth 1）只取最新快照，体积和速度都可控。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { safeStorage } from 'electron'
import { getSetting, setSetting } from './db'

const execFileAsync = promisify(execFile)

/* ------------------------- 凭据加密存储（safeStorage） ------------------------- */
const CRED_KEY = 'gitCredentials'

/**
 * 用 Electron safeStorage（基于系统钥匙串）加密凭据后存 settings 表，避免明文落盘。
 * 若系统不支持加密，则降级为 Base64 混淆并在返回里标注（调用方可提示用户）。
 */
export function saveCredentials(username: string, password: string): { encrypted: boolean } {
  const payload = JSON.stringify({ username, password })
  if (safeStorage.isEncryptionAvailable()) {
    const buf = safeStorage.encryptString(payload)
    setSetting(CRED_KEY, `enc:${buf.toString('base64')}`)
    return { encrypted: true }
  }
  setSetting(CRED_KEY, `b64:${Buffer.from(payload, 'utf8').toString('base64')}`)
  return { encrypted: false }
}

export function loadCredentials(): GitCredentials | null {
  const raw = getSetting(CRED_KEY) ?? ''
  try {
    if (raw.startsWith('enc:')) {
      const buf = Buffer.from(raw.slice(4), 'base64')
      const json = safeStorage.decryptString(buf)
      const obj = JSON.parse(json)
      return { username: obj.username ?? '', password: obj.password ?? '' }
    }
    if (raw.startsWith('b64:')) {
      const json = Buffer.from(raw.slice(4), 'base64').toString('utf8')
      const obj = JSON.parse(json)
      return { username: obj.username ?? '', password: obj.password ?? '' }
    }
  } catch {
    // 凭据损坏或密钥变化（如换了用户），当作无凭据
  }
  return null
}

export function clearCredentials(): void {
  setSetting(CRED_KEY, '')
}

export function hasCredentials(): boolean {
  const c = loadCredentials()
  return !!c && !!c.username && !!c.password
}

export interface GitCredentials {
  username: string
  password: string
}

export interface GitRepoInfo {
  /** 归一化后的 clone URL（去掉内嵌凭据） */
  url: string
  /** 平台主机，如 github.com */
  host: string
  /** 仓库全名，如 owner/repo */
  fullName: string
  /** 仓库名 */
  name: string
  /** 是否为 SSH 地址（SSH 用密钥，不需要账号密码） */
  ssh: boolean
}

/** 解析用户输入的仓库地址，支持 HTTPS / SSH / 各种简写，输出规范 clone URL。 */
export function parseRepoUrl(input: string): GitRepoInfo {
  let raw = input.trim()
  if (!raw) throw new Error('请输入仓库地址')

  // git@host:owner/repo.git 形式的 SSH 简写
  const sshShort = /^([^@/]+)@([^:]+):(.+)$/.exec(raw)
  if (sshShort) {
    const [, user, host, repoPath] = sshShort
    const clean = repoPath.replace(/\.git$/, '').replace(/^\/+/, '')
    const parts = clean.split('/')
    const name = parts[parts.length - 1] || 'repo'
    return {
      url: `ssh://${user}@${host}/${clean}`,
      host,
      fullName: parts.length >= 2 ? parts.slice(-2).join('/') : clean,
      name,
      ssh: true,
    }
  }

  // 补协议：裸域名 / owner/repo 简写默认按 GitHub HTTPS 处理
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    if (/^[^/]+\/[^/]+$/.test(raw)) raw = `https://github.com/${raw}`
    else raw = `https://${raw}`
  }

  let u: URL
  try { u = new URL(raw) } catch { throw new Error('仓库地址格式不正确') }
  if (!/^https?:$|^ssh:$|^git:$/.test(u.protocol)) throw new Error('仅支持 HTTP(S)、SSH 或 Git 协议仓库地址')

  // 去掉 URL 里可能自带的凭据，避免与表单凭据冲突、也避免泄漏
  u.username = ''
  u.password = ''
  const host = u.hostname
  const clean = u.pathname.replace(/\.git$/, '').replace(/^\/+/, '')
  const parts = clean.split('/').filter(Boolean)
  const name = parts[parts.length - 1] || 'repo'
  const fullName = parts.length >= 2 ? parts.slice(-2).join('/') : clean || name
  u.pathname = `/${clean}.git`
  return {
    url: u.toString(),
    host,
    fullName,
    name,
    ssh: u.protocol === 'ssh:',
  }
}

/** 构造 git 子进程环境：把 Basic Auth 凭据注入 http.extraHeader，禁止交互式密码提示。 */
function gitEnv(info: GitRepoInfo, credentials: GitCredentials | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  // 关键：禁止 git 弹终端密码提示 / 读取全局 credential helper，避免卡死或用到错凭据
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_ASKPASS = ''
  env.SSH_ASKPASS = ''
  env.GCM_INTERACTIVE = 'never'

  if (credentials?.username && credentials.password && !info.ssh) {
    // 限定到该 host 的 extraHeader，避免重定向到别的域名时泄漏凭据。
    // 作用域 URL 必须与实际请求 URL 的 scheme/host/port 完全一致才能命中
    // （写死 https://host 会在 http://host:port 或带端口的 https 上失配、凭据失效）。
    let origin = `https://${info.host}`
    try { const u = new URL(info.url); origin = `${u.protocol}//${u.host}` } catch { /* 用回退值 */ }
    const token = Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')
    env.GIT_CONFIG_COUNT = '1'
    env.GIT_CONFIG_KEY_0 = `http.${origin}/.extraHeader`
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${token}`
  }
  return env
}

/** 清理异常信息里的凭据（bas64 token / url 内嵌密码），避免泄漏到渲染层。 */
function sanitizeError(message: string, credentials: GitCredentials | null): string {
  let out = message
  if (credentials?.password) out = out.split(credentials.password).join('***')
  if (credentials?.username) out = out.split(credentials.username).join('***')
  return out.replace(/Authorization: Basic [A-Za-z0-9+/=]+/gi, 'Authorization: Basic ***')
}

/** 解析分支：如果用户填了分支用它，否则不指定让 git 用仓库默认分支。 */
export interface CloneOptions {
  url: string
  host: string
  credentials: GitCredentials | null
  branch?: string
  onProgress?: (stage: string, detail: string) => void
}

/**
 * 浅克隆仓库到临时目录，返回 { dir, cleanup }。
 * 调用方负责在导入完成后执行 cleanup（删除临时目录）。
 */
export async function cloneRepo(options: CloneOptions): Promise<{ dir: string; cleanup: () => void }> {
  const info = parseRepoUrl(options.url)
  if (info.ssh && !options.credentials) {
    // SSH 走本机密钥，不强制要账号密码
  }
  const dir = path.join(os.tmpdir(), `indekkusu-git-${randomUUID()}`)
  fs.mkdirSync(dir, { recursive: true })

  const args = ['clone', '--depth', '1', '--single-branch', '--no-tags']
  if (options.branch?.trim()) args.push('--branch', options.branch.trim())
  args.push(info.url, dir)

  const env = gitEnv(info, options.credentials)
  try {
    options.onProgress?.('clone', '正在克隆仓库…')
    await execFileAsync('git', args, {
      env,
      timeout: 5 * 60 * 1000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    })
    return { dir, cleanup: () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败忽略 */ } } }
  } catch (error) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
    const stderr = error && typeof error === 'object' && 'stderr' in error
      ? String((error as { stderr?: unknown }).stderr ?? '')
      : ''
    const raw = error instanceof Error
      ? `${error.message}${stderr ? `\n${stderr}` : ''}`
      : String(error)
    const msg = sanitizeError(raw, options.credentials)
    // 把常见 git 错误翻译成更友好的提示
    if (/Authentication failed|could not read Username|Permission denied|403|401/i.test(msg)) {
      throw new Error('鉴权失败：请检查用户名与密码/令牌是否正确，且该账号有仓库访问权限')
    }
    if (/Repository not found|not found|404/i.test(msg)) {
      throw new Error('仓库不存在或当前账号无权访问')
    }
    if (/Could not resolve host|unable to access|network|timed? ?out/i.test(msg)) {
      throw new Error('无法连接仓库主机，请检查网络/代理与仓库地址')
    }
    throw new Error(`克隆失败：${msg.slice(0, 500)}`)
  }
}

/** 列出本地克隆目录里可索引的文件（递归），复用 documents 的忽略规则。 */
export function listClonedFiles(dir: string): string[] {
  const out: string[] = []
  const IGNORED = new Set([
    '.git', 'node_modules', 'dist', 'build', 'out', 'target', 'bin', 'obj',
    'vendor', '.next', '.nuxt', 'coverage', '__pycache__', '.venv', 'venv',
    '.idea', '.vscode', 'release', 'packages-lock', '.gradle', '.mvn',
  ])
  const stack = [dir]
  while (stack.length) {
    const cur = stack.pop()!
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(cur, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      const full = path.join(cur, e.name)
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || IGNORED.has(e.name.toLowerCase())) continue
        stack.push(full)
      } else if (e.isFile()) {
        out.push(full)
      }
    }
  }
  return out
}
