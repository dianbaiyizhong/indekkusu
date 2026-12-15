/**
 * 技能文件包导入：把开源技能（SKILL.md + references/ scripts/ 等附带文件）整包收进应用数据目录。
 *
 * 三种来源统一成同一份「内存文件树」（相对路径 → 内容），再走同一套落地流程：
 * - 本地文件夹：递归读取（跳过依赖/构建/隐藏目录）
 * - zip 压缩包：JSZip 解压
 * - GitHub 链接：codeload 下载仓库 zip 后解压，支持 /tree/<ref>/<子目录> 形式定位到包内子目录
 *
 * 落地后目录结构：userData/skills/<uuid>/...，数据库记录 instructions（SKILL.md 正文）、
 * description（frontmatter）、files（相对路径清单）。问答时模型可用 read_skill_file 读包内文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import { net } from 'electron'
import { getSetting, getSkillsRoot } from './db'

/** 单个技能包的体积与文件数上限，防止误导入巨型仓库 */
const MAX_FILES = 600
const MAX_TOTAL_BYTES = 25 * 1024 * 1024
const MAX_SINGLE_BYTES = 5 * 1024 * 1024
/** 找不到根目录 SKILL.md 时，最多向下找几层 */
const MAX_SKILL_DEPTH = 3

const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.cache', '.vscode', '.idea', '__pycache__', '.pytest_cache',
  'venv', '.venv', 'target', 'bin', 'obj', 'vendor', 'bower_components',
])

export interface ImportedSkillPackage {
  name: string
  description: string
  instructions: string
  packagePath: string
  files: string[]
  sourceUrl: string
}

type FileTree = Map<string, Buffer>

/* ------------------------------- 入口 ------------------------------- */

/** 从本地路径导入：目录或 .zip 文件 */
export async function importSkillFromPath(sourcePath: string): Promise<ImportedSkillPackage> {
  const stat = fs.statSync(sourcePath)
  let tree: FileTree
  let rootName: string
  if (stat.isDirectory()) {
    tree = readDirTree(sourcePath)
    rootName = path.basename(sourcePath)
  } else if (/\.zip$/i.test(sourcePath)) {
    tree = stripCommonRoot(await readZipTree(fs.readFileSync(sourcePath)))
    rootName = path.basename(sourcePath, path.extname(sourcePath))
  } else {
    throw new Error('请选择技能文件夹或 .zip 压缩包')
  }
  return finalize(tree, rootName, '')
}

/**
 * 从 GitHub 链接导入。支持：
 * - https://github.com/owner/repo
 * - https://github.com/owner/repo/tree/<ref>/<子目录>
 * 私有仓库需要已在「设置」里配置 GitHub Token。
 */
export async function importSkillFromGitHub(url: string): Promise<ImportedSkillPackage> {
  const parsed = parseGitHubUrl(url)
  if (!parsed) throw new Error('无法识别该 GitHub 链接，示例：https://github.com/owner/repo 或 https://github.com/owner/repo/tree/main/skills/foo')

  const token = getSetting('githubToken') ?? ''
  // /tree/<ref>/<path>：ref 本身可能含斜杠（如 feature/x），从短到长逐段试探
  const rest = parsed.rest ?? []
  const attempts: Array<{ ref: string; subPath: string }> = []
  if (rest.length === 0) {
    attempts.push({ ref: await resolveDefaultBranch(parsed.owner, parsed.repo, token), subPath: '' })
  } else {
    for (let k = 1; k <= Math.min(rest.length, 4); k += 1) {
      attempts.push({ ref: rest.slice(0, k).join('/'), subPath: rest.slice(k).join('/') })
    }
  }

  let lastError = ''
  for (const attempt of attempts) {
    let tree: FileTree
    try {
      const zip = await downloadRepoZip(parsed.owner, parsed.repo, attempt.ref, token)
      tree = stripCommonRoot(await readZipTree(zip)) // codeload 顶层是 <repo>-<ref>/
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      continue
    }
    const prefix = attempt.subPath ? attempt.subPath.replace(/^\/+|\/+$/g, '') + '/' : ''
    const scoped: FileTree = new Map()
    for (const [rel, buf] of tree) {
      if (!prefix || rel.startsWith(prefix)) scoped.set(prefix ? rel.slice(prefix.length) : rel, buf)
    }
    if (scoped.size === 0) {
      lastError = `仓库里没有找到子目录「${attempt.subPath}」`
      continue
    }
    try {
      return finalize(scoped, attempt.subPath ? path.basename(attempt.subPath) : parsed.repo, url.trim())
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      // 目录存在但没有 SKILL.md：换下一个 ref 组合再试
      continue
    }
  }
  throw new Error(lastError || '导入失败')
}

