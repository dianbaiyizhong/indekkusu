/**
 * MiniSearch 检索层。
 * 中文没有空格，默认分词会把整句当成一个 token，因此这里用 bigram（二元分词）+ 英文单词混合分词。
 * 索引按知识库缓存在内存，文档增删时通过 invalidate() 失效重建。
 *
 * 大库性能（2 万文档 ≈ 17 万 chunk 实测）：一次性 addAll 会同步阻塞主进程
 * 10 分钟以上（UI、流式回复、所有 IPC 全部冻结）。因此索引构建改为
 * 「分批 + 让出事件循环」的异步方式，构建期间部分索引立即可搜（边建边搜），
 * 并在应用启动 / 导入完成后后台预热，等用户提问时索引通常已经就绪。
 */
import MiniSearch, { type Options as MiniSearchOptions } from 'minisearch'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { countChunksByKb, getAllTermWords, getChunksByKb, listDocuments, type ChunkRow } from './db'
import { TermMatcher } from './term-matcher'
import { embedTexts, getEmbeddingConfig } from './embeddings'
import { dropVectors, saveVectors } from './vectors'
import type { IndexLoadingStatus, SearchHit, SearchIndexStatus } from '../shared/types'

/** 全部词条（系统词典 + 用户词典）都生效：整词优先切分，避免 bigram 把 Hadoop 拆成 ha/ad/oo/op */
let dictionary: TermMatcher | null = null

function getDictionary(): TermMatcher {
  if (!dictionary) dictionary = new TermMatcher(getAllTermWords().filter((w) => w && w.length <= 40))
  return dictionary
}

/** 词典变更后调用：丢弃词典缓存并让所有 MiniSearch 索引失效重建 */
export function invalidateTermDictionary(): void {
  dictionary = null
  invalidate()
}

interface IndexedChunk {
  id: string
  content: string
  documentId: string
  documentName: string
  ordinal: number
}

const indexes = new Map<string, MiniSearch<IndexedChunk>>()

/** 索引落盘目录：userData/index/<kbId>.json，构建完成后写入，启动时读回避免重复构建 */
function indexDir(): string {
  return path.join(app.getPath('userData'), 'index')
}
function indexFile(kbId: string): string {
  return path.join(indexDir(), `${kbId}.json`)
}

/** 索引构建进度：渲染层可轮询展示「构建中 x%」 */
export interface IndexBuildState {
  kbId: string
  /** 0 表示尚未读取 chunk 总数 */
  total: number
  done: number
  running: boolean
  /** 构建阶段：bm25 词法索引 / embedding 向量索引（未配置向量模型时不会出现 embedding 阶段） */
  phase?: 'bm25' | 'embedding'
  /** 向量构建失败的错误信息（BM25 不受影响，检索回退纯关键词） */
  vectorError?: string
}

const builds = new Map<string, IndexBuildState>()
/** 全局代数：invalidate 时 +1，进行中的旧构建在下一批让出点自杀，防止给已失效的索引继续灌数据 */
let buildGeneration = 0

/** 每批目标耗时（ms）：构建让出点间隔大于它，流式回复/UI 就会出现可感知卡顿 */
const BUILD_TIME_BUDGET_MS = 150
/** 批量上限：速度最快时也不超过 120 chunk/批，保证让出频率 */
const BUILD_BATCH_MAX = 120

/** 异步分批构建（幂等）：已在建则返回进行中的状态；已建好则返回完成态 */
export function startBuild(kbId: string): IndexBuildState {
  const building = builds.get(kbId)
  if (building) return building
  if (indexes.has(kbId)) return { kbId, total: 0, done: 0, running: false }
  const state: IndexBuildState = { kbId, total: 0, done: 0, running: true }
  builds.set(kbId, state)
  const generation = buildGeneration
  void buildIndex(kbId, state, generation)
  return state
}

