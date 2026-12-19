/**
 * 知识库「忽略规则」：gitignore 风格的逐行规则解析与匹配。
 *
 * 纯函数模块，不依赖 electron / db，便于单独测试。
 * 规则作用于"文档的相对路径"（优先）或文件名（回退）：
 *   - 空行、以 # 开头 → 忽略
 *   - 以 ! 开头 → 否定（重新纳入）；最后一条命中的规则决定结果
 *   - 以 / 结尾 → 只匹配目录（含其下所有内容）
 *   - 以 / 开头 → 锚定到根；否则可在任意层级匹配
 *   - 含 / → 相对路径匹配；不含 / → 匹配任意层级的同名文件或目录
 *   - glob：* 不跨目录，** 跨目录，? 单字符，[abc]/[!abc] 字符类
 *
 * 说明：这是检索索引层面的过滤——被忽略的文档仍保留在知识库里（可查看、可删除），
 * 只是不进入 MiniSearch 索引，因此不参与检索问答。
 */

export interface IgnoreRule {
  /** 原始规则行（不含首尾空白） */
  raw: string
  /** 是否定规则（! 前缀）：命中时重新纳入 */
  negated: boolean
  /** 目录规则（尾部 /）：匹配该目录及其下所有内容 */
  dirOnly: boolean
  /** 锚定到根（首部 /） */
  anchored: boolean
  pattern: string
  regex: RegExp
}

/** 把 glob 片段转成正则主体（不含 ^ $） */
function globToRegex(glob: string): string {
  let out = ''
  let i = 0
  while (i < glob.length) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i += 2
        // **/ 匹配任意层级目录前缀（含零层）；/** 在尾部匹配任意层级后缀
        if (glob[i] === '/') { out += '(?:.*/)?'; i += 1 }
        else out += '.*'
      } else {
        out += '[^/]*'
        i += 1
      }
      continue
    }
    if (c === '?') { out += '[^/]'; i += 1; continue }
    if (c === '[') {
      // 字符类：原样保留内部，处理开头的 ! → ^
      const close = glob.indexOf(']', i + 1)
      if (close > i + 1) {
        let cls = glob.slice(i + 1, close)
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`
        out += `[${cls}]`
        i = close + 1
        continue
      }
    }
    out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    i += 1
  }
  return out
}

function compile(rule: Omit<IgnoreRule, 'regex'>): RegExp {
  const { pattern, anchored, dirOnly } = rule
  const hasSlash = pattern.includes('/')
  const suffix = dirOnly ? '(?:/|$)' : '$'
  if (!anchored && !hasSlash) {
    // 无斜杠、非锚定：匹配任意层级里叫这个名字的文件或目录
    return new RegExp(`(?:^|/)${globToRegex(pattern)}${suffix}`, 'i')
  }
  // 锚定或含斜杠：相对根路径匹配
  return new RegExp(`^${globToRegex(pattern.replace(/^\//, ''))}${suffix}`, 'i')
}

/** 解析多行规则文本，跳过注释与空行；非法规则静默忽略 */
export function parseIgnoreRules(text: string): IgnoreRule[] {
  if (!text) return []
  const rules: IgnoreRule[] = []
  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim()
    if (!raw || raw.startsWith('#')) continue
    let body = raw
    let negated = false
    if (body.startsWith('!')) { negated = true; body = body.slice(1) }
    if (!body) continue
    const dirOnly = body.endsWith('/')
    if (dirOnly) body = body.slice(0, -1)
    const anchored = body.startsWith('/')
    if (dirOnly) body = body.replace(/\/+$/, '')
    if (!body) continue
    rules.push({ raw, negated, dirOnly, anchored, pattern: body, regex: compile({ raw, negated, dirOnly, anchored, pattern: body }) })
  }
  return rules
}

/** 统一路径分隔符，去掉开头的 ./ 与 /，便于匹配 */
function normalize(p: string): string {
  return p.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\//, '')
}

/**
 * 判断文档是否被规则忽略。
 * @param relPath 相对导入根的路径（可能为空）
 * @param name 文档名（回退匹配用）
 */
export function isIgnoredByRules(rules: IgnoreRule[], relPath: string | undefined | null, name: string): boolean {
  if (rules.length === 0) return false
  const rel = normalize(relPath || '')
  const base = normalize(name)
  // 同时用相对路径与文件名匹配：路径规则走 rel，无路径时文件名规则仍能生效
  const candidates = new Set<string>([base])
  if (rel && rel !== base) candidates.add(rel)
  let ignored = false
  for (const rule of rules) {
    let hit = false
    for (const c of candidates) {
      if (rule.regex.test(c)) { hit = true; break }
    }
    if (hit) ignored = !rule.negated
  }
  return ignored
}

/** 批量筛选：返回被忽略的文档信息（供 UI 预览命中） */
export function findIgnored<T extends { name: string; relPath?: string }>(
  rules: IgnoreRule[],
  docs: T[],
): T[] {
  return docs.filter((d) => isIgnoredByRules(rules, d.relPath, d.name))
}
