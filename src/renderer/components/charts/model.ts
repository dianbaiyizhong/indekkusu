/** 使用洞察视图的数据模型：所有权重均以「使用时长」为第一排序标准 */
import type { AppAnalysis, AppUsage, InstalledApp } from '@/shared/types'

export interface WeightedApp {
  id: string
  name: string
  publisher: string
  category: string
  icon: string
  seconds: number
  launchCount: number
  sessions: number | null
  usedDays: number | null
  lastUsedAt: string | null
  rank: number
}

export type WeightMode = 'duration' | 'count'

/** 排序标准 = 累计前台使用时长；若系统未授权时长数据，才降级为使用次数 */
export function buildWeightedApps(
  apps: InstalledApp[],
  usage: Record<string, AppUsage>,
  analyses: Record<string, AppAnalysis>,
  icons: Record<string, string>,
): { items: WeightedApp[]; mode: WeightMode; totalSeconds: number; totalCount: number } {
  const mode: WeightMode = Object.values(usage).some((u) => (u.usageSeconds ?? 0) > 0)
    ? 'duration' : 'count'
  const list: WeightedApp[] = apps.flatMap((app) => {
    const u = usage[app.id]
    if (!u) return []
    const seconds = u.usageSeconds ?? 0
    const launchCount = u.launchCount ?? 0
    if (mode === 'duration' ? seconds <= 0 : launchCount <= 0) return []
    return [{
      id: app.id,
      name: app.name,
      publisher: app.publisher || '',
      category: analyses[app.id]?.category || '未分类',
      icon: icons[app.id] || '',
      seconds,
      launchCount,
      sessions: u.sessions ?? null,
      usedDays: u.usedDays ?? null,
      lastUsedAt: u.lastUsedAt ?? null,
      rank: 0,
    }]
  })
  list.sort((a, b) => mode === 'duration'
    ? b.seconds - a.seconds || b.launchCount - a.launchCount
    : b.launchCount - a.launchCount || b.seconds - a.seconds)
  list.forEach((item, i) => { item.rank = i + 1 })
  return {
    items: list,
    mode,
    totalSeconds: list.reduce((s, x) => s + x.seconds, 0),
    totalCount: list.reduce((s, x) => s + x.launchCount, 0),
  }
}

export function fmtHours(sec: number | null | undefined): string {
  if (!sec || sec <= 0) return '—'
  if (sec < 60) return `${Math.round(sec)} 秒`
  if (sec < 3600) return `${(sec / 60).toFixed(0)} 分`
  if (sec < 36000) return `${(sec / 3600).toFixed(1)} 小时`
  return `${Math.round(sec / 3600)} 小时`
}

export function fmtNumber(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`
  return n.toLocaleString('zh-CN')
}