async function buildIndex(kbId: string, state: IndexBuildState, generation: number): Promise<void> {
  try {
    const engine = createEngine()
    // 立即挂载：构建期间部分索引可搜（边建边搜），用户不用等全部建完
    indexes.set(kbId, engine)
    const chunks = getChunksByKb(kbId)
    state.total = chunks.length
    // 自适应批量：索引越大、GC 越忙单条插入越慢，按上一批实测耗时缩放批量，
    // 让每批实际阻塞时间收敛在预算内（实测能把峰值调度延迟从 1.4s 压到 <300ms）
    let per = BUILD_BATCH_MAX
    let pos = 0
    while (pos < chunks.length) {
      if (generation !== buildGeneration) return // 索引已失效：放弃旧构建
      const batchStart = performance.now()
      const next = Math.min(pos + per, chunks.length)
      engine.addAll(chunks.slice(pos, next))
      pos = next
      state.done = pos
      const elapsed = performance.now() - batchStart
      per = Math.max(8, Math.min(BUILD_BATCH_MAX, Math.round((per * BUILD_TIME_BUDGET_MS) / Math.max(elapsed, 1))))
      // 让出事件循环：主进程保持可响应
      await new Promise((resolve) => setImmediate(resolve))
    }
    // 构建完成：序列化落盘，重启时 loadJSON 读回，避免重复构建
    if (generation === buildGeneration) persistIndex(kbId, engine)
    // 向量索引（RAG）：配置了 embedding 模型才构建；失败不影响 BM25，检索自动回退
    if (generation === buildGeneration) await buildVectors(kbId, chunks, state, generation)
  } finally {
    state.running = false
    // 只清掉自己这份状态；若期间发生过 invalidate + 重启构建，不能误删新状态
    if (builds.get(kbId) === state && buildGeneration === generation) builds.delete(kbId)
  }
}

/** 把构建好的索引序列化写入磁盘（分块后一次性写回，异步不阻塞） */
function persistIndex(kbId: string, engine: MiniSearch<IndexedChunk>): void {
  void (async () => {
    try {
      const json = JSON.stringify(engine.toJSON())
      const dir = indexDir()
      fs.mkdirSync(dir, { recursive: true })
      const tmp = indexFile(kbId) + '.tmp'
      fs.writeFileSync(tmp, json)
      fs.renameSync(tmp, indexFile(kbId))
    } catch (error) {
      console.error(`索引落盘失败（${kbId}）：`, error)
    }
  })()
}

/** 每批向量化 32 条文本（约 64KB 请求体），批间让出事件循环 */
const EMBED_BATCH = 32

/**
 * 向量索引构建：调 /embeddings 批量向量化全部 chunk 后落盘 sidecar。
 * 未配置向量模型 → 直接跳过（保留旧向量文件不动？不——chunks 已变，旧向量必然失配，
 * 统一 drop 掉，避免向量检索命中过期内容）。
 */
async function buildVectors(
  kbId: string,
  chunks: ChunkRow[],
  state: IndexBuildState,
  generation: number,
): Promise<void> {
  const cfg = getEmbeddingConfig()
  if (!cfg) {
    // 没配模型：清掉旧向量（若有），BM25 照常工作
    dropVectors(kbId)
    return
  }
  state.phase = 'embedding'
  state.done = 0
  try {
    const vectors: Float32Array[] = []
    for (let pos = 0; pos < chunks.length; pos += EMBED_BATCH) {
      if (generation !== buildGeneration) return // 索引已失效：放弃
      const batch = chunks.slice(pos, pos + EMBED_BATCH)
      const vecs = await embedTexts(batch.map((c) => c.content))
      vectors.push(...vecs)
      state.done = Math.min(pos + EMBED_BATCH, chunks.length)
      await new Promise((resolve) => setImmediate(resolve))
    }
    if (generation !== buildGeneration) return
    if (saveVectors(kbId, chunks.map((c) => c.id), vectors)) {
      console.log(`向量索引构建完成（${kbId}）：${vectors.length} 条`)
    } else {
      state.vectorError = '向量索引落盘失败'
    }
  } catch (error: any) {
    // 向量化失败只降级不阻断：BM25 检索照常可用
    state.vectorError = error?.message ?? String(error)
    dropVectors(kbId)
    console.error(`向量索引构建失败（${kbId}）：`, error)
  } finally {
    state.phase = 'bm25'
  }
}

/* ---------------------- 启动时磁盘索引异步回读 ---------------------- */

