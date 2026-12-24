/** 主进程与渲染进程共享的数据类型 */

export type MessageRole = 'user' | 'assistant' | 'system'

export interface ModelConfig {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
  maxTokens: number
  isActive: boolean
  createdAt: string
}

/**
 * 向量检索（RAG）的 embedding 模型配置：OpenAI 兼容 /embeddings 端点。
 * 存 settings 表 key 'embeddingConfig'；为空表示未启用（检索回退纯 BM25）。
 */
export interface EmbeddingConfig {
  baseUrl: string
  apiKey: string
  model: string
}

/** 知识库来源类型：手动上传 / 本地文档目录 / 代码工程目录 / GitHub 仓库 / 通用 Git 仓库 / S3 兼容对象存储 */
export type KnowledgeSourceType = 'manual' | 'local-docs' | 'code' | 'github' | 'git' | 's3'

/**
 * S3 源连接配置：兼容 AWS S3 / MinIO / 阿里云 OSS / 腾讯云 COS 等。
 * 凭据与配置集中存 settings 表（单个 JSON），所有知识库共用一份连接。
 */
export interface S3Config {
  /** 服务端点，AWS 官方 S3 可留空（由 region 推导）；自建服务必填，如 http://localhost:9000 */
  endpoint: string
  /** 区域，AWS 必填（如 us-east-1）；兼容存储通常填 us-east-1 即可 */
  region: string
  /** 默认桶名（可在导入时按知识库覆盖） */
  bucket: string
  /** 访问密钥 ID */
  accessKeyId: string
  /** 秘密访问密钥（仅存本机 settings 表） */
  secretAccessKey: string
  /** 是否强制 path-style 寻址：自建 MinIO / OSS / COS 通常为 true，AWS 为 false */
  forcePathStyle: boolean
}

/** 渲染层展示用的 S3 配置：隐藏秘密密钥明文，只回传是否已设置 */
export interface S3ConfigView extends Omit<S3Config, 'secretAccessKey'> {
  hasSecret: boolean
}

/** S3 知识库来源元数据（序列化存 source_meta） */
export interface S3SourceMeta {
  /** 桶名 */
  bucket: string
  /** 导入时使用的对象前缀（目录），展示用 */
  prefix?: string
}

/** S3 目录中的一个可索引对象（type 与 documents.ts 的 DocType 对齐） */
export interface S3ObjectInfo {
  key: string
  size: number
  type: 'docx' | 'markdown' | 'code'
}

/** S3 导入结果统计 */
export interface S3ImportResult {
  total: number
  imported: number
  skipped: number
  truncated?: boolean
}

/** S3 导入进度事件（主进程 s3:progress） */
export interface S3ImportProgress {
  stage: 'list' | 'download' | 'parse' | 'save'
  done: number
  total: number
}

/** GitHub 仓库来源的元数据（序列化存 source_meta） */
export interface GithubSourceMeta {
  owner: string
  repo: string
  branch: string
  /** owner/repo，展示用（可选，旧数据可能没有） */
  fullName?: string
}

/**
 * 解析知识库的 GitHub 来源元数据：
 * 单仓库为单个对象；多仓库合并建库时存为 { repos: [...] }。
 */
export function parseGithubMetas(sourceMeta: string): GithubSourceMeta[] {
  try {
    const raw = JSON.parse(sourceMeta || '{}') as unknown
    if (Array.isArray(raw)) return raw as GithubSourceMeta[]
    const obj = raw as { repos?: GithubSourceMeta[] } & Partial<GithubSourceMeta>
    if (Array.isArray(obj.repos) && obj.repos.length > 0) return obj.repos
    if (obj.owner && obj.repo) return [obj as GithubSourceMeta]
  } catch { /* 非法 JSON 走空数组 */ }
  return []
}

/** 平台仓库列表项（git:listRepos 返回，归一化各平台 API 差异） */
export interface GitPlatformRepo {
  name: string
  fullName: string
  cloneUrl: string
  private: boolean
  description: string
  defaultBranch: string
  updatedAt: string
}

