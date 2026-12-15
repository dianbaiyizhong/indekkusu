/** ECharts 通用封装：注册词云插件，负责 init / setOption / resize / dispose / 点击事件 */
import { useEffect, useRef } from 'react'
import * as echarts from 'echarts'
import 'echarts-wordcloud'
import type { EChartsOption } from 'echarts'

interface Props {
  option: EChartsOption
  className?: string
  onClick?: (name: string) => void
  /** 关系图等需要精确节点 id 的场景（name 可能重复） */
  onNodeClick?: (id: string) => void
}

export function EChart({ option, className, onClick, onNodeClick }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const chart = useRef<echarts.ECharts | null>(null)
  const clickRef = useRef(onClick)
  const nodeClickRef = useRef(onNodeClick)
  clickRef.current = onClick
  nodeClickRef.current = onNodeClick

  useEffect(() => {
    const el = host.current
    if (!el) return
    const instance = echarts.init(el, undefined, { renderer: 'canvas' })
    chart.current = instance
    instance.on('click', (params) => {
      const name = params.name ?? ''
      if (name) clickRef.current?.(name)
      const id = (params as unknown as { data?: { id?: string } }).data?.id
      if (typeof id === 'string') nodeClickRef.current?.(id)
    })
    const ro = new ResizeObserver(() => instance.resize())
    ro.observe(el)
    return () => {
      ro.disconnect()
      instance.dispose()
      chart.current = null
    }
  }, [])

  useEffect(() => {
    chart.current?.setOption(option, { notMerge: true, lazyUpdate: false })
  }, [option])

  return <div ref={host} className={className} />
}