/**
 * 大索引的 JSON.parse + Map 重建可达 10 秒以上，绝不放在窗口首帧前同步执行。
 * 这里按 MiniSearch 的序列化格式分批还原 Map：每 1000 项让出一次事件循环，
 * 界面、流式回复与 IPC 在读回期间仍可响应，且比 loadJSONAsync 快近一倍；
 * 进度通过监听器推给渲染层。
 */
let indexLoading: IndexLoadingStatus = {
  loading: false,
  done: 0,
  total: 0,
  currentKbId: null,
  percent: 0,
  pendingIds: [],
  loadedIds: [],
  failedIds: [],
}
let indexLoadingPromise: Promise<void> | null = null
let indexLoadingListener: ((status: IndexLoadingStatus) => void) | null = null

function loadingSnapshot(): IndexLoadingStatus {
  return { ...indexLoading, pendingIds: [...indexLoading.pendingIds], loadedIds: [...indexLoading.loadedIds], failedIds: [...indexLoading.failedIds] }
}

function emitLoading(patch: Partial<IndexLoadingStatus>): void {
  indexLoading = { ...indexLoading, ...patch }
  try { indexLoadingListener?.(loadingSnapshot()) } catch (error) { console.error('索引加载状态推送失败：', error) }
}

/** 渲染层挂载后先查一次，再订阅事件，避免错过窗口首帧前发出的状态 */
export function getIndexLoadingStatus(): IndexLoadingStatus {
  return loadingSnapshot()
}

export function setIndexLoadingListener(listener: ((status: IndexLoadingStatus) => void) | null): void {
  indexLoadingListener = listener
  if (listener) listener(loadingSnapshot())
}

/** 提问时等待启动加载结束，避免把「正在读回」误判成「索引未构建」 */
export function waitForIndexLoading(): Promise<void> {
  return indexLoadingPromise ?? Promise.resolve()
}

/** 该库是否正在磁盘回读（含排队） */
export function isIndexLoading(kbId: string): boolean {
  return indexLoading.loading && (indexLoading.currentKbId === kbId || indexLoading.pendingIds.includes(kbId))
}

/** 是否还有启动阶段的索引回读在进行 */
export function isAnyIndexLoading(): boolean {
  return indexLoading.loading
}

type SerializedIndex = Parameters<typeof MiniSearch.loadJS>[0]
type SerializedIndexEntry = SerializedIndex['index'][number][1][string]
/** loadJS 建好外壳（含当前分词器），再分批填回内部 Map；字段是 MiniSearch 的 protected 成员 */
type MutableEngine = MiniSearch<IndexedChunk> & {
  _documentIds: Map<number, string>
  _fieldLength: Map<number, number[]>
  _storedFields: Map<number, Record<string, unknown>>
  _idToShortId: Map<string, number>
  _index: { set(term: string, data: Map<number, unknown>): void }
}

const LOAD_BATCH = 1000
const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function numericMap<T>(obj: Record<string, T>): Map<number, T> {
  const map = new Map<number, T>()
  for (const key of Object.keys(obj)) map.set(Number(key), obj[key])
  return map
}

/**
 * 与 MiniSearch.loadJS 等价的分批还原：先造一个空壳拿到正确的 SearchableMap/分词器，
 * 再把 storedFields 与倒排索引按批灌进去，每 1000 项让出事件循环。
 * 实测 352MB / 50 万 term 的索引：同步 loadJS 8s 会冻结界面，此方式约 12s 且单次阻塞 <70ms。
 */
async function loadIndexIncrementally(raw: string, onProgress: (done: number, total: number) => void): Promise<MiniSearch<IndexedChunk>> {
  const js = JSON.parse(raw) as SerializedIndex
  const shell = {
    ...js,
    index: [],
    documentIds: {},
    fieldLength: {},
    storedFields: {},
  }
  const engine = MiniSearch.loadJS<IndexedChunk>(shell, engineOptions()) as unknown as MutableEngine
  engine._documentIds = numericMap(js.documentIds as Record<string, string>)
  engine._fieldLength = numericMap(js.fieldLength)
  for (const [shortId, id] of engine._documentIds) engine._idToShortId.set(id, shortId)

  const stored = Object.entries(js.storedFields)
  let count = 0
  for (const [key, value] of stored) {
    engine._storedFields.set(Number(key), value as Record<string, unknown>)
    if (++count % LOAD_BATCH === 0) { onProgress(count, stored.length); await yieldToEventLoop() }
  }

  count = 0
  for (const [term, fields] of js.index) {
    const fieldMap = new Map<number, unknown>()
    for (const fieldId of Object.keys(fields)) {
      let entry = fields[fieldId]
      // 老版本序列化把索引条目套在 ds 字段里
      if (js.serializationVersion === 1) entry = (entry as unknown as { ds: SerializedIndexEntry }).ds
      fieldMap.set(Number(fieldId), numericMap(entry as Record<string, number>))
    }
    engine._index.set(term, fieldMap)
    if (++count % LOAD_BATCH === 0) { onProgress(count, js.index.length); await yieldToEventLoop() }
  }
  onProgress(js.index.length, js.index.length)
  return engine
}

