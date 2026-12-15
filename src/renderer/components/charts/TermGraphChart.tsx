/**
 * 术语-文档关系图谱：AntV G6 二部图 + Minimap 鸟瞰图。
 * 支持选择 G6 全部内置布局算法、节点高亮/查找定位、缩放倍率控制与节点点选溯源。
 */
import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import {
  CanvasEvent, Graph, GraphEvent, NodeEvent,
  type EdgeData, type GraphData, type IElementEvent, type NodeData,
} from '@antv/g6'
import { chartText, paletteColors, type PaletteName, type ThemeMode } from './palette'
import {
  GRAPH_LAYOUT_MAP, adaptiveSizing, estimateLabelWidth, graphLayoutOptions, type GraphLayoutType,
} from './graph-layouts'
import {
  HYBRID_ISOLATED_THRESHOLD, boundsOf, hybridLayoutType, layoutSubgraph, spiralPositions, splitGraph,
} from './hybrid-layout'
import type { TermGraph, TermGraphNode } from '@/shared/types'

type GraphOptions = ConstructorParameters<typeof Graph>[0]

interface Props {
  graph: TermGraph
  theme: ThemeMode
  paletteName: PaletteName
  layoutType: GraphLayoutType
  onPick: (node: TermGraphNode) => void
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4]
/**
 * 圆形 logo 直径相对节点圆直径的填充比例：logo 已按 cover 裁成圆形，
 * 取 0.94 让品牌图几乎铺满节点，只留一圈分类色描边。
 */
const ICON_FILL = 0.94
const clamp = (min: number, max: number, v: number) => Math.min(max, Math.max(min, v))

/** 让出一帧，保证 loading 层能真正画出来（连续 await 会把 UI 饿死） */
const nextPaint = () => new Promise<void>((resolve) => {
  requestAnimationFrame(() => window.setTimeout(resolve, 0))
})

/** 四类节点取色板中跨度较大的 4 个色位：系统词 / 用户词 / 工程 / 文档 */
function categoryColors(name: PaletteName, theme: ThemeMode): string[] {
  const p = paletteColors(name, theme)
  return [p[0], p[4], p[9], p[6]]
}

/**
 * 通用的自适应间距松弛：任何布局（环形/树形/MDS/随机…）若把节点挤在一起，
 * 都按每个节点「圆半径 + 右侧标签宽度」的实际占位做对称推开，直到满足最小间距。
 * 只在明显拥挤时启用，力导向等本身已铺开的布局保持原形态。
 */
function relaxOverlaps(
  pts: { id: string; x: number; y: number }[],
  sizes: Map<string, number>,
  labels: Map<string, number>,
  width: number,
  height: number,
): { id: string; x: number; y: number }[] {
  const n = pts.length
  if (n < 2) return pts
  const cell = Math.sqrt((width * height) / n)
  const gap = clamp(3, 14, cell * 0.14)
  const radius = pts.map((p) =>
    (sizes.get(String(p.id)) ?? 20) / 2 + (labels.get(String(p.id)) ?? 0) * 0.42 + gap)

  // 空间哈希：按「2 × 平均半径」分格，只和 3×3 邻格里的节点比较，把 O(n²) 降到接近 O(n)。
  // 半径超过一格的大节点（工程 / 大词）数量很少，单独做精确比较，避免分格被撑大拖慢整体。
  let sumR = 0
  for (const r of radius) sumR += r
  const grid = Math.max(8, (sumR / n) * 2)
  const big: number[] = []
  for (let i = 0; i < n; i++) if (radius[i] > grid) big.push(i)

  const bucketKey = (x: number, y: number) => `${Math.floor(x / grid)},${Math.floor(y / grid)}`
  const buildBuckets = (p: { x: number; y: number }[]) => {
    const buckets = new Map<string, number[]>()
    for (let i = 0; i < n; i++) {
      const k = bucketKey(p[i].x, p[i].y)
      const b = buckets.get(k)
      if (b) b.push(i)
      else buckets.set(k, [i])
    }
    return buckets
  }
  /** 一对节点对称推开，返回推开量（已满足间距时为 0） */
  const pushApart = (p: { x: number; y: number }[], i: number, j: number) => {
    let dx = p[i].x - p[j].x, dy = p[i].y - p[j].y
    let d = Math.hypot(dx, dy)
    const need = radius[i] + radius[j]
    if (d >= need) return 0
    if (d < 1e-4) { dx = i < j ? 1e-4 : -1e-4; dy = 0; d = Math.abs(dx) }
    const push = (need - d) * 0.5
    p[i].x += dx / d * push; p[i].y += dy / d * push
    p[j].x -= dx / d * push; p[j].y -= dy / d * push
    return push
  }
  const crowded = (p: { x: number; y: number }[], i: number, j: number) =>
    Math.hypot(p[i].x - p[j].x, p[i].y - p[j].y) < radius[i] + radius[j]

  /** 跑一遍：apply=false 只数拥挤对数，apply=true 实际推开并返回总位移 */
  const runPass = (p: { x: number; y: number }[], apply: boolean) => {
    const buckets = buildBuckets(p)
    let total = 0
    for (let i = 0; i < n; i++) {
      const cx = Math.floor(p[i].x / grid), cy = Math.floor(p[i].y / grid)
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let gy = cy - 1; gy <= cy + 1; gy++) {
          const b = buckets.get(`${gx},${gy}`)
          if (!b) continue
          for (const j of b) {
            if (j <= i) continue
            if (apply) total += pushApart(p, i, j)
            else if (crowded(p, i, j)) total++
          }
        }
      }
    }
    for (const i of big) {
      for (let j = 0; j < n; j++) {
        if (j === i) continue
        if (apply) total += pushApart(p, i, j)
        else if (crowded(p, i, j)) total++
      }
    }
    return total
  }

  if (runPass(pts, false) < n * 0.3) return pts
  const p = pts.map((v) => ({ ...v }))
  for (let iter = 0; iter < 60; iter++) {
    if (runPass(p, true) < 0.5) break
  }
  return p
}

