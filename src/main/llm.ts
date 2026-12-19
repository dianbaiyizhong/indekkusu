/**
 * OpenAI 兼容 Chat Completions 流式客户端。
 * 兼容 DeepSeek / 通义 / 智谱 / Moonshot / Ollama / vLLM 等所有 OpenAI 协议服务。
 * 同时支持 function calling（工作模式下的 Agent 工具调用）。
 */
import type { ModelConfig } from '../shared/types'
import type { ToolSpec } from './workspace'

export interface ToolCallMessage {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

/** OpenAI 多模态 content part：文本 + 图片（视觉模型走 image_url） */
export type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } }

export interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  /** 纯文本，或多模态 part 数组（图片附件时用） */
  content: string | OpenAIContentPart[] | null
  tool_calls?: ToolCallMessage[]
  tool_call_id?: string
}

/** 兼容旧的简单消息类型 */
export type LlmMessage = OpenAiMessage

export interface ToolCall {
  id: string
  name: string
  arguments: string
}

export type ChatStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool_calls'; calls: ToolCall[] }

export class LlmError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message)
    this.name = 'LlmError'
  }
}

/**
 * 底层流式请求：逐块产出文本 delta，结束后产出累积好的 tool_calls。
 * tool_calls 的 arguments 是分片字符串，需要按 index 拼接。
 */
export async function* streamChatEvents(
  config: ModelConfig,
  messages: OpenAiMessage[],
  options: { tools?: ToolSpec[]; signal?: AbortSignal } = {},
): AsyncGenerator<ChatStreamEvent, void, unknown> {
  const base = config.baseUrl.trim().replace(/\/+$/, '')
  const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`

  // maxTokens <= 0 视为「无限制」：不向服务端发送 max_tokens，由服务端/模型自身上限决定。
  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    temperature: config.temperature,
    stream: true,
  }
  if (config.maxTokens > 0) body.max_tokens = config.maxTokens
  if (options.tools?.length) {
    body.tools = options.tools
    body.tool_choice = 'auto'
  }

  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      signal: options.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
    })
  } catch (err: any) {
    throw new LlmError(`无法连接模型服务：${err?.message ?? String(err)}`)
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new LlmError(`模型服务返回 ${response.status}：${detail.slice(0, 500)}`, response.status)
  }
  if (!response.body) throw new LlmError('模型服务未返回数据流')

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  const calls: ToolCall[] = []

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed || !trimmed.startsWith('data:')) continue
      const payload = trimmed.slice(5).trim()
      if (payload === '[DONE]') break
      try {
        const json = JSON.parse(payload)
        const delta = json?.choices?.[0]?.delta
        if (typeof delta?.content === 'string' && delta.content.length > 0) {
          yield { type: 'delta', text: delta.content }
        }
        if (Array.isArray(delta?.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx: number = Number(tc.index ?? 0)
            const acc = calls[idx] ?? (calls[idx] = { id: '', name: '', arguments: '' })
            if (tc.id) acc.id = tc.id
            if (tc.function?.name) acc.name += tc.function.name
            if (tc.function?.arguments) acc.arguments += tc.function.arguments
          }
        }
      } catch {
        // 忽略心跳/非 JSON 行
      }
    }
  }

  if (calls.length > 0) yield { type: 'tool_calls', calls: calls.filter((c) => c.name) }
}

/** 纯文本流式的便捷包装 */
export async function* streamChat(
  config: ModelConfig,
  messages: OpenAiMessage[],
  signal?: AbortSignal,
): AsyncGenerator<string, void, unknown> {
  for await (const event of streamChatEvents(config, messages, { signal })) {
    if (event.type === 'delta') yield event.text
  }
}

/**
 * 拉取 OpenAI 兼容服务的模型列表：GET {baseUrl}/models。
 * 只取标准 data[].id（兼容返回字符串数组 / models 字段的变体），去重去空。
 * 供配置界面「加载模型列表」使用，不落库，失败以 LlmError 抛给调用方展示。
 */
export async function fetchModelList(config: Pick<ModelConfig, 'baseUrl' | 'apiKey'>): Promise<string[]> {
  const base = config.baseUrl.trim().replace(/\/+$/, '')
  const url = /\/models$/.test(base) ? base : `${base}/models`

  const headers: Record<string, string> = { Accept: 'application/json' }
  const key = config.apiKey.trim()
  if (key) headers.Authorization = `Bearer ${key}`

  let response: Response
  try {
    response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(15000),
    })
  } catch (err: any) {
    throw new LlmError(`无法连接模型服务：${err?.message ?? String(err)}`)
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new LlmError(`模型服务返回 ${response.status}：${detail.slice(0, 300)}`, response.status)
  }

  let json: any
  try {
    json = await response.json()
  } catch {
    throw new LlmError('模型服务返回的不是有效 JSON')
  }

  const rows: any[] = Array.isArray(json?.data)
    ? json.data
    : Array.isArray(json?.models) ? json.models : []
  const ids: string[] = []
  for (const m of rows) {
    const id = typeof m === 'string' ? m : m?.id
    if (typeof id === 'string' && id.trim().length > 0) ids.push(id.trim())
  }

  const unique = [...new Set(ids)]
  if (unique.length === 0) throw new LlmError('模型服务未返回任何可用模型（请检查 Base URL 与密钥）')
  return unique
}

export interface RagHit {
  documentName: string
  content: string
  ordinal: number
  kbName?: string
}

/** 把多知识库检索结果拼成带编号的参考资料块 */
export function buildKnowledgeContext(hits: RagHit[]): string {
  if (hits.length === 0) return ''
  return hits
    .map((h, i) => `[${i + 1}] ${h.kbName ? `知识库《${h.kbName}》/ ` : ''}文档《${h.documentName}》第 ${h.ordinal + 1} 段：\n${h.content}`)
    .join('\n\n')
}

export function buildRagPrompt(question: string, hits: RagHit[], strict = true): string {
  const context = buildKnowledgeContext(hits)
  if (!context) {
    return strict
      ? `用户问题：${question}\n\n知识库中没有检索到相关内容。请如实说明知识库中暂无相关信息，不要编造内容。`
      : `用户问题：${question}\n\n（本次没有检索到相关知识库资料）`
  }
  const rule = strict
    ? `请严格依据上述资料回答问题，不要编造资料中不存在的信息。
在用到某条资料的句子末尾标注引用编号，例如 [1] 或 [2][3]。
如果资料不足以回答，请明确说明"知识库中没有足够信息"。`
    : `可参考上述资料，也可结合工作目录中的实际文件内容作答。若引用资料，请在句末标注编号如 [1]。`
  return `用户问题：${question}

以下是从知识库检索到的参考资料：
${context}

${rule}`
}
