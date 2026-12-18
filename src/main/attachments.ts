/**
 * 对话附件：把用户选择的本地文件解析成可注入模型的 ChatAttachment。
 * - 图片（png/jpg/webp/gif/bmp/svg-heic 之外常见格式）：读成 base64 data URL，走 OpenAI 多模态 image_url。
 * - 文档/文本（md/docx/代码/txt/csv/json/yaml 等）：复用 documents.ts 提取纯文本，注入 prompt。
 * 体积与数量都设上限，避免大 payload 撑爆 IPC / 上下文；解析失败的附件仍回传（带 error），由界面展示。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { detectDocType, parseDocument, type DocType } from './documents'
import type { AttachmentKind, ChatAttachment } from '../shared/types'

/** 单次最多附件数 */
export const MAX_ATTACHMENTS = 9
/** 单个图片上限：8MB（base64 后约 10.7MB，控制 IPC 与上下文体积） */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
/** 单个文档上限：4MB */
const MAX_DOC_BYTES = 4 * 1024 * 1024
/** 注入上下文的文档文本上限：60000 字符（约 30k tokens），超出截断 */
const MAX_TEXT_CHARS = 60000

/** 图片扩展名 → MIME */
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
}

/** 额外的纯文本扩展名（documents.ts 的 CODE_EXTENSIONS 之外的常见文本） */
const EXTRA_TEXT_EXT = new Set([
  '.txt', '.text', '.csv', '.tsv', '.log', '.mdx', '.rst', '.ini', '.properties',
  '.conf', '.cfg', '.env', '.gitignore', '.dockerfile', '.makefile',
])

/** 对话框文件过滤器：图片 / 文档 / 文本，全部（保持顺序，第一个为默认） */
export const ATTACHMENT_FILTERS = [
  { name: '图片与文档', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'md', 'docx', 'txt', 'pdf'] },
  { name: '图片', extensions: Object.keys(IMAGE_MIME).map((e) => e.slice(1)) },
  { name: '文档', extensions: ['md', 'markdown', 'docx', 'txt', 'pdf'] },
  { name: '所有文件', extensions: ['*'] },
]

function isImage(ext: string): boolean {
  return ext.toLowerCase() in IMAGE_MIME
}

function looksLikeText(buf: Buffer): boolean {
  // NUL 字节通常意味着二进制
  return !buf.includes(0)
}

function truncateText(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_TEXT_CHARS) return { text, truncated: false }
  return {
    text: text.slice(0, MAX_TEXT_CHARS) + `\n\n…（附件内容过长，已截断至 ${MAX_TEXT_CHARS} 字符）`,
    truncated: true,
  }
}

function base(data: Omit<ChatAttachment, 'id'>): ChatAttachment {
  return { id: randomUUID(), ...data }
}

/**
 * 解析一个本地文件为 ChatAttachment。永不抛错：失败信息写进 error 字段。
 */
