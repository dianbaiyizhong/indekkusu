/**
 * 向量检索（RAG）· 向量存储与余弦检索。
 *
 * 存储选型（结合本项目实测量级：2 万文档 ≈ 17 万 chunk）：
 * - 不进 sql.js 主库：主库全量驻留内存，再塞 700MB 级 Float32 会翻倍占用；
 * - 独立 sidecar 二进制文件 index/<kbId>.vec，与 MiniSearch 索引同目录、同失效周期；
 * - int8 量化：归一化向量 × 127 取整，内存 170k × 1024d ≈ 174MB（Float32 的 1/4），
 *   量化后余弦精度损失 <1%，对 top-N 召回几乎无影响；
 * - 惰性加载：首次向量检索才读文件，启动路径零开销。
 *
 * 文件格式：[4B JSON 长度 LE][JSON: {dim, count, ids: string[]}][Int8Array: count × dim 字节]
 */
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

interface VectorIndex {
  dim: number
  count: number
  /** 与 matrix 行序一致的 chunk id 数组 */
  ids: string[]
  /** 量化后的归一化向量矩阵（行优先） */
  matrix: Int8Array
}

const cache = new Map<string, VectorIndex | null>()

function vecFile(kbId: string): string {
  return path.join(app.getPath('userData'), 'index', `${kbId}.vec`)
}

/** Float32 归一化向量 → int8 量化行 */
function quantize(vec: Float32Array, dim: number): Int8Array {
  const row = new Int8Array(dim)
  for (let i = 0; i < dim; i += 1) {
    const v = Math.max(-1, Math.min(1, vec[i]))
    row[i] = Math.round(v * 127)
  }
  return row
}

/** 构建完成后落盘向量索引；写临时文件再原子替换，避免半写文件 */
export function saveVectors(kbId: string, ids: string[], vectors: Float32Array[]): boolean {
  if (ids.length === 0 || ids.length !== vectors.length) return false
  const dim = vectors[0].length
  const matrix = new Int8Array(ids.length * dim)
  for (let r = 0; r < ids.length; r += 1) {
    if (vectors[r].length !== dim) return false
    matrix.set(quantize(vectors[r], dim), r * dim)
  }
  try {
    const meta = Buffer.from(JSON.stringify({ dim, count: ids.length, ids }), 'utf8')
    const len = Buffer.alloc(4)
    len.writeUInt32LE(meta.length, 0)
    const body = Buffer.from(matrix.buffer, matrix.byteOffset, matrix.byteLength)
    const file = vecFile(kbId)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, Buffer.concat([len, meta, body]))
    fs.renameSync(tmp, file)
    return true
  } catch (error) {
    console.error(`向量索引落盘失败（${kbId}）：`, error)
    return false
  }
}

/** 惰性读取向量索引（带缓存）；文件不存在或损坏返回 null */
function loadVectors(kbId: string): VectorIndex | null {
  if (cache.has(kbId)) return cache.get(kbId) ?? null
  try {
    const file = vecFile(kbId)
    if (!fs.existsSync(file)) {
      cache.set(kbId, null)
      return null
    }
    const buf = fs.readFileSync(file)
    const metaLen = buf.readUInt32LE(0)
    const meta = JSON.parse(buf.subarray(4, 4 + metaLen).toString('utf8')) as { dim: number; count: number; ids: string[] }
    const expect = meta.count * meta.dim
    const matrix = new Int8Array(buf.buffer, buf.byteOffset + 4 + metaLen, expect)
    if (matrix.length !== expect) throw new Error('向量数据不完整')
    const index: VectorIndex = { dim: meta.dim, count: meta.count, ids: meta.ids, matrix }
    cache.set(kbId, index)
    return index
  } catch (error) {
    console.error(`向量索引读取失败（${kbId}）：`, error)
    cache.set(kbId, null)
    return null
  }
}

/** invalidate 时同步失效：内存缓存 + 磁盘文件一起清 */
export function dropVectors(kbId?: string): void {
  if (kbId) {
    cache.delete(kbId)
    try { fs.rmSync(vecFile(kbId), { force: true }) } catch { /* 忽略 */ }
  } else {
    cache.clear()
    try {
      const dir = path.join(app.getPath('userData'), 'index')
      if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (f.endsWith('.vec')) fs.rmSync(path.join(dir, f), { force: true })
    } catch { /* 忽略 */ }
  }
}

export interface VectorHit {
  chunkId: string
  /** 量化余弦相似度，[-1, 1] */
  score: number
}

/**
 * 余弦暴力检索：向量已归一化（点积即余弦），int8 行与查询 int8 行做点积。
 * 17 万 chunk × 1024 维 ≈ 1.7 亿次乘加，JS 单线程约 100~200ms，提问场景可接受。
 */
export function vectorSearch(kbId: string, queryVec: Float32Array, limit = 10): VectorHit[] {
  const index = loadVectors(kbId)
  // 无向量索引或维度不匹配（换了模型未重建索引）时返回空，检索侧自动退化为纯 BM25
  if (!index || index.count === 0 || index.dim !== queryVec.length) return []
  const q = quantize(queryVec, index.dim)
  const { matrix, count, dim, ids } = index
  const scores = new Float32Array(count)
  for (let r = 0; r < count; r += 1) {
    const off = r * dim
    let dot = 0
    for (let i = 0; i < dim; i += 1) dot += q[i] * matrix[off + i]
    scores[r] = dot / 127 / 127
  }
  // 部分排序取 topN：17 万级全排序不划算，用简单选择法截断
  const top: VectorHit[] = []
  const used = new Uint8Array(count)
  const n = Math.min(limit, count)
  for (let k = 0; k < n; k += 1) {
    let best = -1
    let bestScore = -Infinity
    for (let r = 0; r < count; r += 1) {
      if (!used[r] && scores[r] > bestScore) {
        bestScore = scores[r]
        best = r
      }
    }
    if (best < 0) break
    used[best] = 1
    top.push({ chunkId: ids[best], score: bestScore })
  }
  return top
}

/** 该库是否已有可用向量索引（惰性触发读取；配置了模型但还没重建索引时为 false） */
export function hasVectors(kbId: string): boolean {
  return loadVectors(kbId) !== null
}
