/**
 * 应用分析编排：网络检索证据 → 大模型结构化判断 → GitHub 真实 star 校正 → 落库缓存。
 * 批量任务串行执行（避免模型与 GitHub 限流），通过事件把进度/单条结果推给渲染层。
 */
import * as db from './db'
import { streamChatEvents, type OpenAiMessage } from './llm'
import { collectEvidence, getRepoExact, parseRepoName, type GithubRepoHit } from './web-search'
import type { AppAlternative, AppAnalysis, AppAnalyzePayload, AppAnalyzeProgress, InstalledApp, WebSnippet } from '../shared/types'

export interface AnalyzerHooks {
  onProgress: (p: AppAnalyzeProgress) => void
  onResult: (a: AppAnalysis) => void
  onDone: (p: AppAnalyzeProgress) => void
  onError: (message: string) => void
}

let stopRequested = false
let running = false

export function stopAnalysis(): void {
  stopRequested = true
}
export function isAnalyzing(): boolean {
  return running
}

const SYSTEM = `你是软件情报分析助手。根据「应用信息」「网络检索证据」「GitHub 候选仓库」，输出严格的 JSON 对象（不要 Markdown 围栏、不要任何额外文字）：
{
  "category": "软件类型，如 浏览器 / IDE / 图像处理 / 数据库 / 通讯 / 系统工具 / 开发工具 / 办公 / 播放器 / 游戏 等",
  "description": "中文 2-3 句说明该软件的作用与主要特点",
  "openSource": true 或 false,
  "githubUrl": "开源且能确认仓库时给 https://github.com/owner/repo，否则空字符串",
  "license": "许可证如 MIT / Apache-2.0 / GPL-3.0，未知填空字符串",
  "alternatives": [
    { "name": "同类可替换软件名", "reason": "中文一句说明为何可替换", "openSource": true 或 false, "githubUrl": "能确认的仓库地址或空字符串", "license": "许可证或空字符串" }
  ]
}
规则：
1. 优先采用检索证据与 GitHub 候选仓库；不确定是否开源就不要给仓库地址，openSource 填 false。
2. githubUrl 必须是真实存在、能在候选仓库或证据中印证的地址，严禁编造。
3. alternatives 给 2-4 个同类、活跃、可实际替换的软件，尽量覆盖开源选项；如果本身已开源，优先推荐同类开源软件。
4. category / description / reason 一律使用简体中文。`

function buildUserMessage(app: InstalledApp, snippets: WebSnippet[], repos: GithubRepoHit[]): string {
  const evidence = snippets.length
    ? snippets.map((s, i) => `[S${i + 1}] ${s.title}\n${s.url}\n${s.snippet}`).join('\n\n')
    : '（本次网络检索未返回结果，请基于你的知识谨慎判断，并避免给出无法确认的仓库地址）'
  const repoText = repos.length
    ? repos.map((r, i) => `[G${i + 1}] ${r.fullName} · ${r.stars} stars · ${r.license || '许可证未知'} · ${r.description}`).join('\n')
    : '（未检索到候选仓库）'
  return `应用信息：
- 名称：${app.name}
- 版本：${app.version || '未知'}
- 发布者：${app.publisher || '未知'}
- 平台：${app.platform}
- 安装位置：${app.path || '未知'}

网络检索证据：
${evidence}

GitHub 候选仓库（含 star 数）：
${repoText}

请输出该应用的类型、作用、是否开源与仓库地址，以及同类可替换软件推荐。只输出 JSON。`
}

function parseJsonObject(text: string): any | null {
  const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try { return JSON.parse(cleaned.slice(start, end + 1)) } catch { return null }
}

function asBool(v: unknown): boolean {
  return v === true || v === 'true' || v === 'yes'
}
function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function normalizeAlternatives(raw: unknown): AppAlternative[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, 4).map((r: any) => ({
    name: asString(r?.name),
    reason: asString(r?.reason),
    openSource: asBool(r?.openSource),
    githubUrl: asString(r?.githubUrl),
    stars: Number.isFinite(Number(r?.stars)) ? Number(r.stars) : null,
    license: asString(r?.license),
  })).filter((a: AppAlternative) => a.name)
}

