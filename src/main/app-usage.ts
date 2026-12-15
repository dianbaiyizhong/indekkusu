/**
 * 本机应用「使用统计」与「图标」采集层。
 *
 * 使用统计（macOS）
 *  1) Spotlight 元数据：mdls 批量取 kMDItemUseCount（累计使用次数）、
 *     kMDItemLastUsedDate（最后使用时间）、kMDItemUsedDates（活跃天数）、
 *     kMDItemCFBundleIdentifier（用于和 KnowledgeC 对齐）。
 *  2) KnowledgeC.db：/usr/bin/sqlite3 只读查询 ZOBJECT 的 /app/usage 事件，
 *     得到会话数、累计前台时长、近 30 天活跃天数与最后活跃时间。
 *     该文件受 TCC 保护，未授予「完全磁盘访问权限」时会失败并自动降级。
 * 使用统计（Windows）：注册表 UserAssist（ROT13 值名 + REG_BINARY 计数）
 * 使用统计（Linux）：recently-used.xbel（尽力而为）
 *
 * 图标
 *  macOS   : Info.plist 的 CFBundleIconFile → sips 转 64px PNG
 *  Windows : System.Drawing.Icon.ExtractAssociatedIcon → PNG
 *  Linux   : .desktop 的 Icon 字段在系统图标目录查找
 *  结果缓存到 userData/app-icons，避免每次扫描重复转换。
 *
 * 所有外部命令都有超时与失败降级：任何一环失败不影响应用扫描主流程。
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { app } from 'electron'
import type { AppUsage, InstalledApp, UsageCapabilities, UsageResult } from '../shared/types'

const execFileAsync = promisify(execFile)
const MDLS_CHUNK = 16
const ICON_CONCURRENCY = 6
const CMD_TIMEOUT = 20000
const BIG_BUFFER = 64 * 1024 * 1024
const APPLE_EPOCH_OFFSET = 978307200

function emptyUsage(): AppUsage {
  return { launchCount: null, lastUsedAt: null, usedDays: null, usageSeconds: null, sessions: null, sources: [] }
}

function parseMdDate(raw: string): string | null {
  // mdls 输出形如 2026-12-12 01:41:55 +0000
  const iso = raw.replace(' ', 'T').replace(/ ([+-])(\d{2})(\d{2})$/, '$1$2:$3')
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/* --------------------------- macOS Spotlight --------------------------- */

interface MdlsGroup {
  bundleId: string
  useCount: number | null
  lastUsedAt: string | null
  usedDays: number | null
}

/** mdls 多文件输出按参数顺序连续排列；属性按名称字母序输出，以 CFBundleIdentifier 作为分组边界 */
function parseMdlsGroups(stdout: string): MdlsGroup[] {
  const groups: MdlsGroup[] = []
  let cur: MdlsGroup | null = null
  for (const line of stdout.split('\n')) {
    const mm = /^kMDItemCFBundleIdentifier\s*=\s*(.*)$/.exec(line)
    if (mm) {
      cur = { bundleId: mm[1].trim().replace(/^"|"$/g, ''), useCount: null, lastUsedAt: null, usedDays: 0 }
      if (cur.bundleId === '(null)') cur.bundleId = ''
      groups.push(cur)
      continue
    }
    if (!cur) continue
    const count = /^kMDItemUseCount\s*=\s*(\d+)/.exec(line)
    if (count) { cur.useCount = Number(count[1]); continue }
    const last = /^kMDItemLastUsedDate\s*=\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{4})/.exec(line)
    if (last) { cur.lastUsedAt = parseMdDate(last[1]); continue }
    // kMDItemUsedDates 是多行日期数组，每行形如     "2026-12-11 16:00:00 +0000",
    if (/^\s*"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(line)) cur.usedDays = (cur.usedDays ?? 0) + 1
  }
  return groups
}

async function mdlsOne(filePath: string): Promise<MdlsGroup | null> {
  const { stdout } = await execFileAsync('/usr/bin/mdls', [
    '-name', 'kMDItemCFBundleIdentifier',
    '-name', 'kMDItemUseCount',
    '-name', 'kMDItemLastUsedDate',
    '-name', 'kMDItemUsedDates',
    filePath,
  ], { timeout: CMD_TIMEOUT, maxBuffer: BIG_BUFFER })
  return parseMdlsGroups(stdout)[0] ?? null
}

