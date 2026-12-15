/**
 * S3 兼容对象存储集成：配置存 settings 表（单个 JSON）；用 AWS SDK v3 列目录、
 * 拉对象字节。兼容 AWS S3 / MinIO / 阿里云 OSS / 腾讯云 COS 等：
 * 自定义 endpoint + forcePathStyle 覆盖自建服务的寻址差异。
 * SDK 为纯 JS，不引入原生模块，保持应用的纯 WASM 架构。
 */
import { GetObjectCommand, ListObjectsV2Command, S3Client, type _Object } from '@aws-sdk/client-s3'
import { getSetting, setSetting } from './db'
import { detectDocType } from './documents'
import type { S3Config, S3ConfigView, S3ObjectInfo } from '../shared/types'

const CONFIG_KEY = 's3Config'

/** 单目录最多列出的对象数（分页累加到这个上限就停） */
export const S3_LIST_CAP = 1000
/** 单对象最大下载字节（与本地文件 2MB 上限对齐，避免超大日志塞进索引） */
export const S3_MAX_OBJECT_BYTES = 2 * 1024 * 1024

const DEFAULT_CONFIG: S3Config = {
  endpoint: '',
  region: 'us-east-1',
  bucket: '',
  accessKeyId: '',
  secretAccessKey: '',
  forcePathStyle: true,
}

/* ------------------------------- 配置管理 ------------------------------- */

export function getConfig(): S3Config {
  try {
    const raw = getSetting(CONFIG_KEY)
    if (!raw) return { ...DEFAULT_CONFIG }
    const parsed = JSON.parse(raw) as Partial<S3Config>
    return {
      endpoint: parsed.endpoint ?? '',
      region: parsed.region ?? 'us-east-1',
      bucket: parsed.bucket ?? '',
      accessKeyId: parsed.accessKeyId ?? '',
      secretAccessKey: parsed.secretAccessKey ?? '',
      forcePathStyle: parsed.forcePathStyle ?? true,
    }
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

export function setConfig(config: S3Config, keepSecretIfBlank = false): void {
  const prev = getConfig()
  const secretAccessKey = (config.secretAccessKey || '').trim()
  setSetting(CONFIG_KEY, JSON.stringify({
    endpoint: (config.endpoint || '').trim(),
    region: (config.region || 'us-east-1').trim() || 'us-east-1',
    bucket: (config.bucket || '').trim(),
    accessKeyId: (config.accessKeyId || '').trim(),
    // 编辑时留空表示沿用已存密钥，避免把密钥明文回传渲染层
    secretAccessKey: secretAccessKey || (keepSecretIfBlank ? prev.secretAccessKey : ''),
    forcePathStyle: config.forcePathStyle !== false,
  }))
}

export function clearConfig(): void {
  setSetting(CONFIG_KEY, '')
}

/** 回传渲染层：不含密钥明文，只带是否已设置标记 */
export function getConfigView(): S3ConfigView {
  const c = getConfig()
  return {
    endpoint: c.endpoint,
    region: c.region,
    bucket: c.bucket,
    accessKeyId: c.accessKeyId,
    forcePathStyle: c.forcePathStyle,
    hasSecret: c.secretAccessKey.length > 0,
  }
}

export function isConfigured(): boolean {
  const c = getConfig()
  return !!(c.accessKeyId && c.secretAccessKey && c.region)
}

/* ------------------------------- SDK 客户端 ------------------------------- */

function createClient(config = getConfig()): S3Client {
  const endpoint = (config.endpoint || '').trim()
  return new S3Client({
    region: config.region || 'us-east-1',
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    ...(endpoint
      ? {
        endpoint: endpoint.startsWith('http') ? endpoint : `https://${endpoint}`,
        forcePathStyle: config.forcePathStyle !== false,
      }
      : {}),
    maxAttempts: 3,
  })
}

function ensureConfigured(): S3Config {
  if (!isConfigured()) {
    throw new Error('请先在 S3 设置中填写 Access Key ID、Secret Access Key 与区域')
  }
  return getConfig()
}

/** 连接测试：列一个桶的首页对象（最多 1 个）验证凭据与 endpoint 是否可用 */
export async function testConnection(config?: S3Config): Promise<{ ok: boolean; message: string; bucketCount?: number }> {
  const cfg = config ?? ensureConfigured()
  if (!cfg.accessKeyId || !cfg.secretAccessKey) {
    throw new Error('请填写 Access Key ID 与 Secret Access Key')
  }
  const client = createClient(cfg)
  try {
    if (cfg.bucket) {
      const res = await client.send(new ListObjectsV2Command({ Bucket: cfg.bucket, MaxKeys: 1 }))
      return { ok: true, message: `连接成功，桶 ${cfg.bucket} 可访问`, bucketCount: res.KeyCount ?? 0 }
    }
    throw new Error('请先填写桶名')
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  } finally {
    client.destroy()
  }
}

/* ------------------------------- 目录列举 ------------------------------- */

/** 规范化前缀：去掉首尾斜杠，目录形式补尾斜杠。空前缀表示桶根 */
export function normalizePrefix(prefix: string): string {
  const trimmed = (prefix || '').trim().replace(/^\/+|\/+$/g, '')
  return trimmed ? `${trimmed}/` : ''
}

function objectKey(obj: _Object): string | null {
  return typeof obj.Key === 'string' ? obj.Key : null
}

/**
 * 列出前缀目录下的可索引对象（自动分页，最多 S3_LIST_CAP 个）。
 * 过滤：忽略目录标记、隐藏目录、依赖/构建目录、不支持类型、超体积对象。
 */
export async function listObjects(bucket: string, prefix: string): Promise<S3ObjectInfo[]> {
  ensureConfigured()
  if (!bucket.trim()) throw new Error('请填写桶名')
  const client = createClient()
  const results: S3ObjectInfo[] = []
  try {
    let continuationToken: string | undefined
    do {
      const res = await client.send(new ListObjectsV2Command({
        Bucket: bucket.trim(),
        Prefix: normalizePrefix(prefix),
        ContinuationToken: continuationToken,
        MaxKeys: 1000,
      }))
      for (const obj of res.Contents ?? []) {
        const key = objectKey(obj)
        if (!key || key.endsWith('/')) continue
        // 相对前缀的路径用于类型判定与忽略目录过滤
        const rel = key.slice(normalizePrefix(prefix).length)
        if (!rel) continue
        const segments = rel.split('/')
        const fileName = segments[segments.length - 1] ?? ''
        if (fileName.startsWith('.') || segments.some((s) => s.startsWith('.'))) continue
        // 依赖/构建目录（复用与本地目录一致的规则，这里内联避免主进程循环依赖）
        if (segments.slice(0, -1).some((s) => IGNORED_S3_DIRS.has(s.toLowerCase()))) continue
        const type = detectDocType(rel)
        if (!type) continue
        const size = obj.Size ?? 0
        if (size > S3_MAX_OBJECT_BYTES) continue
        results.push({ key, size, type })
        if (results.length >= S3_LIST_CAP) break
      }
      continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined
      if (results.length >= S3_LIST_CAP) break
    } while (continuationToken)
  } finally {
    client.destroy()
  }
  return results.sort((a, b) => a.key.localeCompare(b.key))
}

/** 与 documents.ts 的 IGNORED_DIRS 保持一致（内联避免循环依赖） */
const IGNORED_S3_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.cache', '.vscode', '.idea', '__pycache__', '.pytest_cache',
  'venv', '.venv', 'env', 'target', 'bin', 'obj', 'vendor', 'bower_components',
  '.gradle', '.m2', 'site-packages', 'egg-info', '.tox', 'tmp', 'temp',
])