export async function prepareAttachment(filePath: string): Promise<ChatAttachment> {
  const name = path.basename(filePath)
  const ext = path.extname(filePath).toLowerCase()
  let stat: fs.Stats
  try {
    stat = fs.statSync(filePath)
  } catch (error) {
    return base({ name, kind: 'document', mime: '', size: 0, error: `无法读取文件：${error instanceof Error ? error.message : String(error)}` })
  }
  const size = stat.size
  if (size === 0) return base({ name, kind: 'document', mime: '', size, error: '文件为空' })

  /* 图片 → base64 data URL */
  if (isImage(ext)) {
    if (size > MAX_IMAGE_BYTES) {
      return base({
        name, kind: 'image', mime: IMAGE_MIME[ext], size,
        error: `图片超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB 上限，请压缩后再试`,
      })
    }
    try {
      const buf = fs.readFileSync(filePath)
      const dataUrl = `data:${IMAGE_MIME[ext]};base64,${buf.toString('base64')}`
      return base({ name, kind: 'image', mime: IMAGE_MIME[ext], size, dataUrl })
    } catch (error) {
      return base({ name, kind: 'image', mime: IMAGE_MIME[ext], size, error: `读取图片失败：${error instanceof Error ? error.message : String(error)}` })
    }
  }

  /* PDF：当前无解析库，明确告知，不静默失败 */
  if (ext === '.pdf') {
    return base({
      name, kind: 'document', mime: 'application/pdf', size,
      error: '暂不支持 PDF 附件；请另存为 Markdown / Word / 纯文本后再上传',
    })
  }

  /* 文档/文本：docx 走 mammoth，其余按 UTF-8 文本读取 */
  const docType: DocType | null = detectDocType(filePath)
  const isExtraText = EXTRA_TEXT_EXT.has(ext) || (ext === '' && looksLikeText(fs.readFileSync(filePath).subarray(0, 512)))
  if (!docType && !isExtraText) {
    return base({
      name, kind: 'document', mime: 'application/octet-stream', size,
      error: `暂不支持该格式（${ext || '无扩展名'}）的附件；支持图片 / Markdown / Word / 代码 / 常见纯文本`,
    })
  }
  if (size > MAX_DOC_BYTES) {
    return base({
      name, kind: 'document', mime: 'text/plain', size,
      error: `文档超过 ${Math.round(MAX_DOC_BYTES / 1024 / 1024)}MB 上限，请精简后再试`,
    })
  }

  try {
    let text: string
    if (docType) {
      // docx / markdown / 代码：复用知识库同一套解析（mammoth / marked+去标签 / UTF-8 原样）
      text = await parseDocument(filePath, docType)
    } else {
      // 额外文本扩展名（txt/csv/log/yaml 等）：UTF-8 读取，拒绝二进制
      const buf = fs.readFileSync(filePath)
      if (!looksLikeText(buf)) {
        return base({ name, kind: 'document', mime: 'application/octet-stream', size, error: '该文件是二进制内容，无法作为文本解析' })
      }
      text = buf.toString('utf-8').replace(/\r/g, '').trim()
    }
    const cut = truncateText(text)
    return base({
      name, kind: 'document',
      mime: docType === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'text/plain',
      size, text: cut.text, truncated: cut.truncated,
    })
  } catch (error) {
    return base({ name, kind: 'document', mime: 'text/plain', size, error: `解析失败：${error instanceof Error ? error.message : String(error)}` })
  }
}

/**
 * 批量解析：超出 MAX_ATTACHMENTS 的部分丢弃并标注；单个失败不影响其它。
 */
export async function prepareAttachments(filePaths: string[]): Promise<ChatAttachment[]> {
  const accepted = filePaths.slice(0, MAX_ATTACHMENTS)
  const result: ChatAttachment[] = []
  for (const p of accepted) result.push(await prepareAttachment(p))
  if (filePaths.length > MAX_ATTACHMENTS) {
    result.push(base({
      name: `另有 ${filePaths.length - MAX_ATTACHMENTS} 个文件未上传`,
      kind: 'document', mime: '', size: 0,
      error: `单次最多 ${MAX_ATTACHMENTS} 个附件，其余已忽略`,
    }))
  }
  return result
}

/**
 * 把文档附件文本拼成注入 prompt 的上下文块。图片不进这里（走多模态 part）。
 */
export function buildAttachmentsText(attachments: ChatAttachment[]): string {
  const docs = attachments.filter((a) => a.kind === 'document' && a.text && !a.error)
  if (docs.length === 0) return ''
  const blocks = docs.map((a, i) => {
    const cut = a.truncated ? '（内容已截断）' : ''
    return `【附件 ${i + 1}：${a.name}${cut}】\n${a.text}`
  })
  return `\n\n以下是用户随问题上传的 ${docs.length} 个文档附件，请结合其内容回答：\n\n${blocks.join('\n\n')}`
}
