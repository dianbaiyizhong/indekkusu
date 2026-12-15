/**
 * 面向大规模词表的最长匹配器。
 *
 * 系统词典支持直接从 SQLite 灌入大量词条，所以刻意不把词 join 成一个巨型正则
 * （正则编译体积与回溯都会随词量爆炸）。这里用「首字符分桶 + 长度降序 + Set 查找」：
 * 每个文本位置只尝试该桶出现过的若干种长度，复杂度与词条总数无关。
 */
export interface TermMatch {
  start: number
  end: number
  /** 规范化词（小写） */
  word: string
}

interface Bucket { lengths: number[]; set: Set<string> }

function isWordChar(c: string): boolean {
  if (!c) return false
  const n = c.charCodeAt(0)
  return (n >= 97 && n <= 122) || (n >= 48 && n <= 57)
    || c === '+' || c === '#' || c === '.' || c === '_' || c === '-' || c === '/'
}

export class TermMatcher {
  readonly words: string[]
  private buckets = new Map<string, Bucket>()

  constructor(words: string[]) {
    this.words = [...new Set(words.map((w) => w.toLowerCase()).filter(Boolean))]
      .sort((a, b) => b.length - a.length || a.localeCompare(b))
    for (const w of this.words) {
      const key = w[0]
      let bucket = this.buckets.get(key)
      if (!bucket) { bucket = { lengths: [], set: new Set() }; this.buckets.set(key, bucket) }
      bucket.set.add(w)
      if (!bucket.lengths.includes(w.length)) bucket.lengths.push(w.length)
    }
    for (const b of this.buckets.values()) b.lengths.sort((x, y) => y - x)
  }

  get size(): number { return this.words.length }

  /** 大小写不敏感、整词边界、最长优先、命中区间互不重叠 */
  match(text: string): TermMatch[] {
    const lower = text.toLowerCase()
    const out: TermMatch[] = []
    let i = 0
    while (i < lower.length) {
      const bucket = this.buckets.get(lower[i])
      if (!bucket) { i += 1; continue }
      let hit = ''
      for (const len of bucket.lengths) {
        if (i + len > lower.length) continue
        const candidate = lower.slice(i, i + len)
        if (!bucket.set.has(candidate)) continue
        const prev = i > 0 ? lower[i - 1] : ''
        const next = i + len < lower.length ? lower[i + len] : ''
        if (isWordChar(prev) || isWordChar(next)) continue
        hit = candidate
        break
      }
      if (hit) { out.push({ start: i, end: i + hit.length, word: hit }); i += hit.length }
      else i += 1
    }
    return out
  }
}