async function loadPersistedIndexAsync(kbId: string, onProgress: (done: number, total: number) => void): Promise<void> {
  const file = indexFile(kbId)
  try {
    if (!fs.existsSync(file)) return
    const generation = buildGeneration
    const raw = await fs.promises.readFile(file, 'utf8')
    // 等待读文件期间用户可能已重建索引 / 词典变更，放弃这次回读防止覆盖新索引
    if (generation !== buildGeneration || indexes.has(kbId) || builds.has(kbId)) return
    // 用当前分词器还原（词典可能已变化）；分批让出事件循环，不冻结 UI
    const engine = await loadIndexIncrementally(raw, onProgress)
    if (generation !== buildGeneration || indexes.has(kbId) || builds.has(kbId)) return
    indexes.set(kbId, engine)
    emitLoading({ loadedIds: [...indexLoading.loadedIds, kbId] })
  } catch (error) {
    console.error(`索引加载失败（${kbId}），请到知识库页面重建：`, error)
    emitLoading({ failedIds: [...indexLoading.failedIds, kbId] })
  }
}

/**
 * 后台启动磁盘索引回读（幂等）。由窗口 ready-to-show 后调用：
 * 此时首帧已绘制，即使 JSON.parse 有一小段 CPU 时间也不会挡住窗口出现。
 */
export function startPersistedIndexLoad(kbIds: string[]): void {
  if (indexLoadingPromise) return
  const pending = kbIds.filter((id) => !indexes.has(id) && !builds.has(id) && hasIndexFile(id))
  if (pending.length === 0) return
  indexLoading = {
    loading: true,
    done: 0,
    total: pending.length,
    currentKbId: pending[0],
    percent: 0,
    pendingIds: pending.slice(1),
    loadedIds: [],
    failedIds: [],
  }
  emitLoading({})
  indexLoadingPromise = (async () => {
    try {
      for (const kbId of pending) {
        emitLoading({ percent: 0 })
        // 每批都推进度会让渲染层收到上千条 IPC，按 250ms 节流；最后一条 100% 必推
        let lastEmit = 0
        await loadPersistedIndexAsync(kbId, (done, total) => {
          const now = Date.now()
          if (done < total && now - lastEmit < 250) return
          lastEmit = now
          emitLoading({ percent: total > 0 ? Math.round((done / total) * 100) : 0 })
        })
        const done = indexLoading.done + 1
        emitLoading({ done, currentKbId: pending[done] ?? null, percent: 0, pendingIds: pending.slice(done + 1) })
      }
      if (indexLoading.loadedIds.length > 0) {
        console.log(`已从磁盘加载 ${indexLoading.loadedIds.length} 个检索索引：`, indexLoading.loadedIds.map((id) => id.slice(0, 8)).join(', '))
      }
    } finally {
      emitLoading({ loading: false, currentKbId: null, pendingIds: [] })
    }
  })()
}

/** 磁盘上是否有该库的索引缓存（供「重建索引」按钮语义判断，读回失败时也可用） */
export function hasIndexFile(kbId: string): boolean {
  return fs.existsSync(indexFile(kbId))
}

/** 当前构建进度（无则 null） */
export function getBuildState(kbId: string): IndexBuildState | null {
  return builds.get(kbId) ?? null
}

