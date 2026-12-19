/**
 * 术语字典层：系统词典与用户词典完全隔离，各自一个 SQLite 文件。
 *
 * - 系统词典：工程内 `data/lexicon/indekkusu.db` 是发布者维护的发布物；每次启动整文件覆盖到
 *   `userData/lexicon/indekkusu.db`，应用只读。用户改这个文件会在下次启动被还原。
 * - 用户词典 / 知识库 / 会话：`userData/indekkusu.db`，永不被内置词典库覆盖。
 * - 两本词典的全部词条都进入 MiniSearch 分词表（见 search.ts / term-matcher.ts）。
 * - 扫描只负责用整本词典做最长匹配，重建每个词的出处（知识库、文档、路径、片段）。
 */
import path from 'node:path'
import * as db from './db'
import { normalizeTech, techCategory } from './tech-lexicon'
import { TermMatcher } from './term-matcher'
import type {
  KnowledgeBase, KnowledgeSourceType, TermCategory, TermDictionaryFile, TermEntry,
  TermGraph, TermGraphLink, TermGraphNode, TermImportResult, TermOccurrence, TermScanResult,
} from '../shared/types'
import { parseGithubMetas, parseGitMetas } from '../shared/types'

function inferCategory(word: string): TermCategory {
  const known = techCategory(word)
  if (known) return known
  const w = normalizeTech(word)
  if (/sql|database|mongo|redis|postgres|mysql|oracle|clickhouse|cassandra|elastic|tidb|hbase|neo4j|influx|mariadb|leveldb|sqlite/.test(w)) return 'database'
  if (/^(java|python|golang|go|rust|kotlin|swift|php|ruby|scala|dart|lua|shell|bash|typescript|javascript|c\+\+|c#|html|css|sql)$/.test(w)) return 'language'
  if (/kafka|mq|rabbit|rocket|pulsar|queue|nacos|zookeeper|consul|etcd|memcached|envoy/.test(w)) return 'middleware'
  if (/docker|k8s|kubernetes|linux|nginx|cloud|aws|azure|gcp|terraform|ansible|jenkins|prometheus|grafana|openstack|cdn/.test(w)) return 'infra'
  if (/git|idea|vscode|postman|figma|jira|maven|gradle|webpack|vite|npm|yarn|pnpm|eslint|prettier|playwright/.test(w)) return 'tool'
  if (/spring|react|vue|angular|flask|django|express|nest|koa|next|electron|flutter|hadoop|spark|flink|tensorflow|pytorch|mybatis|dubbo|grpc|graphql|tailwind|shadcn/.test(w)) return 'framework'
  return 'other'
}

/** 文档出处路径：本地目录拼相对文件名，GitHub / Git 仓库拼 blob 链接，手动上传退化为文档名 */
export function documentPath(kb: KnowledgeBase, documentName: string): string {
  if (kb.sourceType === 'github') {
    const metas = parseGithubMetas(kb.sourceMeta)
    // 多仓库合并建库时文档名带「仓库名/」前缀，按前缀匹配对应仓库
    const slash = documentName.indexOf('/')
    if (slash > 0) {
      const repoName = documentName.slice(0, slash)
      const hit = metas.find((m) => m.repo === repoName)
      if (hit) {
        return `https://github.com/${hit.owner}/${hit.repo}/blob/${hit.branch}/${documentName.slice(slash + 1)}`
      }
    }
    // 单仓库（或文档名无前缀）用唯一/第一个仓库元数据
    if (metas.length > 0) {
      const m = metas[0]
      return `https://github.com/${m.owner}/${m.repo}/blob/${m.branch}/${documentName}`
    }
    return `${kb.name}/${documentName}`
  }
  if (kb.sourceType === 'git') {
    const metas = parseGitMetas(kb.sourceMeta)
    const webBase = (m: { url: string }) => m.url.replace(/\.git$/, '').replace(/\/+$/, '')
    const branchOf = (m: { branch?: string }) => (m.branch && m.branch !== 'default' ? m.branch : 'HEAD')
    // 文档名前缀优先按 fullName（owner/repo）匹配，兼容旧数据；再按仓库名匹配
    const byFull = metas.find((m) => m.fullName && documentName.startsWith(`${m.fullName}/`))
    if (byFull) {
      return `${webBase(byFull)}/blob/${branchOf(byFull)}/${documentName.slice(byFull.fullName.length + 1)}`
    }
    const slash = documentName.indexOf('/')
    if (slash > 0) {
      const head = documentName.slice(0, slash)
      const byRepo = metas.find((m) => (m.fullName.split('/').pop() || '') === head)
      if (byRepo) {
        return `${webBase(byRepo)}/blob/${branchOf(byRepo)}/${documentName.slice(slash + 1)}`
      }
    }
    // 单仓库（或文档名无前缀）用唯一/第一个仓库元数据
    if (metas.length > 0) {
      const m = metas[0]
      return `${webBase(m)}/blob/${branchOf(m)}/${documentName}`
    }
    return `${kb.name}/${documentName}`
  }
  if (kb.sourcePath) return path.join(kb.sourcePath, documentName)
  return documentName
}

interface OccKey {
  termId: string
  term: string
  kbId: string
  kbName: string
  documentId: string
  documentName: string
  path: string
  chunkId: string
  ordinal: number
  snippet: string
  count: number
}

function makeSnippet(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 48)
  const end = Math.min(text.length, index + length + 48)
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '')
}

