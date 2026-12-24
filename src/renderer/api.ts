/** window.api 的 TypeScript 类型 + 统一结果拆包 */
import type {
  AgentEvent,
  AppAnalysis,
  AppAnalyzePayload,
  AppAnalyzeProgress,
  AskPayload,
  InstalledApp,
  ChatAttachment,
  ChatMessage,
  Conversation,
  ConversationConfig,
  DocumentInfo,
  ExportKbSkillInput,
  IpcResult,
  IndexLoadingStatus,
  KbSkillPreview,
  KnowledgeBase,
  ModelConfig,
  EmbeddingConfig,
  S3Config,
  S3ConfigView,
  S3ImportProgress,
  S3ImportResult,
  S3ObjectInfo,
  SearchHit,
  SearchIndexStatus,
  Skill,
  TermCategory,
  TermEntry,
  TermGraph,
  TermGraphMeta,
  IpcPullChunk,
  TermOccurrence,
  TermOccurrenceMeta,
  TermImportResult,
  TermScanResult,
  UsageResult,
  GitPlatformRepo,
} from '@/shared/types'

/** 从 shared 透传的 S3 / Git 类型，供组件从 api 统一导入 */
export type { S3Config, S3ConfigView, S3ImportProgress, S3ImportResult, S3ObjectInfo, GitRepoSelection, GitPlatformRepo } from '@/shared/types'

type Unwrap<T> = T extends IpcResult<infer U> ? U : T

export interface GithubRepo {
  fullName: string
  name: string
  owner: string
  private: boolean
  defaultBranch: string
  description: string
}

/** 重建出处进度事件（主进程 terms:progress） */
export interface TermScanProgress {
  /** load：载入各知识库分块；match：词典匹配分块；save：写回出处表 */
  stage: 'load' | 'match' | 'save'
  done: number
  total: number
}

/** GitHub 导入进度事件（主进程 github:progress） */
export interface GithubImportProgress {
  /** 正在导入的仓库 owner/name */
  repo: string
  /** download：归档字节；extract：解压条目；parse：解析分块；save：入库；files：逐文件兜底 */
  stage: 'download' | 'extract' | 'parse' | 'save' | 'files'
  done: number
  total: number
}

export interface DeviceCodeInfo {
  deviceCode: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
}

export type DevicePollResult =
  | { status: 'success'; token: string }
  | { status: 'pending' | 'slow_down' | 'expired' | 'denied' }
  | { status: 'error'; message: string }