/** 单个应用的完整分析（含缓存、联网、模型、star 校正） */
export async function analyzeOne(
  app: InstalledApp,
  modelId: string,
  force = false,
): Promise<AppAnalysis> {
  if (!force) {
    const hit = db.getAppAnalysis(app.id)
    if (hit && !hit.error) return hit
  }
  const model = db.getModel(modelId) ?? db.getActiveModel()
  if (!model) throw new Error('请先在「模型配置」页面添加并启用一个模型')

  const { snippets, repos } = await collectEvidence(app.name)
  const messages: OpenAiMessage[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: buildUserMessage(app, snippets, repos) },
  ]
  let text = ''
  for await (const event of streamChatEvents(model, messages)) {
    if (event.type === 'delta') text += event.text
  }
  const parsed = parseJsonObject(text)
  if (!parsed) throw new Error('模型未返回可解析的结构化结果')

  let githubUrl = asString(parsed.githubUrl)
  let stars: number | null = null
  let license = asString(parsed.license)
  let openSource = asBool(parsed.openSource)

  // 用 GitHub API 校正仓库地址与真实 star 数，抑制模型幻觉
  const repoName = parseRepoName(githubUrl)
  if (repoName) {
    const exact = await getRepoExact(repoName)
    if (exact) {
      githubUrl = exact.url
      stars = exact.stars
      if (exact.license && !license) license = exact.license
      openSource = true
    } else {
      // 候选仓库里找同名印证，找不到就不声称有仓库
      const match = repos.find((r) => r.fullName.toLowerCase() === repoName.toLowerCase())
      if (match) {
        githubUrl = match.url
        stars = match.stars
        openSource = true
      } else {
        githubUrl = ''
        stars = null
      }
    }
  }

  const alternatives = normalizeAlternatives(parsed.alternatives)
  // 只对明确给了地址的替代品校正 star（并发、限量，失败降级为 null）
  const withUrl = alternatives.filter((a) => parseRepoName(a.githubUrl)).slice(0, 3)
  await Promise.all(withUrl.map(async (alt) => {
    const exact = await getRepoExact(parseRepoName(alt.githubUrl))
    if (exact) {
      alt.githubUrl = exact.url
      alt.stars = exact.stars
      alt.openSource = true
      if (exact.license && !alt.license) alt.license = exact.license
    }
  }))

  const analysis: AppAnalysis = {
    appId: app.id,
    name: app.name,
    category: asString(parsed.category) || '未分类',
    description: asString(parsed.description) || '暂无说明',
    openSource: openSource && !!githubUrl,
    githubUrl,
    stars,
    license,
    alternatives,
    sources: snippets.slice(0, 8),
    evidence: snippets.length > 0 ? 'web' : 'model',
    modelName: model.name,
    analyzedAt: new Date().toISOString(),
  }
  db.saveAppAnalysis(analysis)
  return analysis
}

/** 批量分析：立即返回，通过 hooks 推送进度与结果 */
export async function analyzeBatch(payload: AppAnalyzePayload, hooks: AnalyzerHooks): Promise<void> {
  if (running) {
    hooks.onError('已有分析任务在运行，请先停止或等待完成')
    return
  }
  running = true
  stopRequested = false
  const apps = payload.apps ?? []
  const total = apps.length
  let done = 0
  try {
    for (const app of apps) {
      if (stopRequested) break
      hooks.onProgress({ done, total, current: app.name, status: 'running' })
      try {
        const result = await analyzeOne(app, payload.modelId, payload.force)
        hooks.onResult(result)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const failed: AppAnalysis = {
          appId: app.id, name: app.name, category: '分析失败',
          description: `分析失败：${message}`, openSource: false, githubUrl: '', stars: null,
          license: '', alternatives: [], sources: [], evidence: 'model',
          modelName: '', analyzedAt: new Date().toISOString(), error: message,
        }
        hooks.onResult(failed)
        hooks.onError(`${app.name}：${message}`)
      }
      done += 1
      hooks.onProgress({ done, total, current: app.name, status: 'running' })
    }
    const stopped = stopRequested
    const final: AppAnalyzeProgress = { done, total, current: '', status: stopped ? 'stopped' : 'done' }
    hooks.onProgress(final)
    hooks.onDone(final)
  } finally {
    running = false
    stopRequested = false
  }
}
