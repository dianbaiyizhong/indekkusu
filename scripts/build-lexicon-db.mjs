/**
 * 生成/更新内置词典数据库：data/lexicon/indekkusu.db
 *
 * 用法：
 *   npm run lexicon:build              # 合并更新：保留已有手工词与 id，按词表刷新标签/类别
 *   npm run lexicon:build -- 5         # 升版本号，发布后客户端会同步系统词典
 *   npm run lexicon:build -- 5 --fresh # 从零重建（会丢掉直接改在 .db 里的手工词，慎用）
 *
 * 词条来源：src/main/tech-lexicon.ts。默认是「合并」而不是全量覆盖，
 * 因为发布者可能直接用 sqlite3 编辑这个 .db，重建不能把手工词冲掉。
 * 改动词条后必须升版本号，否则已安装客户端不会重新同步。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import initSqlJs from 'sql.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourceFile = path.join(root, 'src/main/tech-lexicon.ts')
const outputFile = path.join(root, 'data/lexicon/indekkusu.db')
const DEFAULT_VERSION = '4'
const fresh = process.argv.includes('--fresh')
const versionArg = process.argv.slice(2).find((arg) => !arg.startsWith('--'))

const SQL = await initSqlJs()

/** 读取已有库：版本 + 词条（含 id），用于合并而不是覆盖 */
function readExisting() {
  if (fresh || !fs.existsSync(outputFile)) return { version: null, terms: [] }
  try {
    const db = new SQL.Database(new Uint8Array(fs.readFileSync(outputFile)))
    try {
      const versionRows = db.exec("SELECT value FROM meta WHERE key = 'version'")
      const version = String(versionRows[0]?.values?.[0]?.[0] ?? '') || null
      let terms = []
      try {
        // 兼容还没有 icon 列的旧库
        let hasIcon = false
        try { hasIcon = db.exec("SELECT icon FROM terms LIMIT 1").length > 0 } catch { hasIcon = false }
        const termRows = db.exec(
          `SELECT id, term, label, category, note${hasIcon ? ", COALESCE(icon, '')" : ", ''"} FROM terms`,
        )
        terms = (termRows[0]?.values ?? []).map((row) => ({
          id: Number(row[0]),
          term: String(row[1]),
          label: String(row[2]),
          category: String(row[3]),
          note: String(row[4] ?? ''),
          icon: String(row[5] ?? ''),
        }))
      } catch {
        // 旧结构（没有 id 列）就当没有可保留的词条
      }
      return { version, terms }
    } finally {
      db.close()
    }
  } catch {
    return { version: null, terms: [] }
  }
}

/** 只在 id 合法且未被占用时复用，避免旧库损坏/sequence 错乱时插出重复主键 */
function reusableIds(terms) {
  const used = new Set()
  const ok = new Map()
  for (const t of terms) {
    if (!t.term || !Number.isInteger(t.id) || t.id <= 0 || used.has(t.id)) continue
    used.add(t.id)
    ok.set(t.term, t)
  }
  return ok
}

/** tech-lexicon.ts 是 TS，临时转译成 CJS 后取 KNOWN_TECH，避免脚本依赖构建产物 */
function loadKnownTech() {
  const source = fs.readFileSync(sourceFile, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: sourceFile,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  })
  const tempFile = path.join(os.tmpdir(), `indekkusu-lexicon-${process.pid}.cjs`)
  fs.writeFileSync(tempFile, outputText, 'utf8')
  try {
    const require = createRequire(import.meta.url)
    const mod = require(tempFile)
    if (!(mod.KNOWN_TECH instanceof Map)) throw new Error('tech-lexicon.ts 没有导出 KNOWN_TECH')
    return mod.KNOWN_TECH
  } finally {
    fs.rmSync(tempFile, { force: true })
  }
}

const existing = readExisting()
const version = versionArg || existing.version || DEFAULT_VERSION
const knownTech = loadKnownTech()
const existingByTerm = reusableIds(existing.terms)
const manualTerms = [...reusableIds(existing.terms.filter((t) => !knownTech.has(t.term))).values()]

const db = new SQL.Database()
try {
  db.run(`
    CREATE TABLE meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE terms (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      term     TEXT NOT NULL UNIQUE,
      label    TEXT NOT NULL,
      category TEXT NOT NULL,
      note     TEXT NOT NULL DEFAULT '',
      icon     TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX idx_terms_category ON terms(category);
  `)
  db.run('INSERT INTO meta (key, value) VALUES (?, ?)', ['version', version])
  db.run('INSERT INTO meta (key, value) VALUES (?, ?)', ['source', 'src/main/tech-lexicon.ts'])
  db.run('INSERT INTO meta (key, value) VALUES (?, ?)', ['generated_at', new Date().toISOString()])

  const insert = db.prepare('INSERT INTO terms (id, term, label, category, note, icon) VALUES (?, ?, ?, ?, ?, ?)')
  try {
    // 词表里的词：保留已有 id / note / icon，刷新 label/category（让 tech-lexicon 改动生效）
    for (const [term, meta] of knownTech) {
      const old = existingByTerm.get(term)
      insert.run([
        old?.id ?? null,
        term,
        meta.label,
        meta.category,
        old?.note || '内置词典数据库',
        old?.icon || '',
      ])
    }
    // 词表里没有、但发布者直接写进 DB 的词：原样保留，绝不冲掉
    for (const t of manualTerms) {
      insert.run([t.id, t.term, t.label, t.category, t.note, t.icon || ''])
    }
  } finally {
    insert.free()
  }

  const iconCount = db.exec("SELECT COUNT(*) FROM terms WHERE icon <> ''")[0]?.values?.[0]?.[0] ?? 0
  db.run('INSERT INTO meta (key, value) VALUES (?, ?)', ['icon_count', String(iconCount)])

  // 显式写入 id 后 sqlite_sequence 不会自动跟进，必须同步，否则后续 INSERT 会撞主键
  const maxIdRow = db.exec('SELECT COALESCE(MAX(id), 0) FROM terms')[0]?.values?.[0]?.[0]
  db.run('DELETE FROM sqlite_sequence WHERE name = ?', ['terms'])
  db.run('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)', ['terms', Number(maxIdRow ?? 0)])

  fs.mkdirSync(path.dirname(outputFile), { recursive: true })
  fs.writeFileSync(outputFile, Buffer.from(db.export()))
} finally {
  db.close()
}

const check = new SQL.Database(new Uint8Array(fs.readFileSync(outputFile)))
let integrity = ''
try {
  integrity = String(check.exec('PRAGMA integrity_check')[0]?.values?.[0]?.[0] ?? '')
} finally {
  check.close()
}

console.log(`内置词典已生成：${outputFile}`)
console.log(`版本：${version}　词表词条：${knownTech.size}　手工保留：${manualTerms.length}　完整性：${integrity}`)
if (!versionArg) console.log('提示：改动词条后请用 npm run lexicon:build -- <新版本号> 升版本，否则客户端不会同步。')
