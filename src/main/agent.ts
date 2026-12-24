/**
 * 对话编排层：
 * - 会话独立模型 + 多知识库检索（编号引用 / 溯源）
 * - 选了工作目录 → 工作模式：开放文件工具，模型可多轮调用工具真正读写本地文件
 * - 未选工作目录 → 纯聊天模式：只做问答，不给任何文件工具
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import * as db from './db'
import { search, hasIndex, getBuildState, isAnyIndexLoading, waitForIndexLoading, type IndexBuildState } from './search'
import { embedTexts, getEmbeddingConfig } from './embeddings'
import { vectorSearch } from './vectors'
import { buildRagPrompt, streamChatEvents, type OpenAIContentPart, type OpenAiMessage, type RagHit, type ToolCall } from './llm'
import { buildAttachmentsText } from './attachments'
import type { ChatAttachment } from '../shared/types'
import { runWorkspaceTool, WORKSPACE_TOOLS, type ToolSpec } from './workspace'
import type { AgentEvent, AskPayload, Citation, Skill } from '../shared/types'

export interface AgentHooks {
  onEvent: (event: AgentEvent) => void
  onDelta: (text: string) => void
}

export interface AgentOutcome {
  content: string
  refs: Citation[]
  events: AgentEvent[]
}

interface ScoredHit extends RagHit {
  id: string
  documentId: string
  score: number
  kbId: string
  kbName: string
}

// 单次任务允许的最大工具调用轮数。设置页可改（settings key: agentMaxRounds），默认 0 = 无限制；
// 每轮都是一次模型请求，注意 token/积分消耗。
const MAX_ROUNDS_UNLIMITED = 0

/** 读取最大工具调用轮数设置；默认无限制，仅接受正整数作为固定上限 */
function readMaxRounds(): number {
  const raw = db.getSetting('agentMaxRounds')
  if (raw == null || raw === '') return MAX_ROUNDS_UNLIMITED
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return MAX_ROUNDS_UNLIMITED
  return Math.floor(n)
}

// 是否向工作模式下的模型开放「执行命令」工具（run_command）。执行命令属高危能力，
// 如需收回可改为 false（或改成读取 db.getSetting('agent_allow_command')==='1' 由设置页控制）。
const ENABLE_COMMAND_TOOL = true

/* ------------------------------- 技能 ------------------------------- */

const SKILL_TOOL_NAME = 'use_skill'
const SKILL_FILE_TOOL_NAME = 'read_skill_file'

/** 技能包里的文件清单（给模型看，只列文本类文件，避免把二进制塞进上下文） */
function packageFileList(skill: Skill): string[] {
  return (skill.files ?? []).filter((f) => !/\.(png|jpe?g|gif|webp|ico|pdf|zip|woff2?|ttf|mp4|mp3)$/i.test(f))
}

/** 把未手动启用的技能暴露成一个工具：模型按描述判断是否需要，再取回完整指令 */
function skillTool(skills: Skill[]): ToolSpec {
  const list = skills.map((s) => `- ${s.name}：${s.description || '（无描述）'}`).join('\n')
  return {
    type: 'function',
    function: {
      name: SKILL_TOOL_NAME,
      description: `获取某个技能的完整指令并按其执行。可用技能：\n${list}\n仅当用户需求确实匹配某个技能时才调用；调用后必须严格遵循返回的指令。`,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', enum: skills.map((s) => s.name), description: '技能名称' },
        },
        required: ['name'],
      },
    },
  }
}

/** 文件包技能：让模型按需读取包内的参考文档 / 模板 / 脚本 */
function skillFileTool(skills: Skill[]): ToolSpec {
  return {
    type: 'function',
    function: {
      name: SKILL_FILE_TOOL_NAME,
      description:
        '读取某个技能包里的附带文件（参考文档、模板、脚本等）。技能指令里引用了包内文件路径时用它取内容。' +
        `可用技能：${skills.map((s) => s.name).join('、')}。`,
      parameters: {
        type: 'object',
        properties: {
          skill: { type: 'string', enum: skills.map((s) => s.name), description: '技能名称' },
          path: { type: 'string', description: '技能包内的相对路径，如 references/guide.md' },
        },
        required: ['skill', 'path'],
      },
    },
  }
}