/**
 * 力导向天然收敛成近似圆形，而图谱容器通常是横向矩形，直接 fitView 会按高度缩放、两侧大片留白。
 * 这里做一次面积守恒的各向异性拉伸，把点云变成与画布同比例的椭圆（不限制拉伸幅度），
 * 同时把布局写回 style.size 的碰撞尺寸还原成真实圆直径 —— 布局用的是「圆 + 标签」的放大碰撞盒，
 * 若不还原，节点圆会被撑大、间距优势被吃掉。
 */
function normalizeLayout(
  g: Graph, width: number, height: number,
  sizes: Map<string, number>, labels: Map<string, number>, stretch: boolean,
) {
  const nodes = g.getNodeData()
  if (!nodes.length) return
  const pts = relaxOverlaps(
    nodes.map((n) => ({
      id: n.id,
      x: Number(n.style?.x ?? 0),
      y: Number(n.style?.y ?? 0),
    })),
    sizes, labels, width, height,
  )
  let sx = 1, sy = 1, cx = 0, cy = 0
  if (stretch && pts.length > 1) {
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y)
    const minX = Math.min(...xs), maxX = Math.max(...xs)
    const minY = Math.min(...ys), maxY = Math.max(...ys)
    const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY)
    sx = clamp(0.55, 3, Math.sqrt((width / height) / (bw / bh)))
    sy = 1 / sx
    cx = (minX + maxX) / 2
    cy = (minY + maxY) / 2
  }
  g.updateNodeData(nodes.map((n, i) => ({
    id: n.id,
    style: {
      x: cx + (pts[i].x - cx) * sx,
      y: cy + (pts[i].y - cy) * sy,
      size: sizes.get(String(n.id)) ?? 20,
    },
  })))
}

/** 生成的圆形 logo URI 集合，用于区分「已圆形化」与「contain 兜底」的图标 */
const circleIconUris = new Set<string>()
/** 原始图标 → 圆形 data URI（cover 填满 + 圆形裁剪），避免矩形 logo 缩在圆里显得小 */
const circleIcons = new Map<string, string>()
/** 兜底用的原始像素尺寸缓存 */
const iconMetrics = new Map<string, { w: number; h: number }>()

/**
 * 预解码图标，按 cover 缩放并裁成圆形 PNG；失败时留空，走 contain 兜底。
 *
 * 只处理 `iconSizes` 里列出的图标 —— 全量模式下数千个孤立词的 logo 不做圆形裁剪
 * （每个图标一次 canvas + toDataURL，3000 个就是秒级开销），直接用原图按方形铺。
 */