/* ------------------------------- 解析 SKILL.md ------------------------------- */

interface Frontmatter {
  attrs: Record<string, string>
  body: string
}

/** 极简 YAML frontmatter 解析：够用即可，不引第三方库 */
export function parseFrontmatter(text: string): Frontmatter {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---')) return { attrs: {}, body: normalized.trim() }
  const end = normalized.indexOf('\n---', 3)
  if (end < 0) return { attrs: {}, body: normalized.trim() }

  const raw = normalized.slice(3, end)
  const body = normalized.slice(end + 4).replace(/^\n+/, '')
  const attrs: Record<string, string> = {}
  const lines = raw.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const match = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line)
    if (!match) continue
    const key = match[1].toLowerCase()
    let value = match[2].trim()
    if (value === '|' || value === '>' || value === '|-' || value === '>-') {
      // 块标量：收集后续缩进行
      const block: string[] = []
      let j = i + 1
      while (j < lines.length && (lines[j].startsWith('  ') || lines[j].trim() === '')) {
        block.push(lines[j].replace(/^ {2}/, ''))
        j += 1
      }
      i = j - 1
      value = value.startsWith('>') ? block.join(' ').trim() : block.join('\n').trim()
    } else {
      value = value.replace(/^["']|["']$/g, '')
    }
    attrs[key] = value
  }
  return { attrs, body: body.trim() }
}

/* ------------------------------- 落地 ------------------------------- */

function finalize(tree: FileTree, fallbackName: string, sourceUrl: string): ImportedSkillPackage {
  const skillFile = findSkillFile(tree)
  const packageRoot = skillFile.includes('/') ? skillFile.slice(0, skillFile.lastIndexOf('/')) : ''
  const raw = tree.get(skillFile)!.toString('utf8')
  const { attrs, body } = parseFrontmatter(raw)

  const instructions = body.trim()
  if (!instructions) throw new Error('SKILL.md 的正文是空的，没有可用的指令')
  const name = (attrs.name || fallbackName || '未命名技能').trim()
  const description = (attrs.description || '').trim()

  // 只保留技能所在目录下的文件（子目录里的 SKILL.md 之外的父级文件不收）
  const scoped: FileTree = new Map()
  for (const [rel, buf] of tree) {
    if (packageRoot && !rel.startsWith(packageRoot + '/')) continue
    scoped.set(packageRoot ? rel.slice(packageRoot.length + 1) : rel, buf)
  }

  const { dir, files } = writePackage(scoped)
  return { name, description, instructions, packagePath: dir, files, sourceUrl }
}

/** 找到技能入口文件：根目录有就用根目录；否则整个包里只允许有一个 SKILL.md */
function findSkillFile(tree: FileTree): string {
  const candidates = [...tree.keys()].filter((rel) => /(^|\/)skill\.md$/i.test(rel))
  if (candidates.length === 0) {
    throw new Error('包里没有找到 SKILL.md（最多向下查找 3 层）。请确认这是标准的技能包目录。')
  }
  candidates.sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length)

  const atRoot = candidates.filter((c) => !c.includes('/'))
  const best = atRoot[0] ?? (candidates.length === 1 ? candidates[0] : null)
  if (!best) {
    // 多个入口 = 技能合集仓库（或包里带了示例技能），让用户明确挑一个
    const dirs = candidates.slice(0, 10).map((c) => c.replace(/\/skill\.md$/i, ''))
    const more = candidates.length > 10 ? ` 等 ${candidates.length} 个` : ''
    throw new Error(`这个包里包含多个技能入口（${dirs.join('、')}${more}），请改用指向具体子目录的链接，或只选择单个技能目录导入。`)
  }
  const depth = best.split('/').length - 1
  if (depth > MAX_SKILL_DEPTH) {
    throw new Error(`SKILL.md 藏得太深（${depth} 层），请改用指向具体子目录的链接或只导入单个技能目录。`)
  }
  return best
}

function writePackage(tree: FileTree): { dir: string; files: string[] } {
  const root = getSkillsRoot()
  const dir = path.join(root, randomUUID())
  fs.mkdirSync(dir, { recursive: true })

  let total = 0
  const written: string[] = []
  for (const rel of [...tree.keys()].sort()) {
    if (written.length >= MAX_FILES) break
    const buf = tree.get(rel)!
    if (buf.byteLength > MAX_SINGLE_BYTES) continue
    if (total + buf.byteLength > MAX_TOTAL_BYTES) break
    const target = path.join(dir, rel)
    // 防目录穿越：解压出的路径必须仍在包目录内
    if (!path.resolve(target).startsWith(path.resolve(dir) + path.sep)) continue
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, buf)
    total += buf.byteLength
    written.push(rel)
  }
  if (written.length === 0) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw new Error('技能包为空，或文件体积超出限制')
  }
  return { dir, files: written }
}

