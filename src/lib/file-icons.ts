/**
 * 文件类型图标：按扩展名映射到 renderer/assets/file-icons/ 下的 SVG（421 种）。
 * import.meta.glob 在构建期把全部 SVG 变成 URL 映射，运行时零开销查表。
 * 未知扩展名回退 blank.svg（通用文件图标）。
 */
const modules = import.meta.glob('../renderer/assets/file-icons/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>

const byExt = new Map<string, string>()
for (const [path, url] of Object.entries(modules)) {
  const base = path.split('/').pop() || ''
  byExt.set(base.replace(/\.svg$/i, '').toLowerCase(), url)
}

/** 取文件名扩展名对应的图标 URL；未知类型回退通用图标（blank.svg） */
export function fileIconUrl(name: string): string | null {
  if (!name || !name.includes('.')) return byExt.get('blank') ?? null
  const ext = name.split('.').pop()!.toLowerCase()
  return byExt.get(ext) ?? byExt.get('blank') ?? null
}
