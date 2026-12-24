/** 安全的 contextBridge：只暴露白名单 IPC，渲染进程无法直接访问 Node。 */
import { contextBridge, ipcRenderer, webUtils } from 'electron'

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

const api = {
  /** 从拖拽的 File 对象取得本地绝对路径（Electron 32+ 用 webUtils） */
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  app: {
    dataPath: () => invoke('app:dataPath'),
    openDataDir: () => invoke('app:openDataDir'),
    openPath: (target: string) => invoke('app:openPath', target),
  },
  window: {
    minimize: () => invoke('window:minimize'),
    maximize: () => invoke('window:maximize'),
    close: () => invoke('window:close'),
    getTheme: () => invoke('appearance:theme:get'),
    setTheme: (theme: 'dark' | 'light') => invoke('appearance:theme:set', theme),
    getOpacity: () => invoke('window:opacity:get'),
    setOpacity: (value: number) => invoke('window:opacity:set', value),
    getCardOpacity: () => invoke('window:cardOpacity:get'),
    setCardOpacity: (value: number | null) => invoke('window:cardOpacity:set', value),
  },
  settings: {
    get: (key: string) => invoke('settings:get', key),
    set: (key: string, value: string) => invoke('settings:set', key, value),
  },
  models: {
    list: () => invoke('models:list'),
    save: (cfg: unknown) => invoke('models:save', cfg),
    remove: (id: string) => invoke('models:delete', id),
    activate: (id: string) => invoke('models:activate', id),
    fetchModels: (payload: { baseUrl: string; apiKey: string }) => invoke('models:fetchModels', payload),
  },
  embeddings: {
    test: (cfg: unknown) => invoke('embeddings:test', cfg),
  },
  skills: {
    list: () => invoke('skills:list'),
    save: (input: unknown) => invoke('skills:save', input),
    remove: (id: string) => invoke('skills:delete', id),
    toggle: (id: string, enabled: boolean) => invoke('skills:toggle', id, enabled),
    importPath: (kind: 'dir' | 'zip', overwrite?: boolean) => invoke('skills:importPath', kind, overwrite),
    importGitHub: (url: string, overwrite?: boolean) => invoke('skills:importGitHub', url, overwrite),
    reveal: (id: string) => invoke('skills:reveal', id),
    previewKb: (kbId: string) => invoke('skills:previewKb', kbId),
    exportKb: (input: unknown) => invoke('skills:exportKb', input),
  },
  kb: {
    list: () => invoke('kb:list'),
    create: (name: string, description: string, sourceType?: string, sourcePath?: string, sourceMeta?: string) =>
      invoke('kb:create', name, description, sourceType, sourcePath, sourceMeta),
    remove: (id: string) => invoke('kb:delete', id),
    rename: (id: string, name: string, description: string) => invoke('kb:rename', id, name, description),
    ignoreRules: {
      get: (id: string) => invoke('kb:ignoreRules:get', id),
      preview: (id: string, rules: string) => invoke('kb:ignoreRules:preview', id, rules),
      set: (id: string, rules: string) => invoke('kb:ignoreRules:set', id, rules),
    },
  },
  dialog: {
    pickDirectory: (title?: string) => invoke('dialog:pickDirectory', title),
  },
  attachments: {
    pick: () => invoke('attachments:pick'),
    prepare: (filePaths: string[]) => invoke('attachments:prepare', filePaths),
  },
  documents: {
    pick: (kbId: string) => invoke('documents:pick', kbId),
    importPaths: (kbId: string, filePaths: string[]) => invoke('documents:importPaths', kbId, filePaths),
    importDirectory: (kbId: string) => invoke('documents:importDirectory', kbId),
    list: (kbId: string) => invoke('documents:list', kbId),
    remove: (id: string, kbId: string) => invoke('documents:delete', id, kbId),
  },
  github: {
    status: () => invoke('github:status'),
    setClientId: (id: string) => invoke('github:clientId:set', id),
    setToken: (token: string) => invoke('github:token:set', token),
    logout: () => invoke('github:logout'),
    deviceStart: () => invoke('github:device:start'),
    devicePoll: (deviceCode: string) => invoke('github:device:poll', deviceCode),
    repos: () => invoke('github:repos'),
    importRepo: (payload: { kbId: string; owner: string; repo: string; branch: string; namePrefix?: string }) =>
      invoke('github:import', payload),
    onImportProgress: (callback: (data: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: unknown) => callback(data)
      ipcRenderer.on('github:progress', listener)
      return () => ipcRenderer.removeListener('github:progress', listener)
    },
  },
  git: {
    credentialsGet: () => invoke('git:credentials:get'),
    credentialsSet: (username: string, password: string) => invoke('git:credentials:set', username, password),
    credentialsClear: () => invoke('git:credentials:clear'),
    platformCredentialsSet: (cred: { username: string; password: string; platform: string; baseUrl: string }) =>
      invoke('git:platform:credentials:set', cred),
    platformCredentialsGet: () => invoke('git:platform:credentials:get'),
    listRepos: (payload: { platform?: string; baseUrl?: string; username?: string; password?: string; useSaved?: boolean }) =>
      invoke('git:listRepos', payload),
    probe: (url: string, username: string, password: string, branch: string) =>
      invoke('git:probe', url, username, password, branch),
    importRepo: (payload: { kbId: string; url: string; username?: string; password?: string; branch?: string; namePrefix?: string; useSaved?: boolean }) =>
      invoke('git:import', payload),
    onImportProgress: (callback: (data: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: unknown) => callback(data)
      ipcRenderer.on('git:progress', listener)
      return () => ipcRenderer.removeListener('git:progress', listener)
    },
  },
  s3: {
    configGet: () => invoke('s3:config:get'),
    configSet: (config: unknown) => invoke('s3:config:set', config),
    configClear: () => invoke('s3:config:clear'),
    test: () => invoke('s3:test'),
    list: (bucket: string, prefix: string) => invoke('s3:list', bucket, prefix),
    import: (payload: { kbId: string; bucket: string; prefix: string; namePrefix?: string; keys?: string[] }) =>
      invoke('s3:import', payload),
    onImportProgress: (callback: (data: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: unknown) => callback(data)
      ipcRenderer.on('s3:progress', listener)
      return () => ipcRenderer.removeListener('s3:progress', listener)
    },
  },
  conversations: {
    list: (kbId: string) => invoke('conversations:list', kbId),
    listAll: () => invoke('conversations:listAll'),
    create: (kbId: string, title?: string, config?: unknown) => invoke('conversations:create', kbId, title, config),
    setConfig: (id: string, config: unknown) => invoke('conversations:config', id, config),
    remove: (id: string) => invoke('conversations:delete', id),
    rename: (id: string, title: string) => invoke('conversations:rename', id, title),
  },
  messages: {
    list: (conversationId: string) => invoke('messages:list', conversationId),
    clear: (conversationId: string) => invoke('messages:clear', conversationId),
  },
  search: {
    query: (kbId: string, query: string, limit?: number) => invoke('search:query', kbId, query, limit),
    status: (kbId: string) => invoke('search:status', kbId),
    rebuild: (kbId: string) => invoke('search:rebuild', kbId),
    loadingStatus: () => invoke('search:index-loading:get'),
    onLoadingStatus: (callback: (data: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: unknown) => callback(data)
      ipcRenderer.on('search:index-loading', listener)
      return () => ipcRenderer.removeListener('search:index-loading', listener)
    },
  },
  terms: {
    list: () => invoke('terms:list'),
    save: (input: unknown) => invoke('terms:save', input),
    remove: (id: string) => invoke('terms:remove', id),
    scan: () => invoke('terms:scan'),
    onScanProgress: (callback: (data: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: unknown) => callback(data)
      ipcRenderer.on('terms:progress', listener)
      return () => ipcRenderer.removeListener('terms:progress', listener)
    },
    graph: (opts: unknown) => invoke('terms:graph', opts),
    pull: (token: string, key: string, offset: number) => invoke('terms:pull', { token, key, offset }),
    pullRelease: (token: string) => invoke('terms:pull:release', token),
    occurrences: (termId?: string) => invoke('terms:occurrences', termId || ''),
    occurrencesBegin: () => invoke('terms:occ:begin'),
    exportFile: () => invoke('terms:export'),
    importFile: () => invoke('terms:import'),
  },
  apps: {
    scan: () => invoke('apps:scan'),
    cached: () => invoke('apps:cache:list'),
    clearCache: () => invoke('apps:cache:clear'),
    removeCache: (appId: string) => invoke('apps:cache:delete', appId),
    analyze: (payload: unknown) => invoke('apps:analyze', payload),
    stop: () => invoke('apps:analyze:stop'),
    usage: (apps: unknown) => invoke('apps:usage', apps),
    icons: (apps: unknown, force?: boolean) => invoke('apps:icons', apps, force),
    clearIcons: () => invoke('apps:icons:clear'),
    onIcon: (callback: (data: { appId: string; dataUrl: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: { appId: string; dataUrl: string }) => callback(data)
      ipcRenderer.on('apps:icon', listener)
      return () => ipcRenderer.removeListener('apps:icon', listener)
    },
    onIconsDone: (callback: (data: { total: number; error?: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: { total: number; error?: string }) => callback(data)
      ipcRenderer.on('apps:icons:done', listener)
      return () => ipcRenderer.removeListener('apps:icons:done', listener)
    },
    onProgress: (callback: (data: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: unknown) => callback(data)
      ipcRenderer.on('apps:progress', listener)
      return () => ipcRenderer.removeListener('apps:progress', listener)
    },
    onResult: (callback: (data: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: unknown) => callback(data)
      ipcRenderer.on('apps:result', listener)
      return () => ipcRenderer.removeListener('apps:result', listener)
    },
    onDone: (callback: (data: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: unknown) => callback(data)
      ipcRenderer.on('apps:done', listener)
      return () => ipcRenderer.removeListener('apps:done', listener)
    },
    onError: (callback: (data: { message: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: { message: string }) => callback(data)
      ipcRenderer.on('apps:error', listener)
      return () => ipcRenderer.removeListener('apps:error', listener)
    },
  },
  chat: {
    ask: (payload: unknown) => invoke('chat:ask', payload),
    onEvent: (callback: (data: { conversationId: string; event: unknown }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, data: { conversationId: string; event: unknown }) => callback(data)
      ipcRenderer.on('chat:event', listener)
      return () => ipcRenderer.removeListener('chat:event', listener)
    },
    onChunk: (callback: (data: { conversationId: string; delta: string }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, data: { conversationId: string; delta: string }) => callback(data)
      ipcRenderer.on('chat:chunk', listener)
      return () => ipcRenderer.removeListener('chat:chunk', listener)
    },
    onDone: (callback: (data: { conversationId: string; message: unknown }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, data: { conversationId: string; message: unknown }) => callback(data)
      ipcRenderer.on('chat:done', listener)
      return () => ipcRenderer.removeListener('chat:done', listener)
    },
    onError: (callback: (data: { conversationId: string; error: string }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, data: { conversationId: string; error: string }) => callback(data)
      ipcRenderer.on('chat:error', listener)
      return () => ipcRenderer.removeListener('chat:error', listener)
    },
  },
}

contextBridge.exposeInMainWorld('api', api)
