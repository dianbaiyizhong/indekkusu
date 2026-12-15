/**
 * 本机已安装应用扫描器。
 * macOS   : system_profiler SPApplicationsDataType（含版本/签名/来源），/Applications 作为兜底
 * Windows : 注册表 Uninstall 项（HKLM 64/32 + HKCU）
 * Linux   : /usr/share/applications 与 ~/.local/share/applications 的 .desktop 文件
 * 三平台统一归一化为 InstalledApp，按路径/名称去重并过滤系统内部 helper。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { InstalledApp } from '../shared/types'

const execFileAsync = promisify(execFile)
const MAX_APPS = 600

type Platform = InstalledApp['platform']

function platform(): Platform {
  if (process.platform === 'darwin') return 'darwin'
  if (process.platform === 'win32') return 'win32'
  return 'linux'
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g, '-').replace(/^-+|-+$/g, '') || 'app'
}

function appId(plat: Platform, name: string): string {
  return `${plat}-${slug(name)}`
}

function makeApp(plat: Platform, name: string, version = '', publisher = '', appPath = '', source = ''): InstalledApp {
  return {
    id: appId(plat, name),
    name: name.trim(),
    version: (version || '').trim(),
    publisher: (publisher || '').trim(),
    path: appPath,
    platform: plat,
    source,
  }
}

/** 系统内部组件、helper、插件不算「已安装软件应用」 */
function isNoise(name: string, appPath: string): boolean {
  const n = name.toLowerCase()
  if (!n) return true
  if (/\b(helper|daemon|agent|service|framework|plugin|extension|webview|crashpad|updater|uninstaller)\b/i.test(n)) return true
  if (appPath && /\/Contents\/(Library|PlugIns|Frameworks|MacOS)\//i.test(appPath)) return true
  if (appPath && /\/(Library|usr|opt|System\/Library)\/(Frameworks|PrivateFrameworks|CoreServices|Application Support)\//i.test(appPath)) return true
  // /System/Library 与 /Library 下的是输入法、服务、校准器等系统内部组件，不算安装软件
  if (appPath && /^\/(?:System\/)?Library\//i.test(appPath)) return true
  return false
}

function dedupe(items: InstalledApp[]): InstalledApp[] {
  const byPath = new Map<string, InstalledApp>()
  const byName = new Map<string, InstalledApp>()
  for (const item of items) {
    if (isNoise(item.name, item.path)) continue
    const pk = item.path ? path.resolve(item.path).toLowerCase() : ''
    const nk = item.name.toLowerCase()
    if (pk && byPath.has(pk)) continue
    if (byName.has(nk)) {
      const existing = byName.get(nk)!
      // 保留信息更完整的一条（有版本/发布者/路径）
      const score = (a: InstalledApp) => (a.version ? 2 : 0) + (a.publisher ? 1 : 0) + (a.path ? 1 : 0)
      if (score(item) > score(existing)) {
        byName.set(nk, item)
        if (pk) byPath.set(pk, item)
      }
      continue
    }
    byName.set(nk, item)
    if (pk) byPath.set(pk, item)
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).slice(0, MAX_APPS)
}

/* ------------------------------- macOS ------------------------------- */

interface SpApp {
  _name?: string
  path?: string
  version?: string
  obtained_from?: string
  signed_by?: string[]
  info?: string
}

async function scanMacSystemProfiler(): Promise<InstalledApp[]> {
  const { stdout } = await execFileAsync('system_profiler', ['SPApplicationsDataType', '-json'], {
    timeout: 90000,
    maxBuffer: 32 * 1024 * 1024,
  })
  const data = JSON.parse(stdout) as { SPApplicationsDataType?: SpApp[] }
  const list = data.SPApplicationsDataType ?? []
  return list
    .filter((a) => a._name && (!a.path || a.path.endsWith('.app')))
    .map((a) => makeApp(
      'darwin',
      a._name!,
      a.version ?? '',
      a.signed_by?.[0] ?? (a.obtained_from === 'apple' ? 'Apple' : ''),
      a.path ?? '',
      'system_profiler',
    ))
}

/** system_profiler 不可用时的快速兜底：只列 .app 目录并尝试读 Info.plist */
function scanMacAppDirs(): InstalledApp[] {
  const roots = ['/Applications', path.join(os.homedir(), 'Applications'), '/System/Applications']
  const out: InstalledApp[] = []
  for (const root of roots) {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (!e.name.endsWith('.app')) continue
      const full = path.join(root, e.name)
      let version = ''
      let displayName = ''
      try {
        const plist = fs.readFileSync(path.join(full, 'Contents', 'Info.plist'), 'utf-8')
        displayName = /<key>CFBundleDisplayName<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1] ?? ''
        version = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1]
          ?? /<key>CFBundleVersion<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1] ?? ''
      } catch { /* 二进制 plist 或权限问题，用目录名即可 */ }
      out.push(makeApp('darwin', displayName || e.name.replace(/\.app$/, ''), version, '', full, 'applications'))
    }
  }
  return out
}