/**
 * 扫描全部知识库：用两本词典的全部词条做最长匹配 → 重建出处（不产生新词）。
 * 异步分批执行：匹配阶段每 300 个分块让出一次事件循环并回调进度，
 * 否则主线程被同步扫描占满，进度 IPC 事件根本发不到渲染层（表现为「卡住」）。
 */
export async function scanAll(
  onProgress?: (stage: 'load' | 'match' | 'save', done: number, total: number) => void,
): Promise<TermScanResult> {
  const yieldLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
  const kbs = db.listKnowledgeBases()
  const groups: Array<{ kb: KnowledgeBase; chunks: Array<{ id: string; documentId: string; documentName: string; ordinal: number; content: string }> }> = []
  for (let i = 0; i < kbs.length; i += 1) {
    groups.push({ kb: kbs[i], chunks: db.getChunksByKb(kbs[i].id) })
    onProgress?.('load', i + 1, kbs.length)
  }
  const parts = groups.flatMap((g) => g.chunks.map((c) => ({ text: c.content, documentId: c.documentId })))
  const terms = db.listTerms()
  // 系统/用户词典允许同名词；出处按规范化词归并，避免同名词出现两份相同出处
  const byWord = new Map(terms.map((t) => [t.term, t]))
  const matcher = new TermMatcher(terms.map((t) => t.term))
  const occ = new Map<string, OccKey>()

  const totalChunks = parts.length
  let matched = 0
  for (const { kb, chunks } of groups) {
    for (const chunk of chunks) {
      for (const hit of matcher.match(chunk.content)) {
        const entry = byWord.get(hit.word)
        if (!entry) continue
        const key = `${entry.id}::${chunk.documentId}`
        const cur = occ.get(key)
        if (cur) {
          cur.count += 1
        } else {
          occ.set(key, {
            termId: entry.id, term: entry.term, kbId: kb.id, kbName: kb.name,
            documentId: chunk.documentId, documentName: chunk.documentName,
            path: documentPath(kb, chunk.documentName),
            chunkId: chunk.id, ordinal: chunk.ordinal,
            snippet: makeSnippet(chunk.content, hit.start, hit.word.length),
            count: 1,
          })
        }
      }
      matched += 1
      if (matched % 300 === 0) {
        onProgress?.('match', matched, totalChunks)
        await yieldLoop()
      }
    }
  }
  onProgress?.('match', totalChunks, totalChunks)

  const rows: Omit<TermOccurrence, 'id'>[] = [...occ.values()].map((o) => ({
    termId: o.termId, term: o.term, kbId: o.kbId, kbName: o.kbName,
    documentId: o.documentId, documentName: o.documentName, path: o.path,
    chunkId: o.chunkId, ordinal: o.ordinal, snippet: o.snippet, count: o.count,
  }))
  onProgress?.('save', 0, rows.length)
  db.replaceTermOccurrences(rows)
  onProgress?.('save', rows.length, rows.length)

  return {
    documents: new Set(groups.flatMap((g) => g.chunks.map((c) => c.documentId))).size,
    chunks: totalChunks,
    occurrences: rows.length,
    scannedAt: new Date().toISOString(),
  }
}

