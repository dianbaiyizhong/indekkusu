/**
 * 知识库 → 技能包导出。
 *
 * 把知识库里所有可检索文档按原相对目录结构写成 references/ 下的文本文件，
 * 并生成一份 SKILL.md（frontmatter + 使用说明 + 文档清单）。导出结果落在
 * userData/skills/<uuid>/，注册为 source='kb' 的技能，问答时与其它技能包一样
 * 通过 use_skill / read_skill_file 按需取用。
 *
 * 注意：这是快照式导出，知识库后续更新不会自动同步，需要重新导出。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import * as db from './db'
import type { KbSkillPreview } from '../shared/types'

/** 与 skill-package.ts 的写入上限保持一致，留一点余量给 SKILL.md */
const MAX_TOTAL_BYTES = 20 * 1024 * 1024
/** read_skill_file 单次读取上限 512KB，这里给单文件留余量 */
const MAX_FILE_BYTES = 400 * 1024
/** 文件数上限（skill-package 是 600，这里留出入口文件空间） */
const MAX_FILES = 500

interface ExportDoc {
  /** references/ 下的相对路径（正斜杠） */
  relPath: string
  /** 用户在界面看到的原始路径 */
  displayPath: string
  /** 拼接去重后的正文 */
  text: string
  bytes: number
}

export interface BuiltKbSkill {
  kbId: string
  kbName: string
  name: string
  description: string
  instructions: string
  packagePath: string
  files: string[]
  docCount: number
  totalBytes: number
  /** 因体积/数量上限被跳过的文档数 */
  skipped: number
}

/* ------------------------------- 分块拼接 ------------------------------- */

/**
 * 去掉相邻分块之间的 overlap。
 * 文本分块 overlap 是尾部约 100 字符，代码分块是尾部 3 行；两种都试，
 * 字符级阈值设高一点（40）避免误删偶然相同的短片段。
 */
function joinChunk(prev: string, next: string): string {
  const max = Math.min(200, prev.length, next.length)
  for (let k = max; k >= 40; k -= 1) {
    if (prev.slice(-k) === next.slice(0, k)) return next.slice(k)
  }
  const prevLines = prev.split('\n')
  const nextLines = next.split('\n')
  for (let n = Math.min(5, prevLines.length, nextLines.length); n >= 1; n -= 1) {
    if (prevLines.slice(-n).join('\n') === nextLines.slice(0, n).join('\n')) {
      return nextLines.slice(n).join('\n')
    }
  }
  return `\n${next}`
}

/** 把一个文档的分块按 ordinal 拼回正文 */
function joinDocument(chunks: Array<{ content: string; ordinal: number }>): string {
  if (chunks.length === 0) return ''
  const sorted = [...chunks].sort((a, b) => a.ordinal - b.ordinal)
  let text = sorted[0].content
  for (let i = 1; i < sorted.length; i += 1) {
    const piece = sorted[i].content
    text += joinChunk(text.endsWith('\n') ? text.slice(0, -1) : text, piece)
  }
  return text.trim()
}

/* ------------------------------- 路径安全化 ------------------------------- */

/** Windows / 非法文件名字符清理，保留扩展名，避免目录穿越 */
function safeRelPath(raw: string, fallback: string): string {
  let rel = (raw || fallback).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const segments = rel.split('/').filter((s) => s && s !== '.' && s !== '..')
  if (segments.length === 0) segments.push(fallback)
  const cleaned = segments.map((seg, index) => {
    const base = path.posix.basename(seg, path.posix.extname(seg))
    const ext = path.posix.extname(seg)
    let name = `${base}${ext}`.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').trim()
    if (!name) name = `file${index}`
    if (name.length > 120) name = `${name.slice(0, 110)}${ext.slice(0, 9)}`
    return name
  })
  return cleaned.join('/')
}

/** docx 解析出来是纯文本/Markdown，改后缀避免模型误判为二进制 */
function normalizedExt(relPath: string, type: string): string {
  if (type === 'docx') return relPath.replace(/\.docx?$/i, '.md')
  return relPath
}