/* ------------------------------ Windows ------------------------------ */

const PS_SCRIPT = `Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Wow6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName } | Select-Object DisplayName,DisplayVersion,Publisher,InstallLocation | ConvertTo-Json -Compress -Depth 3`

async function scanWindows(): Promise<InstalledApp[]> {
  const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', PS_SCRIPT], {
    timeout: 60000,
    maxBuffer: 20 * 1024 * 1024,
  })
  let rows: any[] = JSON.parse(stdout || '[]')
  if (!Array.isArray(rows)) rows = [rows]
  return rows
    .filter((r) => r?.DisplayName && !/^(?:KB\d+|Microsoft Visual C\+\+.*Redistributable|Update for )/i.test(String(r.DisplayName)))
    .map((r) => makeApp(
      'win32',
      String(r.DisplayName),
      String(r.DisplayVersion ?? ''),
      String(r.Publisher ?? ''),
      String(r.InstallLocation ?? ''),
      'registry',
    ))
}

/* ------------------------------- Linux ------------------------------- */

function parseDesktop(text: string): { name: string; version: string; exec: string } | null {
  let name = ''
  let version = ''
  let exec = ''
  let noDisplay = false
  for (const line of text.split('\n')) {
    if (line.startsWith('Name=') && !name) name = line.slice(5).trim()
    if (line.startsWith('Version=')) version = line.slice(8).trim()
    if (line.startsWith('Exec=') && !exec) exec = line.slice(5).trim()
    if (/^NoDisplay=true/i.test(line)) noDisplay = true
  }
  if (!name || noDisplay) return null
  return { name, version, exec }
}

function scanLinux(): InstalledApp[] {
  const roots = ['/usr/share/applications', path.join(os.homedir(), '.local/share/applications'), '/var/lib/snapd/desktop/applications']
  const out: InstalledApp[] = []
  for (const root of roots) {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.desktop')) continue
      const full = path.join(root, e.name)
      try {
        const parsed = parseDesktop(fs.readFileSync(full, 'utf-8'))
        if (parsed) out.push(makeApp('linux', parsed.name, parsed.version, '', parsed.exec || full, 'desktop'))
      } catch { /* 忽略无法读取的条目 */ }
    }
  }
  return out
}

/** 对外唯一入口：失败自动降级，永不因单个数据源异常而整体失败 */
export async function scanInstalledApps(): Promise<InstalledApp[]> {
  const plat = platform()
  let raw: InstalledApp[] = []
  if (plat === 'darwin') {
    try { raw = await scanMacSystemProfiler() }
    catch { raw = scanMacAppDirs() }
    if (raw.length === 0) raw = scanMacAppDirs()
  } else if (plat === 'win32') {
    try { raw = await scanWindows() } catch { raw = [] }
  } else {
    raw = scanLinux()
  }
  return dedupe(raw)
}