/* ------------------------------- 读取来源 ------------------------------- */

function readDirTree(root: string): FileTree {
  const tree: FileTree = new Map()
  const stack: string[] = ['']
  while (stack.length > 0 && tree.size < MAX_FILES) {
    const rel = stack.pop()!
    const abs = path.join(root, rel)
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name.toLowerCase())) continue
        stack.push(childRel)
      } else if (entry.isFile()) {
        try {
          const buf = fs.readFileSync(path.join(root, childRel))
          if (buf.byteLength <= MAX_SINGLE_BYTES) tree.set(childRel, buf)
        } catch {
          continue
        }
      }
    }
  }
  return tree
}

async function readZipTree(data: Buffer): Promise<FileTree> {
  const zip = await JSZip.loadAsync(data)
  const tree: FileTree = new Map()
  const entries = Object.values(zip.files)
  for (const entry of entries) {
    if (entry.dir) continue
    const rel = entry.name.replace(/^\/+/, '')
    if (!rel || rel.includes('..')) continue
    const segments = rel.split('/')
    if (segments.some((seg) => seg.startsWith('.') || IGNORED_DIRS.has(seg.toLowerCase()))) continue
    if (tree.size >= MAX_FILES) break
    const buf = await entry.async('nodebuffer')
    if (buf.byteLength > MAX_SINGLE_BYTES) continue
    tree.set(rel, buf)
  }
  return tree
}

/** 压缩包顶层只有一个目录时，把这一层剥掉 */
function stripCommonRoot(tree: FileTree): FileTree {
  const keys = [...tree.keys()]
  if (keys.length === 0) return tree
  const first = keys[0].split('/')[0]
  if (!keys.every((k) => k.startsWith(first + '/'))) return tree
  const out: FileTree = new Map()
  for (const [rel, buf] of tree) out.set(rel.slice(first.length + 1), buf)
  return out
}

/* ------------------------------- GitHub ------------------------------- */

interface GitHubRef {
  owner: string
  repo: string
  /** /tree/ 之后的全部路径段：前几段可能是 ref，其余是包内子目录 */
  rest?: string[]
}

export function parseGitHubUrl(input: string): GitHubRef | null {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return null
  }
  if (!/(^|\.)github\.com$/i.test(url.hostname)) return null
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length < 2) return null
  const [owner, rawRepo] = parts
  const repo = rawRepo.replace(/\.git$/i, '')
  if (parts[2] === 'tree' && parts.length > 3) {
    return { owner, repo, rest: parts.slice(3) }
  }
  return { owner, repo }
}

/**
 * 走 Electron 的 Chromium 网络栈：会遵循系统代理设置（国内直连 GitHub 常超时）。
 * 不可用时退回 Node 全局 fetch。
 */
async function ghFetch(url: string, token: string, timeout = 90000): Promise<Response> {
  const headers: Record<string, string> = { 'User-Agent': 'Indekkusu' }
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    return await net.fetch(url, { headers, signal: AbortSignal.timeout(timeout) })
  } catch (error) {
    if (error instanceof Error && /aborted|timeout/i.test(error.message)) throw error
    return fetch(url, { headers, signal: AbortSignal.timeout(timeout), redirect: 'follow' })
  }
}

async function resolveDefaultBranch(owner: string, repo: string, token: string): Promise<string> {
  try {
    const res = await ghFetch(`https://api.github.com/repos/${owner}/${repo}`, token, 20000)
    if (res.ok) {
      const body = await res.json() as { default_branch?: string }
      if (body.default_branch) return body.default_branch
    }
  } catch {
    // 退回常见默认分支
  }
  return 'main'
}

async function downloadRepoZip(owner: string, repo: string, ref: string, token: string): Promise<Buffer> {
  const candidates = [
    `https://codeload.github.com/${owner}/${repo}/zip/refs/heads/${ref}`,
    `https://codeload.github.com/${owner}/${repo}/zip/refs/tags/${ref}`,
    `https://codeload.github.com/${owner}/${repo}/zip/${ref}`,
  ]
  let lastError = ''
  for (const url of candidates) {
    const res = await ghFetch(url, token)
    if (!res.ok) {
      lastError = `HTTP ${res.status}`
      continue
    }
    const length = Number(res.headers.get('content-length') ?? '0')
    if (length > MAX_TOTAL_BYTES * 2) throw new Error('仓库体积过大（超过 50MB），请改用子目录链接或本地导入')
    return Buffer.from(await res.arrayBuffer())
  }
  throw new Error(`下载仓库失败（${lastError}）。请确认链接正确、仓库公开，或已在设置中配置 GitHub Token。`)
}
