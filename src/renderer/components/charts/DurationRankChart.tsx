/** 使用时长 Top 榜：横向渐变条，严格按累计前台时长降序 */
import { useMemo } from 'react'
import * as echarts from 'echarts'
import type { EChartsOption } from 'echarts'
import { EChart } from './EChart'
import { chartText, paletteColors, tooltipBase, type PaletteName, type ThemeMode } from './palette'
import { fmtHours, fmtNumber, type WeightedApp, type WeightMode } from './model'

interface Props {
  items: WeightedApp[]
  count: number
  paletteName: PaletteName
  theme: ThemeMode
  mode: WeightMode
  onPick: (id: string) => void
}

export function DurationRankChart({ items, count, paletteName, theme, mode, onPick }: Props) {
  const top = useMemo(() => items.slice(0, count), [items, count])
  const byName = useMemo(() => new Map(top.map((i) => [i.name, i])), [top])

  const option = useMemo<EChartsOption>(() => {
    const colors = paletteColors(paletteName, theme)
    const t = chartText(theme)
    const values = top.map((i) => mode === 'duration' ? i.seconds : i.launchCount)
    const names = top.map((i) => i.name)
    const max = Math.max(...values, 1)
    return {
      animationDuration: 600,
      animationDurationUpdate: 500,
      grid: { left: 112, right: 62, top: 6, bottom: 6 },
      xAxis: { type: 'value', max: max * 1.02, show: false },
      yAxis: {
        type: 'category', inverse: true, data: names,
        axisLine: { show: false }, axisTick: { show: false },
        axisLabel: { color: t.sub, fontSize: 10, width: 104, overflow: 'truncate' },
      },
      tooltip: {
        ...tooltipBase(theme),
        formatter: (p: { dataIndex?: number; name?: string }) => {
          const it = byName.get(p.name ?? '')
          if (!it) return ''
          return `<b>${escapeHtml(it.name)}</b><div style="color:${t.sub};margin-top:3px">使用时长 ${fmtHours(it.seconds)} · ${fmtNumber(it.launchCount)} 次</div>`
        },
      },
      series: [{
        type: 'bar',
        barWidth: 11,
        showBackground: true,
        backgroundStyle: { color: theme === 'dark' ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.05)', borderRadius: 6 },
        itemStyle: {
          borderRadius: 6,
          color: (p: { dataIndex: number }) => {
            const a = colors[Math.min(colors.length - 1, p.dataIndex)]
            const b = colors[Math.min(colors.length - 1, p.dataIndex + 3)]
            return new echarts.graphic.LinearGradient(0, 0, 1, 0, [{ offset: 0, color: a }, { offset: 1, color: b }])
          },
        },
        label: {
          show: true, position: 'right', distance: 6, color: t.main, fontSize: 10,
          formatter: (p: { dataIndex: number }) => mode === 'duration'
            ? fmtHours(values[p.dataIndex]) : fmtNumber(values[p.dataIndex]),
        },
        data: values,
      }],
    } as unknown as EChartsOption
  }, [top, mode, paletteName, theme, byName])

  return (
    <EChart
      option={option}
      className="h-full w-full"
      onClick={(name) => { const it = byName.get(name); if (it) onPick(it.id) }}
    />
  )
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c))
}