/** 通用 Git 导入的仓库选择（向导 picker 模式回传给外层）：账号 + 勾选的仓库集合 */
export interface GitRepoSelection {
  /** 平台：auto 表示按服务器地址自动探测 */
  platform: string
  /** 自建/Gitea 的服务器地址（知名平台留空） */
  baseUrl: string
  username: string
  password: string
  useSaved?: boolean
  /** 勾选的仓库 */
  repos: GitPlatformRepo[]
}

/** 通用 Git 仓库来源的元数据（序列化存 source_meta） */
export interface GitSourceMeta {
  url: string
  host: string
  fullName: string
  branch: string
  /** 实际命中的平台（自动探测后写入） */
  platform?: string
  /** 服务器地址（自建/Gitea） */
  baseUrl?: string
}

/** 解析通用 Git 来源元数据；非法 JSON 返回 null */
export function parseGitMeta(sourceMeta: string): GitSourceMeta | null {
  try {
    const obj = JSON.parse(sourceMeta || '{}') as Partial<GitSourceMeta>
    if (obj && typeof obj.url === 'string' && obj.url) return obj as GitSourceMeta
  } catch { /* 非法 JSON */ }
  return null
}

/**
 * 解析通用 Git 来源元数据数组（与 parseGithubMetas 对称）：
 * 单仓库为单个对象；多仓库合并建库时存为 { repos: [...] }。
 */
export function parseGitMetas(sourceMeta: string): GitSourceMeta[] {
  try {
    const raw = JSON.parse(sourceMeta || '{}') as unknown
    if (Array.isArray(raw)) return raw as GitSourceMeta[]
    const obj = raw as { repos?: GitSourceMeta[] } & Partial<GitSourceMeta>
    if (Array.isArray(obj.repos) && obj.repos.length > 0) return obj.repos
    if (obj && typeof obj.url === 'string' && obj.url) return [obj as GitSourceMeta]
  } catch { /* 非法 JSON 走空数组 */ }
  return []
}

/** 解析 S3 来源元数据；非法 JSON 返回 null */
export function parseS3Meta(sourceMeta: string): S3SourceMeta | null {
  try {
    const obj = JSON.parse(sourceMeta || '{}') as Partial<S3SourceMeta>
    if (obj && typeof obj.bucket === 'string' && obj.bucket) return obj as S3SourceMeta
  } catch { /* 非法 JSON */ }
  return null
}

export interface KnowledgeBase {
  id: string
  name: string
  description: string
  sourceType: KnowledgeSourceType
  /** 本地目录路径（local-docs / code 用） */
  sourcePath: string
  /** 来源附加信息（JSON 字符串，如 GitHub owner/repo/branch） */
  sourceMeta: string
  /** 忽略规则（gitignore 风格逐行文本）；命中的文档不进检索索引 */
  ignoreRules?: string
  createdAt: string
  docCount?: number
}

export interface DocumentInfo {
  id: string
  kbId: string
  name: string
  /** 相对导入根的路径（本地目录/仓库/对象存储），供忽略规则匹配；历史文档为空 */
  relPath?: string
  type: string
  size: number
  chunkCount: number
  createdAt: string
  /** 是否被当前知识库的忽略规则命中（命中则不参与检索） */
  ignored?: boolean
}

export interface Citation {
  index: number
  documentId: string
  documentName: string
  chunkId: string
  excerpt: string
  score: number
  ordinal: number
  /** 多知识库检索时标注来源库 */
  kbId?: string
  kbName?: string
}

/** Agent 运行过程中的可视化事件（工具调用、阶段状态、检索统计） */
export interface AgentStatusEvent {
  type: 'status'
  id: string
  text: string
  state: 'running' | 'done'
}
export interface AgentToolEvent {
  type: 'tool'
  id: string
  name: string
  args: Record<string, unknown>
  state: 'running' | 'done' | 'error'
  result?: string
  error?: string
}
export interface AgentRetrievalEvent {
  type: 'retrieval'
  id: string
  kbName: string
  count: number
}
export type AgentEvent = AgentStatusEvent | AgentToolEvent | AgentRetrievalEvent