interface ElectronApi {
  getPathForFile: (file: File) => string
  app: {
    dataPath: () => Promise<IpcResult<{ path: string; dir: string }>>
    openDataDir: () => Promise<IpcResult<boolean>>
    /** 用系统文件管理器打开本地目录；成功返回空串 */
    openPath: (target: string) => Promise<IpcResult<string>>
  }
  window: {
    minimize: () => Promise<unknown>
    maximize: () => Promise<unknown>
    close: () => Promise<unknown>
    getTheme: () => Promise<IpcResult<'dark' | 'light'>>
    setTheme: (theme: 'dark' | 'light') => Promise<IpcResult<string>>
    getOpacity: () => Promise<IpcResult<number>>
    setOpacity: (value: number) => Promise<IpcResult<number>>
    /** null = 跟随窗口透明度 */
    getCardOpacity: () => Promise<IpcResult<number | null>>
    setCardOpacity: (value: number | null) => Promise<IpcResult<number | null>>
  }
  settings: {
    /** 读取通用设置（db settings 表），不存在时返回 null */
    get: (key: string) => Promise<IpcResult<string | null>>
    set: (key: string, value: string) => Promise<IpcResult<boolean>>
  }
  models: {
    list: () => Promise<IpcResult<ModelConfig[]>>
    save: (cfg: Omit<ModelConfig, 'id' | 'createdAt'> & { id?: string }) => Promise<IpcResult<ModelConfig>>
    remove: (id: string) => Promise<IpcResult<boolean>>
    activate: (id: string) => Promise<IpcResult<boolean>>
    /** 拉取 OpenAI 兼容服务的 /models 列表（仅配置界面使用，不落库） */
    fetchModels: (payload: { baseUrl: string; apiKey: string }) => Promise<IpcResult<string[]>>
  }
  embeddings: {
    /** 测试 /embeddings 连通性（仅配置界面使用） */
    test: (cfg: EmbeddingConfig) => Promise<IpcResult<{ dim: number }>>
  }
  skills: {
    list: () => Promise<IpcResult<Skill[]>>
    save: (input: { id?: string; name: string; description?: string; instructions: string; enabled?: boolean }) =>
      Promise<IpcResult<Skill>>
    remove: (id: string) => Promise<IpcResult<boolean>>
    toggle: (id: string, enabled: boolean) => Promise<IpcResult<Skill>>
    /** 弹出选择框导入本地技能包（文件夹或 .zip）；用户取消时返回 null */
    importPath: (kind: 'dir' | 'zip', overwrite?: boolean) => Promise<IpcResult<Skill | null>>
    importGitHub: (url: string, overwrite?: boolean) => Promise<IpcResult<Skill>>
    reveal: (id: string) => Promise<IpcResult<boolean>>
    /** 知识库转技能：导出前预览规模 */
    previewKb: (kbId: string) => Promise<IpcResult<KbSkillPreview>>
    /** 知识库转技能：导出技能包并注册 */
    exportKb: (input: ExportKbSkillInput) => Promise<IpcResult<Skill>>
  }
  kb: {
    list: () => Promise<IpcResult<KnowledgeBase[]>>
    create: (
      name: string,
      description: string,
      sourceType?: KnowledgeBase['sourceType'],
      sourcePath?: string,
      sourceMeta?: string,
    ) => Promise<IpcResult<KnowledgeBase>>
    remove: (id: string) => Promise<IpcResult<boolean>>
    rename: (id: string, name: string, description: string) => Promise<IpcResult<boolean>>
    ignoreRules: {
      get: (id: string) => Promise<IpcResult<string>>
      preview: (id: string, rules: string) => Promise<IpcResult<Array<{ name: string; relPath: string }>>>
      set: (id: string, rules: string) => Promise<IpcResult<boolean>>
    }
  }
  dialog: {
    pickDirectory: (title?: string) => Promise<IpcResult<string>>
  }
  attachments: {
    pick: () => Promise<IpcResult<string[]>>
    prepare: (filePaths: string[]) => Promise<IpcResult<ChatAttachment[]>>
  }
  documents: {
    pick: (kbId: string) => Promise<IpcResult<DocumentInfo[]>>
    importPaths: (kbId: string, filePaths: string[]) => Promise<IpcResult<DocumentInfo[]>>
    importDirectory: (kbId: string) => Promise<IpcResult<DocumentInfo[]>>
    list: (kbId: string) => Promise<IpcResult<DocumentInfo[]>>
    remove: (id: string, kbId: string) => Promise<IpcResult<boolean>>
  }
  github: {
    status: () => Promise<IpcResult<{ loggedIn: boolean; hasClientId: boolean }>>
    setClientId: (id: string) => Promise<IpcResult<boolean>>
    setToken: (token: string) => Promise<IpcResult<boolean>>
    logout: () => Promise<IpcResult<boolean>>
    deviceStart: () => Promise<IpcResult<DeviceCodeInfo>>
    devicePoll: (deviceCode: string) => Promise<IpcResult<DevicePollResult>>
    repos: () => Promise<IpcResult<GithubRepo[]>>
    importRepo: (payload: { kbId: string; owner: string; repo: string; branch: string; namePrefix?: string }) =>
      Promise<IpcResult<{ total: number; imported: number; skipped: number; mode: 'files' | 'archive' | 'api' | 'empty' }>>
    /** 导入进度事件（下载归档 / 解压 / 解析分块 / 入库）；返回取消订阅函数 */
    onImportProgress: (cb: (data: GithubImportProgress) => void) => () => void
  }
  git: {
    credentialsGet: () => Promise<IpcResult<{ username: string; saved: boolean }>>
    credentialsSet: (username: string, password: string) => Promise<IpcResult<{ encrypted: boolean }>>
    credentialsClear: () => Promise<IpcResult<boolean>>
    platformCredentialsSet: (cred: { username: string; password: string; platform: string; baseUrl: string }) => Promise<IpcResult<{ encrypted: boolean }>>
    platformCredentialsGet: () => Promise<IpcResult<{ username: string; saved: boolean; platform: string; baseUrl: string }>>
    listRepos: (payload: { platform?: string; baseUrl?: string; username?: string; password?: string; useSaved?: boolean }) =>
      Promise<IpcResult<{ platform: string; repos: GitPlatformRepo[] }>>
    probe: (url: string, username: string, password: string, branch: string) =>
      Promise<IpcResult<{ host: string; fullName: string; name: string; branch: string }>>
    importRepo: (payload: { kbId: string; url: string; username?: string; password?: string; branch?: string; namePrefix?: string; useSaved?: boolean }) =>
      Promise<IpcResult<{ total: number; imported: number; host: string; fullName: string }>>
    onImportProgress: (cb: (data: { stage: string; detail: string }) => void) => () => void
  }
  s3: {
    configGet: () => Promise<IpcResult<S3ConfigView>>
    configSet: (config: S3Config) => Promise<IpcResult<S3ConfigView>>
    configClear: () => Promise<IpcResult<boolean>>
    test: () => Promise<IpcResult<{ ok: boolean; message: string; bucketCount?: number }>>
    list: (bucket: string, prefix: string) => Promise<IpcResult<S3ObjectInfo[]>>
    import: (payload: { kbId: string; bucket: string; prefix: string; namePrefix?: string; keys?: string[] }) =>
      Promise<IpcResult<S3ImportResult>>
    onImportProgress: (cb: (data: S3ImportProgress) => void) => () => void
  }
  conversations: {
    list: (kbId: string) => Promise<IpcResult<Conversation[]>>
    listAll: () => Promise<IpcResult<Conversation[]>>
    create: (kbId: string, title?: string, config?: Partial<ConversationConfig>) => Promise<IpcResult<Conversation>>
    setConfig: (id: string, config: ConversationConfig) => Promise<IpcResult<boolean>>
    remove: (id: string) => Promise<IpcResult<boolean>>
    rename: (id: string, title: string) => Promise<IpcResult<boolean>>
  }
  messages: {
    list: (conversationId: string) => Promise<IpcResult<ChatMessage[]>>
    clear: (conversationId: string) => Promise<IpcResult<boolean>>
  }
  search: {
    query: (kbId: string, query: string, limit?: number) => Promise<IpcResult<SearchHit[]>>
    status: (kbId: string) => Promise<IpcResult<SearchIndexStatus>>
    rebuild: (kbId: string) => Promise<IpcResult<SearchIndexStatus>>
    /** 启动时磁盘索引回读状态；返回取消订阅函数 */
    loadingStatus: () => Promise<IpcResult<IndexLoadingStatus>>
    onLoadingStatus: (cb: (data: IndexLoadingStatus) => void) => () => void
  }
  terms: {
    list: () => Promise<IpcResult<TermEntry[]>>
    save: (input: {
      id?: string; term: string; label?: string; category?: TermCategory; note?: string
    }) => Promise<IpcResult<TermEntry>>
    remove: (id: string) => Promise<IpcResult<boolean>>
    scan: () => Promise<IpcResult<TermScanResult>>
    /** 重建出处进度事件（load 载入分块 / match 匹配 / save 写入）；返回取消订阅函数 */
    onScanProgress: (cb: (data: TermScanProgress) => void) => () => void
    graph: (opts?: { kbId?: string }) => Promise<IpcResult<TermGraphMeta>>
    pull: (token: string, key: string, offset: number) => Promise<IpcResult<IpcPullChunk<unknown>>>
    pullRelease: (token: string) => Promise<IpcResult<boolean>>
    /** 单词条出处详情（量小，直接返回）；全量出处请用 occurrencesBegin + pull 分块拉取 */
    occurrences: (termId?: string) => Promise<IpcResult<TermOccurrence[]>>
    occurrencesBegin: () => Promise<IpcResult<TermOccurrenceMeta>>
    exportFile: () => Promise<IpcResult<string>>
    importFile: () => Promise<IpcResult<TermImportResult | null>>
  }
  apps: {
    scan: () => Promise<IpcResult<InstalledApp[]>>
    cached: () => Promise<IpcResult<AppAnalysis[]>>
    clearCache: () => Promise<IpcResult<boolean>>
    removeCache: (appId: string) => Promise<IpcResult<boolean>>
    analyze: (payload: AppAnalyzePayload) => Promise<IpcResult<{ started: boolean; total: number }>>
    stop: () => Promise<IpcResult<boolean>>
    usage: (apps: InstalledApp[]) => Promise<IpcResult<UsageResult>>
    icons: (apps: InstalledApp[], force?: boolean) => Promise<IpcResult<boolean>>
    clearIcons: () => Promise<IpcResult<boolean>>
    onIcon: (cb: (data: { appId: string; dataUrl: string }) => void) => () => void
    onIconsDone: (cb: (data: { total: number; error?: string }) => void) => () => void
    onProgress: (cb: (data: AppAnalyzeProgress) => void) => () => void
    onResult: (cb: (data: AppAnalysis) => void) => () => void
    onDone: (cb: (data: AppAnalyzeProgress) => void) => () => void
    onError: (cb: (data: { message: string }) => void) => () => void
  }
  chat: {
    ask: (payload: AskPayload) => Promise<IpcResult<ChatMessage>>
    onEvent: (cb: (data: { conversationId: string; event: AgentEvent }) => void) => () => void
    onChunk: (cb: (data: { conversationId: string; delta: string }) => void) => () => void
    onDone: (cb: (data: { conversationId: string; message: ChatMessage }) => void) => () => void
    onError: (cb: (data: { conversationId: string; error: string }) => void) => () => void
  }
}

