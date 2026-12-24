/**
 * SQLite 数据层（sql.js / WASM 实现）。
 * 纯 JS，无原生模块：Windows / macOS / Linux 均可直接打包，无 ABI 与杀软误报问题。
 * 数据文件写入 Electron userData 目录，卸载时随应用数据清理。
 */
import { type Database as SqlJsDatabase } from 'sql.js'
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { CORE_TECH } from './tech-lexicon'
import { initSql } from './sql'
import { installBundledLexicon, loadBundledLexicon } from './bundled-lexicon'
import { INDEXABLE_DOC_TYPES } from './documents'
import { isIgnoredByRules, parseIgnoreRules } from './ignore-rules'
import type { AgentEvent, AppAnalysis, ChatMessage, Conversation, ConversationConfig, DocumentInfo, KnowledgeBase, ModelConfig, Skill, TermCategory, TermDictionary, TermEntry, TermOccurrence } from '../shared/types'

let database: SqlJsDatabase | null = null
let dbPath = ''

/** 必须在 app.whenReady() 后、注册 IPC 前调用一次 */
export async function initDb(): Promise<void> {
  if (database) return
  const SQL = await initSql()
  // 每次启动先把工程内置词典库整体覆盖到用户目录的 lexicon 子库；
  // 用户库 indekkusu.db 不受影响（知识库/会话/用户词典都在里面）。
  try {
    installBundledLexicon()
  } catch (error) {
    console.error('内置词典库安装失败：', error)
  }
  const dir = app.getPath('userData')
  fs.mkdirSync(dir, { recursive: true })
  dbPath = path.join(dir, 'indekkusu.db')

  if (fs.existsSync(dbPath)) {
    const bytes = fs.readFileSync(dbPath)
    database = new SQL.Database(new Uint8Array(bytes))
  } else {
    database = new SQL.Database()
  }
  migrate()
  persist()
}

function persist(): void {
  if (!database || !dbPath) return
  const bytes = database.export()
  fs.writeFileSync(dbPath, Buffer.from(bytes))
}

export function getDb(): SqlJsDatabase {
  if (!database) throw new Error('数据库尚未初始化')
  return database
}

/** SQLite 文件真实路径（供界面展示 / 在文件管理器中定位） */
export function getDbPath(): string {
  return dbPath || path.join(app.getPath('userData'), 'indekkusu.db')
}

