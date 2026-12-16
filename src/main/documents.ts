/**
 * 文档解析与分块。
 * 知识库收录三类内容：Markdown、Word(.docx) 与源码/配置文件（按代码工程处理）。
 * - docx     : mammoth 提取纯文本
 * - markdown : marked 解析为 HTML 后去标签，保留代码块文本
 * - code     : 原样读取 UTF-8 文本（保留换行，便于检索定位到具体实现）
 */
import mammoth from 'mammoth'
import { marked } from 'marked'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export type DocType = 'docx' | 'markdown' | 'code'

/** 源码与配置扩展名：GitHub / 工程目录按代码工程导入时都会进检索 */
const CODE_EXTENSIONS = [
  // JVM
  'java', 'kt', 'kts', 'scala', 'groovy', 'gradle',
  // 前端
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'vue', 'svelte', 'html', 'htm', 'css', 'scss', 'sass', 'less',
  // 后端 / 系统
  'py', 'rb', 'go', 'rs', 'c', 'h', 'cc', 'cpp', 'hpp', 'cxx', 'hh', 'cs', 'php', 'swift', 'm', 'mm',
  'sh', 'bash', 'zsh', 'sql', 'lua', 'dart', 'ex', 'exs', 'erl', 'clj',
  // 配置
  'yml', 'yaml', 'toml', 'ini', 'properties', 'xml', 'json',
]

/** 允许进入知识库的文件扩展名（供导入对话框与说明文案复用） */
export const INDEXABLE_EXTENSIONS = ['md', 'markdown', 'docx', ...CODE_EXTENSIONS] as const
/** 允许进入检索索引的文档类型 */
export const INDEXABLE_DOC_TYPES: DocType[] = ['markdown', 'docx', 'code']

/** 目录遍历时忽略的目录（依赖、构建产物、版本控制等） */
export const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.cache', '.vscode', '.idea', '__pycache__', '.pytest_cache',
  'venv', '.venv', 'env', 'target', 'bin', 'obj', 'vendor', 'bower_components',
  '.gradle', '.m2', 'site-packages', 'egg-info', '.tox', 'tmp', 'temp',
])

/** 单文件最大解析大小：2MB，避免把超大日志/数据文件塞进索引 */
const MAX_FILE_BYTES = 2 * 1024 * 1024

const CODE_EXT_SET = new Set(CODE_EXTENSIONS)

/**
 * 噪声文件：锁文件、前端压缩/打包产物、source map，进了索引只会污染检索结果。
 * - 压缩产物：*.min.js / *.min.css / *.min.mjs 等（大小写不敏感）
 * - 打包产物：bundle/vendor/chunk-vendors/polyfills/runtime.<hash>.js|css
 *   只匹配带较长 hash 后缀的（≥6 位），避免误伤 vendor.js / runtime.js / bundle.js 这类手写源码。
 *   带 hash 的构建产物（如 index-B5_JiAZV.js）通常由 dist/build 目录过滤（IGNORED_DIRS）覆盖。
 */
const NOISE_FILE = new RegExp(
  [
    '(^|/)(package-lock\\.json|yarn\\.lock|pnpm-lock\\.yaml|composer\\.lock|cargo\\.lock|go\\.sum)$',
    '\\.min\\.(js|jsx|mjs|cjs|ts|tsx|css|scss|less)$',
    '\\.map$',
    '(^|/)(bundle|vendor|chunk-vendors|polyfills|runtime)\\.[a-z0-9_-]{6,}\\.(js|css)$',
  ].join('|'),
  'i',
)

/**
 * 相对路径中是否含有应忽略的目录段（依赖/构建产物/版本控制/隐藏目录）。
 * 供远端仓库导入（GitHub 文件树）等无法复用 walkDirectory 的场景统一调用，
 * 避免构建产物（dist 里带 hash 的 js/css）绕过过滤进入索引。
 */
export function isIgnoredPath(relPath: string): boolean {
  return relPath.split(/[\\/]/).some((seg) => seg.startsWith('.') || IGNORED_DIRS.has(seg.toLowerCase()))
}

/** Markdown / Word(.docx) / 源码与配置；其它（含无扩展名文件、锁文件）一律返回 null */
export function detectDocType(filePath: string): DocType | null {
  if (NOISE_FILE.test(filePath)) return null
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.docx') return 'docx'
  if (ext === '.md' || ext === '.markdown') return 'markdown'
  if (CODE_EXT_SET.has(ext.slice(1))) return 'code'
  return null
}

/**
 * 判断一个文件路径是否应被纳入知识库（扩展名受支持 + 体积合理）。
 */
