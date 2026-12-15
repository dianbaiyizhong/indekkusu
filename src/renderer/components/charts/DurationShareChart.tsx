/** 时长构成环形图：Top 5 应用 + 其余，点击扇区联动选中应用 */
import { useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { EChart } from './EChart'
import { chartText, paletteColors, tooltipBase, type PaletteName, type ThemeMode } from './palette'
import { fmtHours, type WeightedApp, type WeightMode } from './model'

interface Props {
  items: WeightedApp[]
  totalSeconds: number
  paletteName: PaletteName
  theme: ThemeMode
  mode: WeightMode
  onPick: (id: string) => void
}

export function DurationShareChart({ items, totalSeconds, paletteName, theme, mode, onPick }: Props) {
  const colors = paletteColors(paletteName, theme)
  const t = chartText(theme)
  const slices = useMemo(() => {
    const head = items.slice(0, 5).map((i, idx) => ({
      name: i.name, value: mode === 'duration' ? i.seconds : i.launchCount, color: colors[idx], id: i.id,
    }))
    const rest = items.slice(5).reduce((s, i) => s + (mode === 'duration' ? i.seconds : i.launchCount), 0)
    if (rest > 0) head.push({ name: '其他应用', value: rest, color: t.sub, id: '' })
    return head
  }, [items, mode, colors, t.sub])

  const byName = useMemo(() => new Map(slices.filter((s) => s.id).map((s) => [s.name, s.id])), [slices])

  const option = useMemo<EChartsOption>(() => ({
    animationDuration: 600,
    tooltip: {
      ...tooltipBase(theme),
      formatter: (params) => {
        const p = (Array.isArray(params) ? params[0] : params) as { name?: string; percent?: number }
        return `<b>${escapeHtml(p.name ?? '')}</b><div style="color:${t.sub};margin-top:3px">占比 ${(p.percent ?? 0).toFixed(1)}% · ${fmtHours(mode === 'duration' ? totalSeconds * (p.percent ?? 0) / 100 : 0)}</div>`
      },
    },
    series: [{
      type: 'pie',
      radius: ['56%', '82%'],
      center: ['50%', '50%'],
      avoidLabelOverlap: true,
      itemStyle: { borderColor: theme === 'dark' ? '#191926' : '#ffffff', borderWidth: 2, borderRadius: 5 },
      label: { show: false },
      labelLine: { show: false },
      emphasis: { scale: true, scaleSize: 6 },
      data: slices.map((s) => ({ name: s.name, value: s.value, itemStyle: { color: s.color } })),
    }],
  }), [slices, theme, mode, totalSeconds])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-[110px] flex-1">
        <EChart
          option={option}
          className="h-full w-full"
          onClick={(name) => { const id = byName.get(name); if (id) onPick(id) }}
        />
      </div>
      <div className="grid shrink-0 grid-cols-2 gap-x-2 gap-y-1 px-1 pb-1">
        {slices.map((s) => (
          <div key={s.name} className="flex min-w-0 items-center gap-1.5 text-[9px] text-muted-foreground">
            <span className="size-1.5 shrink-0 rounded-full" style={{ background: s.color }} />
            <span className="min-w-0 flex-1 truncate">{s.name}</span>
            <span className="shrink-0 tabular-nums">{`${(s.value / Math.max(1, slices.reduce((a, b) => a + b.value, 0)) * 100).toFixed(0)}%`}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c))
}