/**
 * 组装「词 ↔ 文档 ↔ 工程」关系图谱。
 * 节点粒度按来源区分：**GitHub / 通用 Git 仓库以工程名为单位作为一个节点**，词条直接连工程
 * （按词聚合出现次数、文档取并集），不把仓库里的每个文件都画成节点；
 * 本地文档目录 / 手动上传等来源仍按文件粒度展开，文档再连到所属工程形成层级。
 *
 * 大库保护：出处可达几十万条，全量画图 G6 必然卡死、整包过 IPC 会崩
 * （V8 ValueSerializer SIGTRAP）。关系边数超过上限时按词频优先截断，
 * 并限制文档节点数；截断信息放在 truncated 里给界面提示。
 */
export const GRAPH_LINK_CAP = 8000
export const GRAPH_DOC_CAP = 1000

export function buildGraph(opts: { kbId?: string } = {}): TermGraph {
  const all = db.listTerms()
  const occ = db.listTermOccurrences().filter((o) => !opts.kbId || o.kbId === opts.kbId)
  const kbs = new Map(db.listKnowledgeBases().map((kb) => [kb.id, kb]))
  // 仓库类来源（GitHub / 通用 Git）按工程级聚合：一个仓库一个节点，不展开文件
  const isProjectSource = (kbId: string) => {
    const st = kbs.get(kbId)?.sourceType
    return st === 'github' || st === 'git'
  }

  /**
   * 先把出处汇总成「词 → 目标」边：
   * - 仓库工程：目标 = 工程节点，同一词在仓库内的所有文件聚合为一条边（count 求和、文档取并集）；
   * - 其它来源：目标 = 文档节点（一个词 × 一个文档一条边）。
   */
  interface OccEdge {
    termId: string
    kbId: string
    kbName: string
    target: string
    isDoc: boolean
    count: number
    docs: Set<string>
    docName: string
    path: string
  }
  const edges = new Map<string, OccEdge>()
  for (const o of occ) {
    const gh = isProjectSource(o.kbId)
    const target = gh ? `project:${o.kbId}` : `doc:${o.documentId}`
    const key = `${o.termId}|${target}`
    const cur = edges.get(key)
    if (cur) {
      cur.count += o.count
      cur.docs.add(o.documentId)
      continue
    }
    edges.set(key, {
      termId: o.termId, kbId: o.kbId, kbName: o.kbName, target, isDoc: !gh,
      count: o.count, docs: new Set([o.documentId]),
      docName: o.documentName, path: o.path,
    })
  }

  // 大库保护：边数超上限按词频优先截断，文档节点数封顶（几万个文档节点会拖死布局）
  const allEdges = [...edges.values()].sort((a, b) => b.count - a.count)
  const truncated = allEdges.length > GRAPH_LINK_CAP
  const kept: OccEdge[] = []
  if (truncated) {
    const keptDocs = new Set<string>()
    for (const e of allEdges) {
      if (kept.length >= GRAPH_LINK_CAP) break
      if (e.isDoc && !keptDocs.has(e.target) && keptDocs.size >= GRAPH_DOC_CAP) continue
      if (e.isDoc) keptDocs.add(e.target)
      kept.push(e)
    }
  } else {
    kept.push(...allEdges)
  }

  // 截断后所有归并以保留的边为准。词条的 docCount 取该词条边的文档并集大小
  // （GitHub 聚合边因此能看到仓库内真实覆盖文档数，而不是 1）
  const docCounts = new Map<string, number>()
  for (const e of kept) docCounts.set(e.termId, (docCounts.get(e.termId) ?? 0) + e.docs.size)
  const picked = all
    .filter((t) => docCounts.has(t.id))
    .sort((a, b) => (docCounts.get(b.id) ?? 0) - (docCounts.get(a.id) ?? 0) || a.term.localeCompare(b.term))

  const categories = [{ name: '系统词典词' }, { name: '用户词典词' }, { name: '工程' }, { name: '文档' }]
  const nodes: TermGraphNode[] = []
  for (const t of picked) {
    const docs = docCounts.get(t.id) ?? 0
    nodes.push({
      id: `term:${t.id}`, name: t.label, kind: 'term',
      category: t.dictionary === 'user' ? 1 : 0,
      value: docs, symbolSize: Math.min(58, 14 + Math.sqrt(Math.max(docs, 1)) * 8),
      dictionary: t.dictionary, categoryName: t.category, docCount: docs, icon: t.icon || undefined,
    })
  }

  interface DocAgg { name: string; kbId: string; path: string; count: number }
  interface ProjectAgg { name: string; kbId: string; path: string; sourceType?: KnowledgeSourceType; docs: number; terms: Set<string> }
  const docNodes = new Map<string, DocAgg>()
  for (const e of kept) {
    if (!e.isDoc) continue
    const id = e.target.slice('doc:'.length)
    const cur = docNodes.get(id)
    if (cur) cur.count += 1
    else docNodes.set(id, { name: e.docName, kbId: e.kbId, path: e.path, count: 1 })
  }
  const projects = new Map<string, ProjectAgg>()
  for (const e of kept) {
    const p = projects.get(e.kbId) ?? (() => {
      const kb = kbs.get(e.kbId)
      let root = kb?.sourcePath || ''
      if (!root && kb?.sourceType === 'github') {
        // 多仓库合并建库时取第一个仓库作为工程根；无法解析时退化为工程名
        const metas = parseGithubMetas(kb.sourceMeta)
        if (metas.length > 0) {
          const m = metas[0]
          root = `https://github.com/${m.owner}/${m.repo}`
        }
      }
      const created: ProjectAgg = {
        name: kb?.name || e.kbName || '未知工程', kbId: e.kbId,
        path: root, sourceType: kb?.sourceType,
        docs: 0, terms: new Set<string>(),
      }
      projects.set(e.kbId, created)
      return created
    })()
    p.terms.add(e.termId)
  }
  for (const [id, d] of docNodes) {
    nodes.push({
      id: `doc:${id}`, name: d.name, kind: 'document', category: 3,
      value: d.count, symbolSize: Math.min(40, 10 + Math.sqrt(d.count) * 6),
      kbId: d.kbId, path: d.path, docCount: d.count,
    })
    const p = projects.get(d.kbId)
    if (p) p.docs += 1
  }
  for (const [kbId, p] of projects) {
    // GitHub 工程没有文档节点：包含文档数取该工程保留边的文档并集
    if (p.docs === 0) {
      const kbDocs = new Set<string>()
      for (const e of kept) if (e.kbId === kbId) for (const d of e.docs) kbDocs.add(d)
      p.docs = kbDocs.size
    }
    nodes.push({
      id: `project:${kbId}`, name: p.name, kind: 'project', category: 2,
      value: p.terms.size,
      symbolSize: Math.min(76, 26 + Math.sqrt(Math.max(p.docs, 1)) * 9),
      kbId, path: p.path, docCount: p.docs, sourceType: p.sourceType,
    })
  }

  const links: TermGraphLink[] = [
    ...kept.map((e) => ({
      source: `term:${e.termId}`, target: e.target, value: e.count,
      kind: 'occurrence' as const,
    })),
    ...[...docNodes].map(([id, d]) => ({
      source: `doc:${id}`, target: `project:${d.kbId}`, value: d.count,
      kind: 'hierarchy' as const,
    })),
  ]
  return {
    nodes, links, categories,
    stats: { terms: picked.length, projects: projects.size, documents: docNodes.size, links: links.length },
    ...(truncated ? { truncated: { from: occ.length, cap: GRAPH_LINK_CAP } } : {}),
  }
}

/** 只导出用户词典（系统词典由应用版本维护，不参与导入导出） */
export function toDictionaryFile(): TermDictionaryFile {
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    dictionary: 'user',
    terms: db.listTerms('user').map((t: TermEntry) => ({
      term: t.term, label: t.label, category: t.category, note: t.note,
    })),
  }
}

/** 导入合并到用户词典：只新增不覆盖，保护用户自己维护的内容 */
export function applyDictionaryFile(raw: unknown): TermImportResult {
  if (!raw || typeof raw !== 'object') throw new Error('不是有效的字典文件')
  const file = raw as Partial<TermDictionaryFile>
  if (!Array.isArray(file.terms)) throw new Error('字典文件缺少 terms 数组')
  let added = 0, skipped = 0
  for (const item of file.terms) {
    if (!item || typeof item.term !== 'string' || !item.term.trim()) { skipped += 1; continue }
    const term = item.term.trim().toLowerCase()
    if (db.getTermByWord(term, 'user')) { skipped += 1; continue }
    db.saveTerm({
      term, label: item.label || term,
      category: item.category ?? inferCategory(term),
      dictionary: 'user', note: item.note ?? '',
    })
    added += 1
  }
  return { added, updated: 0, skipped }
}