declare global {
  interface Window {
    api: ElectronApi
  }
}

export const api = window.api

/** 拆包 IPC 结果，失败时抛出可直接展示的错误 */
export function unwrap<T>(result: IpcResult<T>): Unwrap<IpcResult<T>> {
  if (!result?.ok) throw new Error(result?.error || '操作失败')
  return result.data as Unwrap<IpcResult<T>>
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 分块拉取主进程缓存的大数组（图谱 nodes/links、全量出处）。
 * 主进程一次返回全部数据会触发 V8 ValueSerializer 序列化超大 payload 的 SIGTRAP 闪退，
 * 因此先拿 token 元信息，再按预算逐块拉。注意：同一个 token 下多个 key（如图谱的
 * nodes 和 links）要全部拉完后由调用方统一 pullRelease，这里不代释放。
 */
export async function pullChunked<T>(
  token: string,
  key: string,
  onProgress?: (got: number, total: number) => void,
): Promise<T[]> {
  const out: T[] = []
  let offset = 0
  for (;;) {
    const chunk = unwrap(await window.api.terms.pull(token, key, offset)) as IpcPullChunk<T>
    out.push(...chunk.items)
    onProgress?.(chunk.next, chunk.total)
    if (chunk.done) break
    offset = chunk.next
  }
  return out
}