/** 超长文件按字节拆成多片，保证每片都能被 read_skill_file 读取 */
function splitLarge(doc: ExportDoc): Array<{ relPath: string; text: string }> {
  const bytes = Buffer.byteLength(doc.text, 'utf8')
  if (bytes <= MAX_FILE_BYTES) return [{ relPath: doc.relPath, text: doc.text }]

  const ext = path.posix.extname(doc.relPath)
  const base = doc.relPath.slice(0, doc.relPath.length - ext.length)
  // 估算每片字符数：按整体字节/字符比例反推，留 5% 余量给分片说明
  const charBudget = Math.floor((doc.text.length * MAX_FILE_BYTES) / bytes * 0.95)
  const pieces: Array<{ relPath: string; text: string }> = []
  let offset = 0
  let index = 1
  while (offset < doc.text.length) {
    let end = Math.min(doc.text.length, offset + charBudget)
    // 尽量在换行处断开，保持代码可读
    if (end < doc.text.length) {
      const newline = doc.text.lastIndexOf('\n', end)
      if (newline > offset + charBudget / 2) end = newline
    }
    const chunkText = doc.text.slice(offset, end).trimEnd()
    if (chunkText) {
      pieces.push({
        relPath: `${base}.part${index}${ext}`,
        text: `本文件是 ${doc.displayPath} 的第 ${index} 片（共约 ${Math.ceil(bytes / MAX_FILE_BYTES)} 片，按顺序阅读）。\n\n${chunkText}`,
      })
      index += 1
    }
    offset = end
  }
  return pieces
}

/* ------------------------------- 正文组装 ------------------------------- */

/** 按文档分组、去重拼接，返回可导出的文档清单（不写盘） */
function collectDocuments(kbId: string): ExportDoc[] {
  const rows = db.getChunksWithPathByKb(kbId)
  const grouped = new Map<string, { name: string; relPath: string; type: string; chunks: Array<{ content: string; ordinal: number }> }>()
  for (const row of rows) {
    let entry = grouped.get(row.documentId)
    if (!entry) {
      entry = { name: row.documentName, relPath: row.relPath || '', type: row.type, chunks: [] }
      grouped.set(row.documentId, entry)
    }
    entry.chunks.push({ content: row.content, ordinal: row.ordinal })
  }

  const used = new Set<string>()
  const docs: ExportDoc[] = []
  for (const entry of grouped.values()) {
    const text = joinDocument(entry.chunks)
    if (!text) continue
    const displayPath = entry.relPath || entry.name
    let relPath = normalizedExt(safeRelPath(entry.relPath, entry.name), entry.type)
    // 同名路径去重（不同目录文件重名时加后缀）
    let candidate = relPath
    let n = 2
    while (used.has(candidate)) {
      const ext = path.posix.extname(relPath)
      candidate = `${relPath.slice(0, relPath.length - ext.length)}-${n}${ext}`
      n += 1
    }
    relPath = candidate
    used.add(relPath)
    docs.push({ relPath, displayPath, text, bytes: Buffer.byteLength(text, 'utf8') })
  }
  // 稳定排序：按路径排，清单可读
  docs.sort((a, b) => a.relPath.localeCompare(b.relPath))
  return docs
}

/** 导出前预览：给界面展示规模，不落盘 */
export function previewKbSkill(kbId: string): KbSkillPreview {
  const kb = db.getKnowledgeBase(kbId)
  if (!kb) throw new Error('知识库不存在')
  const docs = collectDocuments(kbId)
  return {
    kbId,
    kbName: kb.name,
    docCount: docs.length,
    chunkCount: db.countChunksByKb(kbId),
    totalBytes: docs.reduce((sum, d) => sum + d.bytes, 0),
    splitFiles: docs.filter((d) => d.bytes > MAX_FILE_BYTES).length,
  }
}

/* ------------------------------- 生成技能包 ------------------------------- */