async function preloadIcons(
  iconSizes: Map<string, number>,
  onProgress?: (done: number, total: number) => void,
) {
  const decode = (src: string) => new Promise<void>((resolve) => {
    if (circleIcons.has(src)) { resolve(); return }
    // 按节点实际渲染直径的 2 倍裁剪：孤立词只有 12px，生成 128px 的圆图纯属浪费
    const S = clamp(32, 128, Math.round((iconSizes.get(src) ?? 20) * 2))
    const img = new Image()
    img.onload = () => {
      iconMetrics.set(src, { w: img.naturalWidth || 1, h: img.naturalHeight || 1 })
      try {
        const cv = document.createElement('canvas')
        cv.width = cv.height = S
        const ctx = cv.getContext('2d')
        if (ctx) {
          // 圆形裁剪 + cover（短边填满圆），矩形 logo 会铺满整个圆形节点
          ctx.beginPath()
          ctx.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2)
          ctx.closePath()
          ctx.clip()
          const w = img.naturalWidth || 1, h = img.naturalHeight || 1
          const scale = Math.max(S / w, S / h)
          const dw = w * scale, dh = h * scale
          ctx.drawImage(img, (S - dw) / 2, (S - dh) / 2, dw, dh)
          const uri = cv.toDataURL('image/png')
          circleIcons.set(src, uri)
          circleIconUris.add(uri)
        }
      } catch {
        // 画布被跨域图片污染等场景，降级为按原比例 contain
      }
      resolve()
    }
    img.onerror = () => resolve()
    img.src = src
  })
  // 分批解码，避免一次性创建上百个 canvas 卡住主线程
  const list = [...iconSizes.keys()]
  for (let i = 0; i < list.length; i += 64) {
    await Promise.all(list.slice(i, i + 64).map(decode))
    onProgress?.(Math.min(list.length, i + 64), list.length)
  }
}

/**
 * contain 兜底：在 box×box 内按原比例居中。
 * G6 的 Icon 用 x:-w/2, y:-h/2 定位，所以只要给出正确宽高就能居中；
 * 若同时给固定的正方形宽高，@antv/g 的 Image 会拉伸图片导致 logo 变形。
 */
function containIconSize(src: string, box: number): { width: number; height: number } {
  const m = iconMetrics.get(src)
  const ratio = m && m.h > 0 ? m.w / m.h : 1
  return ratio >= 1
    ? { width: box, height: box / ratio }
    : { width: box * ratio, height: box }
}

/**
 * 布局的 preventOverlap 会把碰撞尺寸写回 style.size，normalizeLayout 已还原真实圆直径；
 * 这里再按实际直径把圆形 logo 铺满节点（未圆形化的边角兜底仍按原比例 contain）。
 */
function syncIconSizes(g: Graph) {
  const updates = g.getNodeData()
    .filter((n) => n.style?.iconSrc)
    .map((n) => {
      const raw = n.style?.size
      // 层次布局（dagre 等）会把 size 写成 [w, h]，圆形节点取较小边为直径
      const diameter = Array.isArray(raw) ? Math.min(...raw.map(Number)) : Number(raw ?? 20)
      const size = Number.isFinite(diameter) && diameter > 0 ? diameter : 20
      const src = String(n.style?.iconSrc)
      const box = size * ICON_FILL
      const { width, height } = circleIconUris.has(src)
        ? { width: box, height: box }
        : containIconSize(src, box)
      return { id: n.id, style: { iconWidth: width, iconHeight: height } }
    })
  if (updates.length) g.updateNodeData(updates)
}

/** 布局是否给出了有效坐标（树形布局在普通二部图上可能全部为 NaN） */
function positionedRatio(g: Graph): number {  const nodes = g.getNodeData()
  if (!nodes.length) return 1
  const ok = nodes.filter((n) => Number.isFinite(Number(n.style?.x)) && Number.isFinite(Number(n.style?.y)))
  return ok.length / nodes.length
}

