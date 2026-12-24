/** 主进程 IPC 处理器：渲染进程只通过 preload 暴露的有限 API 调用。 */
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import * as db from './db'
import JSZip from 'jszip'
import { detectDocType, IGNORED_DIRS, INDEXABLE_EXTENSIONS, isIndexableFile, parseDocument, parseDocumentBytes, splitByType, walkDirectory, type DocType } from './documents'
import { getIndexLoadingStatus, getIndexStatus, invalidate, invalidateTermDictionary, rebuildIndex, search, startBuild } from './search'
import * as terms from './terms'
import { runAgent } from './agent'
import { scanInstalledApps } from './apps'
import { analyzeBatch, isAnalyzing, stopAnalysis } from './app-analyzer'
import { clearIconCache, collectIcons, collectUsage } from './app-usage'
import { applyOpacity, applyTheme, readOpacity, readTheme, type ThemeChoice, readCardOpacity, applyCardOpacity
} from './appearance'
import { importSkillFromGitHub, importSkillFromPath } from './skill-package'
import { buildKbSkillPackage, previewKbSkill } from './kb-skill'
import { testEmbeddings } from './embeddings'
import * as github from './github'
import * as gitImport from './git-import'
import * as gitPlatform from './git-platform'
import * as s3 from './s3'
import type { AppAnalysis, AppAnalyzePayload, AskPayload, ConversationConfig, DocumentInfo, EmbeddingConfig, InstalledApp, IpcResult, KnowledgeBase, ModelConfig, S3Config, S3ObjectInfo, TermCategory, TermDictionary, TermEntry, TermImportResult, TermScanResult } from '../shared/types'
import { parseGithubMetas, parseGitMetas } from '../shared/types'
import { fetchModelList } from './llm'
import { ATTACHMENT_FILTERS, MAX_ATTACHMENTS, prepareAttachments } from './attachments'
import { findIgnored, parseIgnoreRules } from './ignore-rules'

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data }
}
function fail(error: unknown): IpcResult<never> {
  return { ok: false, error: error instanceof Error ? error.message : String(error) }
}

/**
 * 大结果集分块拉取：整张关系图谱 / 全量出处一次性返回会触发
 * V8 ValueSerializer 序列化超大 payload 的 SIGTRAP 主进程闪退
 * （DiagnosticReports 栈顶 ValueSerializer::ReleaseSharedImmutableBackingStores，
 * 与应用图标改流式事件是同一类问题）。
 * 做法：主进程构建完整数据后只回一个小元信息（token + 计数），渲染层用
 * `terms:pull` 按字节预算逐块拉取，拉完用 `terms:pull:release` 释放缓存。
 */
const pullCache = new Map<string, Record<string, unknown[]>>()
/** 单次 IPC 响应的字节预算（粗估）。响应小到不会触发 ValueSerializer 崩溃 */
const PULL_BUDGET_BYTES = 384 * 1024

function beginPull(parts: Record<string, unknown[]>): string {
  const token = randomUUID()
  pullCache.set(token, parts)
  // 只保留最近 6 份，防止渲染层中途崩溃 / 忘记 release 导致缓存泄漏
  while (pullCache.size > 6) {
    const oldest = pullCache.keys().next().value
    if (oldest === undefined) break
    pullCache.delete(oldest)
  }
  return token
}

/** 粗略字节估算（只用于凑预算，不需要精确）：字符串 2 字节/字符，其余字段给常数 */
function estimatePullBytes(item: unknown): number {
  let bytes = 96
  for (const v of Object.values(item as Record<string, unknown>)) {
    if (typeof v === 'string') bytes += v.length * 2 + 16
    else bytes += 16
  }
  return bytes
}

/**
 * 把一批本地文件路径解析、分块并写入指定知识库。
 * 供「选择文件」「拖拽文件」「遍历目录」「工程文档目录」四种入口复用。
 * 类型判定统一走 isIndexableFile()/detectDocType()，只收录 Markdown 与 Word 文档。
 */
async function importPaths(kbId: string, filePaths: string[], baseDir?: string, namePrefix?: string): Promise<DocumentInfo[]> {
  const prefix = namePrefix?.trim() ? `${namePrefix.trim().replace(/\/+$/, '')}/` : ''
  const pending: Array<{ name: string; relPath: string; type: string; size: number; chunks: string[] }> = []
  // 相对路径基准：显式 baseDir 优先，否则取所有文件的公共父目录（单文件即其所在目录）
  let relBase = baseDir
  if (!relBase && filePaths.length > 0) {
    relBase = filePaths.length === 1
      ? path.dirname(filePaths[0])
      : filePaths.reduce((common, p) => {
          const parts = path.dirname(p).split(/[\\/]/)
          const cparts = common.split(/[\\/]/)
          let i = 0
          while (i < parts.length && i < cparts.length && parts[i].toLowerCase() === cparts[i].toLowerCase()) i += 1
          return cparts.slice(0, i).join(path.sep) || path.sep
        }, path.dirname(filePaths[0]))
  }
  const relOf = (fp: string): string => {
    if (!relBase) return path.basename(fp)
    try {
      const rel = path.relative(relBase, fp).split(path.sep).join('/')
      return rel && !rel.startsWith('..') ? rel : path.basename(fp)
    } catch { return path.basename(fp) }
  }
  for (const filePath of filePaths) {
    try {
      if (!isIndexableFile(filePath)) continue
      const type = detectDocType(filePath)
      if (!type) continue
      const text = await parseDocument(filePath, type)
      const chunks = splitByType(text, type)
      if (chunks.length === 0) continue
      pending.push({ name: `${prefix}${path.basename(filePath)}`, relPath: relOf(filePath), type, size: fs.statSync(filePath).size, chunks })
    } catch {
      // 单个文件失败不影响整批（如编码问题、权限问题）
      continue
    }
  }
  // 批量入库：一个事务一次落盘，代码工程上千文件也不会卡死
  const imported: DocumentInfo[] = []
  for (let i = 0; i < pending.length; i += 200) {
    imported.push(...db.addDocumentsBulk(kbId, pending.slice(i, i + 200)))
  }
  if (imported.length > 0) {
    invalidate(kbId)
    startBuild(kbId) // 导入完成立即后台重建索引，不等用户提问
  }
  return imported
}

function broadcast(channel: string, data: unknown): void {
  BrowserWindow.getAllWindows()[0]?.webContents.send(channel, data)
}