async function collectSpotlight(apps: InstalledApp[]): Promise<{
  usage: Record<string, AppUsage>
  bundleMap: Map<string, string>
  ok: boolean
}> {
  const usage: Record<string, AppUsage> = {}
  const bundleMap = new Map<string, string>()
  const targets = apps.filter((a) => a.path && fs.existsSync(a.path))
  let ok = false

  const apply = (item: InstalledApp, g: MdlsGroup | null) => {
    if (!g) return
    ok = true
    if (g.bundleId && !bundleMap.has(g.bundleId)) bundleMap.set(g.bundleId, item.id)
    const u = emptyUsage()
    u.launchCount = g.useCount
    u.lastUsedAt = g.lastUsedAt
    u.usedDays = g.usedDays && g.usedDays > 0 ? g.usedDays : null
    if (g.useCount !== null || g.lastUsedAt || u.usedDays) u.sources.push('spotlight')
    // 无使用痕迹的系统应用不写入结果，减少传输并让「未使用」语义明确
    if (u.sources.length) usage[item.id] = u
  }

  for (let i = 0; i < targets.length; i += MDLS_CHUNK) {
    const chunk = targets.slice(i, i + MDLS_CHUNK)
    try {
      const { stdout } = await execFileAsync('/usr/bin/mdls', [
        '-name', 'kMDItemCFBundleIdentifier',
        '-name', 'kMDItemUseCount',
        '-name', 'kMDItemLastUsedDate',
        '-name', 'kMDItemUsedDates',
        ...chunk.map((a) => a.path),
      ], { timeout: CMD_TIMEOUT, maxBuffer: BIG_BUFFER })
      const groups = parseMdlsGroups(stdout)
      if (groups.length === chunk.length) {
        chunk.forEach((item, idx) => apply(item, groups[idx]))
      } else {
        // 分组数与路径数不一致时降级为逐文件查询，保证顺序对应关系正确
        await Promise.all(chunk.map(async (item) => {
          try { apply(item, await mdlsOne(item.path)) } catch { /* 单个失败忽略 */ }
        }))
      }
    } catch {
      await Promise.all(chunk.map(async (item) => {
        try { apply(item, await mdlsOne(item.path)) } catch { /* 单个失败忽略 */ }
      }))
    }
  }
  return { usage, bundleMap, ok }
}

/* --------------------------- macOS KnowledgeC --------------------------- */

interface KnowledgeRow { bundleId: string; sessions: number; seconds: number; lastUsedAt: string | null; activeDays: number }

const KNOWLEDGE_SQL = `select ZVALUESTRING,count(*),cast(sum(ZENDDATE-ZSTARTDATE) as integer),cast(max(ZENDDATE)+${APPLE_EPOCH_OFFSET} as integer),count(distinct date(ZSTARTDATE+${APPLE_EPOCH_OFFSET},'unixepoch','localtime')) from ZOBJECT where ZSTREAMNAME='/app/usage' and ZVALUESTRING is not null group by ZVALUESTRING`

async function collectKnowledge(): Promise<{ rows: KnowledgeRow[]; ok: boolean }> {
  const db = path.join(os.homedir(), 'Library', 'Application Support', 'Knowledge', 'knowledgeC.db')
  if (!fs.existsSync(db)) return { rows: [], ok: false }
  try {
    const { stdout } = await execFileAsync('/usr/bin/sqlite3', [
      '-readonly', '-noheader', '-separator', '|', db, KNOWLEDGE_SQL,
    ], { timeout: CMD_TIMEOUT, maxBuffer: BIG_BUFFER })
    const rows: KnowledgeRow[] = []
    for (const line of stdout.split('\n')) {
      const p = line.trim().split('|')
      if (p.length < 5) continue
      const lastUnix = Number(p[3])
      rows.push({
        bundleId: p[0],
        sessions: Number(p[1]) || 0,
        seconds: Math.max(0, Number(p[2]) || 0),
        lastUsedAt: Number.isFinite(lastUnix) && lastUnix > 0 ? new Date(lastUnix * 1000).toISOString() : null,
        activeDays: Number(p[4]) || 0,
      })
    }
    return { rows, ok: rows.length > 0 }
  } catch {
    return { rows: [], ok: false }
  }
}