export function TermGraphChart({ graph, theme, paletteName, layoutType, onPick }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const graphRef = useRef<Graph | null>(null)
  const baseZoomRef = useRef(1)
  const zoomScaleRef = useRef(1)
  const onPickRef = useRef(onPick)
  onPickRef.current = onPick

  const [zoomScale, setZoomScale] = useState(1)
  const [actualZoom, setActualZoom] = useState(1)
  const [search, setSearch] = useState('')
  const [matched, setMatched] = useState<number | null>(null)
  const [notice, setNotice] = useState('')
  /** 渲染进度：图谱要解码 logo、跑布局、画几千个节点，过程中盖一层 loading */
  const [busy, setBusy] = useState(false)
  const [stageLabel, setStageLabel] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const startedRef = useRef(0)

  // 加载期间每秒刷新一次已耗时，loading 层才有「在动」的感觉
  useEffect(() => {
    if (!busy) return
    const id = window.setInterval(() => setElapsed(Date.now() - startedRef.current), 100)
    return () => window.clearInterval(id)
  }, [busy])

  /** 按「适配视野为 1 倍」的相对倍率缩放 */
  const applyZoom = (scale: number) => {
    const g = graphRef.current
    if (!g) return
    const next = clamp(0.05, 8, baseZoomRef.current * scale)
    zoomScaleRef.current = scale
    setZoomScale(scale)
    // zoomTo 是异步的：大图渲染中实例可能已被销毁重建，回调里必须确认还是同一个实例
    void g.zoomTo(next).then(() => {
      if (graphRef.current === g) setActualZoom(g.getZoom())
    })
  }

  /** 清除所有状态（含高亮淡出） */
  const clearHighlight = () => {
    const g = graphRef.current
    if (!g) return
    const state: Record<string, string[]> = {}
    for (const n of g.getNodeData()) state[String(n.id)] = []
    for (const e of g.getEdgeData()) state[String(e.id)] = []
    void g.setElementState(state, false)
  }

  /** 查找命中节点 → 高亮命中节点及其一跳邻居，其余淡出；命中少时顺带定位 */
  const highlightNodes = (ids: string[]) => {
    const g = graphRef.current
    if (!g) return
    const hit = new Set(ids)
    const activeNodes = new Set(ids)
    const activeEdges = new Set<string>()
    const edges = g.getEdgeData()
    for (const e of edges) {
      const s = String(e.source), t = String(e.target)
      if (hit.has(s) || hit.has(t)) {
        activeEdges.add(String(e.id))
        activeNodes.add(s)
        activeNodes.add(t)
      }
    }
    const state: Record<string, string[]> = {}
    for (const n of g.getNodeData()) {
      const id = String(n.id)
      state[id] = hit.has(id) ? ['selected'] : activeNodes.has(id) ? ['active'] : ['inactive']
    }
    for (const e of edges) {
      state[String(e.id)] = activeEdges.has(String(e.id)) ? ['active'] : ['inactive']
    }
    void g.setElementState(state, false).then(() => {
      if (ids.length <= 3) void g.focusElement(ids[0])
    })
  }

  const runSearch = (q: string) => {
    const keyword = q.trim().toLowerCase()
    if (!keyword) { setMatched(null); clearHighlight(); return }
    const ids = graph.nodes.filter((n) => n.name.toLowerCase().includes(keyword)).map((n) => n.id)
    setMatched(ids.length)
    if (ids.length) highlightNodes(ids)
    else clearHighlight()
  }

  useEffect(() => {
    const el = hostRef.current
    if (!el || !graph.nodes.length) { setBusy(false); return }

    const colors = categoryColors(paletteName, theme)
    const t = chartText(theme)
    const width = Math.max(320, el.clientWidth || 900)
    const height = Math.max(320, el.clientHeight || 600)
    const sizing = adaptiveSizing(graph.nodes, width, height)
    const originalSizes = new Map(graph.nodes.map((n) => [n.id, n.symbolSize]))
    const labelWidths = new Map(graph.nodes.map((n) => [n.id, estimateLabelWidth(n)]))

    // 混合布局：孤立词多（切到「所有词典」）时，只让有出处的子图进布局引擎，孤立词 O(n) 摆外圈
    const { linked, isolated } = splitGraph(graph)
    const hybrid = isolated.length > HYBRID_ISOLATED_THRESHOLD
    const isolatedIds = new Set(hybrid ? isolated.map((n) => n.id) : [])
    /** 混合模式的预设坐标；有值时构造 Graph 不传 layout，G6 直接用节点自带 x/y */
    let preset: Map<string, { x: number; y: number }> | null = null

    let data: GraphData = { nodes: [], edges: [] }
    let disposed = false
    let g: Graph | null = null
    setNotice('')
    startedRef.current = Date.now()
    setElapsed(0)
    setProgress(null)
    setStageLabel('准备数据')
    setBusy(true)

    /** TermGraph → G6 数据：业务字段挂到 data 上，供 tooltip / 点击溯源读取 */
    const buildData = (): GraphData => {
      const nodes: NodeData[] = graph.nodes.map((n) => {
        const color = colors[n.category] ?? colors[0] ?? '#888'
        const hasIcon = n.kind === 'term' && !!n.icon
        const isIsolated = isolatedIds.has(n.id)
        // 有 logo 的词：实心圆外层（分类色描边），圆形 logo 铺满整圆
        const baseStyle = {
          size: n.symbolSize,
          fill: hasIcon ? (theme === 'dark' ? '#f8f8ff' : '#ffffff') : color,
          stroke: hasIcon ? color : (n.kind !== 'term' ? t.main : 'transparent'),
          lineWidth: hasIcon
            ? Math.max(1.5, n.symbolSize * 0.075)
            : (n.kind === 'project' ? 2.5 : n.kind === 'document' ? 1 : 0),
          // canvas 的 shadowBlur 是逐图元高斯模糊，数千个节点全开会把首帧拖到秒级；
          // 孤立词只有 12px 且缩在螺旋外圈，不给阴影
          shadowColor: color,
          shadowBlur: isIsolated ? 0 : (n.kind === 'project' ? 18 : (n.dictionary === 'user' ? 12 : 6)),
          labelText: isIsolated ? '' : n.name,
          labelFill: t.main,
          labelFontSize: n.kind === 'project' ? 12 : (n.kind === 'term' ? 11 : 10),
          labelPlacement: 'right' as const,
          labelBackground: true,
          labelBackgroundFill: theme === 'dark' ? 'rgba(24,24,36,.72)' : 'rgba(255,255,255,.78)',
          labelBackgroundRadius: 3,
          labelPadding: [2, 4, 2, 4],
        }
        // 圆形 logo（cover 裁剪）按 ICON_FILL 铺满节点圆；生成失败时按原比例 contain 兜底
        const box = n.symbolSize * ICON_FILL
        let iconStyle: Record<string, unknown> = {}
        if (hasIcon) {
          const circle = circleIcons.get(n.icon as string)
          if (circle) {
            iconStyle = { iconSrc: circle, iconWidth: box, iconHeight: box }
          } else if (isIsolated) {
            // 孤立词不参与圆形裁剪（省掉一次 canvas + PNG 编码），原图直接按方形铺；
            // 12px 且缩放后基本看不出非正方形 logo 的轻微拉伸
            iconStyle = { iconSrc: n.icon, iconWidth: box, iconHeight: box }
          } else {
            const { width, height } = containIconSize(n.icon as string, box)
            iconStyle = { iconSrc: n.icon, iconWidth: width, iconHeight: height }
          }
        } else if (n.kind === 'term') {
          iconStyle = {
            iconText: (n.name[0] ?? '?').toUpperCase(),
            iconFill: '#ffffff',
            iconFontSize: n.symbolSize * 0.62,
          }
        }
        const xy = preset?.get(n.id)
        return {
          id: n.id,
          data: { ...n },
          style: { ...baseStyle, ...iconStyle, ...(xy ? { x: xy.x, y: xy.y } : {}) },
        }
      })
      const edges: EdgeData[] = graph.links.map((l) => {
        // 层级边（文档→工程）用工程色加粗，和词→文档的出处边区分开
        const hierarchy = l.kind === 'hierarchy'
        return {
          source: l.source,
          target: l.target,
          data: { value: l.value, kind: l.kind },
          style: {
            stroke: hierarchy ? colors[2] : (theme === 'dark' ? 'rgba(168,178,225,.6)' : 'rgba(88,88,150,.42)'),
            lineWidth: hierarchy ? 2.2 : 1.2,
            opacity: hierarchy ? 0.8 : 0.55,
          },
        }
      })
      return { nodes, edges }
    }

    const fitViewport = async (instance: Graph, type: GraphLayoutType) => {
      // 混合模式的坐标与尺寸在 buildData 里就是终值（子图布局 + 螺旋），不需要再跑一遍
      // 松弛和两次全量 updateNodeData —— 那是 7873 个节点各写一遍，纯属浪费
      if (!preset) {
        normalizeLayout(instance, width, height, originalSizes, labelWidths, !!GRAPH_LAYOUT_MAP[type].forceLike)
        syncIconSizes(instance)
      }
      await instance.draw()
      if (disposed) return
      // always：小范围布局（同心圆/树形）也要放大到铺满画布
      await instance.fitView({ when: 'always' })
      if (disposed) return
      if (instance.getZoom() > 2.5) await instance.zoomTo(2.5)
      // 节点多时 fitView 会把整图缩得过小（圆与文字都看不清），设缩放下限并用鸟瞰图浏览视野外部分
      if (instance.getZoom() < sizing.minZoom) {
        await instance.zoomTo(sizing.minZoom)
        await instance.fitCenter()
      }
      if (disposed) return
      baseZoomRef.current = instance.getZoom()
      setActualZoom(instance.getZoom())
      applyZoom(zoomScaleRef.current)
    }

    const renderWith = async (type: GraphLayoutType): Promise<void> => {
      if (g) { g.destroy(); g = null }
      const instance = new Graph({
        container: el,
        data,
        animation: false,
        zoomRange: [0.05, 8],
        // 混合模式坐标已预计算，不传 layout（G6 直接用节点自带 x/y，跳过布局引擎）
        ...(preset ? {} : { layout: graphLayoutOptions(type, width, height, graph.nodes.length, sizing) as unknown as GraphOptions['layout'] }),
        behaviors: [
          'drag-canvas', 'zoom-canvas', 'drag-element',
          // 混合模式（数千节点）下 hover-activate 每次悬停都要给全部节点写状态，会明显卡顿，只保留点选
          ...(preset ? [] : [{ type: 'hover-activate' as const, degree: 1, state: 'active' as const }]),
          {
            type: 'click-select', degree: 1,
            state: 'selected', neighborState: 'active', unselectedState: 'inactive',
          },
        ],
        plugins: [
          {
            key: 'minimap',
            type: 'minimap',
            size: [180, 120],
            position: 'bottom-right',
            containerStyle: {
              background: theme === 'dark' ? 'rgba(24,24,36,.88)' : 'rgba(255,255,255,.92)',
              border: `1px solid ${t.border}`,
              borderRadius: '10px',
              boxShadow: '0 8px 24px rgba(0,0,0,.28)',
              overflow: 'hidden',
            },
            maskStyle: {
              fill: theme === 'dark' ? 'rgba(160,140,255,.12)' : 'rgba(90,70,190,.12)',
              stroke: colors[0],
              lineWidth: 1.5,
            },
          },
          {
            key: 'tooltip',
            type: 'tooltip',
            enterable: false,
            // 连线没有可展示的信息（edge.data 只有 value/kind），直接不弹提示框；
            // 否则会走到兜底分支渲染出「undefined」
            enable: (_evt: IElementEvent, items: NodeData[]) => {
              const d = items?.[0]?.data as unknown as TermGraphNode | undefined
              return !!d && typeof d.name === 'string'
                && (d.kind === 'term' || d.kind === 'project' || d.kind === 'document')
            },
            getContent: async (_evt: IElementEvent, items: NodeData[]) => {
              const n = items?.[0]?.data as unknown as TermGraphNode | undefined
              if (!n || typeof n.name !== 'string') return ''
              if (n.kind === 'term') {
                const logo = n.icon
                  ? `<img src="${n.icon}" alt="" style="width:16px;height:16px;vertical-align:-3px;margin-right:5px;border-radius:50%;object-fit:cover" />`
                  : ''
                return [
                  `${logo}<b>${n.name}</b> · 术语`,
                  `分类：${n.categoryName ?? 'other'}`,
                  `词典：${n.dictionary === 'user' ? '用户词典' : '系统词典'}`,
                  `出处文档：${n.docCount ?? 0}`,
                ].join('<br/>')
              }
              if (n.kind === 'project') {
                const source: Record<string, string> = {
                  manual: '手动上传', 'local-docs': '本地文档目录', code: '工程文档', github: 'GitHub 仓库',
                }
                return [
                  `<b>${n.name}</b> · 工程`,
                  `来源：${source[n.sourceType ?? ''] ?? '知识库'}`,
                  `包含文档：${n.docCount ?? 0}`,
                  `覆盖词条：${n.value ?? 0}`,
                  n.path ? `路径：${n.path}` : '',
                ].filter(Boolean).join('<br/>')
              }
              if (n.kind === 'document') {
                return [
                  `<b>${n.name}</b> · 文档`,
                  `包含术语：${n.docCount ?? 0}`,
                  n.path ? `路径：${n.path}` : '',
                ].filter(Boolean).join('<br/>')
              }
              return [`<b>${n.name}</b>`].join('<br/>')
            },
          },
        ],
        node: {
          state: {
            active: { halo: true, haloStroke: colors[0], haloOpacity: 0.5, haloLineWidth: 8, lineWidth: 3 },
            selected: { halo: true, haloStroke: colors[0], haloOpacity: 0.8, haloLineWidth: 12, lineWidth: 4 },
            inactive: {
              opacity: 0.12,
              labelOpacity: 0.12,
              labelFill: theme === 'dark' ? 'rgba(233,233,242,.16)' : 'rgba(32,32,46,.16)',
              labelBackground: false,
              halo: false,
            },
          },
        },
        edge: {
          state: {
            active: { stroke: colors[0], lineWidth: 2.2, opacity: 0.95 },
            inactive: { opacity: 0.05 },
          },
        },
      })
      g = instance
      graphRef.current = instance

      instance.on<IElementEvent>(NodeEvent.CLICK, (evt) => {
        const id = evt.target?.id
        if (typeof id !== 'string') return
        const n = graph.nodes.find((item) => item.id === id)
        if (n) onPickRef.current(n)
      })
      instance.on(CanvasEvent.CLICK, () => { setMatched(null); clearHighlight() })
      // 大图渲染期间的 transform 回调可能在实例销毁后触发，先确认再读缩放值
      instance.on(GraphEvent.AFTER_TRANSFORM, () => {
        if (graphRef.current === instance) setActualZoom(instance.getZoom())
      })

      try {
        await instance.render()
        if (disposed) return
        if (positionedRatio(instance) < 0.8) throw new Error('布局未生成有效坐标')
        // 树形布局在「词↔文档」二部图上会把大量节点堆到同一处，给出说明而不是静默展示一堆重叠点
        if (GRAPH_LAYOUT_MAP[type].treeOnly) {
          const pts = instance.getNodeData().map((n) => ({ x: Number(n.style?.x ?? 0), y: Number(n.style?.y ?? 0) }))
          const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y)
          const area = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys))
          if (area < graph.nodes.length * 900) {
            setNotice(`「${GRAPH_LAYOUT_MAP[type].label}」面向树形数据，当前是词↔文档二部图，节点会重叠；建议切回力导向类`)
          }
        }
        await fitViewport(instance, type)
      } catch (error) {
        if (type !== 'force' && !disposed) {
          // 树形布局等要求特定数据结构，在普通二部图上失败时回退到力导向
          setNotice(`「${GRAPH_LAYOUT_MAP[type].label}」不适用于当前关系数据，已回退到力导向`)
          await renderWith('force')
        } else {
          console.error('关系图谱渲染失败：', error)
          setNotice('图谱渲染失败，请切换其它排布算法')
        }
      }
    }

    // 先解码所有 logo 拿到原始宽高，再建数据并渲染，避免首帧空圆和固定方框拉伸
    const init = async () => {
      // 只给「有出处的子图」的 logo 做圆形裁剪；孤立词数量可达数千，原图直接用
      const iconSizes = new Map<string, number>()
      for (const n of graph.nodes) {
        if (n.icon && !isolatedIds.has(n.id)) {
          iconSizes.set(n.icon, Math.max(iconSizes.get(n.icon) ?? 0, n.symbolSize))
        }
      }
      if (iconSizes.size) {
        setStageLabel(`解码图标 0/${iconSizes.size}`)
        setProgress({ done: 0, total: iconSizes.size })
        await nextPaint()
        await preloadIcons(iconSizes, (done, total) => setProgress({ done, total }))
      }
      if (disposed) return
      if (hybrid) {
        // 有出处的子图跑所选布局算法，孤立词螺旋摆在外圈，整体作为 preset 坐标交给 G6 渲染
        setStageLabel(`计算布局（${linked.length} 个关联节点）`)
        setProgress(null)
        await nextPaint()
        const sub = await layoutSubgraph(layoutType, linked, graph.links, width, height)
        if (disposed) return
        const b = boundsOf(sub)
        preset = new Map([...sub, ...spiralPositions(isolated, { x: b.cx, y: b.cy }, b.radius + 80)])
        const used = hybridLayoutType(layoutType)
        if (used !== layoutType) {
          setNotice(`「${GRAPH_LAYOUT_MAP[layoutType].label}」由 G6 内部实现，全量模式下有出处的部分改用「${GRAPH_LAYOUT_MAP[used].label}」排布`)
        }
      }
      setStageLabel(`渲染图谱（${graph.nodes.length} 个节点）`)
      setProgress(null)
      await nextPaint()
      data = buildData()
      await renderWith(layoutType)
      if (!disposed) setBusy(false)
    }
    void init()

    const ro = new ResizeObserver(() => g?.resize())
    ro.observe(el)
    return () => {
      disposed = true
      ro.disconnect()
      g?.destroy()
      g = null
      graphRef.current = null
      setBusy(false)
    }
  }, [graph, theme, paletteName, layoutType])

  if (!graph.nodes.length) {
    return (
      <div className="flex h-full min-h-[420px] items-center justify-center rounded-xl border border-dashed border-border/60 text-xs text-muted-foreground">
        还没有可展示的术语与出处，先维护词典再点「重建出处」
      </div>
    )
  }

  const legendColors = categoryColors(paletteName, theme)
  const stepZoom = (dir: -1 | 1) => {
    const i = ZOOM_STEPS.findIndex((s) => s >= zoomScale - 0.001)
    const next = clamp(0, ZOOM_STEPS.length - 1, (i < 0 ? 3 : i) + dir)
    applyZoom(ZOOM_STEPS[next])
  }

  return (
    <div className="relative h-full min-h-[420px] w-full">
      <div ref={hostRef} className="h-full w-full" />
      {/* 渲染进度：大图要解码 logo、跑布局、画几千个节点，过程中盖一层 loading */}
      {busy && (
        <div className="surface absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 rounded-xl">
          <Loader2 className="size-5 animate-spin text-primary" />
          <div className="text-[11px] font-medium text-foreground">{stageLabel}</div>
          {progress && progress.total > 0 && (
            <div className="h-1 w-56 overflow-hidden rounded-full bg-foreground/10">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-150"
                style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
              />
            </div>
          )}
          <div className="tabular-nums text-[10px] text-muted-foreground">
            已耗时 {(elapsed / 1000).toFixed(1)}s
            {progress && progress.total > 0 && ` · ${Math.round((progress.done / progress.total) * 100)}%`}
          </div>
        </div>
      )}
      {/* 图例：HTML 覆盖层，比 G6 Legend 插件更贴合界面样式 */}
      <div className="surface pointer-events-none absolute left-2 top-2 flex items-center gap-3 rounded-lg border border-border/50 px-2.5 py-1.5 text-[10px] text-muted-foreground">
        <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: legendColors[0] }} />系统词典词</span>
        <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: legendColors[1] }} />用户词典词</span>
        <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: legendColors[2] }} />工程</span>
        <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: legendColors[3] }} />文档</span>
      </div>

      {/* 右上：查找高亮 + 缩放倍率控制 */}
      <div className="surface absolute right-2 top-2 flex w-[216px] flex-col gap-1.5 rounded-lg border border-border/50 p-1.5 text-[10px]">
        <div className="flex items-center gap-1">
          <input
            value={search}
            onChange={(e) => { setSearch(e.target.value); runSearch(e.target.value) }}
            placeholder="查找节点并高亮"
            className="h-6 min-w-0 flex-1 rounded border border-border/60 bg-background/60 px-1.5 text-[10px] outline-none focus:border-primary/50"
          />
          <button onClick={() => { setSearch(''); setMatched(null); clearHighlight() }}
            className="h-6 rounded border border-border/60 px-1.5 text-muted-foreground hover:text-foreground" title="清除高亮">清除</button>
        </div>
        {matched !== null && (
          <div className="text-[9px] text-muted-foreground">
            {matched > 0 ? `命中 ${matched} 个节点，已高亮其邻接关系` : '没有匹配的节点'}
          </div>
        )}
        <div className="flex items-center gap-1">
          <button onClick={() => stepZoom(-1)} className="size-6 rounded border border-border/60 hover:bg-accent/40" title="缩小">−</button>
          <select value={zoomScale} onChange={(e) => applyZoom(Number(e.target.value))}
            className="h-6 min-w-0 flex-1 rounded border border-border/60 bg-background/60 px-1 text-[10px] outline-none" title="相对「适配视野」的缩放倍率">
            {ZOOM_STEPS.map((s) => <option key={s} value={s}>{Math.round(s * 100)}%</option>)}
          </select>
          <button onClick={() => stepZoom(1)} className="size-6 rounded border border-border/60 hover:bg-accent/40" title="放大">+</button>
          <button onClick={() => { applyZoom(1); void graphRef.current?.fitCenter() }}
            className="h-6 rounded border border-border/60 px-1.5 text-muted-foreground hover:text-foreground" title="回到适配视野">适配</button>
        </div>
        <div className="flex items-center justify-between text-[9px] text-muted-foreground">
          <span>当前缩放 {Math.round(actualZoom * 100)}%</span>
          <span>点节点高亮邻接 · 点空白取消</span>
        </div>
        {notice && <div className="rounded bg-amber-500/12 px-1.5 py-1 text-[9px] leading-relaxed text-amber-400/90">{notice}</div>}
      </div>
    </div>
  )
}