/** 中文按 2-gram 切分，英文/数字按单词切分；命中的术语词典整词输出 */
function chineseFriendlyTokenizer(text: string): string[] {
  const tokens: string[] = []
  const emitPlain = (seg: string) => {
    const re = /[\u3400-\u9fff]+|[a-z0-9_]+/gi
    let match: RegExpExecArray | null
    while ((match = re.exec(seg)) !== null) {
      const s = match[0]
      if (/[\u3400-\u9fff]/.test(s)) {
        if (s.length === 1) {
          tokens.push(s)
        } else {
          for (let i = 0; i < s.length - 1; i += 1) tokens.push(s.slice(i, i + 2))
        }
      } else {
        tokens.push(s.toLowerCase())
      }
    }
  }

  const matcher = getDictionary()
  if (matcher.size === 0) { emitPlain(text); return tokens }

  // 大规模词表走首字符分桶的最长匹配；命中区间整词输出，其余仍走原分词
  let cursor = 0
  for (const hit of matcher.match(text)) {
    if (hit.start > cursor) emitPlain(text.slice(cursor, hit.start))
    tokens.push(hit.word)
    cursor = hit.end
  }
  if (cursor < text.length) emitPlain(text.slice(cursor))
  return tokens
}

function createEngine(): MiniSearch<IndexedChunk> {
  return new MiniSearch<IndexedChunk>(engineOptions())
}

/** 序列化/反序列化必须用同一份 options（含 tokenize），确保 loadJSON 还原出相同行为 */
function engineOptions(): MiniSearchOptions<IndexedChunk> {
  return {
    fields: ['content'],
    storeFields: ['content', 'documentId', 'documentName', 'ordinal'],
    tokenize: chineseFriendlyTokenizer,
    searchOptions: {
      boost: { content: 1 },
      prefix: true,
      fuzzy: 0.15,
      combineWith: 'OR',
    },
  }
}

/** 索引是否已完全建好（构建中不算：partial 可搜但不完整） */
export function hasIndex(kbId: string): boolean {
  const state = builds.get(kbId)
  return indexes.has(kbId) && !state?.running
}

export function invalidate(kbId?: string): void {
  buildGeneration += 1 // 进行中的旧构建在下一个让出点自杀
  dropVectors(kbId) // 向量索引与 BM25 同生命周期：chunks 变了旧向量必然失配，一并清理
  if (kbId) {
    indexes.delete(kbId)
    builds.delete(kbId)
    // 文档变化后磁盘索引已过期，删除避免重启加载到脏数据（重建完成后会重新落盘）
    try { fs.rmSync(indexFile(kbId), { force: true }) } catch { /* 忽略 */ }
  } else {
    indexes.clear()
    builds.clear()
    // 无参失效（如词典变更）时，所有落盘索引都基于旧分词器，一并删除
    try {
      const dir = indexDir()
      if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (f.endsWith('.json')) fs.rmSync(path.join(dir, f), { force: true })
    } catch { /* 忽略 */ }
  }
}

/** 强制后台重建：界面上的「重建索引」；返回 false 表示已在建无需重复 */
export function rebuildIndex(kbId: string): boolean {
  const wasBuilding = builds.get(kbId)?.running
  invalidate(kbId)
  startBuild(kbId)
  return !wasBuilding
}

/** 索引可观测状态：让渲染层能说明「导入之后到底发生了什么」 */
export function getIndexStatus(kbId: string): SearchIndexStatus {
  return {
    kbId,
    documents: listDocuments(kbId).length,
    chunks: countChunksByKb(kbId),
    indexed: hasIndex(kbId),
    building: builds.get(kbId) ?? null,
    loading: isIndexLoading(kbId),
    tokenizer: '中文 2-gram + 英文单词 + 术语词典整词',
    dictionaryTerms: getDictionary().size,
    options: { prefix: true, fuzzy: 0.15, combineWith: 'OR' },
  }
}

export function search(kbId: string, query: string, limit = 6): SearchHit[] {
  const cleaned = query.trim()
  if (!cleaned) return []
  // 没有索引时返回空（不在这里同步构建——大库会冻结主进程几分钟）
  const engine = indexes.get(kbId)
  if (!engine) return []
  const results = engine.search(cleaned, { prefix: true, fuzzy: 0.15 }).slice(0, limit)
  return results.map((r) => ({
    id: String(r.id),
    documentId: r.documentId,
    documentName: r.documentName,
    content: r.content,
    score: Number(r.score ?? 0),
    ordinal: r.ordinal,
  }))
}