/** KnowledgeC 只给 bundle id，用 Spotlight 建立的映射对齐；未命中的再按名称最后一段兜底 */
function mergeKnowledge(usage: Record<string, AppUsage>, rows: KnowledgeRow[], bundleMap: Map<string, string>, apps: InstalledApp[]): void {
  const bySlug = new Map<string, string>()
  for (const a of apps) {
    const tail = a.name.toLowerCase().replace(/\.app$/i, '').replace(/[^a-z0-9\u3400-\u9fff]+/g, '')
    if (tail && !bySlug.has(tail)) bySlug.set(tail, a.id)
  }
  for (const r of rows) {
    let appId = bundleMap.get(r.bundleId)
    if (!appId) {
      const tail = r.bundleId.split('.').pop()?.toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g, '') ?? ''
      appId = bySlug.get(tail)
    }
    if (!appId) continue
    const u = usage[appId] ?? emptyUsage()
    u.sessions = r.sessions
    u.usageSeconds = r.seconds
    u.usedDays = u.usedDays ?? (r.activeDays || null)
    if (r.lastUsedAt && (!u.lastUsedAt || r.lastUsedAt > u.lastUsedAt)) u.lastUsedAt = r.lastUsedAt
    if (u.launchCount === null) u.launchCount = r.sessions
    if (!u.sources.includes('knowledge')) u.sources.push('knowledge')
    usage[appId] = u
  }
}

/* --------------------------- Windows UserAssist --------------------------- */

const USERASSIST_PS = `$ErrorActionPreference='SilentlyContinue'
$base='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UserAssist'
Get-ChildItem $base | Where-Object { $_.PSChildName -like '{*}' } | ForEach-Object {
  $k = Join-Path $_.PSPath 'Count'
  $item = Get-Item $k
  if ($item) { foreach ($n in $item.GetValueNames()) {
    $v = $item.GetValue($n)
    if ($v -is [byte[]] -and $v.Length -ge 68) {
      $cnt = [BitConverter]::ToInt32($v,4)
      $ft = [BitConverter]::ToInt64($v,60)
      Write-Output ($n + '|' + $cnt + '|' + $ft)
    }
  } }
}`

function rot13(s: string): string {
  return s.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base)
  })
}

async function collectUserAssist(apps: InstalledApp[]): Promise<{ usage: Record<string, AppUsage>; ok: boolean }> {
  const usage: Record<string, AppUsage> = {}
  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', USERASSIST_PS],
      { timeout: CMD_TIMEOUT, maxBuffer: BIG_BUFFER })
    const records = stdout.split('\n').map((l) => l.trim().split('|')).filter((p) => p.length >= 3)
    if (!records.length) return { usage, ok: false }
    for (const a of apps) {
      const key = a.name.toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g, '')
      let count = 0
      let last: string | null = null
      for (const p of records) {
        const decoded = rot13(p[0]).toLowerCase()
        if (!decoded.includes(key)) continue
        count += Number(p[1]) || 0
        const ft = Number(p[2]) || 0
        if (ft > 0) {
          const ms = ft / 10000 - 11644473600000
          const iso = new Date(ms).toISOString()
          if (!last || iso > last) last = iso
        }
      }
      if (count > 0 || last) {
        usage[a.id] = { ...emptyUsage(), launchCount: count || null, lastUsedAt: last, sources: ['userassist'] }
      }
    }
    return { usage, ok: true }
  } catch {
    return { usage, ok: false }
  }
}

/* --------------------------- Linux recently-used --------------------------- */