export function isIndexableFile(filePath: string): boolean {
  if (!detectDocType(filePath)) return false
  try {
    return fs.statSync(filePath).size <= MAX_FILE_BYTES
  } catch {
    return false
  }
}

function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function parseDocument(filePath: string, type: DocType): Promise<string> {
  if (type === 'docx') {
    const result = await mammoth.extractRawText({ path: filePath })
    return result.value.replace(/\r/g, '').trim()
  }
  const raw = fs.readFileSync(filePath, 'utf-8').replace(/\r/g, '')
  if (type === 'code') return raw.trim()
  return htmlToText(String(await marked.parse(raw)))
}

/** 远端来源（GitHub）直接解析字节：markdown 走文本，docx 落临时文件给 mammoth 读取 */
export async function parseDocumentBytes(name: string, bytes: Buffer): Promise<string> {
  const type = detectDocType(name)
  if (!type) throw new Error(`不支持的文档类型：${name}`)
  if (type === 'code') {
    // 源码按 UTF-8 原样读；含 NUL 说明是二进制，拒收
    if (bytes.includes(0)) throw new Error(`文件 ${name} 是二进制内容`)
    return bytes.toString('utf-8').replace(/\r/g, '').trim()
  }
  if (type === 'markdown') {
    return htmlToText(String(await marked.parse(bytes.toString('utf-8').replace(/\r/g, ''))))
  }
  const tmp = path.join(os.tmpdir(), `indekkusu-${randomUUID()}.docx`)
  fs.writeFileSync(tmp, bytes)
  try {
    const result = await mammoth.extractRawText({ path: tmp })
    return result.value.replace(/\r/g, '').trim()
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

/**
 * 源码分块：按行切，保留换行与缩进（splitText 会把空白压成一行，代码就失去可读性）。
 * 单行超长（压缩产物）时按字符硬切。
 */
export function splitCodeText(text: string, maxLen = 1200, overlapLines = 3): string[] {
  const lines = text.split('\n')
  const chunks: string[] = []
  let buffer: string[] = []
  let length = 0

  const flush = () => {
    if (buffer.length === 0) return
    chunks.push(buffer.join('\n'))
    // 保留尾部几行做重叠，避免函数被切开后检索不到上下文
    buffer = buffer.slice(-overlapLines)
    length = buffer.reduce((sum, line) => sum + line.length + 1, 0)
  }

  for (const line of lines) {
    if (line.length > maxLen) {
      flush()
      buffer = []
      length = 0
      for (let i = 0; i < line.length; i += maxLen) chunks.push(line.slice(i, i + maxLen))
      continue
    }
    if (length + line.length + 1 > maxLen) flush()
    buffer.push(line)
    length += line.length + 1
  }
  if (buffer.length > 0) chunks.push(buffer.join('\n'))
  return chunks.map((c) => c.trim()).filter((c) => c.length > 0)
}

/** 按文档类型选分块策略：源码走按行切块，文档走段落切块 */
export function splitByType(text: string, type: DocType): string[] {
  return type === 'code' ? splitCodeText(text) : splitText(text)
}

/**
 * 递归遍历目录，返回所有可索引的文件绝对路径。
 * 忽略依赖/构建/版本控制目录，支持限制最大文件数。
 */
export function walkDirectory(dir: string, maxFiles = 3000): string[] {
  const results: string[] = []
  const stack: string[] = [dir]
  while (stack.length > 0 && results.length < maxFiles) {
    const current = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    // 子目录优先放后面（栈先进后出），保证文件顺序稳定
    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        // 保留根目录级 .github 之类？简化：隐藏目录一律跳过
        continue
      }
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name.toLowerCase())) stack.push(full)
      } else if (entry.isFile() && isIndexableFile(full)) {
        results.push(full)
      }
    }
  }
  return results.sort()
}

/**
 * 按段落切分，超长段落使用滑动窗口二次切分。
 * 保留 100 字符重叠，避免答案被切断。导入时可带文件名前缀便于溯源。
 */
export function splitText(text: string, maxLen = 800, overlap = 100): string[] {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 0)

  const chunks: string[] = []
  let buffer = ''

  for (const para of paragraphs) {
    if (buffer.length + para.length + 1 <= maxLen) {
      buffer = buffer ? `${buffer}\n${para}` : para
      continue
    }
    if (buffer) {
      chunks.push(buffer)
      buffer = ''
    }
    if (para.length <= maxLen) {
      buffer = para
      continue
    }
    const step = maxLen - overlap
    for (let i = 0; i < para.length; i += step) {
      chunks.push(para.slice(i, i + maxLen))
      if (i + maxLen >= para.length) break
    }
  }
  if (buffer) chunks.push(buffer)
  return chunks.map((c) => c.trim()).filter((c) => c.length > 0)
}
