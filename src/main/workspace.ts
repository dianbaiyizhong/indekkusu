/**
 * 工作目录工具集：选择了工作目录后，Agent 才能调用这些工具读写本地文件。
 * 所有路径都经过沙箱校验，严格限制在用户选定的工作目录内。
 */
import fs from 'node:fs'
import path from 'node:path'

export interface ToolSpec {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export const WORKSPACE_TOOLS: ToolSpec[] = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: '列出工作目录（或指定子目录）下的文件结构，用于了解项目现状。返回相对路径列表。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作目录的子目录，留空表示根目录' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取工作目录内某个文本文件的完整内容。修改文件前务必先读取。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作目录的文件路径' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '把内容写入工作目录内的文件（不存在则创建，父目录自动创建）。用于生成代码、文档或修改已有文件。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作目录的文件路径' },
          content: { type: 'string', description: '要写入的完整文件内容' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: '在工作目录的文本文件中搜索关键词，返回匹配的文件与行号。用于定位代码或配置。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要搜索的关键词（区分大小写由实现决定）' },
          path: { type: 'string', description: '限定搜索的相对子目录，留空为整个工作目录' },
        },
        required: ['query'],
      },
    },
  },
]

const IGNORED = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.cache', '.vscode', '.idea', '__pycache__', '.pytest_cache',
  'venv', '.venv', 'env', 'target', 'bin', 'obj', 'vendor', 'bower_components',
  '.gradle', '.m2', 'site-packages', 'tmp', 'temp',
])

const MAX_LIST = 200
const MAX_READ = 200 * 1024
const MAX_WRITE = 1024 * 1024
const MAX_SEARCH_LINES = 60

/** 校验并解析相对路径，越界直接抛错 */
export function resolveInside(workDir: string, rel = ''): string {
  const root = path.resolve(workDir)
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`工作目录不存在：${root}`)
  }
  const target = path.resolve(root, rel || '.')
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error('路径超出工作目录范围，已拒绝访问')
  }
  return target
}

function str(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === 'string' ? String(args[key]).trim() : ''
}

function collect(dir: string, root: string, depth: number, out: string[], dirs: string[]): void {
  if (out.length + dirs.length >= MAX_LIST) return
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const e of entries) {
    if (IGNORED.has(e.name) || e.name.startsWith('.DS_Store')) continue
    const full = path.join(dir, e.name)
    const rel = path.relative(root, full).split(path.sep).join('/')
    if (e.isDirectory()) {
      dirs.push(`${rel}/`)
      if (depth < 2) collect(full, root, depth + 1, out, dirs)
    } else if (e.isFile()) {
      out.push(rel)
    }
    if (out.length + dirs.length >= MAX_LIST) return
  }
}

function textFiles(dir: string, root: string, depth: number, out: string[]): void {
  if (depth > 6 || out.length >= MAX_LIST) return
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const e of entries) {
    if (IGNORED.has(e.name)) continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) textFiles(full, root, depth + 1, out)
    else if (e.isFile()) {
      try {
        if (fs.statSync(full).size <= MAX_READ && !/\.(png|jpe?g|gif|webp|ico|pdf|zip|exe|dll|so|dylib|woff2?|ttf|mp4|mp3)$/i.test(e.name)) {
          out.push(path.relative(root, full).split(path.sep).join('/'))
        }
      } catch { /* 忽略 */ }
    }
    if (out.length >= MAX_LIST) return
  }
}

/** 执行一个工具，返回给模型的文本结果（错误也以文本返回，便于模型自我纠正） */
export function runWorkspaceTool(workDir: string, name: string, args: Record<string, unknown>): string {
  try {
    switch (name) {
      case 'list_files': {
        const target = resolveInside(workDir, str(args, 'path'))
        const stat = fs.statSync(target)
        if (!stat.isDirectory()) return `错误：${str(args, 'path')} 不是目录`
        const files: string[] = []
        const dirs: string[] = []
        collect(target, path.resolve(workDir), 0, files, dirs)
        const lines = [...dirs.sort(), ...files.sort()]
        if (lines.length === 0) return '（目录为空）'
        return `共 ${lines.length} 项：\n${lines.join('\n')}${lines.length >= MAX_LIST ? '\n…（已截断）' : ''}`
      }
      case 'read_file': {
        const rel = str(args, 'path')
        if (!rel) return '错误：缺少 path 参数'
        const target = resolveInside(workDir, rel)
        const stat = fs.statSync(target)
        if (!stat.isFile()) return `错误：${rel} 不是文件`
        if (stat.size > MAX_READ) return `错误：文件过大（${stat.size} 字节），超过 200KB 限制`
        return fs.readFileSync(target, 'utf-8')
      }
      case 'write_file': {
        const rel = str(args, 'path')
        const content = typeof args.content === 'string' ? args.content : ''
        if (!rel) return '错误：缺少 path 参数'
        if (Buffer.byteLength(content, 'utf-8') > MAX_WRITE) return '错误：内容超过 1MB 限制'
        const target = resolveInside(workDir, rel)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, content, 'utf-8')
        return `已写入 ${rel}（${content.length} 字符）`
      }
      case 'search_files': {
        const query = str(args, 'query')
        if (!query) return '错误：缺少 query 参数'
        const target = resolveInside(workDir, str(args, 'path'))
        const root = path.resolve(workDir)
        const files: string[] = []
        textFiles(target, root, 0, files)
        const matched: string[] = []
        const needle = query.toLowerCase()
        for (const rel of files) {
          try {
            const text = fs.readFileSync(path.join(root, rel), 'utf-8')
            const lines = text.split('\n')
            for (let i = 0; i < lines.length; i += 1) {
              if (lines[i].toLowerCase().includes(needle)) {
                matched.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 200)}`)
                if (matched.length >= MAX_SEARCH_LINES) break
              }
            }
          } catch { /* 二进制或权限问题跳过 */ }
          if (matched.length >= MAX_SEARCH_LINES) break
        }
        return matched.length ? matched.join('\n') : `未找到包含「${query}」的内容`
      }
      default:
        return `错误：未知工具 ${name}`
    }
  } catch (error) {
    return `错误：${error instanceof Error ? error.message : String(error)}`
  }
}

/** 工具名 → 中文标签，用于界面上的工具卡片 */
export const TOOL_LABELS: Record<string, string> = {
  list_files: '浏览目录',
  read_file: '读取文件',
  write_file: '写入文件',
  search_files: '搜索文件',
}
