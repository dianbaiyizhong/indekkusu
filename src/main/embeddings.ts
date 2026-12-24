/**
 * 向量检索（RAG）· embedding 客户端。
 * 调用 OpenAI 兼容的 /embeddings 端点，把文本批量转成归一化向量。
 * 返回的向量已做 L2 归一化，下游可以直接用点积当余弦相似度。
 */
import { getSetting } from './db'
import type { EmbeddingConfig } from '../shared/types'

/** settings 表的 key */
export const EMBEDDING_CONFIG_KEY = 'embeddingConfig'

/** 单次请求的文本条数上限：分块每条 1~2KB，32 条约 64KB，不会撞请求体限制 */
const BATCH_SIZE = 32
/** 单批请求超时：embedding 接口通常秒级返回，慢接口给足余量 */
const BATCH_TIMEOUT_MS = 60000

export class EmbeddingError extends Error {
  status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.name = 'EmbeddingError'
    this.status = status
  }
}

/** 读取向量模型配置；未配置或字段不全时返回 null（检索侧回退纯 BM25） */
export function getEmbeddingConfig(): EmbeddingConfig | null {
  try {
    const raw = getSetting(EMBEDDING_CONFIG_KEY)
    if (!raw) return null
    const cfg = JSON.parse(raw) as Partial<EmbeddingConfig>
    if (!cfg.baseUrl?.trim() || !cfg.model?.trim()) return null
    return { baseUrl: cfg.baseUrl.trim(), apiKey: cfg.apiKey?.trim() ?? '', model: cfg.model.trim() }
  } catch {
    return null
  }
}

function headers(cfg: EmbeddingConfig): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cfg.apiKey) h.Authorization = `Bearer ${cfg.apiKey}`
  return h
}

async function requestEmbeddings(cfg: EmbeddingConfig, input: string[]): Promise<number[][]> {
  const base = cfg.baseUrl.replace(/\/+$/, '')
  const url = /\/embeddings$/.test(base) ? base : `${base}/embeddings`

  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: headers(cfg),
      body: JSON.stringify({ model: cfg.model, input }),
      signal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
    })
  } catch (err: any) {
    throw new EmbeddingError(`无法连接向量模型服务：${err?.message ?? String(err)}`)
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new EmbeddingError(`向量模型服务返回 ${response.status}：${detail.slice(0, 300)}`, response.status)
  }

  const json: any = await response.json().catch(() => null)
  const rows = json?.data
  if (!Array.isArray(rows) || rows.length !== input.length) {
    throw new EmbeddingError('向量模型返回格式异常：data 数组缺失或条数不符')
  }
  // 按接口约定的 index 字段对齐顺序（部分服务乱序返回）
  const out: Array<{ index: number; embedding: number[] }> = []
  for (let i = 0; i < rows.length; i += 1) {
    const emb = rows[i]?.embedding
    if (!Array.isArray(emb) || emb.length === 0) throw new EmbeddingError(`向量模型第 ${i + 1} 条返回缺少 embedding 数组`)
    out.push({ index: typeof rows[i].index === 'number' ? rows[i].index : i, embedding: emb })
  }
  out.sort((a, b) => a.index - b.index)
  return out.map((r) => r.embedding)
}

/** L2 归一化：模长为 0（异常返回全零向量）时保持原样并告警 */
function normalize(vec: number[], dim: number): Float32Array {
  const out = new Float32Array(dim)
  let sumSq = 0
  for (let i = 0; i < dim; i += 1) {
    out[i] = vec[i] ?? 0
    sumSq += out[i] * out[i]
  }
  const norm = Math.sqrt(sumSq)
  if (norm > 0) for (let i = 0; i < dim; i += 1) out[i] /= norm
  return out
}

/** 批量向量化：自动分批请求，返回与输入等长且顺序一致的归一化向量数组 */
export async function embedTexts(texts: string[]): Promise<Float32Array[]> {
  const cfg = getEmbeddingConfig()
  if (!cfg) throw new EmbeddingError('未配置向量模型：请到设置页填写 /embeddings 接口')
  if (texts.length === 0) return []

  const out: Float32Array[] = []
  let dim = 0
  for (let pos = 0; pos < texts.length; pos += BATCH_SIZE) {
    const batch = texts.slice(pos, pos + BATCH_SIZE)
    const embeddings = await requestEmbeddings(cfg, batch)
    if (dim === 0) dim = embeddings[0].length
    for (const emb of embeddings) {
      if (emb.length !== dim) throw new EmbeddingError(`向量维度不一致：期望 ${dim}，实际 ${emb.length}`)
      out.push(normalize(emb, dim))
    }
  }
  return out
}

/** 设置页「测试连接」：向量化一句探测文本，返回维度 */
export async function testEmbeddings(cfg: EmbeddingConfig): Promise<{ dim: number }> {
  const [vec] = await requestEmbeddings(cfg, ['连接测试'])
  if (!vec?.length) throw new EmbeddingError('向量模型返回为空')
  return { dim: vec.length }
}