function migrate(): void {
  getDb().run(`
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS model_configs (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      base_url    TEXT NOT NULL,
      api_key     TEXT NOT NULL,
      model       TEXT NOT NULL,
      temperature REAL  NOT NULL DEFAULT 0.7,
      max_tokens  INTEGER NOT NULL DEFAULT 2048,
      is_active   INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS knowledge_bases (
      id           TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      description  TEXT NOT NULL DEFAULT '',
      source_type  TEXT NOT NULL DEFAULT 'manual',
      source_path  TEXT NOT NULL DEFAULT '',
      source_meta  TEXT NOT NULL DEFAULT '',
      ignore_rules TEXT NOT NULL DEFAULT '',
      created_at   TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS documents (
      id         TEXT PRIMARY KEY,
      kb_id      TEXT NOT NULL,
      name       TEXT NOT NULL,
      rel_path   TEXT NOT NULL DEFAULT '',
      type       TEXT NOT NULL,
      size       INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_documents_kb ON documents(kb_id);
    CREATE TABLE IF NOT EXISTS chunks (
      id          TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      kb_id       TEXT NOT NULL,
      ordinal     INTEGER NOT NULL,
      content     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chunks_kb  ON chunks(kb_id);
    CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(document_id);
    CREATE TABLE IF NOT EXISTS conversations (
      id         TEXT PRIMARY KEY,
      kb_id      TEXT NOT NULL,
      title      TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      model_id   TEXT NOT NULL DEFAULT '',
      kb_ids     TEXT NOT NULL DEFAULT '[]',
      work_dir   TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS messages (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role            TEXT NOT NULL,
      content         TEXT NOT NULL,
      refs            TEXT NOT NULL DEFAULT '[]',
      events          TEXT NOT NULL DEFAULT '[]',
      attachments     TEXT NOT NULL DEFAULT '[]',
      created_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
    CREATE TABLE IF NOT EXISTS app_analyses (
      app_id     TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      payload    TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS terms (
      id          TEXT PRIMARY KEY,
      dictionary  TEXT NOT NULL DEFAULT 'user',
      term        TEXT NOT NULL,
      label       TEXT NOT NULL,
      category    TEXT NOT NULL DEFAULT 'other',
      note        TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      UNIQUE(dictionary, term)
    );
    CREATE TABLE IF NOT EXISTS term_occurrences (
      id            TEXT PRIMARY KEY,
      term_id       TEXT NOT NULL,
      kb_id         TEXT NOT NULL,
      kb_name       TEXT NOT NULL DEFAULT '',
      document_id   TEXT NOT NULL,
      document_name TEXT NOT NULL DEFAULT '',
      path          TEXT NOT NULL DEFAULT '',
      chunk_id      TEXT NOT NULL DEFAULT '',
      ordinal       INTEGER NOT NULL DEFAULT 0,
      snippet       TEXT NOT NULL DEFAULT '',
      count         INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_term_occ_term ON term_occurrences(term_id);
    CREATE INDEX IF NOT EXISTS idx_term_occ_doc  ON term_occurrences(document_id);
    CREATE TABLE IF NOT EXISTS skills (
      id           TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      description  TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL DEFAULT '',
      enabled      INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      source       TEXT NOT NULL DEFAULT 'manual',
      package_path TEXT NOT NULL DEFAULT '',
      files        TEXT NOT NULL DEFAULT '[]',
      source_url   TEXT NOT NULL DEFAULT '',
      kb_id        TEXT NOT NULL DEFAULT '',
      kb_doc_count INTEGER NOT NULL DEFAULT 0
    );
  `)
  // 已有数据库平滑迁移：技能补文件包相关列
  const skillCols = new Set(all("SELECT name FROM pragma_table_info('skills')").map((r) => r.name))
  if (!skillCols.has('source')) runRaw("ALTER TABLE skills ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'")
  if (!skillCols.has('package_path')) runRaw("ALTER TABLE skills ADD COLUMN package_path TEXT NOT NULL DEFAULT ''")
  if (!skillCols.has('files')) runRaw("ALTER TABLE skills ADD COLUMN files TEXT NOT NULL DEFAULT '[]'")
  if (!skillCols.has('source_url')) runRaw("ALTER TABLE skills ADD COLUMN source_url TEXT NOT NULL DEFAULT ''")
  if (!skillCols.has('kb_id')) runRaw("ALTER TABLE skills ADD COLUMN kb_id TEXT NOT NULL DEFAULT ''")
  if (!skillCols.has('kb_doc_count')) runRaw("ALTER TABLE skills ADD COLUMN kb_doc_count INTEGER NOT NULL DEFAULT 0")
  // 已有数据库平滑迁移：给 knowledge_bases 补齐来源相关列
  const kbCols = new Set(
    all("SELECT name FROM pragma_table_info('knowledge_bases')").map((r) => r.name),
  )
  if (!kbCols.has('source_type')) runRaw("ALTER TABLE knowledge_bases ADD COLUMN source_type TEXT NOT NULL DEFAULT 'manual'")
  if (!kbCols.has('source_path')) runRaw("ALTER TABLE knowledge_bases ADD COLUMN source_path TEXT NOT NULL DEFAULT ''")
  if (!kbCols.has('source_meta')) runRaw("ALTER TABLE knowledge_bases ADD COLUMN source_meta TEXT NOT NULL DEFAULT ''")
  // 知识库忽略规则（gitignore 风格，逐行文本）
  if (!kbCols.has('ignore_rules')) runRaw("ALTER TABLE knowledge_bases ADD COLUMN ignore_rules TEXT NOT NULL DEFAULT ''")
  // 文档相对路径：供忽略规则按路径匹配；历史文档为空，回退用文件名匹配
  const docCols = new Set(all("SELECT name FROM pragma_table_info('documents')").map((r) => r.name))
  if (!docCols.has('rel_path')) runRaw("ALTER TABLE documents ADD COLUMN rel_path TEXT NOT NULL DEFAULT ''")
  // 会话配置：模型 / 多知识库 / 工作目录
  const convCols = new Set(
    all("SELECT name FROM pragma_table_info('conversations')").map((r) => r.name),
  )
  if (!convCols.has('model_id')) runRaw("ALTER TABLE conversations ADD COLUMN model_id TEXT NOT NULL DEFAULT ''")
  if (!convCols.has('kb_ids')) runRaw("ALTER TABLE conversations ADD COLUMN kb_ids TEXT NOT NULL DEFAULT '[]'")
  if (!convCols.has('work_dir')) runRaw("ALTER TABLE conversations ADD COLUMN work_dir TEXT NOT NULL DEFAULT ''")
  if (!convCols.has('skill_ids')) runRaw("ALTER TABLE conversations ADD COLUMN skill_ids TEXT NOT NULL DEFAULT '[]'")
  // 消息运行事件（工具调用等）
  const msgCols = new Set(
    all("SELECT name FROM pragma_table_info('messages')").map((r) => r.name),
  )
  if (!msgCols.has('events')) runRaw("ALTER TABLE messages ADD COLUMN events TEXT NOT NULL DEFAULT '[]'")
  // 对话附件（文档文本 / 图片元信息；图片 dataUrl 落库时剥离以控制体积）
  if (!msgCols.has('attachments')) runRaw("ALTER TABLE messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'")
  // 术语字典分层：旧表 (UNIQUE(term) + origin/status) → 系统词典 / 用户词典双表结构
  // 只重建 terms，term_occurrences 通过保留的 id 继续关联；user 词典的行绝不会被系统词典同步改动
  const termCols = new Set(all("SELECT name FROM pragma_table_info('terms')").map((r) => r.name))
  if (termCols.has('origin') || termCols.has('status')) {
    const core = new Set(CORE_TECH.map((t) => t.term))
    const old = all('SELECT id, term, label, category, note, created_at, updated_at, status FROM terms')
    runRaw('BEGIN')
    try {
      runRaw(`CREATE TABLE terms_v2 (
        id          TEXT PRIMARY KEY,
        dictionary  TEXT NOT NULL DEFAULT 'user',
        term        TEXT NOT NULL,
        label       TEXT NOT NULL,
        category    TEXT NOT NULL DEFAULT 'other',
        note        TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL,
        UNIQUE(dictionary, term)
      )`)
      for (const r of old) {
        const status = String(r.status ?? 'confirmed')
        if (status === 'suggested' || status === 'ignored') continue // 自动建议/忽略的词不再保留
        const term = String(r.term).toLowerCase()
        const dictionary: TermDictionary = core.has(term) ? 'system' : 'user'
        runRaw(`INSERT OR IGNORE INTO terms_v2
          (id, dictionary, term, label, category, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
          [r.id, dictionary, term, r.label, r.category, r.note ?? '', r.created_at, r.updated_at])
      }
      runRaw('DROP TABLE terms')
      runRaw('ALTER TABLE terms_v2 RENAME TO terms')
      runRaw('COMMIT')
      persist()
    } catch (error) {
      runRaw('ROLLBACK')
      throw error
    }
  }
  // 索引必须在旧表重建完成后创建（旧表没有 dictionary 列）
  runRaw('CREATE INDEX IF NOT EXISTS idx_terms_dictionary ON terms(dictionary)')
  migrateSystemTermsToBundledLexicon()
  persist()
}

/**
 * 拆分迁移：旧版本把 system 词条写在用户库里，现在系统词典的唯一来源是 lexicon 子库。
 * 这里删除用户库残留的 system 行，并把它们的出处 term_id 迁到稳定 id（sys:<term>），
 * 使出处在两库拆分后仍能按 term 关联到系统词条。user 行与用户词典内容一律不动。
 */
function migrateSystemTermsToBundledLexicon(): void {
  const legacy = all("SELECT id, term FROM terms WHERE dictionary = 'system'")
  if (legacy.length === 0) return
  let bundledWords: Set<string>
  try {
    bundledWords = new Set(loadBundledLexicon().terms.map((t) => t.term))
  } catch (error) {
    // 词典库读不到时不能贸然删 system 行（会导致出处孤立），留到下次启动
    console.error('内置词典库读取失败，跳过 system 行迁移：', error)
    return
  }
  runRaw('BEGIN')
  try {
    for (const row of legacy) {
      const id = String(row.id)
      // 内置库仍收录该词：出处改挂到稳定的 sys:<term>；内置库已删除该词：出处一并删除
      if (bundledWords.has(String(row.term))) {
        runRaw('UPDATE term_occurrences SET term_id = ? WHERE term_id = ?', [systemTermId(String(row.term)), id])
      } else {
        runRaw('DELETE FROM term_occurrences WHERE term_id = ?', [id])
      }
      runRaw('DELETE FROM terms WHERE id = ?', [id])
    }
    runRaw('COMMIT')
    persist()
  } catch (error) {
    runRaw('ROLLBACK')
    throw error
  }
}

/** 系统词条的稳定 id：带 sys: 前缀，避免与用户库的 uuid 冲突，便于按 id 路由到词库 */
function systemTermId(term: string): string {
  return `sys:${term}`
}

function isSystemTermId(id: string): boolean {
  return id.startsWith('sys:')
}

function all(sql: string, params: unknown[] = []): Record<string, any>[] {
  const stmt = getDb().prepare(sql)
  try {
    stmt.bind(params as any[])
    const rows: Record<string, any>[] = []
    while (stmt.step()) rows.push(stmt.getAsObject() as Record<string, any>)
    return rows
  } finally {
    stmt.free()
  }
}

function get(sql: string, params: unknown[] = []): Record<string, any> | null {
  return all(sql, params)[0] ?? null
}

/** 事务内部使用：不立即导出（事务未提交时 SQLite 会拒绝 export） */
function runRaw(sql: string, params: unknown[] = []): void {
  getDb().run(sql, params as any[])
}

function run(sql: string, params: unknown[] = []): void {
  runRaw(sql, params)
  persist()
}

const now = () => new Date().toISOString()

/* ------------------------------- 通用设置 ------------------------------- */

export function getSetting(key: string): string | null {
  const row = get('SELECT value FROM settings WHERE key = ?', [key])
  return row?.value ?? null
}

export function setSetting(key: string, value: string): void {
  run(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value],
  )
}

/* ------------------------------- 模型配置 ------------------------------- */

export function listModels(): ModelConfig[] {
  return all('SELECT * FROM model_configs ORDER BY created_at ASC').map((r) => ({
    id: r.id,
    name: r.name,
    baseUrl: r.base_url,
    apiKey: r.api_key,
    model: r.model,
    temperature: r.temperature,
    maxTokens: r.max_tokens,
    isActive: !!r.is_active,
    createdAt: r.created_at,
  }))
}

function toModel(r: Record<string, any>): ModelConfig {
  return {
    id: r.id,
    name: r.name,
    baseUrl: r.base_url,
    apiKey: r.api_key,
    model: r.model,
    temperature: r.temperature,
    maxTokens: r.max_tokens,
    isActive: !!r.is_active,
    createdAt: r.created_at,
  }
}

export function getActiveModel(): ModelConfig | null {
  const r = get('SELECT * FROM model_configs WHERE is_active = 1 LIMIT 1')
  return r ? toModel(r) : null
}

/** 会话可独立指定模型（不再依赖全局激活模型） */
export function getModel(id: string): ModelConfig | null {
  if (!id) return null
  const r = get('SELECT * FROM model_configs WHERE id = ?', [id])
  return r ? toModel(r) : null
}

export function saveModel(cfg: Omit<ModelConfig, 'id' | 'createdAt'> & { id?: string }): ModelConfig {
  const id = cfg.id || randomUUID()
  const existing = get('SELECT created_at FROM model_configs WHERE id = ?', [id])
  const createdAt = existing?.created_at ?? now()
  if (cfg.isActive) run('UPDATE model_configs SET is_active = 0')
  run(
    `INSERT INTO model_configs (id, name, base_url, api_key, model, temperature, max_tokens, is_active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name=excluded.name, base_url=excluded.base_url, api_key=excluded.api_key,
       model=excluded.model, temperature=excluded.temperature,
       max_tokens=excluded.max_tokens, is_active=excluded.is_active`,
    [id, cfg.name, cfg.baseUrl, cfg.apiKey, cfg.model, cfg.temperature, cfg.maxTokens, cfg.isActive ? 1 : 0, createdAt],
  )
  return { ...cfg, id, createdAt }
}

export function deleteModel(id: string): void {
  run('DELETE FROM model_configs WHERE id = ?', [id])
}

export function setActiveModel(id: string): void {
  runRaw('BEGIN')
  try {
    runRaw('UPDATE model_configs SET is_active = 0')
    runRaw('UPDATE model_configs SET is_active = 1 WHERE id = ?', [id])
    runRaw('COMMIT')
    persist()
  } catch (error) {
    runRaw('ROLLBACK')
    throw error
  }
}

/* ------------------------------- 知识库 ------------------------------- */

/** 单个知识库查询（不存在时返回 null） */
export function getKnowledgeBase(id: string): KnowledgeBase | null {
  const rows = all(
    `SELECT k.*, COUNT(d.id) AS doc_count
     FROM knowledge_bases k LEFT JOIN documents d ON d.kb_id = k.id
     WHERE k.id = ? GROUP BY k.id`,
    [id],
  )
  if (rows.length === 0) return null
  const r = rows[0]
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    sourceType: r.source_type ?? 'manual',
    sourcePath: r.source_path ?? '',
    sourceMeta: r.source_meta ?? '',
    ignoreRules: r.ignore_rules ?? '',
    createdAt: r.created_at,
    docCount: r.doc_count,
  }
}

export function listKnowledgeBases(): KnowledgeBase[] {
  return all(`
    SELECT k.*, COUNT(d.id) AS doc_count
    FROM knowledge_bases k LEFT JOIN documents d ON d.kb_id = k.id
    GROUP BY k.id ORDER BY k.created_at ASC
  `).map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    sourceType: r.source_type ?? 'manual',
    sourcePath: r.source_path ?? '',
    sourceMeta: r.source_meta ?? '',
    ignoreRules: r.ignore_rules ?? '',
    createdAt: r.created_at,
    docCount: r.doc_count,
  }))
}

export function createKnowledgeBase(
  name: string,
  description = '',
  sourceType: KnowledgeBase['sourceType'] = 'manual',
  sourcePath = '',
  sourceMeta = '',
): KnowledgeBase {
  const item: KnowledgeBase = {
    id: randomUUID(), name, description,
    sourceType, sourcePath, sourceMeta,
    createdAt: now(), docCount: 0,
  }
  run(
    `INSERT INTO knowledge_bases (id, name, description, source_type, source_path, source_meta, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [item.id, item.name, item.description, sourceType, sourcePath, sourceMeta, item.createdAt],
  )
  return item
}

export function updateKnowledgeBaseSource(
  id: string,
  sourceType: KnowledgeBase['sourceType'],
  sourcePath: string,
  sourceMeta: string,
): void {
  run('UPDATE knowledge_bases SET source_type = ?, source_path = ?, source_meta = ? WHERE id = ?',
    [sourceType, sourcePath, sourceMeta, id])
}

export function deleteKnowledgeBase(id: string): void {
  runRaw('BEGIN')
  try {
    runRaw('DELETE FROM chunks WHERE kb_id = ?', [id])
    runRaw('DELETE FROM documents WHERE kb_id = ?', [id])
    runRaw('DELETE FROM knowledge_bases WHERE id = ?', [id])
    runRaw('COMMIT')
    persist()
  } catch (error) {
    runRaw('ROLLBACK')
    throw error
  }
}

export function renameKnowledgeBase(id: string, name: string, description: string): void {
  run('UPDATE knowledge_bases SET name = ?, description = ? WHERE id = ?', [name, description, id])
}

/** 读取知识库的忽略规则（逐行文本） */
export function getIgnoreRules(kbId: string): string {
  const row = get('SELECT ignore_rules FROM knowledge_bases WHERE id = ?', [kbId])
  return row?.ignore_rules ?? ''
}

/** 保存知识库的忽略规则 */
export function setIgnoreRules(kbId: string, rules: string): void {
  run('UPDATE knowledge_bases SET ignore_rules = ? WHERE id = ?', [rules, kbId])
}

/** 返回当前规则会命中的文档（名 + 相对路径 + 分块数），供 UI 预览"哪些文档被忽略" */
export function getIgnoredDocuments(kbId: string): Array<{ name: string; relPath: string; chunkCount: number }> {
  const rules = ignoreRulesFor(kbId)
  if (rules.length === 0) return []
  const rows = all(`
    SELECT d.name AS name, d.rel_path AS relPath, COUNT(c.id) AS chunkCount
    FROM documents d LEFT JOIN chunks c ON c.document_id = d.id
    WHERE d.kb_id = ? GROUP BY d.id ORDER BY d.name
  `, [kbId])
  return rows
    .filter((r) => isIgnoredByRules(rules, r.relPath, r.name))
    .map((r) => ({ name: r.name, relPath: r.relPath ?? '', chunkCount: Number(r.chunkCount ?? 0) }))
}

/* ------------------------------- 文档 / 分块 ------------------------------- */

export function listDocuments(kbId: string): DocumentInfo[] {
  // 按当前已保存的忽略规则给每份文档打标，供列表展示「已忽略」标记
  const rules = parseIgnoreRules(getIgnoreRules(kbId))
  return all(`
    SELECT d.*, COUNT(c.id) AS chunk_count
    FROM documents d LEFT JOIN chunks c ON c.document_id = d.id
    WHERE d.kb_id = ? GROUP BY d.id ORDER BY d.created_at DESC
  `, [kbId]).map((r) => ({
    id: r.id,
    kbId: r.kb_id,
    name: r.name,
    relPath: r.rel_path ?? '',
    type: r.type,
    size: r.size,
    chunkCount: r.chunk_count,
    createdAt: r.created_at,
    ignored: rules.length > 0 && isIgnoredByRules(rules, r.rel_path ?? '', r.name),
  }))
}

/**
 * 批量入库：一个事务 + 一次落盘。
 * 代码工程动辄上千个文件，逐个 addDocumentWithChunks 会把整个数据库文件重写上千次，慢到不可用。
 */
export function addDocumentsBulk(
  kbId: string,
  items: Array<{ name: string; relPath?: string; type: string; size: number; chunks: string[] }>,
): DocumentInfo[] {
  const created: DocumentInfo[] = []
  if (items.length === 0) return created
  runRaw('BEGIN')
  try {
    for (const item of items) {
      const id = randomUUID()
      const createdAt = now()
      const relPath = item.relPath ?? ''
      runRaw('INSERT INTO documents (id, kb_id, name, rel_path, type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id, kbId, item.name, relPath, item.type, item.size, createdAt])
      for (let i = 0; i < item.chunks.length; i += 1) {
        runRaw('INSERT INTO chunks (id, document_id, kb_id, ordinal, content) VALUES (?, ?, ?, ?, ?)',
          [randomUUID(), id, kbId, i, item.chunks[i]])
      }
      created.push({ id, kbId, name: item.name, relPath, type: item.type, size: item.size, chunkCount: item.chunks.length, createdAt })
    }
    runRaw('COMMIT')
    persist()
  } catch (error) {
    runRaw('ROLLBACK')
    throw error
  }
  return created
}

export function addDocumentWithChunks(
  kbId: string,
  name: string,
  type: string,
  size: number,
  chunks: string[],
  relPath = '',
): DocumentInfo {
  const id = randomUUID()
  const createdAt = now()
  runRaw('BEGIN')
  try {
    runRaw('INSERT INTO documents (id, kb_id, name, rel_path, type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, kbId, name, relPath, type, size, createdAt])
    for (let i = 0; i < chunks.length; i += 1) {
      runRaw('INSERT INTO chunks (id, document_id, kb_id, ordinal, content) VALUES (?, ?, ?, ?, ?)',
        [randomUUID(), id, kbId, i, chunks[i]])
    }
    runRaw('COMMIT')
    persist()
  } catch (error) {
    runRaw('ROLLBACK')
    throw error
  }
  return { id, kbId, name, relPath, type, size, chunkCount: chunks.length, createdAt }
}

export function deleteDocument(id: string): void {
  runRaw('BEGIN')
  try {
    runRaw('DELETE FROM chunks WHERE document_id = ?', [id])
    runRaw('DELETE FROM documents WHERE id = ?', [id])
    runRaw('COMMIT')
    persist()
  } catch (error) {
    runRaw('ROLLBACK')
    throw error
  }
}

export interface ChunkRow {
  id: string
  documentId: string
  documentName: string
  content: string
  ordinal: number
}

/** 读取某知识库解析后的忽略规则（无规则返回空数组） */
function ignoreRulesFor(kbId: string) {
  return parseIgnoreRules(getIgnoreRules(kbId))
}

export function getChunksByKb(kbId: string): ChunkRow[] {
  // 只让 Markdown / Word / 源码文档进入检索索引与术语出处（与 INDEXABLE_DOC_TYPES 对齐）：
  // 仅历史遗留的其它类型（如 text）仍留在库里但不参与检索、扫描与图谱。
  const placeholders = INDEXABLE_DOC_TYPES.map(() => '?').join(',')
  const rows = all(`
    SELECT c.id, c.document_id AS documentId, d.name AS documentName, d.rel_path AS relPath, c.content, c.ordinal
    FROM chunks c JOIN documents d ON d.id = c.document_id
    WHERE c.kb_id = ? AND d.type IN (${placeholders}) ORDER BY d.name, c.ordinal
  `, [kbId, ...INDEXABLE_DOC_TYPES]) as unknown as Array<ChunkRow & { relPath?: string }>
  const rules = ignoreRulesFor(kbId)
  if (rules.length === 0) return rows.map(({ relPath: _rel, ...c }) => c)
  // 按忽略规则过滤：被忽略文档的分块不进索引、不进术语出处
  return rows
    .filter((r) => !isIgnoredByRules(rules, r.relPath, r.documentName))
    .map(({ relPath: _rel, ...c }) => c)
}

/** 向量检索召回后回填分块元数据（内容、所属文档名、段序） */
export function getChunksByIds(ids: string[]): ChunkRow[] {
  if (ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(',')
  return all(`
    SELECT c.id, c.document_id AS documentId, d.name AS documentName, c.content, c.ordinal
    FROM chunks c JOIN documents d ON d.id = c.document_id
    WHERE c.id IN (${placeholders})
  `, ids) as unknown as ChunkRow[]
}

/**
 * 导出用：读取知识库全部分块，保留文档相对路径与类型。
 * 与 getChunksByKb 同样的过滤口径（可检索类型 − 忽略规则命中），
 * 但不丢 relPath，供「知识库转技能」时按原目录结构重建 references/。
 */
export function getChunksWithPathByKb(kbId: string): Array<ChunkRow & { relPath: string; type: string }> {
  const placeholders = INDEXABLE_DOC_TYPES.map(() => '?').join(',')
  const rows = all(`
    SELECT c.id, c.document_id AS documentId, d.name AS documentName, d.rel_path AS relPath,
           d.type AS type, c.content, c.ordinal
    FROM chunks c JOIN documents d ON d.id = c.document_id
    WHERE c.kb_id = ? AND d.type IN (${placeholders}) ORDER BY d.name, c.ordinal
  `, [kbId, ...INDEXABLE_DOC_TYPES]) as unknown as Array<ChunkRow & { relPath: string; type: string }>
  const rules = ignoreRulesFor(kbId)
  if (rules.length === 0) return rows
  return rows.filter((r) => !isIgnoredByRules(rules, r.relPath, r.documentName))
}

/** chunk 计数（参与检索的文档类型 − 被忽略规则命中的分块）：状态展示用 */
export function countChunksByKb(kbId: string): number {
  const placeholders = INDEXABLE_DOC_TYPES.map(() => '?').join(',')
  const rules = ignoreRulesFor(kbId)
  if (rules.length === 0) {
    const rows = all(`
      SELECT COUNT(*) AS n FROM chunks c JOIN documents d ON d.id = c.document_id
      WHERE c.kb_id = ? AND d.type IN (${placeholders})
    `, [kbId, ...INDEXABLE_DOC_TYPES])
    return Number(rows[0]?.n ?? 0)
  }
  // 有规则时逐文档统计（忽略 glob 无法下推到 SQL）：按 rel_path + name 判定
  const rows = all(`
    SELECT d.id AS docId, d.name AS name, d.rel_path AS relPath, COUNT(c.id) AS n
    FROM chunks c JOIN documents d ON d.id = c.document_id
    WHERE c.kb_id = ? AND d.type IN (${placeholders}) GROUP BY d.id
  `, [kbId, ...INDEXABLE_DOC_TYPES])
  return rows.reduce((sum, r) =>
    sum + (isIgnoredByRules(rules, r.relPath, r.name) ? 0 : Number(r.n ?? 0)), 0)
}

/* ------------------------------- 技能 ------------------------------- */

/** 技能包统一存放在 userData/skills/<id>/ 下 */
export function getSkillsRoot(): string {
  return path.join(app.getPath('userData'), 'skills')
}

/** 只允许删除 skills 根目录下的子目录，防止误删其他路径 */
export function removeSkillPackageDir(dir: string): void {
  try {
    const root = path.resolve(getSkillsRoot())
    const target = path.resolve(dir)
    if (target === root || !target.startsWith(root + path.sep)) return
    fs.rmSync(target, { recursive: true, force: true })
  } catch (error) {
    console.error('清理技能包目录失败：', error)
  }
}

function toSkill(r: Record<string, any>): Skill {
  let files: string[] = []
  try { files = JSON.parse(r.files || '[]') } catch { files = [] }
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? '',
    instructions: r.instructions ?? '',
    enabled: Number(r.enabled) === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    source: r.source === 'package' || r.source === 'kb' ? r.source : 'manual',
    packagePath: r.package_path ?? '',
    files,
    sourceUrl: r.source_url ?? '',
    kbId: r.kb_id ?? '',
    kbDocCount: Number(r.kb_doc_count ?? 0),
  }
}

export function listSkills(): Skill[] {
  return all('SELECT * FROM skills ORDER BY enabled DESC, name COLLATE NOCASE ASC').map(toSkill)
}

export function getSkill(id: string): Skill | null {
  const row = get('SELECT * FROM skills WHERE id = ?', [id])
  return row ? toSkill(row) : null
}

export function getSkillByName(name: string): Skill | null {
  const row = get('SELECT * FROM skills WHERE name = ? COLLATE NOCASE', [name])
  return row ? toSkill(row) : null
}

/** 新增或更新技能；同名（忽略大小写）不允许重复 */
export function saveSkill(input: {
  id?: string
  name: string
  description?: string
  instructions: string
  enabled?: boolean
  /** 文件包导入时带上；手写技能不传 */
  source?: 'manual' | 'package' | 'kb'
  packagePath?: string
  files?: string[]
  sourceUrl?: string
  kbId?: string
  kbDocCount?: number
}): Skill {
  const name = input.name.trim()
  if (!name) throw new Error('技能名称不能为空')
  const instructions = input.instructions.trim()
  if (!instructions) throw new Error('技能指令不能为空')
  const duplicate = getSkillByName(name)
  if (duplicate && duplicate.id !== input.id) throw new Error(`已存在同名技能「${name}」`)

  const existing = input.id ? getSkill(input.id) : null
  const id = existing?.id ?? randomUUID()
  const stamp = now()
  const description = (input.description ?? existing?.description ?? '').trim()
  const enabled = input.enabled ?? existing?.enabled ?? true
  const source = input.source ?? existing?.source ?? 'manual'
  const packagePath = input.packagePath ?? existing?.packagePath ?? ''
  const files = input.files ?? existing?.files ?? []
  const sourceUrl = input.sourceUrl ?? existing?.sourceUrl ?? ''
  const kbId = input.kbId ?? existing?.kbId ?? ''
  const kbDocCount = input.kbDocCount ?? existing?.kbDocCount ?? 0
  if (existing) {
    run(`UPDATE skills SET name=?, description=?, instructions=?, enabled=?, updated_at=?,
         source=?, package_path=?, files=?, source_url=?, kb_id=?, kb_doc_count=? WHERE id=?`,
      [name, description, instructions, enabled ? 1 : 0, stamp,
        source, packagePath, JSON.stringify(files), sourceUrl, kbId, kbDocCount, id])
  } else {
    run(`INSERT INTO skills (id, name, description, instructions, enabled, created_at, updated_at, source, package_path, files, source_url, kb_id, kb_doc_count)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, name, description, instructions, enabled ? 1 : 0, stamp, stamp,
        source, packagePath, JSON.stringify(files), sourceUrl, kbId, kbDocCount])
  }
  return getSkill(id)!
}

export function deleteSkill(id: string): void {
  const existing = getSkill(id)
  run('DELETE FROM skills WHERE id = ?', [id])
  // 文件包技能：连同应用数据目录里的包目录一起删掉，避免残留
  if (existing?.packagePath) removeSkillPackageDir(existing.packagePath)
}

export function setSkillEnabled(id: string, enabled: boolean): Skill {
  const existing = getSkill(id)
  if (!existing) throw new Error('技能不存在')
  run('UPDATE skills SET enabled = ?, updated_at = ? WHERE id = ?', [enabled ? 1 : 0, now(), id])
  return getSkill(id)!
}

/* ------------------------------- 会话 / 消息 ------------------------------- */

function toConversation(r: Record<string, any>): Conversation {
  let kbIds: string[] = []
  try { kbIds = JSON.parse(r.kb_ids || '[]') } catch { kbIds = [] }
  let skillIds: string[] = []
  try { skillIds = JSON.parse(r.skill_ids || '[]') } catch { skillIds = [] }
  return {
    id: r.id,
    kbId: r.kb_id,
    title: r.title,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    modelId: r.model_id ?? '',
    kbIds,
    workDir: r.work_dir ?? '',
    skillIds,
  }
}

export function listConversations(kbId: string): Conversation[] {
  return all('SELECT * FROM conversations WHERE kb_id = ? ORDER BY updated_at DESC', [kbId]).map(toConversation)
}

/** 对话页需要看到全部会话（多知识库会话不再绑定单一 kb_id） */
export function listAllConversations(): Conversation[] {
  return all('SELECT * FROM conversations ORDER BY updated_at DESC').map(toConversation)
}

export function createConversation(kbId: string, title = '新对话', config?: Partial<ConversationConfig>): Conversation {
  const t = now()
  const kbIds = config?.kbIds ?? (kbId ? [kbId] : [])
  const item: Conversation = {
    id: randomUUID(),
    kbId: kbId || kbIds[0] || '',
    title,
    createdAt: t,
    updatedAt: t,
    modelId: config?.modelId ?? '',
    kbIds,
    workDir: config?.workDir ?? '',
    skillIds: config?.skillIds ?? [],
  }
  run(
    `INSERT INTO conversations (id, kb_id, title, created_at, updated_at, model_id, kb_ids, work_dir, skill_ids)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [item.id, item.kbId, item.title, item.createdAt, item.updatedAt,
      item.modelId, JSON.stringify(item.kbIds), item.workDir, JSON.stringify(item.skillIds)],
  )
  return item
}

export function updateConversationConfig(id: string, config: ConversationConfig): void {
  run(
    'UPDATE conversations SET model_id = ?, kb_ids = ?, work_dir = ?, kb_id = ?, skill_ids = ? WHERE id = ?',
    [config.modelId, JSON.stringify(config.kbIds), config.workDir, config.kbIds[0] ?? '',
      JSON.stringify(config.skillIds ?? []), id],
  )
}

export function deleteConversation(id: string): void {
  runRaw('BEGIN')
  try {
    runRaw('DELETE FROM messages WHERE conversation_id = ?', [id])
    runRaw('DELETE FROM conversations WHERE id = ?', [id])
    runRaw('COMMIT')
    persist()
  } catch (error) {
    runRaw('ROLLBACK')
    throw error
  }
}

export function renameConversation(id: string, title: string): void {
  run('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?', [title, now(), id])
}

function touchConversation(id: string): void {
  run('UPDATE conversations SET updated_at = ? WHERE id = ?', [now(), id])
}

export function listMessages(conversationId: string): ChatMessage[] {
  return all('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC', [conversationId])
    .map((r) => ({
      id: r.id,
      conversationId: r.conversation_id,
      role: r.role,
      content: r.content,
      refs: JSON.parse(r.refs || '[]'),
      events: JSON.parse(r.events || '[]') as AgentEvent[],
      attachments: JSON.parse(r.attachments || '[]'),
      createdAt: r.created_at,
    }))
}

/** 落库前剥离图片 dataUrl（体积大），仅保留展示所需的元信息 */
function stripAttachmentData(attachments: ChatMessage['attachments']): ChatMessage['attachments'] {
  if (!attachments?.length) return attachments
  return attachments.map((a) => (a.kind === 'image' ? { ...a, dataUrl: undefined } : a))
}

export function addMessage(
  conversationId: string,
  role: string,
  content: string,
  refs: unknown[] = [],
  events: AgentEvent[] = [],
  attachments: ChatMessage['attachments'] = [],
): ChatMessage {
  const item: ChatMessage = {
    id: randomUUID(),
    conversationId,
    role: role as ChatMessage['role'],
    content,
    refs: refs as ChatMessage['refs'],
    events,
    attachments,
    createdAt: now(),
  }
  const storedAttachments = stripAttachmentData(attachments)
  runRaw('BEGIN')
  try {
    runRaw('INSERT INTO messages (id, conversation_id, role, content, refs, events, attachments, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [item.id, conversationId, role, content, JSON.stringify(refs), JSON.stringify(events), JSON.stringify(storedAttachments), item.createdAt])
    runRaw('COMMIT')
    persist()
  } catch (error) {
    runRaw('ROLLBACK')
    throw error
  }
  touchConversation(conversationId)
  return item
}

export function clearMessages(conversationId: string): void {
  run('DELETE FROM messages WHERE conversation_id = ?', [conversationId])
}

/* ---------------------------- 应用分析缓存 ---------------------------- */

/** 分析结果按 appId 缓存，避免重复消耗模型 token 与网络请求 */
export function getAppAnalysis(appId: string): AppAnalysis | null {
  const row = get('SELECT payload FROM app_analyses WHERE app_id = ?', [appId])
  if (!row) return null
  try { return JSON.parse(row.payload) as AppAnalysis } catch { return null }
}

export function listAppAnalyses(): AppAnalysis[] {
  return all('SELECT payload FROM app_analyses').flatMap((r) => {
    try { return [JSON.parse(r.payload) as AppAnalysis] } catch { return [] }
  })
}

export function saveAppAnalysis(analysis: AppAnalysis): void {
  run(
    `INSERT INTO app_analyses (app_id, name, payload, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(app_id) DO UPDATE SET name=excluded.name, payload=excluded.payload, updated_at=excluded.updated_at`,
    [analysis.appId, analysis.name, JSON.stringify(analysis), now()],
  )
}

export function deleteAppAnalysis(appId: string): void {
  run('DELETE FROM app_analyses WHERE app_id = ?', [appId])
}

export function clearAppAnalyses(): void {
  run('DELETE FROM app_analyses')
}

/* ------------------------------ 术语字典 ------------------------------ */

function mapTerm(row: Record<string, any>): TermEntry {
  return {
    id: row.id,
    term: row.term,
    label: row.label,
    category: row.category as TermCategory,
    dictionary: row.dictionary as TermDictionary,
    note: row.note ?? '',
    // 用户库没有 icon 列时为空；系统词条的图标在 allTermEntries() 里从词典子库补上
    icon: String(row.icon ?? ''),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    docCount: Number(row.doc_count ?? 0),
    hitCount: Number(row.hit_count ?? 0),
  }
}

const TERM_SELECT = `
  SELECT t.*,
    (SELECT COUNT(*) FROM term_occurrences o WHERE o.term_id = t.id) AS doc_count,
    (SELECT COALESCE(SUM(o.count), 0) FROM term_occurrences o WHERE o.term_id = t.id) AS hit_count
  FROM terms t
`

/** 全部词条：用户库 user 行 + lexicon 子库 system 行 */
export function listTerms(dictionary?: TermDictionary): TermEntry[] {
  let terms = allTermEntries()
  if (dictionary) terms = terms.filter((t) => t.dictionary === dictionary)
  terms = withSystemStats(terms)
  return terms.sort((a, b) => a.dictionary.localeCompare(b.dictionary) || a.term.localeCompare(b.term))
}

export function getTerm(id: string): TermEntry | null {
  if (isSystemTermId(id)) {
    return listTerms('system').find((t) => t.id === id) ?? null
  }
  const row = get(`${TERM_SELECT} WHERE t.id = ?`, [id])
  return row ? mapTerm(row) : null
}

/** 按 (词典, 规范化词) 精确查重；同名词允许分别存在于系统词典与用户词典 */
export function getTermByWord(term: string, dictionary: TermDictionary = 'user'): TermEntry | null {
  if (dictionary === 'system') {
    return listTerms('system').find((t) => t.term === term) ?? null
  }
  const row = get(`${TERM_SELECT} WHERE t.term = ? AND t.dictionary = 'user'`, [term])
  return row ? mapTerm(row) : null
}

/** 新增或按 (词典, 规范化词) 更新；只写用户库的用户词典；返回词条（含聚合统计） */
export function saveTerm(input: {
  id?: string
  term: string
  label?: string
  category?: TermCategory
  dictionary?: TermDictionary
  note?: string
}): TermEntry {
  const term = input.term.trim().toLowerCase()
  if (!term) throw new Error('词条不能为空')
  if (input.dictionary === 'system' || (input.id && isSystemTermId(input.id))) {
    throw new Error('系统词典来自内置词典库，不能写入；如需自定义请在用户词典里添加')
  }
  const byId = input.id ? getTerm(input.id) : null
  const existing = getTermByWord(term, 'user') ?? byId
  const id = existing?.id ?? randomUUID()
  const stamp = now()
  const label = (input.label ?? existing?.label ?? input.term).trim() || term
  const category = input.category ?? existing?.category ?? 'other'
  const note = input.note ?? existing?.note ?? ''
  if (existing) {
    run('UPDATE terms SET term=?, label=?, category=?, note=?, updated_at=? WHERE id=?',
      [term, label, category, note, stamp, id])
  } else {
    run('INSERT INTO terms (id, dictionary, term, label, category, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
      [id, 'user', term, label, category, note, stamp, stamp])
  }
  return getTerm(id)!
}

/** 删除词条；系统词典是内置只读发布物，一律不允许删除 */
export function deleteTerm(id: string, _allowSystem = false): void {
  if (isSystemTermId(id)) {
    throw new Error('系统词典来自内置词典库，不能删除；如需自定义请在用户词典里添加')
  }
  const entry = getTerm(id)
  if (entry?.dictionary === 'system') {
    throw new Error('系统词典来自内置词典库，不能删除；如需自定义请在用户词典里添加')
  }
  runRaw('BEGIN')
  try {
    runRaw('DELETE FROM term_occurrences WHERE term_id = ?', [id])
    runRaw('DELETE FROM terms WHERE id = ?', [id])
    runRaw('COMMIT')
    persist()
  } catch (error) {
    runRaw('ROLLBACK')
    throw error
  }
}

/** 扫描后整体替换出处（一个词 × 一个文档一行） */
export function replaceTermOccurrences(rows: Omit<TermOccurrence, 'id'>[]): void {
  runRaw('BEGIN')
  try {
    runRaw('DELETE FROM term_occurrences')
    for (const r of rows) {
      runRaw(`INSERT INTO term_occurrences
        (id, term_id, kb_id, kb_name, document_id, document_name, path, chunk_id, ordinal, snippet, count)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [randomUUID(), r.termId, r.kbId, r.kbName, r.documentId, r.documentName,
          r.path, r.chunkId, r.ordinal, r.snippet, r.count])
    }
    runRaw('COMMIT')
    persist()
  } catch (error) {
    runRaw('ROLLBACK')
    throw error
  }
}

export function listTermOccurrences(termId?: string, limit?: number): TermOccurrence[] {
  // 系统词条的 term_id 是 sys:<term>，不在用户库 terms 表里；普通用户词条仍走 JOIN。
  // 再用 documents.type 过滤：仅历史遗留的其它类型（如 text）不参与检索，其出处也不该出现在图谱与详情里；源码文档正常参与。
  // 已按 count DESC 排序，limit 用于大库截断（几十万行整包读入内存会拖垮主进程）。
  const types = INDEXABLE_DOC_TYPES.map(() => '?').join(',')
  const select = `SELECT o.*, COALESCE(t.term, CASE WHEN o.term_id LIKE 'sys:%' THEN SUBSTR(o.term_id, 5) END, '') AS term
    FROM term_occurrences o LEFT JOIN terms t ON t.id = o.term_id
    JOIN documents d ON d.id = o.document_id `
  const sql = `${select} WHERE d.type IN (${types})${termId ? ' AND o.term_id = ?' : ''} ORDER BY o.count DESC, o.document_name${limit ? ` LIMIT ${Math.floor(limit)}` : ''}`
  const args = termId ? [...INDEXABLE_DOC_TYPES, termId] : [...INDEXABLE_DOC_TYPES]
  const rows = all(sql, args)
  return rows.map((r) => ({
    id: r.id,
    termId: r.term_id,
    term: r.term ?? '',
    kbId: r.kb_id,
    kbName: r.kb_name,
    documentId: r.document_id,
    documentName: r.document_name,
    path: r.path,
    chunkId: r.chunk_id,
    ordinal: Number(r.ordinal ?? 0),
    snippet: r.snippet ?? '',
    count: Number(r.count ?? 1),
  }))
}

/** 出处聚合统计（不出全表）：总数与覆盖文档数，几十万行时避免整包读入内存 */
export function termOccurrenceTotals(): { count: number; docs: number } {
  const types = INDEXABLE_DOC_TYPES.map(() => '?').join(',')
  const r = all(
    `SELECT COUNT(*) AS c, COUNT(DISTINCT o.document_id) AS d
     FROM term_occurrences o JOIN documents d ON d.id = o.document_id
     WHERE d.type IN (${types})`,
    [...INDEXABLE_DOC_TYPES],
  )
  return { count: Number(r[0]?.c ?? 0), docs: Number(r[0]?.d ?? 0) }
}

/* --------------------------- 双库词条合并层 --------------------------- */

/**
 * 系统词条来自 lexicon 子库（发布物，只读），用户词条来自用户库。
 * 上层接口（listTerms / getTerm / getTermByWord / getAllTermWords）保持原样：
 * 内部把两库合并成统一的 TermEntry 列表，id 用 sys:<term> 与 uuid 区分来源。
 */

/** 用户库词条 + lexicon 子库词条，各自映射为 TermEntry 后合并 */
function allTermEntries(): TermEntry[] {
  const userRows = all(`${TERM_SELECT} WHERE t.dictionary = 'user'`)
  const userTerms = (userRows as Record<string, any>[]).map(mapTerm)
  let systemTerms: TermEntry[] = []
  try {
    const lexicon = loadBundledLexicon()
    systemTerms = lexicon.terms.map((t) => ({
      id: systemTermId(t.term),
      term: t.term,
      label: t.label,
      category: t.category,
      dictionary: 'system' as TermDictionary,
      note: t.note,
      icon: t.icon ?? '',
      createdAt: '',
      updatedAt: '',
      docCount: 0,
      hitCount: 0,
    }))
  } catch (error) {
    console.error('内置词典读取失败，系统词典暂时不可用：', error)
  }
  return [...userTerms, ...systemTerms]
}

/** 出处统计按 term_id 汇总，供系统词条（在另一库）补上 docCount / hitCount */
function termOccurrenceStats(): Map<string, { docCount: number; hitCount: number }> {
  const stats = new Map<string, { docCount: number; hitCount: number }>()
  for (const r of all('SELECT term_id, COUNT(*) AS docs, COALESCE(SUM(count), 0) AS hits FROM term_occurrences GROUP BY term_id')) {
    stats.set(String(r.term_id), { docCount: Number(r.docs), hitCount: Number(r.hits) })
  }
  return stats
}

/** 把 lexicon 子库的系统词条补上出处统计（用户词条已由 TERM_SELECT 聚合） */
function withSystemStats(terms: TermEntry[]): TermEntry[] {
  const systemIds = terms.filter((t) => t.dictionary === 'system').map((t) => t.id)
  if (systemIds.length === 0) return terms
  const stats = termOccurrenceStats()
  return terms.map((t) => {
    if (t.dictionary !== 'system') return t
    const s = stats.get(t.id) ?? { docCount: 0, hitCount: 0 }
    return { ...t, ...s }
  })
}

/** 全部词条都进入分词表；按词去重（系统/用户词典可能有同名词），按词长降序供最长匹配 */
export function getAllTermWords(): string[] {
  const words = new Set<string>()
  for (const row of all('SELECT DISTINCT term FROM terms')) words.add(String(row.term))
  try {
    for (const t of loadBundledLexicon().terms) words.add(t.term)
  } catch { /* 词典库不可用时使用用户库词条 */ }
  return [...words].sort((a, b) => b.length - a.length || a.localeCompare(b))
}