/** 对话附件：图片走 data URL（多模态），文档走提取后的纯文本 */
export type AttachmentKind = 'image' | 'document'

export interface ChatAttachment {
  id: string
  /** 原始文件名 */
  name: string
  kind: AttachmentKind
  /** MIME 类型（如 image/png、text/plain） */
  mime: string
  /** 原始字节数 */
  size: number
  /** 图片：base64 data URL（含前缀），非图片为空 */
  dataUrl?: string
  /** 文档：提取出的纯文本，非文档为空 */
  text?: string
  /** 是否因体积/长度上限被截断 */
  truncated?: boolean
  /** 解析失败说明（仍随消息展示，但不注入模型） */
  error?: string
}

export interface ChatMessage {
  id: string
  conversationId: string
  role: MessageRole
  content: string
  refs: Citation[]
  /** 工作模式下该条回答产生的工具调用 / 阶段事件（可折叠展示） */
  events?: AgentEvent[]
  /** 用户消息附带的附件（落库时图片 dataUrl 会被剥离，仅留元信息） */
  attachments?: ChatAttachment[]
  createdAt: string
}

/** 技能：一段可复用的指令，问答时手动勾选注入或由模型按需调用 */
export interface Skill {
  id: string
  name: string
  description: string
  instructions: string
  enabled: boolean
  createdAt: string
  updatedAt: string
  /** manual：界面里手写；package：从 SKILL.md 文件包导入；kb：由知识库导出生成 */
  source: 'manual' | 'package' | 'kb'
  /** 文件包在应用数据目录下的绝对路径（仅 package / kb） */
  packagePath: string
  /** 文件包内的相对路径清单（仅 package / kb） */
  files: string[]
  /** 导入来源链接（GitHub 导入时记录） */
  sourceUrl: string
  /** 来源知识库 id（仅 kb），用于展示「来自知识库 X」 */
  kbId?: string
  /** 导出时的文档数量与大致字节数（仅 kb） */
  kbDocCount?: number
}

/** 知识库导出技能包的请求 */
export interface ExportKbSkillInput {
  kbId: string
  /** 技能名称，默认取知识库名 */
  name?: string
  /** 技能描述，默认自动生成 */
  description?: string
  /** 追加到 SKILL.md 指令正文的自定义说明 */
  extraInstructions?: string
  /** 同名技能已存在时是否覆盖（覆盖会重建文件包） */
  overwrite?: boolean
}

/** 知识库导出技能包的预览信息（导出前展示规模） */
export interface KbSkillPreview {
  kbId: string
  kbName: string
  docCount: number
  chunkCount: number
  /** 去重拼接后的正文总字节数 */
  totalBytes: number
  /** 单文件体积超限、将被拆分的文件数 */
  splitFiles: number
}

/** 每个会话独立保存自己的模型、知识库集合、工作目录与手动启用的技能 */
export interface ConversationConfig {
  modelId: string
  kbIds: string[]
  workDir: string
  skillIds?: string[]
}

export interface Conversation {
  id: string
  /** 兼容字段：kbIds 的第一个（或空串） */
  kbId: string
  title: string
  createdAt: string
  updatedAt: string
  modelId?: string
  kbIds?: string[]
  workDir?: string
  skillIds?: string[]
}

/** 发起一次对话所需的全部上下文 */
export interface AskPayload {
  conversationId: string
  question: string
  modelId: string
  kbIds: string[]
  workDir: string
  /** 本次手动启用的技能 id；未勾选的启用技能仍可由模型按需调用 */
  skillIds?: string[]
  /** 本次随问题一起发送的附件（文档文本 / 图片 data URL） */
  attachments?: ChatAttachment[]
}

export interface SearchHit {
  id: string
  documentId: string
  documentName: string
  content: string
  score: number
  ordinal: number
}

/** 启动时从磁盘异步回读索引的进度（供标题栏 / 检索状态条展示） */
export interface IndexLoadingStatus {
  loading: boolean
  done: number
  total: number
  /** 当前正在读回的知识库 id；排队中的见 pendingIds */
  currentKbId: string | null
  /** 当前这个库的还原进度 0-100 */
  percent: number
  pendingIds: string[]
  loadedIds: string[]
  failedIds: string[]
}

