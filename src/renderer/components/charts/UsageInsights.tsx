/**
 * 【使用洞察】视图：ECharts 词云 + 渐变时长榜 + 时长构成环图
 * 排序标准统一为「累计前台使用时长」降序；无时长权限时降级为使用次数并明确标注。
 */
import { useMemo, useState } from 'react'
import { Activity, Cloud, Clock3, Layers3, Sparkles, TriangleAlert, BarChart3 } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Card } from '@/renderer/components/ui/card'
import { cn } from '@/lib/utils'
import type { AppAnalysis, AppUsage, InstalledApp, UsageCapabilities } from '@/shared/types'
import { DurationRankChart } from './DurationRankChart'
import { DurationShareChart } from './DurationShareChart'
import { WordCloudChart, CLOUD_SHAPES, type CloudShape } from './WordCloudChart'
import { PALETTES, useThemeMode, type PaletteName } from './palette'
import { buildWeightedApps, fmtHours, fmtNumber } from './model'

interface Props {
  apps: InstalledApp[]
  usage: Record<string, AppUsage>
  analyses: Record<string, AppAnalysis>
  icons: Record<string, string>
  capabilities: UsageCapabilities | null
  loading: boolean
  onPickApp: (id: string) => void
}

export function UsageInsights({ apps, usage, analyses, icons, capabilities, loading, onPickApp }: Props) {
  const theme = useThemeMode()
  const [shape, setShape] = useState<CloudShape>('circle')
  const [paletteName, setPaletteName] = useState<PaletteName>('neon')
  const [topN, setTopN] = useState(40)
  const [rankCount, setRankCount] = useState(10)

  const { items, mode, totalSeconds, totalCount } = useMemo(
    () => buildWeightedApps(apps, usage, analyses, icons), [apps, usage, analyses, icons])
  const cloudItems = useMemo(() => items.slice(0, topN), [items, topN])
  const top1 = items[0]
  const top10Seconds = items.slice(0, 10).reduce((s, i) => s + i.seconds, 0)
  const share = (v: number, total: number) => total > 0 ? `${(v / total * 100).toFixed(1)}%` : '—'

  const control = 'h-7 rounded-lg border border-border/70 bg-transparent px-2 text-[10px] text-foreground outline-none focus:border-primary/50'

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {/* 视图说明 + 控件 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-card/40 px-3 py-2">
        <Cloud className="size-4 text-primary" />
        <span className="text-[11px] font-semibold">使用洞察</span>
        <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[9px] text-primary">
          {mode === 'duration' ? '按使用时长降序' : '按使用次数降序（时长不可用）'}
        </span>
        <span className="hidden text-[10px] text-muted-foreground xl:inline">字号 / 条长 / 扇区均由时长权重驱动，点击可查看应用详情</span>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] text-muted-foreground">词云形状</span>
          <Select value={shape} onValueChange={(v) => setShape(v as CloudShape)}>
            <SelectTrigger className={cn(control, 'w-auto')} title="词云形状"><SelectValue /></SelectTrigger>
            <SelectContent>{CLOUD_SHAPES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
          </Select>
          <span className="text-[10px] text-muted-foreground">配色</span>
          <Select value={paletteName} onValueChange={(v) => setPaletteName(v as PaletteName)}>
            <SelectTrigger className={cn(control, 'w-auto')} title="配色方案"><SelectValue /></SelectTrigger>
            <SelectContent>{Object.entries(PALETTES).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectContent>
          </Select>
          <span className="text-[10px] text-muted-foreground">词数</span>
          <Select value={String(topN)} onValueChange={(v) => setTopN(Number(v))}>
            <SelectTrigger className={cn(control, 'w-auto')} title="词云展示的应用数量"><SelectValue /></SelectTrigger>
            <SelectContent>{[20, 30, 40, 60, 80].map((n) => <SelectItem key={n} value={String(n)}>Top {n}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>

      {mode === 'count' && (
        <div className="flex shrink-0 items-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-1.5 text-[10px] text-amber-300/90">
          <TriangleAlert className="size-3 shrink-0" />
          未获得系统前台时长数据（macOS 需授予「完全磁盘访问权限」），当前暂时按使用次数排序；授权后重新扫描即可自动切回使用时长。
        </div>
      )}

      {items.length === 0 ? (
        <Card className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 border-border/70 bg-card/40">
          <div className="flex size-14 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10">
            {loading ? <Activity className="size-6 animate-pulse text-primary" /> : <Cloud className="size-6 text-primary" />}
          </div>
          <div className="text-sm font-semibold">{loading ? '正在采集本机使用数据…' : '暂无可用于排序的使用数据'}</div>
          <div className="max-w-md text-center text-[11px] leading-relaxed text-muted-foreground">
            {loading ? '词云与时长榜会在采集完成后自动生成' : '请先扫描本机应用；若使用数据被系统权限拦截，可在外观设置外的系统隐私设置中授权后重新扫描。'}
          </div>
        </Card>
      ) : (
        <div className="flex min-h-0 flex-1 gap-3">
          {/* 主词云 */}
          <Card className="flex min-w-0 flex-1 flex-col overflow-hidden border-border/70 bg-card/40">
            <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
              <Sparkles className="size-3.5 text-primary" />
              <span className="text-[11px] font-semibold">应用时长词云</span>
              <span className="text-[10px] text-muted-foreground">· {cloudItems.length} 个应用 · 越大表示使用越久</span>
              <span className="ml-auto flex items-center gap-1 text-[9px] text-muted-foreground/70">
                <Layers3 className="size-3" />ECharts WordCloud
              </span>
            </div>
            <div className="min-h-0 flex-1 p-1">
              <WordCloudChart
                items={cloudItems} shape={shape} paletteName={paletteName} theme={theme} mode={mode}
                onPick={onPickApp}
              />
            </div>
          </Card>

          {/* 右列：时长榜 + 构成 */}
          <div className="flex w-[340px] shrink-0 flex-col gap-3">
            <Card className="flex min-h-0 flex-[1.35] flex-col overflow-hidden border-border/70 bg-card/40">
              <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
                <BarChart3 className="size-3.5 text-primary" />
                <span className="text-[11px] font-semibold">时长排行榜</span>
                <Select value={String(rankCount)} onValueChange={(v) => setRankCount(Number(v))}>
                  <SelectTrigger className="ml-auto h-6 w-auto rounded border border-border/70 bg-transparent px-1.5 text-[10px]" title="榜单条数"><SelectValue /></SelectTrigger>
                  <SelectContent>{[6, 10, 15].map((n) => <SelectItem key={n} value={String(n)}>Top {n}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="min-h-0 flex-1 py-1">
                <DurationRankChart items={items} count={rankCount} paletteName={paletteName} theme={theme} mode={mode} onPick={onPickApp} />
              </div>
            </Card>
            <Card className="flex min-h-0 flex-1 flex-col overflow-hidden border-border/70 bg-card/40">
              <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
                <Activity className="size-3.5 text-primary" />
                <span className="text-[11px] font-semibold">时长构成</span>
                <span className="ml-auto text-[9px] text-muted-foreground">Top 5 + 其他</span>
              </div>
              <DurationShareChart items={items} totalSeconds={totalSeconds} paletteName={paletteName} theme={theme} mode={mode} onPick={onPickApp} />
            </Card>
          </div>
        </div>
      )}

      {/* 结论条 */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border/60 bg-card/40 px-3 py-2 text-[11px]">
        <span className="flex items-center gap-1.5 font-medium"><Clock3 className="size-3.5 text-primary" />时长结论</span>
        <span className="text-muted-foreground">统计 <b className="text-foreground">{items.length}</b> 个应用</span>
        <span className="text-muted-foreground">累计前台 <b className="text-foreground">{fmtHours(totalSeconds)}</b></span>
        <span className="text-muted-foreground">累计启动 <b className="text-foreground">{fmtNumber(totalCount)}</b> 次</span>
        {top1 && (
          <span className="text-muted-foreground">
            最耗时 <b className="text-foreground">{top1.name}</b>（{fmtHours(top1.seconds)}，占 {share(top1.seconds, totalSeconds)}）
          </span>
        )}
        <span className="text-muted-foreground">Top 10 合计 <b className="text-foreground">{share(top10Seconds, totalSeconds)}</b></span>
        {capabilities && (
          <span className={cn('ml-auto text-[9px]', mode === 'count' ? 'text-amber-300/80' : 'text-muted-foreground/70')}>
            数据源：{capabilities.knowledge ? '系统使用事件' : capabilities.spotlight ? 'Spotlight 元数据' : '不可用'}
          </span>
        )}
      </div>
    </div>
  )
}