async function collectXbel(apps: InstalledApp[]): Promise<{ usage: Record<string, AppUsage>; ok: boolean }> {
  const usage: Record<string, AppUsage> = {}
  const file = path.join(os.homedir(), '.local', 'share', 'recently-used.xbel')
  if (!fs.existsSync(file)) return { usage, ok: false }
  try {
    const text = await fsp.readFile(file, 'utf8')
    for (const a of apps) {
      const key = path.basename(a.path || a.name).toLowerCase()
      const re = new RegExp(`<bookmark[^>]*href="[^"]*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^"]*"[^>]*modified="([^"]+)"`, 'gi')
      let m: RegExpExecArray | null
      let count = 0
      let last: string | null = null
      while ((m = re.exec(text)) !== null) {
        count++
        const d = new Date(m[1])
        if (!Number.isNaN(d.getTime())) { const iso = d.toISOString(); if (!last || iso > last) last = iso }
      }
      if (count) usage[a.id] = { ...emptyUsage(), launchCount: count, lastUsedAt: last, sources: ['userassist'] }
    }
    return { usage, ok: true }
  } catch {
    return { usage, ok: false }
  }
}

/* ------------------------------ 对外：使用统计 ------------------------------ */

export async function collectUsage(apps: InstalledApp[]): Promise<UsageResult> {
  const plat: UsageCapabilities['platform'] = process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux'
  const capabilities: UsageCapabilities = {
    platform: plat, spotlight: false, knowledge: false, userAssist: false, hint: '',
  }
  const usage: Record<string, AppUsage> = {}

  if (plat === 'darwin') {
    const s = await collectSpotlight(apps)
    Object.assign(usage, s.usage)
    capabilities.spotlight = s.ok
    const k = await collectKnowledge()
    mergeKnowledge(usage, k.rows, s.bundleMap, apps)
    capabilities.knowledge = k.ok
    if (!k.ok) {
      capabilities.hint = '使用时长与会话数来自系统 KnowledgeC 数据库：请在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中授权本应用后重新扫描。'
    }
    if (!s.ok && !k.ok) {
      capabilities.hint = '无法读取系统使用数据（Spotlight 元数据与 KnowledgeC 均不可用）。'
    }
  } else if (plat === 'win32') {
    const r = await collectUserAssist(apps)
    Object.assign(usage, r.usage)
    capabilities.userAssist = r.ok
    if (!r.ok) capabilities.hint = '未能读取注册表 UserAssist 使用记录。'
  } else {
    const r = await collectXbel(apps)
    Object.assign(usage, r.usage)
    capabilities.userAssist = r.ok
    if (!r.ok) capabilities.hint = 'Linux 下使用次数来自 recently-used.xbel，仅能反映近期打开记录。'
  }
  return { usage, capabilities }
}

/* ------------------------------ 对外：应用图标 ------------------------------ */

function iconCacheDir(): string {
  let base: string
  try { base = app.getPath('userData') } catch { base = path.join(os.tmpdir(), 'indekkusu') }
  return path.join(base, 'app-icons')
}

async function macIconPath(appPath: string): Promise<string | null> {
  const plist = path.join(appPath, 'Contents', 'Info.plist')
  const resources = path.join(appPath, 'Contents', 'Resources')
  try {
    const { stdout } = await execFileAsync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIconFile', plist], { timeout: 8000 })
    let name = stdout.trim()
    if (name && !name.includes('Command')) {
      if (!name.toLowerCase().endsWith('.icns')) name += '.icns'
      const p = path.join(resources, name)
      if (fs.existsSync(p)) return p
    }
  } catch { /* 无该字段时走目录扫描 */ }
  try {
    const files = (await fsp.readdir(resources)).filter((f) => f.toLowerCase().endsWith('.icns'))
    const bundleName = path.basename(appPath, '.app').toLowerCase()
    const preferred = files.find((f) => f.toLowerCase().startsWith(bundleName))
      ?? files.find((f) => /^(app|icon|application|main)/i.test(f))
      ?? files[0]
    return preferred ? path.join(resources, preferred) : null
  } catch {
    return null
  }
}

const WIN_ICON_PS = (exe: string, out: string) => `Add-Type -AssemblyName System.Drawing
$exe = '${exe.replace(/'/g, "''")}'
$out = '${out.replace(/'/g, "''")}'
$icon = [System.Drawing.Icon]::ExtractAssociatedIcon($exe)
if ($icon) { $bmp = $icon.ToBitmap(); $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png); $icon.Dispose(); $bmp.Dispose(); Write-Output 'ok' }`