function runSkillTool(skills: Skill[], args: Record<string, unknown>): string {
  const name = String(args.name ?? '').trim()
  const skill = skills.find((s) => s.name.toLowerCase() === name.toLowerCase())
  if (!skill) {
    return `错误：没有名为「${name}」的技能。可用技能：${skills.map((s) => s.name).join('、')}`
  }
  return `技能「${skill.name}」的指令（请严格遵循）：\n${skill.instructions}${packageHint(skill)}`
}

/** 技能包附带文件的提示：告诉模型有哪些文件、怎么读 */
function packageHint(skill: Skill): string {
  // package / kb 都是落盘文件包，统一按 packagePath 判断
  if (!skill.packagePath) return ''
  const files = packageFileList(skill)
  if (files.length === 0) return ''
  const shown = files.slice(0, 60).map((f) => `- ${f}`).join('\n')
  const more = files.length > 60 ? `\n- …（共 ${files.length} 个文件）` : ''
  return `\n\n该技能附带以下文件，需要时用工具 ${SKILL_FILE_TOOL_NAME}（skill="${skill.name}"）读取，路径必须是下面的相对路径：\n${shown}${more}`
}

export function runSkillFileTool(skills: Skill[], args: Record<string, unknown>): string {
  const name = String(args.skill ?? '').trim()
  const rel = String(args.path ?? '').trim().replace(/^\/+/, '')
  const skill = skills.find((s) => s.name.toLowerCase() === name.toLowerCase())
  if (!skill || !skill.packagePath) {
    return `错误：没有名为「${name}」的技能包。可用技能包：${skills.filter((s) => !!s.packagePath).map((s) => s.name).join('、') || '（无）'}`
  }
  if (!rel) return '错误：path 不能为空'
  const root = path.resolve(skill.packagePath)
  const target = path.resolve(root, rel)
  // 沙箱：只允许读技能包目录内的文件
  if (target !== root && !target.startsWith(root + path.sep)) return '错误：路径超出技能包目录'
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    return `错误：技能包里没有文件「${rel}」。可用文件：\n${packageFileList(skill).slice(0, 60).join('\n')}`
  }
  const stat = fs.statSync(target)
  if (stat.size > 512 * 1024) return `错误：文件「${rel}」过大（${Math.round(stat.size / 1024)}KB），请改用更具体的文件`
  let text: string
  try {
    text = fs.readFileSync(target, 'utf8')
  } catch (error) {
    return `错误：读取失败 ${error instanceof Error ? error.message : String(error)}`
  }
  if (text.includes('\u0000')) return `错误：文件「${rel}」是二进制文件，无法作为文本读取`
  return `技能「${skill.name}」的文件 ${rel} 内容：\n${text}`
}

/** 手动启用的技能直接进系统提示；其余只提示模型「有这些技能可按需取用」 */
function skillsPrompt(manual: Skill[], auto: Skill[]): string {
  const parts: string[] = []
  if (manual.length > 0) {
    parts.push(
      '本次对话已手动启用以下技能，回答时必须遵循其指令：\n' +
        manual
          .map((s) => `### 技能：${s.name}${s.description ? `\n用途：${s.description}` : ''}\n指令：\n${s.instructions}${packageHint(s)}`)
          .join('\n\n'),
    )
  }
  if (auto.length > 0) {
    parts.push(`另有 ${auto.length} 个技能可在需要时通过工具 ${SKILL_TOOL_NAME} 获取完整指令（名称见工具描述），仅在确实匹配用户需求时调用。`)
  }
  return parts.length > 0 ? `\n\n${parts.join('\n\n')}` : ''
}

/** RRF 融合常数：排名 r 的贡献为 1/(K+r)。60 是原论文经验值，平滑不同评分体系的量纲差异 */
const RRF_K = 60
/** 混合检索每路召回条数：BM25 与向量各取这么多，融合后截断输出 */
const HYBRID_PER_CHANNEL = 10