/** MiniSearch 索引的可观测状态（供「检索测试」面板展示） */
export interface SearchIndexStatus {
  kbId: string
  documents: number
  chunks: number
  /** 内存索引是否已在本次运行中构建；false 表示尚未构建或正在后台构建 */
  indexed: boolean
  /** 后台构建进度；null 表示当前没有构建在进行。phase 区分词法/向量阶段（未配向量模型时恒为 bm25） */
  building: { total: number; done: number; running: boolean; phase?: 'bm25' | 'embedding' } | null
  /** 启动时正从磁盘读回该库索引（与后台构建分开显示） */
  loading?: boolean
  tokenizer: string
  /** 当前已生效的术语词典词数（参与整词切分） */
  dictionaryTerms?: number
  options: { prefix: boolean; fuzzy: number; combineWith: string }
}

export interface AskResult {
  content: string
  refs: Citation[]
}

export interface IpcResult<T> {
  ok: boolean
  data?: T
  error?: string
}

/* ================= 应用分析 ================= */

/** 扫描到的本机已安装应用（各平台归一化为同一结构） */
export interface InstalledApp {
  /** 稳定标识：平台 + 规范化名称，用作分析缓存 key */
  id: string
  name: string
  version: string
  publisher: string
  path: string
  platform: 'darwin' | 'win32' | 'linux'
  /** 扫描来源：system_profiler / applications / registry / desktop */
  source: string
}

/** 本机使用统计（按 appId 归档，各字段为 null 表示该数据源无法提供） */
export interface AppUsage {
  /** 累计使用/启动次数（macOS kMDItemUseCount，Windows UserAssist） */
  launchCount: number | null
  /** 最后使用时间 ISO */
  lastUsedAt: string | null
  /** 有使用记录的天数 */
  usedDays: number | null
  /** 累计前台使用秒数（macOS KnowledgeC /app/usage） */
  usageSeconds: number | null
  /** 使用会话数（macOS KnowledgeC /app/usage） */
  sessions: number | null
  /** 实际采到数据的来源 */
  sources: ('spotlight' | 'knowledge' | 'userassist')[]
}

/** 使用数据采集能力，用于界面给出权限/降级提示 */
export interface UsageCapabilities {
  platform: 'darwin' | 'win32' | 'linux'
  spotlight: boolean
  knowledge: boolean
  userAssist: boolean
  hint: string
}

export interface UsageResult {
  usage: Record<string, AppUsage>
  capabilities: UsageCapabilities
}

/** 网络检索得到的一条证据片段 */
export interface WebSnippet {
  title: string
  url: string
  snippet: string
}

/** 可替换的同类软件推荐 */
export interface AppAlternative {
  name: string
  reason: string
  openSource: boolean
  githubUrl: string
  stars: number | null
  license: string
}

/** 单个应用的完整分析结果（落库缓存） */
export interface AppAnalysis {
  appId: string
  name: string
  category: string
  description: string
  openSource: boolean
  githubUrl: string
  stars: number | null
  license: string
  alternatives: AppAlternative[]
  sources: WebSnippet[]
  /** web = 有网络检索证据；model = 仅依据模型知识（联网失败时降级） */
  evidence: 'web' | 'model'
  modelName: string
  analyzedAt: string
  error?: string
}

/** 批量分析进度事件 */
export interface AppAnalyzeProgress {
  done: number
  total: number
  current: string
  status: 'running' | 'done' | 'stopped' | 'error'
}

export interface AppAnalyzePayload {
  apps: InstalledApp[]
  modelId: string
  force?: boolean
}

/* ================= 术语字典（分词表 + 出处地图） ================= */

/** 词条归类 */
export type TermCategory =
  | 'language' | 'framework' | 'database' | 'middleware'
  | 'infra' | 'tool' | 'concept' | 'other'

/** system = 应用内置、随版本升级同步；user = 用户自己维护，系统词典更新绝不触碰 */
export type TermDictionary = 'system' | 'user'