const MAX_DOWNLOAD_BYTES = S3_MAX_OBJECT_BYTES + 1

/**
 * 下载单个对象为 Buffer（正文），供 parseDocumentBytes 解析。
 * SDK 返回的 SdkStream 通常带 transformToByteArray()，但不同版本 / 自定义
 * requestHandler 下 Body 可能是原生 Readable，故做兼容回退：手动收集分块，
 * 并在超过上限时提前终止，避免超大对象占满内存。
 */
export async function fetchObject(bucket: string, key: string): Promise<Buffer> {
  const client = createClient()
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
    if (!res.Body) throw new Error(`对象 ${key} 无内容`)
    const body = res.Body as unknown as {
      transformToByteArray?: () => Promise<Uint8Array>
      [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | Buffer>
    }
    if (typeof body.transformToByteArray === 'function') {
      return Buffer.from(await body.transformToByteArray())
    }
    // 回退：原生 Readable / AsyncIterable 手动收集
    if (typeof body[Symbol.asyncIterator] === 'function') {
      const chunks: Buffer[] = []
      let total = 0
      for await (const part of body as AsyncIterable<Uint8Array | Buffer>) {
        const buf = Buffer.from(part)
        total += buf.length
        if (total > MAX_DOWNLOAD_BYTES) throw new Error(`对象 ${key} 超过 ${S3_MAX_OBJECT_BYTES} 字节上限`)
        chunks.push(buf)
      }
      return Buffer.concat(chunks)
    }
    throw new Error(`对象 ${key} 的响应体格式不受支持`)
  } finally {
    client.destroy()
  }
}