/**
 * 混合检索（RAG）：
 * - BM25 词法召回（MiniSearch，精确词命中强）+ 向量语义召回（embedding 余弦，字面不同意思相近）；
 * - 两路各自排序后用 RRF（Reciprocal Rank Fusion）融合，score = Σ 1/(60+rank)；
 * - 未配置向量模型 / 查询向量化失败 / 该库还没向量索引 → 自动退化为纯 BM25，行为与旧版一致。
 */
async function collectHits(question: string, kbIds: string[]): Promise<{ hits: ScoredHit[]; perKb: Array<{ name: string; count: number; indexed: boolean; building: IndexBuildState | null }>; vectorUsed: boolean; vectorError: string }> {
  const names = new Map(db.listKnowledgeBases().map((k) => [k.id, k.name]))
  const fused = new Map<string, { hit: ScoredHit; rrf: number }>()
  const perKb: Array<{ name: string; count: number; indexed: boolean; building: IndexBuildState | null }> = []

  // 查询向量化：全部知识库共用一次请求；失败不阻断（BM25 照常）
  let queryVec: Float32Array | null = null
  let vectorError = ''
  if (getEmbeddingConfig()) {
    try {
      queryVec = (await embedTexts([question]))[0] ?? null
    } catch (error: any) {
      vectorError = error?.message ?? String(error)
    }
  }

  for (const kbId of kbIds) {
    const name = names.get(kbId) ?? kbId
    // 提问绝不触发索引构建（构建只发生在导入 / 更新 / 界面「重建索引」）；
    // 没构建的库不计入检索，由调用方提示用户去知识库页面构建。
    const indexed = hasIndex(kbId)
    const state = getBuildState(kbId)
    const building = state?.running ? state : null
    const bm25 = indexed ? search(kbId, question, HYBRID_PER_CHANNEL) : []
    const vec = queryVec ? vectorSearch(kbId, queryVec, HYBRID_PER_CHANNEL) : []

    const ensure = (id: string, hit: Omit<ScoredHit, 'score'>): void => {
      if (!fused.has(id)) fused.set(id, { hit: { ...hit, score: 0 }, rrf: 0 })
    }
    const bump = (id: string, rank: number): void => {
      const entry = fused.get(id)
      if (entry) entry.rrf += 1 / (RRF_K + rank)
    }

    for (let i = 0; i < bm25.length; i += 1) {
      const h = bm25[i]
      ensure(h.id, {
        id: h.id,
        documentId: h.documentId,
        documentName: h.documentName,
        content: h.content,
        ordinal: h.ordinal,
        kbId,
        kbName: name,
      })
      bump(h.id, i + 1)
    }
    // 向量召回的分块要回填元数据（MiniSearch storeFields 里没有；从库按 id 取）
    if (vec.length > 0) {
      const metas = new Map(db.getChunksByIds(vec.map((v) => v.chunkId)).map((m) => [m.id, m]))
      for (let i = 0; i < vec.length; i += 1) {
        const v = vec[i]
        const meta = metas.get(v.chunkId)
        if (!meta) continue // 分块已被删除但向量还没失效（理论上 invalidate 会清）
        ensure(v.chunkId, {
          id: meta.id,
          documentId: meta.documentId,
          documentName: meta.documentName,
          content: meta.content,
          ordinal: meta.ordinal,
          kbId,
          kbName: name,
        })
        bump(v.chunkId, i + 1)
      }
    }
    // 该库的实际贡献条数：BM25 与向量命中并集（供界面展示「检索到 N 条」）
    const contributed = new Set<string>()
    for (const h of bm25) contributed.add(h.id)
    for (const v of vec) contributed.add(v.chunkId)
    perKb.push({ name, count: contributed.size, indexed, building })
  }

  const hits = [...fused.values()]
    .map(({ hit, rrf }) => ({ ...hit, score: rrf }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
  return { hits, perKb, vectorUsed: queryVec !== null, vectorError }
}

function systemPrompt(workDir: string, hasKnowledge: boolean): string {
  if (workDir) {
    const tools = ENABLE_COMMAND_TOOL
      ? 'list_files（浏览目录）、read_file（读取文件）、write_file（创建/修改文件）、search_files（搜索内容）、run_command（执行命令）'
      : 'list_files（浏览目录）、read_file（读取文件）、write_file（创建/修改文件）、search_files（搜索内容）'
    const buildRule = ENABLE_COMMAND_TOOL
      ? `5. 涉及构建/测试/运行代码时，必须用 run_command 真正执行验证（如 mvn compile、mvn test、npm run build、python script.py），并根据命令输出修正错误，不要只凭猜测声称完成。
6. run_command 会在当前工作目录下执行；命令失败时阅读 stdout/stderr 自行排查重试；耗时命令可加大 timeout。`
      : ''
    return `你是在用户本机工作的 AI 智能体。
当前工作目录：${workDir}
你可以调用工具：${tools}。
要求：
1. 真正动手完成用户的需求，优先调用工具查看现状再修改或生成文件，不要只给建议。
2. 修改已有文件前必须先 read_file；工具中的 path 一律使用「相对工作目录」的路径。
3. 每次写文件都要写入完整内容，不要写占位符或省略号。
4. 完成后用简洁的 Markdown 说明做了什么、涉及哪些文件。
${buildRule}`
  }
  return hasKnowledge
    ? '你是严谨的知识库问答助手。回答简洁、准确，用 Markdown 组织内容，并按要求标注引用编号。'
    : '你是 Index，一个通用 AI 助手。回答简洁、准确、有条理，使用 Markdown 组织内容。'
}

/** 当前轮用户消息：有可用图片时组装为多模态 part（文本 + 图片），否则保持纯文本 */
function buildUserContent(prompt: string, attachments: ChatAttachment[]): string | OpenAIContentPart[] {
  const images = attachments.filter((a) => a.kind === 'image' && a.dataUrl && !a.error)
  if (images.length === 0) return prompt
  const parts: OpenAIContentPart[] = [{ type: 'text', text: prompt }]
  for (const img of images) {
    parts.push({ type: 'image_url', image_url: { url: img.dataUrl!, detail: 'auto' } })
  }
  return parts
}

/** 历史用户消息的附件还原：图片 dataUrl 已剥离，只保留文件名占位；文档文本原样附上 */
function historyAttachmentsText(attachments: ChatAttachment[] | undefined): string {
  if (!attachments?.length) return ''
  const docs = attachments.filter((a) => a.kind === 'document' && a.text && !a.error).map((a) => a.text!)
  const images = attachments.filter((a) => a.kind === 'image' && !a.error).map((a) => a.name)
  const parts: string[] = []
  if (docs.length) parts.push(`\n\n（本轮此前上传的文档附件：\n${docs.join('\n\n')}）`)
  if (images.length) parts.push(`\n\n（本轮此前上传的图片附件：${images.join('、')}；图片内容未随历史保留）`)
  return parts.join('')
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}')
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

export async function runAgent(payload: AskPayload, hooks: AgentHooks): Promise<AgentOutcome> {
  const { question, workDir } = payload
  // 有可用附件（文档文本或图片）时，即使所选知识库无索引也应继续让模型读附件
  const hasUsableAttachment = (payload.attachments ?? []).some((a) => !a.error && (a.kind === 'image' ? !!a.dataUrl : !!a.text))
  const model = db.getModel(payload.modelId) ?? db.getActiveModel()
  if (!model) throw new Error('请先在「模型配置」页面添加并启用一个模型')

  const events: AgentEvent[] = []
  const emit = (event: AgentEvent) => {
    const idx = events.findIndex((e) => e.id === event.id)
    if (idx >= 0) events[idx] = event
    else events.push(event)
    hooks.onEvent(event)
  }
  const status = (id: string, text: string, state: 'running' | 'done' = 'running') =>
    emit({ type: 'status', id, text, state })

  /* 1) 多知识库检索 */
  const retrievalId = `retrieval-${randomUUID()}`
  status(retrievalId, `检索 ${payload.kbIds.length} 个知识库…`)
  // 启动后索引可能还在从磁盘异步读回；等它完成再检索，否则会误报「索引未构建」
  if (isAnyIndexLoading()) status(retrievalId, '正在从磁盘加载检索索引…')
  await waitForIndexLoading()
  const { hits, perKb, vectorUsed, vectorError } = await collectHits(question, payload.kbIds)
  // 向量检索状态透传给界面：混合模式生效 / 失败降级原因
  if (vectorUsed) {
    status(retrievalId, '混合检索：BM25 + 向量语义（RRF 融合）')
  } else if (vectorError) {
    status(retrievalId, `向量检索不可用，已回退关键词检索：${vectorError}`)
  }
  for (const item of perKb) {
    emit({ type: 'retrieval', id: `kb-${randomUUID()}`, kbName: item.name, count: item.count })
  }

  // 所选知识库全部没构建索引：不调模型，直接提示去知识库页面构建
  const notIndexed = perKb.filter((p) => !p.indexed)
  if (perKb.length > 0 && notIndexed.length === perKb.length && !hasUsableAttachment) {
    const names = notIndexed.map((p) => `「${p.name}」`).join('、')
    const msg =
      `所选知识库 ${names} 的检索索引还没构建，无法从知识库检索。\n\n` +
      `请到 **「知识库」页面**，选中对应知识库后点 **「重建索引」**（后台异步构建，大库需几分钟，状态条会显示进度），构建完成后再提问。`
    status(retrievalId, `索引未构建：${notIndexed.map((p) => p.name).join('、')}`, 'done')
    hooks.onDelta(msg)
    return { content: msg, refs: [], events }
  }

  // 索引还在后台构建的库：如实说明本次是部分结果
  const building = perKb.filter((p) => p.building)
  let buildingNote = ''
  if (building.length > 0) {
    buildingNote = `（${building.map((p) => {
      const b = p.building!
      const pct = b.total > 0 ? Math.round((b.done / b.total) * 100) : 0
      return `${p.name} 索引构建中 ${pct}%`
    }).join('、')}，本次为部分检索结果）`
  }
  // 未构建的库（部分）：提示单独构建
  if (notIndexed.length > 0) {
    buildingNote += `（${notIndexed.map((p) => p.name).join('、')} 索引未构建未参与检索，请到「知识库」页面点「重建索引」）`
  }
  status(retrievalId, hits.length ? `命中 ${hits.length} 个相关片段${buildingNote}` : `未命中知识库片段${buildingNote}`, 'done')

  /* 2) 组装消息 */
  const history = db.listMessages(payload.conversationId)
    .slice(-11, -1)
    .filter((m) => m.content && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => {
      // 历史用户消息的文档附件文本一并还原，保持多轮上下文一致；图片 dataUrl 落库时已剥离，用占位说明
      const extra = m.role === 'user' ? historyAttachmentsText(m.attachments) : ''
      return { role: m.role as 'user' | 'assistant', content: extra ? `${m.content}${extra}` : m.content }
    })

  /* 技能：手动勾选的直接注入系统提示，其余作为工具供模型按需调用 */
  const enabledSkills = db.listSkills().filter((s) => s.enabled)
  const manualIds = new Set(payload.skillIds ?? [])
  const manualSkills = enabledSkills.filter((s) => manualIds.has(s.id))
  const autoSkills = enabledSkills.filter((s) => !manualIds.has(s.id))

  // 只有附件、没有文字时，给模型一个明确的占位问题，避免生成空泛的"用户问题："提示
  const effectiveQuestion = question.trim() || '（用户本次只上传了附件，请阅读附件内容并给出简要总结，或询问用户希望如何处理）'
  // 纯附件提问且知识库无命中时放宽 strict，避免"知识库暂无信息"的措辞干扰模型读附件
  const strict = !workDir && !(hasUsableAttachment && hits.length === 0)
  const prompt = buildRagPrompt(effectiveQuestion, hits, strict) + buildAttachmentsText(payload.attachments ?? [])
  const userContent = buildUserContent(prompt, payload.attachments ?? [])
  const messages: OpenAiMessage[] = [
    { role: 'system', content: systemPrompt(workDir, hits.length > 0) + skillsPrompt(manualSkills, autoSkills) },
    ...history,
    { role: 'user', content: userContent },
  ]

  /* 3) 生成 + 工具调用循环 */
  let answer = ''
  // 带文件包的技能（导入包 / 知识库导出包）都允许模型读取包内文件
  const packageSkills = enabledSkills.filter((s) => !!s.packagePath)
  const workspaceTools = workDir
    ? (ENABLE_COMMAND_TOOL ? WORKSPACE_TOOLS : WORKSPACE_TOOLS.filter((t) => t.function.name !== 'run_command'))
    : []
  const toolList: ToolSpec[] = [
    ...workspaceTools,
    ...(autoSkills.length > 0 ? [skillTool(autoSkills)] : []),
    ...(packageSkills.length > 0 ? [skillFileTool(packageSkills)] : []),
  ]
  const tools = toolList.length > 0 ? toolList : undefined
  let finished = false
  const maxRounds = readMaxRounds()

  // maxRounds === 0 表示无限制，循环只靠模型停止调用工具来结束
  for (let round = 0; maxRounds === 0 || round < maxRounds; round += 1) {
    const thinkId = `think-${round}`
    status(thinkId, round === 0 ? '模型正在生成…' : `第 ${round + 1} 轮推理…`)
    let roundText = ''
    let calls: ToolCall[] = []

    for await (const event of streamChatEvents(model, messages, { tools })) {
      if (event.type === 'delta') roundText += event.text
      else calls = event.calls
    }
    status(thinkId, '推理完成', 'done')

    if (calls.length === 0) {
      // 最终文本轮：逐块推给渲染层，保持打字机效果
      for (const ev of chunkText(roundText)) hooks.onDelta(ev)
      answer = roundText
      finished = true
      break
    }

    if (roundText.trim()) status(`note-${round}`, `模型说明：${roundText.trim().slice(0, 120)}`, 'done')
    messages.push({
      role: 'assistant',
      content: roundText || null,
      tool_calls: calls.map((c) => ({
        id: c.id || `call-${randomUUID()}`,
        type: 'function',
        function: { name: c.name, arguments: c.arguments },
      })),
    })

    for (const call of calls) {
      const args = parseArgs(call.arguments)
      const id = `tool-${call.id || randomUUID()}`
      emit({ type: 'tool', id, name: call.name, args, state: 'running' })
      const result = call.name === SKILL_TOOL_NAME
        ? runSkillTool(autoSkills, args)
        : call.name === SKILL_FILE_TOOL_NAME
          ? runSkillFileTool(packageSkills, args)
          : workDir
            ? await runWorkspaceTool(workDir, call.name, args)
            : `错误：当前未选择工作目录，不能调用工具 ${call.name}`
      const isError = result.startsWith('错误：')
      emit({
        type: 'tool', id, name: call.name, args,
        state: isError ? 'error' : 'done',
        ...(isError ? { error: result } : { result }),
      })
      messages.push({
        role: 'tool',
        tool_call_id: call.id || id,
        content: result.slice(0, 20000),
      })
    }
  }

  if (!finished) {
    answer = `已达到最大工具调用轮数（${maxRounds} 轮），任务可能尚未全部完成。可以追加一句「继续」让我接着做。`
    hooks.onDelta(answer)
  }

  const refs: Citation[] = hits.map((h, i) => ({
    index: i + 1,
    documentId: h.documentId,
    documentName: h.documentName,
    chunkId: h.id,
    excerpt: h.content.slice(0, 320),
    score: h.score,
    ordinal: h.ordinal,
    kbId: h.kbId,
    kbName: h.kbName,
  }))

  return { content: answer, refs, events }
}

/** 把整段文本按小片推送，模拟流式输出（渲染层用同一套 onChunk 逻辑） */
function chunkText(text: string, size = 12): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out
}
