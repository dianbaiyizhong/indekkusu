/** 使用时长词云：权重按累计前台时长降序，字号/颜色/发光均由时长排名驱动 */
import { useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { EChart } from './EChart'
import { chartText, paletteColors, tooltipBase, type PaletteName, type ThemeMode } from './palette'
import { fmtHours, fmtNumber, type WeightedApp, type WeightMode } from './model'

export type CloudShape = 'circle' | 'star' | 'diamond' | 'pentagon' | 'triangle' | 'cardioid'
export const CLOUD_SHAPES: { value: CloudShape; label: string }[] = [
  { value: 'circle', label: '圆形' },
  { value: 'star', label: '星形' },
  { value: 'diamond', label: '菱形' },
  { value: 'pentagon', label: '五边形' },
  { value: 'triangle', label: '三角' },
  { value: 'cardioid', label: '心形' },
]

interface Props {
  items: WeightedApp[]
  shape: CloudShape
  paletteName: PaletteName
  theme: ThemeMode
  mode: WeightMode
  onPick: (id: string) => void
}

export function WordCloudChart({ items, shape, paletteName, theme, mode, onPick }: Props) {
  const byName = useMemo(() => new Map(items.map((i) => [i.name, i])), [items])

  const option = useMemo<EChartsOption>(() => {
    const colors = paletteColors(paletteName, theme)
    const t = chartText(theme)
    const data = items.map((it) => {
      const raw = mode === 'duration' ? it.seconds : it.launchCount
      const color = colors[Math.min(colors.length - 1, Math.floor((it.rank - 1) / Math.max(1, items.length) * colors.length))]
      return {
        name: it.name,
        // 平方根压缩长尾，避免单个超高频应用把其余词压成最小字号
        value: Math.sqrt(raw),
        textStyle: { color },
        emphasis: { textStyle: { color: '#ffffff', textShadowBlur: 16, textShadowColor: color } },
      }
    })
    const tip = tooltipBase(theme)
    return {
      animationDuration: 600,
      animationDurationUpdate: 700,
      tooltip: {
        ...tip,
        formatter: (p: { name?: string; value?: number }) => {
          const it = byName.get(p.name ?? '')
          if (!it) return ''
          const dot = colors[Math.min(colors.length - 1, Math.floor((it.rank - 1) / Math.max(1, items.length) * colors.length))]
          const row = (k: string, v: string) => `<div style="display:flex;justify-content:space-between;gap:18px;line-height:19px"><span style="color:${t.sub}">${k}</span><b>${v}</b></div>`
          return `<div style="min-width:170px"><div style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;margin-bottom:5px"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${dot}"></span>${escapeHtml(it.name)} <span style="color:${t.sub};font-weight:400">#${it.rank}</span></div>`
            + row('使用时长', fmtHours(it.seconds))
            + row('使用次数', fmtNumber(it.launchCount) + ' 次')
            + row('会话数', it.sessions ? fmtNumber(it.sessions) : '—')
            + row('活跃天数', it.usedDays ? `${it.usedDays} 天` : '—')
            + row('类型', escapeHtml(it.category))
            + '</div>'
        },
      },
      series: [{
        type: 'wordCloud',
        shape,
        left: 'center',
        top: 'center',
        width: '96%',
        height: '94%',
        sizeRange: [14, 54],
        rotationRange: [-30, 30],
        rotationStep: 30,
        // 网格略大于默认值，避免旋转文字在碰撞检测量化时互相压叠
        gridSize: 12,
        drawOutOfBound: false,
        shrinkToFit: false,
        layoutAnimation: true,
        textStyle: {
          fontFamily: '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
          fontWeight: 600,
        },
        emphasis: { focus: 'self', textStyle: { textShadowBlur: 14 } },
        data,
      }],
    } as unknown as EChartsOption
  }, [items, shape, paletteName, theme, mode, byName])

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
