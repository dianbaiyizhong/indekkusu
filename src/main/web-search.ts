/**
 * 应用分析的联网证据层：
 * 1) 网页检索（免密钥）：Bing HTML 为主、DuckDuckGo HTML 为备，拿网页摘要作为模型判断依据
 * 2) GitHub REST API 查开源仓库与真实 star 数（复用已登录的 GitHub token 提高限额）
 * 所有请求都有超时、缓存与失败降级：联网不可用时返回空证据，让模型基于自身知识继续分析。
 */
import { getToken } from './github'
import type { WebSnippet } from '../shared/types'

const DDG = 'https://html.duckduckgo.com/html/'
const BING = 'https://www.bing.com/search'
const GH_API = 'https://api.github.com'
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const TIMEOUT = 12000
const CACHE_TTL = 60 * 60 * 1000

interface CacheEntry<T> { at: number; value: T }
const cache = new Map<string, CacheEntry<unknown>>()

function cached<T>(key: string): T | null {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.value as T
  return null
}
function put<T>(key: string, value: T): T {
  cache.set(key, { at: Date.now(), value })
  return value
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function decodeDdgHref(href: string): string {
  try {
    const raw = href.startsWith('//') ? `https:${href}` : href
    const url = new URL(raw)
    const target = url.searchParams.get('uddg')
    if (target) return decodeURIComponent(target)
    return raw
  } catch {
    return href
  }
}

function requestHeaders(): Record<string, string> {
  return { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' }
}

/** Bing 网页结果：按 b_algo 块解析标题、链接与摘要 */
async function bingSearch(query: string, limit: number): Promise<WebSnippet[]> {
  const res = await fetch(`${BING}?q=${encodeURIComponent(query)}`, {
    headers: requestHeaders(), signal: AbortSignal.timeout(TIMEOUT),
  })
  if (!res.ok) return []
  const html = await res.text()
  const out: WebSnippet[] = []
  for (const block of html.split('<li class="b_algo"').slice(1)) {
    const link = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block)
    if (!link) continue
    const caption = /<div class="b_caption"[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/.exec(block)
    const url = link[1]
    if (!/^https?:\/\//i.test(url)) continue
    out.push({ title: stripHtml(link[2]), url, snippet: caption ? stripHtml(caption[1]) : '' })
    if (out.length >= limit) break
  }
  return out
}

/** DuckDuckGo HTML 备选检索 */
async function ddgSearch(query: string, limit: number): Promise<WebSnippet[]> {
  const res = await fetch(`${DDG}?q=${encodeURIComponent(query)}`, {
    headers: requestHeaders(), signal: AbortSignal.timeout(TIMEOUT),
  })
  if (!res.ok) return []
  const html = await res.text()
  const titles: Array<{ title: string; url: string }> = []
  const re = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null && titles.length < limit * 2) {
    titles.push({ url: decodeDdgHref(m[1]), title: stripHtml(m[2]) })
  }
  const snippets: string[] = []
  const sre = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/g
  while ((m = sre.exec(html)) !== null && snippets.length < limit * 2) snippets.push(stripHtml(m[1]))
  return titles.slice(0, limit).map((t, i) => ({
    title: t.title, url: t.url, snippet: snippets[i] ?? '',
  })).filter((s) => s.title)
}

/** 一次网页检索：Bing 优先、DDG 兜底；任何异常都降级为空数组 */
export async function webSearch(query: string, limit = 5): Promise<WebSnippet[]> {
  const key = `web:${query}:${limit}`
  const hit = cached<WebSnippet[]>(key)
  if (hit) return hit
  try {
    let out = await bingSearch(query, limit).catch(() => [])
    if (out.length === 0) out = await ddgSearch(query, limit).catch(() => [])
    return put(key, out.filter((s) => s.title && s.url).slice(0, limit))
  } catch {
    return put(key, [])
  }
}

export interface GithubRepoHit {
  fullName: string
  url: string
  stars: number
  description: string
  license: string
}

function ghHeaders(): Record<string, string> {
  const h: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Indekkusu',
  }
  const token = getToken()
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

async function ghJson(url: string): Promise<any | null> {
  const res = await fetch(url, { headers: ghHeaders(), signal: AbortSignal.timeout(TIMEOUT) })
  if (!res.ok) return null
  return await res.json().catch(() => null)
}

/** 按名称搜索开源仓库候选（按 star 降序） */
export async function searchRepos(query: string, limit = 5): Promise<GithubRepoHit[]> {
  const key = `gh-search:${query}:${limit}`
  const hit = cached<GithubRepoHit[]>(key)
  if (hit) return hit
  try {
    const data = await ghJson(`${GH_API}/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=${limit}`)
    const items = Array.isArray(data?.items) ? data.items : []
    return put(key, items.map((r: any) => ({
      fullName: String(r.full_name ?? ''),
      url: String(r.html_url ?? ''),
      stars: Number(r.stargazers_count ?? 0),
      description: String(r.description ?? ''),
      license: String(r.license?.spdx_id ?? ''),
    })).filter((r: GithubRepoHit) => r.fullName))
  } catch {
    return put(key, [])
  }
}

/** 用精确 owner/repo 校正 star 数，避免模型幻觉 */
export async function getRepoExact(fullName: string): Promise<GithubRepoHit | null> {
  const name = fullName.replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/+$/, '')
  if (!/^[\w.-]+\/[\w.-]+$/.test(name)) return null
  const key = `gh-exact:${name}`
  const hit = cached<GithubRepoHit | null>(key)
  if (hit !== null) return hit
  try {
    const r = await ghJson(`${GH_API}/repos/${name}`)
    if (!r?.full_name) return put(key, null)
    return put(key, {
      fullName: String(r.full_name),
      url: String(r.html_url ?? `https://github.com/${r.full_name}`),
      stars: Number(r.stargazers_count ?? 0),
      description: String(r.description ?? ''),
      license: String(r.license?.spdx_id ?? ''),
    })
  } catch {
    return put(key, null)
  }
}

/** 从任意 GitHub URL / owner/repo 文本中解析出仓库全名 */
export function parseRepoName(input: string): string {
  const match = /(?:github\.com\/)?([\w.-]+)\/([\w.-]+)/i.exec(input || '')
  if (!match) return ''
  return `${match[1]}/${match[2]}`.replace(/\.git$/, '')
}

/** 一次拿齐某个应用的多路检索证据（并发、彼此独立、任一失败不影响其他） */
export async function collectEvidence(name: string): Promise<{ snippets: WebSnippet[]; repos: GithubRepoHit[] }> {
  const [a, b, c, repos] = await Promise.all([
    webSearch(`${name} software 是什么 功能 用途 类别`, 5),
    webSearch(`${name} open source github repository alternatives 替代软件`, 5),
    webSearch(`best ${name} alternatives open source`, 4),
    searchRepos(`${name} in:name`, 5),
  ])
  const seen = new Set<string>()
  const snippets = [...a, ...b, ...c].filter((s) => {
    if (seen.has(s.url)) return false
    seen.add(s.url)
    return true
  }).slice(0, 10)
  return { snippets, repos }
}