function buildInstructions(
  name: string,
  kbName: string,
  docs: Array<{ relPath: string; displayPath: string }>,
  totalDocs: number,
  skipped: number,
  extra: string,
): string {
  const lines = docs.map((d) => `- \`${d.relPath}\`${d.displayPath !== d.relPath ? ` ← ${d.displayPath}` : ''}`)
  const shown = lines.slice(0, 120).join('\n')
  const more = lines.length > 120 ? `\n- …（共 ${docs.length} 份，清单仅列出前 120 份）` : ''
  const skipNote = skipped > 0 ? `\n\n注意：受技能包体积限制，有 ${skipped} 份文档未纳入本次导出。` : ''
  return `# ${name}\n\n` +
    `这是一份从知识库「${kbName}」导出的静态参考文档包（共 ${totalDocs} 份文档${skipped > 0 ? `，实际纳入 ${docs.length} 份` : ''}）。` +
    `其中是知识库文档的正文摘录，供回答相关问题或编写代码时参考。\n\n` +
    `## 使用方式\n\n` +
    `1. 先根据下方文档清单判断哪些文档与当前问题相关，不要盲目读取全部。\n` +
    `2. 用 read_skill_file 工具按需读取（skill="${name}"，path 填清单里的相对路径）。\n` +
    `3. 引用文档内容时说明来自哪一份文档；文档与用户当前指令冲突时，以用户指令为准。\n` +
    `4. 这是知识快照，不会随知识库更新；若内容看起来过时，提醒用户重新导出。\n\n` +
    `## 文档清单\n\n${shown}${more}${skipNote}` +
    (extra.trim() ? `\n\n## 附加说明\n\n${extra.trim()}` : '')
}

/** 把知识库导出成技能包并落盘；不写数据库，由调用方注册技能记录 */
export function buildKbSkillPackage(
  kbId: string,
  options: { name?: string; description?: string; extraInstructions?: string } = {},
): BuiltKbSkill {
  const kb = db.getKnowledgeBase(kbId)
  if (!kb) throw new Error('知识库不存在')
  const allDocs = collectDocuments(kbId)
  if (allDocs.length === 0) throw new Error('知识库没有可导出的文档（可能尚未建索引，或全部被忽略规则命中）')

  const name = (options.name || kb.name || '知识库技能').trim()
  const description = (options.description || `用户的问题需要参考知识库「${kb.name}」的资料时使用；内含 ${allDocs.length} 份文档原文摘录。`).trim()

  const root = path.join(db.getSkillsRoot(), randomUUID())
  fs.mkdirSync(path.join(root, 'references'), { recursive: true })

  const files: string[] = []
  let total = 0
  let skipped = 0
  const writtenDocs: Array<{ relPath: string; displayPath: string }> = []

  for (const doc of allDocs) {
    const pieces = splitLarge(doc)
    const pieceBytes = pieces.reduce((sum, p) => sum + Buffer.byteLength(p.text, 'utf8'), 0)
    if (files.length + pieces.length > MAX_FILES || total + pieceBytes > MAX_TOTAL_BYTES) {
      skipped += 1
      continue
    }
    for (const piece of pieces) {
      const target = path.join(root, 'references', ...piece.relPath.split('/'))
      if (!path.resolve(target).startsWith(path.resolve(root) + path.sep)) continue
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, piece.text, 'utf8')
      files.push(`references/${piece.relPath}`)
      total += Buffer.byteLength(piece.text, 'utf8')
    }
    writtenDocs.push({ relPath: doc.relPath, displayPath: doc.displayPath })
  }

  if (files.length === 0) {
    fs.rmSync(root, { recursive: true, force: true })
    throw new Error('导出失败：技能包为空')
  }

  const instructions = buildInstructions(name, kb.name, writtenDocs, allDocs.length, skipped, options.extraInstructions ?? '')
  // frontmatter 值收敛成单行纯文本：parseFrontmatter 只做去首尾引号，不还原 \"，故直接写裸值
  const fmValue = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/"/g, "'").trim()
  const skillMd =
    `---\nname: ${fmValue(name)}\ndescription: ${fmValue(description)}\n---\n\n` +
    instructions + '\n'
  fs.writeFileSync(path.join(root, 'SKILL.md'), skillMd, 'utf8')
  files.unshift('SKILL.md')

  return {
    kbId,
    kbName: kb.name,
    name,
    description,
    instructions,
    packagePath: root,
    files,
    docCount: writtenDocs.length,
    totalBytes: total + Buffer.byteLength(skillMd, 'utf8'),
    skipped,
  }
}