export function registerIpc(): void {
  /* ------------------------------ 窗口控制 ------------------------------ */
  ipcMain.handle('window:minimize', () => {
    BrowserWindow.getFocusedWindow()?.minimize()
    return ok(true)
  })
  ipcMain.handle('window:maximize', () => {
    const win = BrowserWindow.getFocusedWindow()
    if (!win) return ok(false)
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    return ok(true)
  })
  ipcMain.handle('window:close', () => {
    BrowserWindow.getFocusedWindow()?.close()
    return ok(true)
  })
  ipcMain.handle('appearance:theme:get', () => ok(readTheme()))
  ipcMain.handle('appearance:theme:set', (_e, theme: ThemeChoice) => {
    try {
      return ok(applyTheme(theme))
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('window:opacity:get', () => ok(readOpacity()))
  ipcMain.handle('window:opacity:set', (_e, value: number) => {
    try {
      return ok(applyOpacity(value))
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('window:cardOpacity:get', () => ok(readCardOpacity()))
  ipcMain.handle('window:cardOpacity:set', (_e, value: number | null) => {
    try {
      return ok(applyCardOpacity(value))
    } catch (error) {
      return fail(error)
    }
  })

  /* ------------------------------ 模型配置 ------------------------------ */
  ipcMain.handle('settings:get', (_e, key: string) => {
    try {
      return ok(db.getSetting(key))
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('settings:set', (_e, key: string, value: string) => {
    try {
      db.setSetting(key, value)
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('models:list', () => ok(db.listModels()))
  ipcMain.handle('models:save', (_e, cfg: Omit<ModelConfig, 'id' | 'createdAt'> & { id?: string }) => {
    try {
      return ok(db.saveModel(cfg))
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('models:delete', (_e, id: string) => {
    try {
      db.deleteModel(id)
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('models:activate', (_e, id: string) => {
    try {
      db.setActiveModel(id)
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })
  /** 从 OpenAI 兼容服务的 /models 拉取可用模型 id，不落库，仅用于配置界面选择 */
  ipcMain.handle('models:fetchModels', async (_e, payload: { baseUrl: string; apiKey: string }) => {
    try {
      return ok(await fetchModelList(payload))
    } catch (error) {
      return fail(error)
    }
  })

  /** 向量检索（RAG）：测试 /embeddings 连通性，返回向量维度 */
  ipcMain.handle('embeddings:test', async (_e, cfg: EmbeddingConfig) => {
    try {
      return ok(await testEmbeddings(cfg))
    } catch (error) {
      return fail(error)
    }
  })

  /* ------------------------------ 技能 ------------------------------ */
  ipcMain.handle('skills:list', () => ok(db.listSkills()))
  ipcMain.handle('skills:save', (_e, input: { id?: string; name: string; description?: string; instructions: string; enabled?: boolean }) => {
    try {
      return ok(db.saveSkill(input))
    } catch (error) {
      return fail(error)
    }
  })
  /** 文件包导入：目录或 .zip；同名技能存在时覆盖（仅覆盖文件包来源的技能） */
  const persistImportedSkill = (pkg: Awaited<ReturnType<typeof importSkillFromPath>>, overwrite: boolean) => {
    const existing = db.getSkillByName(pkg.name)
    if (existing && !overwrite) throw new Error(`已存在同名技能「${pkg.name}」，勾选「覆盖同名技能」后再导入`)
    if (existing && existing.source !== 'package') {
      db.removeSkillPackageDir(pkg.packagePath)
      throw new Error(`已存在同名技能「${pkg.name}」（手写或知识库导出），请先改名或删除后再导入`)
    }
    try {
      const saved = db.saveSkill({
        id: existing?.id,
        name: pkg.name,
        description: pkg.description,
        instructions: pkg.instructions,
        enabled: existing?.enabled ?? true,
        source: 'package',
        packagePath: pkg.packagePath,
        files: pkg.files,
        sourceUrl: pkg.sourceUrl,
      })
      // 覆盖导入：旧包目录用不上了，顺手清掉
      if (existing?.packagePath && existing.packagePath !== pkg.packagePath) {
        db.removeSkillPackageDir(existing.packagePath)
      }
      return saved
    } catch (error) {
      db.removeSkillPackageDir(pkg.packagePath)
      throw error
    }
  }

  // 注意：Windows / Linux 的对话框不能同时选文件与目录，所以分成两个入口
  ipcMain.handle('skills:importPath', async (_e, kind: 'dir' | 'zip' = 'dir', overwrite = false) => {
    try {
      const result = await dialog.showOpenDialog(
        kind === 'zip'
          ? { title: '选择技能包压缩文件（.zip）', properties: ['openFile'], filters: [{ name: '技能包压缩文件', extensions: ['zip'] }] }
          : { title: '选择技能包文件夹（含 SKILL.md）', properties: ['openDirectory'] },
      )
      if (result.canceled || result.filePaths.length === 0) return ok(null)
      const pkg = await importSkillFromPath(result.filePaths[0])
      return ok(persistImportedSkill(pkg, overwrite))
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('skills:importGitHub', async (_e, url: string, overwrite = false) => {
    try {
      const pkg = await importSkillFromGitHub(url)
      return ok(persistImportedSkill(pkg, overwrite))
    } catch (error) {
      return fail(error)
    }
  })

  /** 在文件管理器中定位技能包目录 */
  ipcMain.handle('skills:reveal', (_e, id: string) => {
    try {
      const skill = db.getSkill(id)
      if (!skill?.packagePath) return fail(new Error('该技能不是文件包'))
      shell.showItemInFolder(path.join(skill.packagePath, skill.files[0] ?? ''))
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('skills:delete', (_e, id: string) => {
    try {
      db.deleteSkill(id)
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('skills:toggle', (_e, id: string, enabled: boolean) => {
    try {
      return ok(db.setSkillEnabled(id, enabled))
    } catch (error) {
      return fail(error)
    }
  })

  /** 知识库转技能：导出前预览规模，不落盘 */
  ipcMain.handle('skills:previewKb', (_e, kbId: string) => {
    try {
      return ok(previewKbSkill(kbId))
    } catch (error) {
      return fail(error)
    }
  })

  /**
   * 知识库转技能：导出静态技能包并注册为 source='kb' 的技能。
   * 同名技能默认拒绝；overwrite=true 时复用其 id（保留启用状态）并清掉旧包目录。
   */
  ipcMain.handle('skills:exportKb', (_e, input: {
    kbId: string
    name?: string
    description?: string
    extraInstructions?: string
    overwrite?: boolean
  }) => {
    let built: ReturnType<typeof buildKbSkillPackage> | null = null
    try {
      const built0 = buildKbSkillPackage(input.kbId, input)
      built = built0
      const existing = db.getSkillByName(built0.name)
      if (existing && !input.overwrite) {
        db.removeSkillPackageDir(built0.packagePath)
        throw new Error(`已存在同名技能「${built0.name}」，勾选「覆盖同名技能」后再导出`)
      }
      const saved = db.saveSkill({
        id: existing?.id,
        name: built0.name,
        description: built0.description,
        instructions: built0.instructions,
        enabled: existing?.enabled ?? true,
        source: 'kb',
        packagePath: built0.packagePath,
        files: built0.files,
        kbId: built0.kbId,
        kbDocCount: built0.docCount,
      })
      if (existing?.packagePath && existing.packagePath !== built0.packagePath) {
        db.removeSkillPackageDir(existing.packagePath)
      }
      return ok(saved)
    } catch (error) {
      if (built) db.removeSkillPackageDir(built.packagePath)
      return fail(error)
    }
  })

  /* ------------------------------ 知识库 ------------------------------ */
  ipcMain.handle('kb:list', () => ok(db.listKnowledgeBases()))
  ipcMain.handle('kb:create', (
    _e,
    name: string,
    description: string,
    sourceType: KnowledgeBase['sourceType'] = 'manual',
    sourcePath = '',
    sourceMeta = '',
  ) => {
    try {
      const kb = db.createKnowledgeBase(name.trim(), description?.trim() ?? '', sourceType, sourcePath, sourceMeta)
      return ok(kb)
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('kb:delete', (_e, id: string) => {
    try {
      db.deleteKnowledgeBase(id)
      invalidate(id)
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('kb:rename', (_e, id: string, name: string, description: string) => {
    try {
      db.renameKnowledgeBase(id, name.trim(), description?.trim() ?? '')
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })
  /** 读取知识库忽略规则 */
  ipcMain.handle('kb:ignoreRules:get', (_e, id: string) => {
    try { return ok(db.getIgnoreRules(id)) } catch (error) { return fail(error) }
  })
  /** 预览当前规则命中的文档（不改规则，用传入的文本试算） */
  ipcMain.handle('kb:ignoreRules:preview', (_e, id: string, rulesText: string) => {
    try {
      const rules = parseIgnoreRules(rulesText ?? '')
      const docs = db.listDocuments(id).map((d) => ({ name: d.name, relPath: d.relPath ?? '', id: d.id }))
      const hit = rules.length === 0 ? [] : findIgnored(rules, docs)
      return ok(hit.map((d) => ({ name: d.name, relPath: d.relPath })))
    } catch (error) { return fail(error) }
  })
  /** 保存忽略规则并重建索引：被忽略文档的分块从检索索引移除 */
  ipcMain.handle('kb:ignoreRules:set', (_e, id: string, rulesText: string) => {
    try {
      db.setIgnoreRules(id, rulesText ?? '')
      invalidate(id)
      startBuild(id)
      return ok(true)
    } catch (error) { return fail(error) }
  })

  /* ------------------------------ 目录选择 ------------------------------ */
  /** 仅选择目录并返回路径（不导入），供「新建知识库」向导第二步记录来源位置 */
  ipcMain.handle('dialog:pickDirectory', async (_e, title?: string) => {
    try {
      const result = await dialog.showOpenDialog({
        title: title || '选择文件夹',
        properties: ['openDirectory'],
      })
      if (result.canceled || result.filePaths.length === 0) return ok('')
      return ok(result.filePaths[0])
    } catch (error) {
      return fail(error)
    }
  })

  /* ------------------------------ 对话附件 ------------------------------ */
  /** 弹出系统对话框选择要作为附件上传的文件（可多选），只返回路径 */
  ipcMain.handle('attachments:pick', async () => {
    try {
      const result = await dialog.showOpenDialog({
        title: `选择附件（最多 ${MAX_ATTACHMENTS} 个）`,
        properties: ['openFile', 'multiSelections'],
        filters: ATTACHMENT_FILTERS,
      })
      if (result.canceled || result.filePaths.length === 0) return ok<string[]>([])
      return ok(result.filePaths)
    } catch (error) {
      return fail(error)
    }
  })

  /** 把选中的本地文件解析成 ChatAttachment（图片 data URL / 文档文本），单文件失败不影响其它 */
  ipcMain.handle('attachments:prepare', async (_e, filePaths: string[]) => {
    try {
      if (!Array.isArray(filePaths)) return fail(new Error('附件路径参数无效'))
      return ok(await prepareAttachments(filePaths))
    } catch (error) {
      return fail(error)
    }
  })

  /* ------------------------------ 文档 ------------------------------ */
  ipcMain.handle('documents:pick', async (_e, kbId: string) => {
    try {
      const result = await dialog.showOpenDialog({
        title: '选择 Markdown 或 Word 文档',
        properties: ['openFile', 'multiSelections'],
        filters: [{
          name: 'Markdown / Word 文档',
          extensions: [...INDEXABLE_EXTENSIONS],
        }],
      })
      if (result.canceled || result.filePaths.length === 0) return ok([])
      return ok(await importPaths(kbId, result.filePaths))
    } catch (error) {
      return fail(error)
    }
  })

  /** 渲染进程拖拽文件/文件夹到窗口时调用，filePaths 由 webUtils.getPathForFile 取得 */
  ipcMain.handle('documents:importPaths', async (_e, kbId: string, filePaths: string[]) => {
    try {
      const expanded: string[] = []
      for (const p of filePaths) {
        try {
          if (fs.statSync(p).isDirectory()) expanded.push(...walkDirectory(p))
          else expanded.push(p)
        } catch { /* 忽略失效路径 */ }
      }
      return ok(await importPaths(kbId, expanded))
    } catch (error) {
      return fail(error)
    }
  })

  /** 选择一个本地目录并递归导入（通用文档目录 / 工程文档目录共用，只收 md/docx） */
  ipcMain.handle('documents:importDirectory', async (_e, kbId: string) => {
    try {
      const result = await dialog.showOpenDialog({
        title: '选择要导入的文件夹（会递归遍历，忽略依赖与构建目录）',
        properties: ['openDirectory'],
      })
      if (result.canceled || result.filePaths.length === 0) return ok([])
      const root = result.filePaths[0]
      const files = walkDirectory(root)
      return ok(await importPaths(kbId, files, root))
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('documents:list', (_e, kbId: string) => ok(db.listDocuments(kbId)))

  /* ------------------------------ GitHub ------------------------------ */
  ipcMain.handle('github:status', () => ok({
    loggedIn: github.hasToken(),
    hasClientId: github.getClientId().length > 0,
  }))
  ipcMain.handle('github:clientId:set', (_e, id: string) => {
    try { github.setClientId(id); return ok(true) } catch (error) { return fail(error) }
  })
  ipcMain.handle('github:token:set', (_e, token: string) => {
    try { github.setToken(token); return ok(true) } catch (error) { return fail(error) }
  })
  ipcMain.handle('github:logout', () => {
    try { github.clearToken(); return ok(true) } catch (error) { return fail(error) }
  })
  ipcMain.handle('github:device:start', async () => {
    try { return ok(await github.startDeviceFlow()) } catch (error) { return fail(error) }
  })
  ipcMain.handle('github:device:poll', async (_e, deviceCode: string) => {
    try { return ok(await github.pollDeviceToken(deviceCode)) } catch (error) { return fail(error) }
  })
  ipcMain.handle('github:repos', async () => {
    try { return ok(await github.listRepos()) } catch (error) { return fail(error) }
  })

  /**
   * 导入 GitHub 仓库（按代码工程处理），文件获取三档策略：
   * 1. 按需直链（files）：文件树里可识别文件 ≤1000 个且总体积 ≤8MB 时，只下载文本文件
   *    （raw 直链 + 8 路并发），图片 / 二进制完全不下载；
   * 2. 整包归档（archive）：内容更大时走 codeload zip，解压时过滤掉图片等不可识别文件；
   * 3. 逐文件 contents API（api）：归档失败时的兜底。
   * Markdown / Word / 源码与配置都会进检索。
   * 同名文档（按仓库内相对路径）已存在则跳过，避免重复导入。
   * namePrefix：多仓库合并进同一个知识库时给文档名加「仓库名/」前缀，
   * 避免不同仓库的同名文件（如 README.md）互相去重跳过。
   */
  ipcMain.handle('github:import', async (
    event,
    payload: { kbId: string; owner: string; repo: string; branch: string; namePrefix?: string },
  ) => {
    const MAX_FILES = 3000
    const MAX_TOTAL_BYTES = 40 * 1024 * 1024
    const MAX_FILE_BYTES = 2 * 1024 * 1024
    interface PendingDoc { name: string; type: DocType; size: number; buf: Buffer }

    try {
      const { kbId, owner, repo, branch } = payload
      const prefix = payload.namePrefix?.trim() ? `${payload.namePrefix.trim().replace(/\/+$/, '')}/` : ''
      const docName = (rel: string): string => `${prefix}${rel}`
      const existing = new Set(db.listDocuments(kbId).map((d) => d.name))
      const pending: PendingDoc[] = []
      let total = 0
      let skipped = 0
      let bytes = 0

      const accept = (rel: string, buf: Buffer): void => {
        total += 1
        if (pending.length >= MAX_FILES || bytes + buf.length > MAX_TOTAL_BYTES) return
        const name = docName(rel)
        if (existing.has(name)) { skipped += 1; return }
        const type = detectDocType(rel)
        if (!type || buf.length > MAX_FILE_BYTES) return
        pending.push({ name, type, size: buf.length, buf })
        bytes += buf.length
      }

      /** 把本次导入的仓库元数据合并进知识库的 source_meta（多仓库时存 { repos: [...] }） */
      const syncSourceMeta = (): void => {
        try {
          const kb = db.getKnowledgeBase(kbId)
          if (!kb || kb.sourceType !== 'github') return
          const metas = parseGithubMetas(kb.sourceMeta)
          const meta = { owner, repo, branch, fullName: `${owner}/${repo}` }
          if (!metas.some((m) => m.owner === owner && m.repo === repo)) metas.push(meta)
          const merged = metas.length === 1 ? metas[0] : { repos: metas }
          db.updateKnowledgeBaseSource(kbId, kb.sourceType, kb.sourcePath, JSON.stringify(merged))
        } catch { /* 元数据同步失败不影响导入本身 */ }
      }

      /** 向渲染层广播导入进度：stage = download | extract | parse | save | files */
      const emit = (stage: string, done: number, total: number): void => {
        try { event.sender.send('github:progress', { repo: `${owner}/${repo}`, stage, done, total }) } catch { /* 窗口已关 */ }
      }

      /**
       * 文件获取三档策略：
       * 1. 按需直链：文件树里可识别文件总体积 ≤8MB 且 ≤1000 个时，只下载这些文本文件
       *    （raw 直链 + 8 路并发）——图片 / 视频 / 二进制一个字节都不会下载；
       * 2. 整包归档：内容较大时走 codeload zip（zip 是单文件，图片无法绕开，但解压时会被过滤不落库）；
       * 3. 逐文件 contents API：归档失败时的兜底。
       */
      let mode: 'files' | 'archive' | 'api' = 'archive'

      // 先拉文件树：顺带提前识别空仓库
      let tree: github.RepoFile[] | null = null
      try {
        tree = await github.listRepoFiles(owner, repo, branch)
      } catch (error) {
        if (error instanceof Error && /is empty/i.test(error.message)) {
          return ok({ total: 0, imported: 0, skipped: 0, mode: 'empty' })
        }
        console.error('GitHub 文件树拉取失败，改试整包归档：', error)
      }

      let fetchedByFiles = false
      const treeBytes = (tree ?? []).reduce((s, f) => s + (f.size || 0), 0)
      if (tree && tree.length > 0 && tree.length <= 1000 && treeBytes <= 8 * 1024 * 1024) {
        mode = 'files'
        const fileList = tree
        emit('files', 0, fileList.length)
        let done = 0
        let succeeded = 0
        // 8 路并发逐文件下载（raw CDN 直链）
        let cursor = 0
        const workers = Array.from({ length: Math.min(8, fileList.length) }, async () => {
          for (;;) {
            const i = cursor
            cursor += 1
            if (i >= fileList.length) return
            try {
              accept(fileList[i].path, await github.fetchRepoRawBuffer(owner, repo, branch, fileList[i].path))
              succeeded += 1
            } catch { /* 单文件失败跳过 */ }
            done += 1
            emit('files', done, fileList.length)
          }
        })
        await Promise.all(workers)
        // 全部下载失败（raw 被网络拦截等）才回退归档；有成功就按需模式收工
        if (succeeded > 0) fetchedByFiles = true
      }

      if (!fetchedByFiles) {
        if (mode === 'files') {
          // 按需下载全军覆没，清空后走归档
          pending.length = 0
          total = 0
          skipped = 0
          bytes = 0
        }
        mode = 'archive'
        let usedArchive = true
        try {
          const zipBuf = await github.fetchRepoArchive(owner, repo, branch, (loaded, total) => emit('download', loaded, total))
          const zip = await JSZip.loadAsync(zipBuf)
          // codeload 归档顶层是 <repo>-<ref>/，统一剥掉，文档名就是仓库内相对路径
          const names = Object.values(zip.files).filter((f) => !f.dir).map((f) => f.name.replace(/^\/+/, ''))
          const root = names[0]?.split('/')[0] ?? ''
          const hasCommonRoot = root !== '' && names.every((n) => n.startsWith(`${root}/`))
          const entries = Object.values(zip.files).filter((f) => !f.dir)
          let extracted = 0
          for (const entry of entries) {
            let rel = entry.name.replace(/^\/+/, '')
            if (hasCommonRoot) rel = rel.slice(root.length + 1)
            if (!rel || rel.includes('..')) continue
            const segments = rel.split('/')
            if (segments.some((seg) => seg.startsWith('.') || IGNORED_DIRS.has(seg.toLowerCase()))) continue
            if (!detectDocType(rel)) continue
            if (pending.length >= MAX_FILES) break
            accept(rel, await entry.async('nodebuffer'))
            extracted += 1
            if (extracted % 20 === 0) emit('extract', extracted, entries.length)
          }
          emit('extract', extracted, entries.length)
        } catch (error) {
          // 归档下载/解压失败（网络、权限、体积超限）才退回逐文件 API
          console.error('GitHub 归档导入失败，回退到逐文件 API：', error)
          usedArchive = false
          pending.length = 0
          total = 0
          skipped = 0
          bytes = 0
        }

        if (!usedArchive) {
          mode = 'api'
          // 文件树前面已拉到就直接复用，省一次请求
          const files = tree ?? await github.listRepoFiles(owner, repo, branch)
          emit('files', 0, files.length)
          for (let i = 0; i < files.length; i += 1) {
            try {
              accept(files[i].path, await github.fetchRepoFileBuffer(owner, repo, files[i].path, branch))
            } catch {
              continue
            }
            if (i % 5 === 0) emit('files', i + 1, files.length)
          }
          emit('files', files.length, files.length)
        }
      }

      // 解析与分块：单个文件失败不影响整批
      const ready: Array<{ name: string; relPath: string; type: string; size: number; chunks: string[] }> = []
      emit('parse', 0, pending.length)
      for (let pi = 0; pi < pending.length; pi += 1) {
        const item = pending[pi]
        try {
          const text = await parseDocumentBytes(item.name, item.buf)
          // 文件内容前加路径头，便于检索与引用溯源
          const chunks = splitByType(`来源文档: ${item.name}\n${text}`, item.type)
          if (chunks.length === 0) continue
          ready.push({ name: item.name, relPath: item.name, type: item.type, size: item.size, chunks })
        } catch {
          continue
        }
        if (pi % 20 === 0 || pi === pending.length - 1) emit('parse', pi + 1, pending.length)
      }

      const imported: DocumentInfo[] = []
      emit('save', 0, ready.length)
      for (let i = 0; i < ready.length; i += 200) {
        imported.push(...db.addDocumentsBulk(kbId, ready.slice(i, i + 200)))
        emit('save', Math.min(i + 200, ready.length), ready.length)
      }
      if (imported.length > 0) {
        invalidate(kbId)
        startBuild(kbId) // 导入完成立即后台重建索引，不等用户提问
      }
      syncSourceMeta()
      return ok({ total, imported: imported.length, skipped, mode })
    } catch (error) {
      // 空仓库（Git Repository is empty.）不算错误：批量导入时直接跳过继续下一个
      if (error instanceof Error && /is empty/i.test(error.message)) {
        return ok({ total: 0, imported: 0, skipped: 0, mode: 'empty' })
      }
      return fail(error)
    }
  })

  /* ------------------------------ 通用 Git 仓库导入 ------------------------------ */
  ipcMain.handle('git:credentials:get', () => {
    try {
      const c = gitImport.loadCredentials()
      return ok({ username: c?.username ?? '', saved: !!c && !!c.password })
    } catch (error) { return fail(error) }
  })
  ipcMain.handle('git:credentials:set', (_e, username: string, password: string) => {
    try { return ok(gitImport.saveCredentials(username, password)) } catch (error) { return fail(error) }
  })
  ipcMain.handle('git:credentials:clear', () => {
    try { gitPlatform.clearPlatformCredentials(); gitImport.clearCredentials(); return ok(true) } catch (error) { return fail(error) }
  })

  /** 平台凭据保存/读取（含平台与服务器地址，供仓库列表与重新拉取使用） */
  ipcMain.handle('git:platform:credentials:set', (_e, cred: { username: string; password: string; platform: string; baseUrl: string }) => {
    try { return ok(gitPlatform.savePlatformCredentials(cred as gitPlatform.PlatformCredentials)) } catch (error) { return fail(error) }
  })
  ipcMain.handle('git:platform:credentials:get', () => {
    try {
      const c = gitPlatform.loadPlatformCredentials()
      return ok({ username: c?.username ?? '', saved: !!c, platform: c?.platform ?? 'auto', baseUrl: c?.baseUrl ?? '' })
    } catch (error) { return fail(error) }
  })

  /**
   * 调平台 REST API 列出账号可见仓库（像 GitHub 面板一样勾选导入）。
   * 凭据优先用表单传入；platform=auto 时按域名映射或自建 API 探测。
   */
  ipcMain.handle('git:listRepos', async (
    _e,
    payload: { platform?: string; baseUrl?: string; username?: string; password?: string; useSaved?: boolean },
  ) => {
    try {
      const saved = gitPlatform.loadPlatformCredentials()
      const cred = (payload.username && payload.password)
        ? { username: payload.username, password: payload.password, platform: (payload.platform ?? 'auto') as never, baseUrl: payload.baseUrl ?? '' }
        : (payload.useSaved && saved)
          ? { username: saved.username, password: saved.password, platform: (payload.platform ?? saved.platform ?? 'auto') as never, baseUrl: payload.baseUrl ?? saved.baseUrl ?? '' }
          : null
      if (!cred) throw new Error('请输入用户名和密码/令牌（或勾选使用已保存凭据）')
      return ok(await gitPlatform.listRepos(cred as Parameters<typeof gitPlatform.listRepos>[0]))
    } catch (error) { return fail(error) }
  })

  /** 只解析仓库地址并试连（不导入），供 UI 预检 */
  ipcMain.handle('git:probe', async (_e, url: string, username: string, password: string, branch: string) => {
    let handle: { dir: string; cleanup: () => void } | null = null
    try {
      const info = gitImport.parseRepoUrl(url)
      handle = await gitImport.cloneRepo({
        url, host: info.host,
        credentials: info.ssh ? null : (username && password ? { username, password } : null),
        branch,
      })
      return ok({ host: info.host, fullName: info.fullName, name: info.name, branch: branch.trim() || '默认分支' })
    } catch (error) {
      return fail(error)
    } finally {
      handle?.cleanup()
    }
  })

  /**
   * 从任意 Git 仓库浅克隆并导入文档到知识库。
   * 复用 importPaths 的过滤/分块/去重/建索引逻辑；凭据优先用表单传入，其次用已保存的。
   */
  ipcMain.handle('git:import', async (
    event,
    payload: { kbId: string; url: string; username?: string; password?: string; branch?: string; namePrefix?: string; useSaved?: boolean },
  ) => {
    const { kbId, url, branch } = payload
    let handle: { dir: string; cleanup: () => void } | null = null
    const emit = (stage: string, detail: string): void => {
      try { event.sender.send('git:progress', { stage, detail }) } catch { /* 窗口已关 */ }
    }
    try {
      const info = gitImport.parseRepoUrl(url)
      // 凭据来源：显式传入 > 已保存；SSH 不需要账号密码
      const saved = gitImport.loadCredentials()
      const credentials = info.ssh
        ? null
        : (payload.username && payload.password)
          ? { username: payload.username, password: payload.password }
          : (payload.useSaved && saved ? saved : null)

      emit('clone', '正在克隆仓库…')
      handle = await gitImport.cloneRepo({ url, host: info.host, credentials, branch, onProgress: (s, d) => emit(s, d) })

      emit('scan', '正在扫描文件…')
      const files = gitImport.listClonedFiles(handle.dir)
      // 文档名带仓库前缀，避免多仓库同名文件（README.md）互相覆盖
      const prefix = payload.namePrefix?.trim() || info.name
      const imported = await importPaths(kbId, files, handle.dir, prefix)

      // 同步来源元数据：多仓库合并建库时合并进 { repos: [...] }（与 GitHub 导入一致），不互相覆盖
      try {
        const kb = db.getKnowledgeBase(kbId)
        if (kb && (kb.sourceType === 'git' || !kb.sourceType)) {
          const meta = { url: info.url, host: info.host, fullName: info.fullName, branch: branch?.trim() || 'default' }
          const metas = parseGitMetas(kb.sourceMeta).filter((m) => m.url !== meta.url)
          metas.push(meta)
          const merged = metas.length === 1 ? metas[0] : { repos: metas }
          // sourcePath 保留首次导入的仓库地址，多仓库时不被后续覆盖
          const sourcePath = kb.sourceType === 'git' && kb.sourcePath?.trim() ? kb.sourcePath : info.url
          db.updateKnowledgeBaseSource(kbId, 'git', sourcePath, JSON.stringify(merged))
        }
      } catch { /* 元数据同步失败不影响导入 */ }

      emit('done', `完成，导入 ${imported.length} 个文件`)
      return ok({ total: files.length, imported: imported.length, host: info.host, fullName: info.fullName })
    } catch (error) {
      return fail(error)
    } finally {
      handle?.cleanup()
    }
  })

  /* ------------------------------ S3 兼容对象存储 ------------------------------ */
  ipcMain.handle('s3:config:get', () => ok(s3.getConfigView()))
  ipcMain.handle('s3:config:set', (_e, config: S3Config) => {
    // 密钥留空表示沿用已保存值（UI 编辑其它字段时不该清空密钥）
    try { s3.setConfig(config, true); return ok(s3.getConfigView()) } catch (error) { return fail(error) }
  })
  ipcMain.handle('s3:config:clear', () => {
    try { s3.clearConfig(); return ok(true) } catch (error) { return fail(error) }
  })
  ipcMain.handle('s3:test', async () => {
    try { return ok(await s3.testConnection()) } catch (error) { return fail(error) }
  })
  /** 列出前缀目录下的可索引对象（供导入前预览） */
  ipcMain.handle('s3:list', async (_e, bucket: string, prefix: string) => {
    try { return ok(await s3.listObjects(bucket, prefix)) } catch (error) { return fail(error) }
  })

  /**
   * 从 S3 前缀目录拉取文档入库并重建检索索引。
   * 过滤 / 分块 / 去重与 GitHub 导入一致：按对象键（相对前缀路径）去重、内容加来源头便于溯源。
   */
  ipcMain.handle('s3:import', async (
    event,
    payload: { kbId: string; bucket: string; prefix: string; namePrefix?: string; keys?: string[] },
  ) => {
    const { kbId } = payload
    const bucket = (payload.bucket || s3.getConfig().bucket).trim()
    const prefix = s3.normalizePrefix(payload.prefix)
    const namePrefix = payload.namePrefix?.trim() ? `${payload.namePrefix.trim().replace(/\/+$/, '')}/` : ''
    const MAX_FILES = 3000
    const MAX_TOTAL_BYTES = 40 * 1024 * 1024
    interface PendingDoc { name: string; type: DocType; size: number; buf: Buffer }

    const emit = (stage: string, done: number, total: number): void => {
      try { event.sender.send('s3:progress', { stage, done, total }) } catch { /* 窗口已关 */ }
    }

    try {
      if (!bucket) throw new Error('请填写桶名')
      // 指定 keys 时只拉这些对象（预览里勾选的），否则整目录
      const objects: S3ObjectInfo[] = payload.keys && payload.keys.length > 0
        ? await s3.listObjects(bucket, prefix).then((all) => all.filter((o) => payload.keys!.includes(o.key)))
        : await s3.listObjects(bucket, prefix)
      emit('list', objects.length, objects.length)

      const existing = new Set(db.listDocuments(kbId).map((d) => d.name))
      const pending: PendingDoc[] = []
      let total = 0
      let skipped = 0
      let bytes = 0
      let truncated = false

      emit('download', 0, objects.length)
      for (let i = 0; i < objects.length; i += 1) {
        const obj = objects[i]
        total += 1
        const rel = obj.key.slice(prefix.length) || obj.key.split('/').pop() || obj.key
        const name = `${namePrefix}${rel}`
        if (existing.has(name)) { skipped += 1; continue }
        if (pending.length >= MAX_FILES || bytes + obj.size > MAX_TOTAL_BYTES) { truncated = true; continue }
        try {
          const buf = await s3.fetchObject(bucket, obj.key)
          if (buf.length > s3.S3_MAX_OBJECT_BYTES) continue
          pending.push({ name, type: obj.type as DocType, size: buf.length, buf })
          bytes += buf.length
        } catch { /* 单对象下载失败跳过，不影响整批 */ }
        if (i % 10 === 0 || i === objects.length - 1) emit('download', i + 1, objects.length)
      }
      emit('download', objects.length, objects.length)

      // 解析与分块：单个失败不影响整批（与 GitHub 导入同构）
      const ready: Array<{ name: string; relPath: string; type: string; size: number; chunks: string[] }> = []
      emit('parse', 0, pending.length)
      for (let i = 0; i < pending.length; i += 1) {
        const item = pending[i]
        try {
          const text = await parseDocumentBytes(item.name, item.buf)
          const chunks = splitByType(`来源文档: ${item.name}\n${text}`, item.type)
          if (chunks.length === 0) continue
          ready.push({ name: item.name, relPath: item.name, type: item.type, size: item.size, chunks })
        } catch { /* 解析失败跳过 */ }
        if (i % 20 === 0 || i === pending.length - 1) emit('parse', i + 1, pending.length)
      }

      const imported: DocumentInfo[] = []
      emit('save', 0, ready.length)
      for (let i = 0; i < ready.length; i += 200) {
        imported.push(...db.addDocumentsBulk(kbId, ready.slice(i, i + 200)))
        emit('save', Math.min(i + 200, ready.length), ready.length)
      }
      if (imported.length > 0) {
        invalidate(kbId)
        startBuild(kbId) // 导入完成立即后台重建索引，不等用户提问
      }
      // 同步来源元数据（桶 + 前缀）到知识库，供详情页展示来源
      try {
        const kb = db.getKnowledgeBase(kbId)
        if (kb && kb.sourceType === 's3') {
          const meta = { bucket, prefix }
          db.updateKnowledgeBaseSource(kbId, 's3', '', JSON.stringify(meta))
        }
      } catch { /* 元数据同步失败不影响导入本身 */ }
      return ok({ total, imported: imported.length, skipped, truncated })
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('documents:delete', (_e, id: string, kbId: string) => {
    try {
      db.deleteDocument(id)
      invalidate(kbId)
      startBuild(kbId) // 后台增量重建，保持索引就绪
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })

  /* ------------------------------ 会话 ------------------------------ */
  ipcMain.handle('conversations:list', (_e, kbId: string) => ok(db.listConversations(kbId)))
  ipcMain.handle('conversations:listAll', () => ok(db.listAllConversations()))
  ipcMain.handle('conversations:create', (_e, kbId: string, title?: string, config?: Partial<ConversationConfig>) => {
    try {
      return ok(db.createConversation(kbId, title, config))
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('conversations:config', (_e, id: string, config: ConversationConfig) => {
    try {
      db.updateConversationConfig(id, config)
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('conversations:delete', (_e, id: string) => {
    try {
      db.deleteConversation(id)
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('conversations:rename', (_e, id: string, title: string) => {
    try {
      db.renameConversation(id, title)
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('messages:list', (_e, conversationId: string) => ok(db.listMessages(conversationId)))
  ipcMain.handle('messages:clear', (_e, conversationId: string) => {
    try {
      db.clearMessages(conversationId)
      return ok(true)
    } catch (error) {
      return fail(error)
    }
  })

  /* ------------------------------ 应用分析 ------------------------------ */
  ipcMain.handle('apps:scan', async () => {
    try { return ok(await scanInstalledApps()) } catch (error) { return fail(error) }
  })
  ipcMain.handle('apps:cache:list', () => ok(db.listAppAnalyses()))
  ipcMain.handle('apps:cache:clear', () => {
    try { db.clearAppAnalyses(); return ok(true) } catch (error) { return fail(error) }
  })
  ipcMain.handle('apps:cache:delete', (_e, appId: string) => {
    try { db.deleteAppAnalysis(appId); return ok(true) } catch (error) { return fail(error) }
  })
  ipcMain.handle('apps:analyze', (_e, payload: AppAnalyzePayload) => {
    if (isAnalyzing()) return fail(new Error('已有分析任务在运行'))
    if (!payload?.apps?.length) return fail(new Error('请先扫描本机应用'))
    void analyzeBatch(payload, {
      onProgress: (p) => broadcast('apps:progress', p),
      onResult: (a: AppAnalysis) => broadcast('apps:result', a),
      onDone: (p) => broadcast('apps:done', p),
      onError: (message) => broadcast('apps:error', { message }),
    })
    return ok({ started: true, total: payload.apps.length })
  })
  ipcMain.handle('apps:analyze:stop', () => { stopAnalysis(); return ok(true) })
  ipcMain.handle('apps:usage', async (_e, apps: InstalledApp[]) => {
    try { return ok(await collectUsage(apps ?? [])) } catch (error) { return fail(error) }
  })
  // 图标流式推送：每采集到一个就 send 单条（几 KB），结束再发 done。
  // 不允许把整个 map 一次性返回 —— 超大 payload 的结构化克隆序列化会卡住并可能崩溃。
  ipcMain.handle('apps:icons', async (event, apps: InstalledApp[], force?: boolean) => {
    try {
      void collectIcons(apps ?? [], !!force, (appId, dataUrl) => {
        if (!event.sender.isDestroyed()) event.sender.send('apps:icon', { appId, dataUrl })
      }).then((total) => {
        if (!event.sender.isDestroyed()) event.sender.send('apps:icons:done', { total })
      }).catch((error) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('apps:icons:done', { total: 0, error: error instanceof Error ? error.message : String(error) })
        }
      })
      return ok(true)
    } catch (error) { return fail(error) }
  })
  ipcMain.handle('apps:icons:clear', async () => {
    try { await clearIconCache(); return ok(true) } catch (error) { return fail(error) }
  })

  /* ------------------------------ 检索 / 问答 ------------------------------ */
  ipcMain.handle('search:query', (_e, kbId: string, query: string, limit?: number) => {
    try {
      // 只检索、不构建索引：未构建时返回空，由界面提示去「重建索引」
      return ok(search(kbId, query, limit ?? 6))
    } catch (error) {
      return fail(error)
    }
  })
  ipcMain.handle('search:status', (_e, kbId: string) => {
    try { return ok(getIndexStatus(kbId)) } catch (error) { return fail(error) }
  })
  /** 启动时磁盘索引回读状态：渲染层挂载时主动拉一次，避免错过早于订阅的事件 */
  ipcMain.handle('search:index-loading:get', () => ok(getIndexLoadingStatus()))
  ipcMain.handle('search:rebuild', (_e, kbId: string) => {
    try { rebuildIndex(kbId); return ok(getIndexStatus(kbId)) } catch (error) { return fail(error) }
  })

  /* ------------------------------ 术语字典 ------------------------------ */
  /** 词条增删改 / 状态变更后必须让词典缓存与所有 MiniSearch 索引失效重建 */
  const refreshDictionary = () => invalidateTermDictionary()

  ipcMain.handle('terms:list', () => {
    try { return ok(db.listTerms()) } catch (error) { return fail(error) }
  })
  ipcMain.handle('terms:save', (_e, input: {
    id?: string; term: string; label?: string; category?: TermCategory; note?: string
  }) => {
    try {
      // 界面只能写用户词典；系统词典由工程内内置词典库同步，避免误改后被升级覆盖
      const entry: TermEntry = db.saveTerm({ ...input, dictionary: 'user' as TermDictionary })
      refreshDictionary()
      return ok(entry)
    } catch (error) { return fail(error) }
  })
  ipcMain.handle('terms:remove', (_e, id: string) => {
    try { db.deleteTerm(id); refreshDictionary(); return ok(true) } catch (error) { return fail(error) }
  })
  ipcMain.handle('terms:scan', async (event): Promise<IpcResult<TermScanResult>> => {
    try {
      // 进度经 terms:progress 广播（stage = load | match | save），渲染层画进度条
      const result = await terms.scanAll((stage, done, total) => {
        try { event.sender.send('terms:progress', { stage, done, total }) } catch { /* 窗口已关 */ }
      })
      refreshDictionary()
      return ok(result)
    } catch (error) { return fail(error) }
  })
  ipcMain.handle('terms:graph', (_e, opts?: { kbId?: string }) => {
    try {
      // 完整图谱（含 base64 图标节点、上万连线）一次性返回会崩：ValueSerializer SIGTRAP。
      // 这里只回元信息，nodes/links 由渲染层走 terms:pull 分块拉取。
      const graph = terms.buildGraph(opts ?? {})
      const token = beginPull({ nodes: graph.nodes, links: graph.links })
      return ok({
        token, stats: graph.stats, categories: graph.categories,
        nodeCount: graph.nodes.length, linkCount: graph.links.length,
        truncated: graph.truncated,
      })
    } catch (error) { return fail(error) }
  })
  ipcMain.handle('terms:pull', (_e, args?: { token?: string; key?: string; offset?: number }) => {
    try {
      const token = args?.token ?? ''
      const key = args?.key ?? ''
      const offset = Math.max(0, Math.floor(args?.offset ?? 0))
      const list = pullCache.get(token)?.[key]
      if (!Array.isArray(list)) return fail(new Error('数据令牌已失效，请重新加载图谱'))
      // 按字节预算打包；至少给 1 条，防止单条超预算时死循环
      const items: unknown[] = []
      let bytes = 0
      let i = offset
      for (; i < list.length && (items.length === 0 || bytes < PULL_BUDGET_BYTES); i += 1) {
        const item = list[i]
        items.push(item)
        bytes += estimatePullBytes(item)
      }
      return ok({ items, next: i, done: i >= list.length, total: list.length })
    } catch (error) { return fail(error) }
  })
  ipcMain.handle('terms:pull:release', (_e, token?: string) => {
    try { if (token) pullCache.delete(token); return ok(true) } catch (error) { return fail(error) }
  })
  ipcMain.handle('terms:occurrences', (_e, termId?: string) => {
    // 带词条 id 的是详情查询，量小直接返回；不带 id 的全量走 terms:occ:begin 分块
    try { return ok(db.listTermOccurrences(termId || undefined)) } catch (error) { return fail(error) }
  })
  ipcMain.handle('terms:occ:begin', () => {
    try {
      // 聚合统计不出全表；本地缓存只保留词频最高的前 OCC_ROW_CAP 行（几十万行整包
      // 拉进渲染层会吃掉几百 MB 内存）。词条详情不受影响：按单词条按需查询。
      const stats = db.termOccurrenceTotals()
      const OCC_ROW_CAP = 20000
      const capped = stats.count > OCC_ROW_CAP
      const rows = db.listTermOccurrences(undefined, OCC_ROW_CAP)
      const token = beginPull({ items: rows })
      return ok({ token, count: stats.count, docs: stats.docs, capped })
    } catch (error) { return fail(error) }
  })
  ipcMain.handle('terms:export', async () => {
    try {
      const result = await dialog.showSaveDialog({
        title: '导出用户词典（JSON）', defaultPath: 'user-dictionary.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (result.canceled || !result.filePath) return ok('')
      fs.writeFileSync(result.filePath, JSON.stringify(terms.toDictionaryFile(), null, 2), 'utf8')
      return ok(result.filePath)
    } catch (error) { return fail(error) }
  })
  ipcMain.handle('terms:import', async (): Promise<IpcResult<TermImportResult | null>> => {
    try {
      const result = await dialog.showOpenDialog({
        title: '导入用户词典（JSON）', properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (result.canceled || result.filePaths.length === 0) return ok(null)
      const raw = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8')) as unknown
      const stat = terms.applyDictionaryFile(raw)
      refreshDictionary()
      return ok(stat)
    } catch (error) { return fail(error) }
  })

  // SQLite 文件位置：让「直接维护数据库」有明确入口，避免用户去猜 userData 目录
  ipcMain.handle('app:dataPath', (): IpcResult<{ path: string; dir: string }> =>
    ok({ path: db.getDbPath(), dir: path.dirname(db.getDbPath()) }))
  ipcMain.handle('app:openDataDir', (): IpcResult<boolean> => {
    try { shell.showItemInFolder(db.getDbPath()); return ok(true) } catch (error) { return fail(error) }
  })
  /** 用系统文件管理器打开一个本地目录（仅目录；shell.openPath 返回空串表示成功） */
  ipcMain.handle('app:openPath', async (_e, target: string): Promise<IpcResult<string>> => {
    try {
      if (!target || typeof target !== 'string' || !path.isAbsolute(target)) {
        return fail(new Error('无效路径：必须是绝对路径'))
      }
      const stat = await fs.promises.stat(target)
      if (!stat.isDirectory()) return fail(new Error('该路径不是目录'))
      const err = await shell.openPath(target)
      return err ? fail(new Error(err)) : ok('')
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('chat:ask', async (event, payload: AskPayload) => {
    const { conversationId, question, modelId, kbIds, workDir, skillIds, attachments } = payload
    try {
      // 1) 会话级配置落库（切换会话后可还原选择器状态）
      db.updateConversationConfig(conversationId, { modelId, kbIds, workDir, skillIds: skillIds ?? [] })

      // 2) 先落库用户问题；首条消息同时更新会话标题
      const isFirst = db.listMessages(conversationId).length === 0
      db.addMessage(conversationId, 'user', question, [], [], attachments ?? [])
      if (isFirst) {
        const title = question.slice(0, 24) || (attachments?.find((a) => !a.error)?.name ?? '附件对话').slice(0, 24)
        db.renameConversation(conversationId, title)
      }

      // 3) 编排：多知识库检索 → 流式生成 → （工作模式）多轮工具调用
      const outcome = await runAgent(payload, {
        onEvent: (eventData) => event.sender.send('chat:event', { conversationId, event: eventData }),
        onDelta: (delta) => event.sender.send('chat:chunk', { conversationId, delta }),
      })

      // 4) 保存回答、引用与运行事件，通知前端完成
      const answer = db.addMessage(conversationId, 'assistant', outcome.content, outcome.refs, outcome.events)
      event.sender.send('chat:done', { conversationId, message: answer })
      return ok(answer)
    } catch (error) {
      event.sender.send('chat:error', { conversationId, error: error instanceof Error ? error.message : String(error) })
      return fail(error)
    }
  })
}
