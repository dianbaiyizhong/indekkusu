/**
 * 内置词典数据库（开发者内置 / 发布物）的安装与读取层。
 *
 * - 随包发布源：工程 `data/lexicon/indekkusu.db`，打包后 `resources/lexicon/indekkusu.db`。
 * - 运行时副本：`userData/lexicon/indekkusu.db`，**每次启动都从发布源整文件覆盖**，保证应用拿到的
 *   系统词典永远等于发布者内置的那一份；用户就地改这个文件会在下次启动被还原。
 * - 用户数据（知识库 / 会话 / 用户词典）在另一个 `userData/indekkusu.db`，不受覆盖影响。
 */
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { getSql } from './sql'
import type { TermCategory } from '../shared/types'

export interface BundledTerm {
  id: number
  term: string
  label: string
  category: TermCategory
  note: string
  /** 爬虫采集的 logo，base64 data URI；旧版词典库没有此列时为空 */
  icon: string
}

export interface BundledLexicon {
  version: string
  path: string
  terms: BundledTerm[]
}

let cache: BundledLexicon | null = null

/** 发布源路径：开发时读工程目录，打包后读 resources/lexicon */
export function getBundledLexiconPath(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'lexicon', 'indekkusu.db')
  return path.resolve(__dirname, '../../data/lexicon/indekkusu.db')
}

/** 运行时副本路径：位于用户目录，但每次启动都会被发布源整体覆盖 */
export function getInstalledLexiconPath(): string {
  return path.join(app.getPath('userData'), 'lexicon', 'indekkusu.db')
}

/** 每次启动把内置词典库整文件覆盖到用户目录；返回安装后的路径 */
export function installBundledLexicon(): string {
  const source = getBundledLexiconPath()
  if (!fs.existsSync(source)) throw new Error(`内置词典数据库不存在：${source}`)
  const target = getInstalledLexiconPath()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(source, target)
  cache = null
  return target
}

/** 读取运行时词典库（只读，进程内缓存） */
export function loadBundledLexicon(): BundledLexicon {
  if (cache) return cache
  const file = getInstalledLexiconPath()
  const source = getBundledLexiconPath()
  // 正常启动路径下 installBundledLexicon() 已装好；兜底：副本缺失时从发布源安装一次
  const actual = fs.existsSync(file) ? file : source
  const bytes = fs.readFileSync(actual)
  const database = new (getSql().Database)(new Uint8Array(bytes))
  try {
    const versionRows = database.exec("SELECT value FROM meta WHERE key = 'version'")
    const version = String(versionRows[0]?.values?.[0]?.[0] ?? '')
    if (!version) throw new Error(`内置词典数据库缺少 meta.version：${actual}`)

    // 兼容还没有 icon 列的旧词典库
    const columns = (database.exec('PRAGMA table_info(terms)')[0]?.values ?? []).map((row) => String(row[1]))
    const iconExpr = columns.includes('icon') ? "COALESCE(icon, '')" : "''"
    const termRows = database.exec(`SELECT id, term, label, category, note, ${iconExpr} FROM terms ORDER BY term`)
    const terms: BundledTerm[] = (termRows[0]?.values ?? []).map((row) => ({
      id: Number(row[0]),
      term: String(row[1]),
      label: String(row[2]),
      category: String(row[3]) as TermCategory,
      note: String(row[4] ?? ''),
      icon: String(row[5] ?? ''),
    }))
    if (terms.length === 0) throw new Error(`内置词典数据库没有词条：${actual}`)

    cache = { version, path: actual, terms }
    return cache
  } finally {
    database.close()
  }
}

/** 清空词典缓存（覆盖安装后调用） */
export function clearBundledLexiconCache(): void {
  cache = null
}