async function windowsIconPath(appPath: string): Promise<string | null> {
  // 注册表的 InstallLocation 通常是目录，取其中第一个可执行文件
  let exe = appPath
  try {
    if (fs.statSync(appPath).isDirectory()) {
      const files = (await fsp.readdir(appPath)).filter((f) => f.toLowerCase().endsWith('.exe'))
      if (!files.length) return null
      exe = path.join(appPath, files[0])
    }
  } catch { return null }
  return exe
}

async function linuxIconPath(appPath: string): Promise<string | null> {
  try {
    const text = await fsp.readFile(appPath, 'utf8')
    const icon = /^Icon=(.+)$/m.exec(text)?.[1]?.trim()
    if (!icon) return null
    const roots = ['/usr/share/icons/hicolor/64x64/apps', '/usr/share/icons/hicolor/48x48/apps', '/usr/share/pixmaps', '/usr/share/icons']
    for (const root of roots) {
      for (const ext of ['png', 'svg', 'xpm']) {
        const p = path.join(root, `${icon}.${ext}`)
        if (fs.existsSync(p)) return p
      }
    }
    return null
  } catch { return null }
}

async function extractIcon(a: InstalledApp, dest: string): Promise<boolean> {
  if (!a.path) return false
  try {
    if (process.platform === 'darwin') {
      const icns = await macIconPath(a.path)
      if (!icns) return false
      // 巨型 icns（含 1024px 多分辨率）会让 sips 解码耗时明显变长，超出阈值直接跳过
      const stat = await fsp.stat(icns).catch(() => null)
      if (stat && stat.size > 40 * 1024 * 1024) return false
      await execFileAsync('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '64', icns, '--out', dest],
        { timeout: 10000, maxBuffer: 4 * 1024 * 1024 })
      return fs.existsSync(dest)
    }
    if (process.platform === 'win32') {
      const exe = await windowsIconPath(a.path)
      if (!exe) return false
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_ICON_PS(exe, dest)],
        { timeout: 10000, maxBuffer: 2 * 1024 * 1024 })
      return fs.existsSync(dest)
    }
    const p = await linuxIconPath(a.path)
    if (!p) return false
    await fsp.copyFile(p, dest)
    return true
  } catch {
    return false
  }
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++
      await fn(items[idx])
    }
  })
  await Promise.all(workers)
}

/**
 * 返回成功采集的图标数量。
 * 传入 onIcon 时逐个推送（appId + dataURL），供 IPC 流式发送 —— 严禁把几百个 base64
 * 大字符串聚成一个 map 一次性经 IPC 返回：V8 ValueSerializer 序列化超大 payload 会
 * 卡住事件循环并可能 SIGTRAP 崩溃（本应用真实闪退过，见 DiagnosticReports）。
 */
export async function collectIcons(
  apps: InstalledApp[],
  force = false,
  onIcon?: (appId: string, dataUrl: string) => void,
): Promise<number> {
  const dir = iconCacheDir()
  await fsp.mkdir(dir, { recursive: true }).catch(() => {})
  let count = 0
  await mapLimit(apps, ICON_CONCURRENCY, async (a) => {
    const dest = path.join(dir, `${a.id}.png`)
    try {
      if (!force && fs.existsSync(dest)) {
        const dataUrl = `data:image/png;base64,${(await fsp.readFile(dest)).toString('base64')}`
        count += 1
        onIcon?.(a.id, dataUrl)
        return
      }
      if (!(await extractIcon(a, dest))) return
      const dataUrl = `data:image/png;base64,${(await fsp.readFile(dest)).toString('base64')}`
      count += 1
      onIcon?.(a.id, dataUrl)
    } catch { /* 单个图标失败忽略 */ }
  })
  return count
}

/** 清空图标缓存（重新扫描时可强制刷新） */
export async function clearIconCache(): Promise<void> {
  const dir = iconCacheDir()
  try {
    for (const f of await fsp.readdir(dir)) {
      if (f.endsWith('.png')) await fsp.unlink(path.join(dir, f)).catch(() => {})
    }
  } catch { /* 目录不存在 */ }
}