export interface TermEntry {
  id: string
  /** 规范化匹配词（小写），与 dictionary 组成唯一键 */
  term: string
  /** 展示形式（保留大小写，如 Redis / Node.js） */
  label: string
  category: TermCategory
  dictionary: TermDictionary
  note: string
  /** 词条 Logo：base64 data URI（来自内置词典库）；用户词或没有图标时为空串 */
  icon: string
  createdAt: string
  updatedAt: string
  /** 聚合统计：出现在多少个文档 / 累计提及次数 */
  docCount: number
  hitCount: number
}

/** 一个词在一个文档中的出处（含路径与上下文片段） */
export interface TermOccurrence {
  id: string
  termId: string
  term: string
  kbId: string
  kbName: string
  documentId: string
  documentName: string
  /** 本地目录 + 文件名，或 GitHub 仓库 URL；手动上传为文档名 */
  path: string
  chunkId: string
  ordinal: number
  snippet: string
  count: number
}

export interface TermGraphNode {
  id: string
  name: string
  /** term: 词条；document: 一份 md/docx 文档；project: 知识库/工程（文档的上层） */
  kind: 'term' | 'document' | 'project'
  category: number
  value: number
  symbolSize: number
  dictionary?: TermDictionary
  categoryName?: string
  /** 词条 Logo：base64 data URI（来自内置词典库），无图标时为空 */
  icon?: string
  kbId?: string
  path?: string
  docCount?: number
  sourceType?: KnowledgeSourceType
}

export interface TermGraphLink {
  source: string
  target: string
  value: number
  /** occurrence: 词↔文档出处；hierarchy: 文档↔所属工程 */
  kind?: 'occurrence' | 'hierarchy'
}

export interface TermGraph {
  nodes: TermGraphNode[]
  links: TermGraphLink[]
  categories: { name: string }[]
  stats: { terms: number; projects: number; documents: number; links: number }
  /** 大库保护：关系条数超过渲染上限（GRAPH_LINK_CAP）时按词频截断，记录原始条数与上限 */
  truncated?: { from: number; cap: number }
}

/**
 * 图谱分块拉取元信息：整张图（几千个节点 + 每个词条节点带 base64 图标 + 上万条连线）
 * 一次过 IPC 会触发 V8 ValueSerializer 序列化超大 payload 的 SIGTRAP 闪退
 * （与图标流式化是同一类问题）。主进程构建后缓存，渲染层按 token 分块拉取。
 */
export interface TermGraphMeta {
  token: string
  stats: TermGraph['stats']
  categories: { name: string }[]
  nodeCount: number
  linkCount: number
  /** 大库保护：关系条数超过渲染上限时按词频截断，给界面提示 */
  truncated?: TermGraph['truncated']
}

/** 全量出处（每条带上下文片段）同样走分块拉取；大库时主进程按词频截断本地缓存行数 */
export interface TermOccurrenceMeta {
  token: string
  /** 全库出处总行数（统计口径用，与本地缓存行数解耦） */
  count: number
  /** 全库覆盖文档数 */
  docs: number
  /** 本地缓存行数超过上限被截断（词条详情按需查询单词条，不受影响） */
  capped: boolean
}

/** 分块拉取的响应片：items 为本片数据，next 是下一片起始下标，done 表示已取完 */
export interface IpcPullChunk<T> {
  items: T[]
  next: number
  done: boolean
  total: number
}

export interface TermScanResult {
  documents: number
  chunks: number
  occurrences: number
  scannedAt: string
}

/** 用户词典 JSON（导入 / 导出；只涉及用户词典，系统词典由应用版本维护） */
export interface TermDictionaryFile {
  version: number
  exportedAt: string
  dictionary: 'user'
  terms: Array<{
    term: string
    label: string
    category: TermCategory
    note: string
  }>
}

/** 系统词典版本同步结果 */
export interface TermSyncResult {
  version: string
  added: number
  updated: number
  removed: number
  userTerms: number
}

export interface TermImportResult {
  added: number
  updated: number
  skipped: number
}
