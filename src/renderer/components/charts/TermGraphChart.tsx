/**
 * 术语-文档关系图谱：Sigma.js 4 (WebGL) + graphology 渲染，@antv/layout 计算坐标。
 *
 * Sigma 只负责绘制，不做布局：先用 @antv/layout 把节点坐标算好（大图走混合布局），
 * 再把 x/y、分类色、圆形 logo、标签写进 graphology，由 Sigma 的图层管线一次画完。
 * 保留原 G6 版交互：查找高亮（node/edge reducer）、点选溯源、缩放控制、悬浮提示、小地图。
 */
import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import Graph from 'graphology'
import Sigma, { DEFAULT_STYLES } from 'sigma'
import type { NodeDisplayData, EdgeDisplayData } from 'sigma/types'
import { pathLine } from 'sigma/rendering'
import { layerImage } from '@sigma/node-image'
import { layerBorder } from '@sigma/node-border'
import { chartText, paletteColors, type PaletteName, type ThemeMode } from './palette'
import {
  GRAPH_LAYOUT_MAP, adaptiveSizing, estimateLabelWidth, type GraphLayoutType,
} from './graph-layouts'
import {
  HYBRID_ISOLATED_THRESHOLD, boundsOf, hybridLayoutType, layoutSubgraph, splitGraph, spiralPositions,
} from './hybrid-layout'
import type { TermGraph, TermGraphNode } from '@/shared/types'

interface Props {
  graph: TermGraph
  theme: ThemeMode
  paletteName: PaletteName
  layoutType: GraphLayoutType
  onPick: (node: TermGraphNode) => void
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4]
const clamp = (min: number, max: number, v: number) => Math.min(max, Math.max(min, v))

/** 让出一帧，保证 loading 层能真正画出来（布局与建图都是同步重活，会饿死 UI） */
const nextPaint = () => new Promise<void>((resolve) => {
  requestAnimationFrame(() => window.setTimeout(resolve, 0))
})

/** 四类节点取色板中跨度较大的 4 个色位：系统词 / 用户词 / 工程 / 文档 */
function categoryColors(name: PaletteName, theme: ThemeMode): string[] {
  const p = paletteColors(name, theme)
  return [p[0], p[4], p[9], p[6]]
}

/**
 * 节点贴图：把「分类底色 + logo / 首字符」预先合成到一张不透明的方形 PNG。
 *
 * 为什么不用 Sigma 的 layerFill + layerImage 叠层：@sigma/node-image@4 的
 * layerImage 与 layerFill 共用一张逐节点属性纹理时，部分节点会拿不到正确的
 * atlas 纹理坐标，图片层被跳过，只剩 layerFill 的纯色圆（实测 300 节点里约
 * 13% 变纯色）。改成「一张自带底色的完整贴图 + 单独的 layerImage」后不再有
 * 叠层冲突，所有节点都能显示。
 *
 * 贴图按 (图标源|底色|首字符) 缓存：同一 logo 在不同分类色下各烘焙一次，
 * 但节点数远多于组合数；@sigma/node-image 的图集又按 data URI 去重，
 * 同一张贴图全图共享一个图集槽，不会随节点数线性增长。
 */
const TILE_SIZE = 128
const tileCache = new Map<string, string>()
/** 已解码的 logo data URI → HTMLImageElement（异步预加载，避免烘焙时重复解码） */
const logoCache = new Map<string, Promise<HTMLImageElement | null>>()
/**
 * 内容在「几何居中绘制」下的 alpha 质心相对贴图中心的偏移 [dx, dy]，按源缓存。
 * 大量图标自带不对称透明留白（实测 435 个里 74% 质心偏移 > 8px，最大 40+px），
 * 按几何中心摆放会让视觉重心明显偏离节点圆心。把内容平移 -[dx,dy] 后
 * 质心正好落在贴图中心 = 圆心，即 @sigma/node-image 官方
 * PictogramCenteringCorrector 的质心校正思路（其 correctCentering 默认关闭，
 * 且对自带底色的不透明贴图无效，所以在烘焙阶段自己实现）。
 */
const logoCentroidCache = new Map<string, [number, number]>()

/** 在透明底上测「按 cover 几何居中绘制」后内容的 alpha 质心偏移 */
function measureCentroid(draw: (ctx: CanvasRenderingContext2D) => void): [number, number] {
  const probe = document.createElement('canvas')
  probe.width = probe.height = TILE_SIZE
  const ctx = probe.getContext('2d', { willReadFrequently: true })!
  draw(ctx)
  try {
    const { data } = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE)
    let sumX = 0, sumY = 0, total = 0
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3]
      if (a > 0) {
        total += a
        sumX += a * ((i / 4) % TILE_SIZE)
        sumY += a * Math.floor(i / 4 / TILE_SIZE)
      }
    }
    if (total > 0) return [sumX / total - TILE_SIZE / 2, sumY / total - TILE_SIZE / 2]
  } catch {
    // getImageData 不可用时退化为不做校正
  }
  return [0, 0]
}

function logoCentroid(img: HTMLImageElement, src: string): [number, number] {
  const hit = logoCentroidCache.get(src)
  if (hit) return hit
  const c = measureCentroid((ctx) => {
    const side = Math.min(img.width, img.height) || 1
    ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side,
      0, 0, TILE_SIZE, TILE_SIZE)
  })
  logoCentroidCache.set(src, c)
  return c
}

/** 首字符 → alpha 质心偏移（质心只依赖字符与字体，与底色无关），按字符缓存 */
const glyphTileCentroids = new Map<string, [number, number]>()

function loadLogo(src: string): Promise<HTMLImageElement | null> {
  let p = logoCache.get(src)
  if (p) return p
  p = new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
  logoCache.set(src, p)
  return p
}

/** 无 logo 节点：分类底色 + 白色首字符（细黑描边保证在亮色底上也清晰） */
function glyphTile(name: string, color: string): string {
  const ch = Array.from(name.trim())[0] ?? '?'
  const key = `glyph|${color}|${ch}`
  const hit = tileCache.get(key)
  if (hit) return hit
  const font = `600 ${Math.round(TILE_SIZE * 0.6)}px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`
  const paint = (ctx: CanvasRenderingContext2D) => {
    ctx.font = font
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.lineWidth = TILE_SIZE * 0.07
    ctx.strokeStyle = 'rgba(0,0,0,0.55)'
    ctx.strokeText(ch, TILE_SIZE / 2, TILE_SIZE / 2 + TILE_SIZE * 0.02)
    ctx.fillStyle = '#fff'
    ctx.fillText(ch, TILE_SIZE / 2, TILE_SIZE / 2 + TILE_SIZE * 0.02)
  }
  // 字符的字面在 em box 里通常不对称（视觉重心常偏上），同样做质心校正
  let [dx, dy] = glyphTileCentroids.get(ch) ?? [0, 0]
  if (!glyphTileCentroids.has(ch)) {
    ;[dx, dy] = measureCentroid(paint)
    glyphTileCentroids.set(ch, [dx, dy])
  }
  const cv = document.createElement('canvas')
  cv.width = cv.height = TILE_SIZE
  const ctx = cv.getContext('2d')!
  ctx.fillStyle = color
  ctx.fillRect(0, 0, TILE_SIZE, TILE_SIZE)
  ctx.translate(-dx, -dy)
  paint(ctx)
  const uri = cv.toDataURL('image/png')
  tileCache.set(key, uri)
  return uri
}

/**
 * 有 logo 节点：透明底，只画 logo（cover 裁成方形后按 alpha 质心校正到圆心）。
 * 不再用分类色填满方形——用户要的是「有 icon 的节点去掉圆形色块背景」，
 * 透明区域由 sdfCircle 裁成圆后透出画布背景，描边仍由 layerBorder 单独画。
 * 缓存 key 不含 color（贴图与分类色无关）。
 */
function logoTile(img: HTMLImageElement, src: string): string {
  const key = `logo-bare|${src}`
  const hit = tileCache.get(key)
  if (hit) return hit
  const cv = document.createElement('canvas')
  cv.width = cv.height = TILE_SIZE
  const ctx = cv.getContext('2d')!
  // 画布默认全透明，不 fillRect，背景透出图谱底色
  const side = Math.min(img.width, img.height) || 1
  const [dx, dy] = logoCentroid(img, src)
  ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side,
    -dx, -dy, TILE_SIZE, TILE_SIZE)
  const uri = cv.toDataURL('image/png')
  tileCache.set(key, uri)
  return uri
}

/**
 * 自适应间距松弛：任何布局若把节点挤在一起，按「圆半径 + 右侧标签宽度」的实际占位
 * 对称推开，直到满足最小间距。用空间哈希把 O(n²) 降到接近 O(n)。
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

type Position = { x: number; y: number }

/** 力导向类布局收敛成近似圆形，做一次面积守恒的各向异性拉伸铺满画布 */
function normalizePositions(
  positions: Map<string, Position>,
  sizes: Map<string, number>,
  labels: Map<string, number>,
  width: number,
  height: number,
  stretch: boolean,
) {
  if (!positions.size) return
  const pts = relaxOverlaps(
    [...positions].map(([id, p]) => ({ id, x: p.x, y: p.y })),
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
  pts.forEach((p, i) => {
    positions.set(p.id, { x: cx + (p.x - cx) * sx, y: cy + (p.y - cy) * sy })
  })
}

/** 坐标是否有足够比例落在画布量级内（树形布局在二部图上可能全是 NaN） */
function positionedRatio(positions: Map<string, Position>): number {
  if (!positions.size) return 1
  let ok = 0
  for (const p of positions.values()) {
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) ok++
  }
  return ok / positions.size
}

/** 悬浮提示内容：与 G6 tooltip 插件保持一致的文案 */
function tooltipHtml(n: TermGraphNode): string {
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
  return `<b>${n.name}</b>`
}

interface Highlight {
  active: boolean
  nodes: Set<string>
  edges: Set<string>
}

interface TipState { visible: boolean; x: number; y: number; html: string }

interface MiniTransform { s: number; ox: number; oy: number }
/** 视口框在鸟瞰图 canvas 像素坐标下的矩形，供拖拽命中检测 */
interface MiniRect { x: number; y: number; w: number; h: number }

export function TermGraphChart({ graph, theme, paletteName, layoutType, onPick }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const miniRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<Sigma | null>(null)
  const gRef = useRef<Graph | null>(null)
  const nodeByIdRef = useRef(new Map<string, TermGraphNode>())
  const linkKeysRef = useRef<string[]>([])
  const bboxRef = useRef({ minX: 0, minY: 0, maxX: 1, maxY: 1 })
  const miniTransformRef = useRef<MiniTransform>({ s: 1, ox: 0, oy: 0 })
  const miniRectRef = useRef<MiniRect>({ x: 0, y: 0, w: 0, h: 0 })
  /** 拖拽状态：起始鼠标所在的图坐标 + 起始相机状态 */
  const miniDragRef = useRef<{ startGraphX: number; startGraphY: number; startCamX: number; startCamY: number; moved: boolean } | null>(null)
  const highlightRef = useRef<Highlight>({ active: false, nodes: new Set(), edges: new Set() })
  const onPickRef = useRef(onPick)
  onPickRef.current = onPick

  const [zoomScale, setZoomScale] = useState(1)
  const [actualZoom, setActualZoom] = useState(1)
  const [search, setSearch] = useState('')
  const [matched, setMatched] = useState<number | null>(null)
  const [notice, setNotice] = useState('')
  const [tip, setTip] = useState<TipState>({ visible: false, x: 0, y: 0, html: '' })
  const [busy, setBusy] = useState(false)
  const [stageLabel, setStageLabel] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const startedRef = useRef(0)
  /** 坐标缓存：布局只依赖 graph 拓扑+layoutType+尺寸，与 theme/paletteName 无关。
   *  切主题/换配色时复用坐标，只重建渲染，不重跑力导向（否则每次切换白等一遍）。 */
  const layoutCacheRef = useRef(new WeakMap<TermGraph, Map<string, Map<string, Position>>>())

  useEffect(() => {
    if (!busy) return
    const id = window.setInterval(() => setElapsed(Date.now() - startedRef.current), 100)
    return () => window.clearInterval(id)
  }, [busy])

  /** 清高亮：reducer 只读这个 ref，改完 refresh 一次即可，不重建实例 */
  const clearHighlight = () => {
    highlightRef.current = { active: false, nodes: new Set(), edges: new Set() }
    rendererRef.current?.refresh()
  }

  /** 命中节点 + 一跳邻居高亮，其余淡出 */
  const highlightNodes = (ids: string[]) => {
    const activeNodes = new Set<string>()
    const activeEdges = new Set<string>()
    const keys = linkKeysRef.current
    for (const id of ids) activeNodes.add(id)
    graph.links.forEach((l, i) => {
      if (ids.includes(l.source) || ids.includes(l.target)) {
        activeEdges.add(keys[i])
        activeNodes.add(l.source)
        activeNodes.add(l.target)
      }
    })
    highlightRef.current = { active: true, nodes: activeNodes, edges: activeEdges }
    rendererRef.current?.refresh()
  }

  const runSearch = (q: string) => {
    const keyword = q.trim().toLowerCase()
    if (!keyword) { setMatched(null); clearHighlight(); return }
    const ids = graph.nodes.filter((n) => n.name.toLowerCase().includes(keyword)).map((n) => n.id)
    setMatched(ids.length)
    if (ids.length) highlightNodes(ids)
    else clearHighlight()
  }

  /** 相对「适配视野」的缩放倍率：Sigma 的 camera.ratio 即相对倍率（1 = fit） */
  const applyZoom = (scale: number) => {
    const camera = rendererRef.current?.getCamera()
    if (!camera) return
    const next = clamp(0.05, 8, scale)
    setZoomScale(next)
    void camera.animate({ ratio: next }, { duration: 180 })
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

    let disposed = false
    let renderer: Sigma | null = null
    let g: Graph | null = null
    setNotice('')
    startedRef.current = Date.now()
    setElapsed(0)
    setProgress(null)
    setStageLabel('准备数据')
    setBusy(true)
    highlightRef.current = { active: false, nodes: new Set(), edges: new Set() }
    setTip({ visible: false, x: 0, y: 0, html: '' })

    const drawMinimap = () => {
      const cv = miniRef.current
      const r = rendererRef.current
      const graphology = gRef.current
      if (!cv || !r || !graphology) return
      const ctx = cv.getContext('2d')
      if (!ctx) return
      const W = cv.width, H = cv.height
      ctx.clearRect(0, 0, W, H)
      const b = bboxRef.current
      const bw = Math.max(1, b.maxX - b.minX), bh = Math.max(1, b.maxY - b.minY)
      const s = Math.min(W / bw, H / bh)
      const ox = (W - bw * s) / 2, oy = (H - bh * s) / 2
      miniTransformRef.current = { s, ox, oy }
      const px = (x: number) => ox + (x - b.minX) * s
      const py = (y: number) => oy + (y - b.minY) * s
      ctx.fillStyle = 'rgba(148,163,184,0.55)'
      graphology.forEachNode((_key, attrs) => {
        ctx.fillRect(px(Number(attrs.x)) - 0.6, py(Number(attrs.y)) - 0.6, 1.4, 1.4)
      })
      const dims = r.getDimensions()
      const c1 = r.viewportToGraph({ x: 0, y: 0 })
      const c2 = r.viewportToGraph({ x: dims.width, y: dims.height })
      // 图坐标 y 轴朝上（viewport 顶部对应更大的图 y），两个角的 x/y 大小关系不能假设。
      // 必须取 min/max 得到真实视口矩形：否则 c2.y - c1.y 为负，会被 Math.max(4, …)
      // 钳成 4px —— 蓝框就永远是一条细线，缩放时也不变。
      const gx0 = Math.min(c1.x, c2.x), gx1 = Math.max(c1.x, c2.x)
      const gy0 = Math.min(c1.y, c2.y), gy1 = Math.max(c1.y, c2.y)
      const vx0 = px(gx0), vy0 = py(gy0)
      const vx1 = vx0 + Math.max(4, (gx1 - gx0) * s)
      const vy1 = vy0 + Math.max(4, (gy1 - gy0) * s)
      // 视口可能比整图还大（适配视野/缩小时）：把框裁到画布内，保证边框始终可见
      const rx = clamp(0, W, vx0), ry = clamp(0, H, vy0)
      const rw = Math.max(4, clamp(0, W, vx1) - rx)
      const rh = Math.max(4, clamp(0, H, vy1) - ry)
      miniRectRef.current = { x: rx, y: ry, w: rw, h: rh }
      // 半透明蓝色填充 + 实线边框：视野范围一眼可见，也便于抓住拖拽
      ctx.fillStyle = 'rgba(59,130,246,0.16)'
      ctx.fillRect(rx, ry, rw, rh)
      ctx.strokeStyle = 'rgba(59,130,246,0.95)'
      ctx.lineWidth = 1.4
      ctx.strokeRect(rx, ry, rw, rh)
    }

    const init = async () => {
      // 1. 拆分孤立词：大库只对有出处的子图跑布局，孤立词 O(n) 螺旋摆外圈
      const { linked, isolated } = splitGraph(graph)
      const hybrid = isolated.length > HYBRID_ISOLATED_THRESHOLD
      const isolatedIds = new Set(hybrid ? isolated.map((n) => n.id) : [])
      const used = hybridLayoutType(layoutType)
      if (used !== layoutType && !hybrid) {
        setNotice(`「${GRAPH_LAYOUT_MAP[layoutType].label}」由 G6 内部实现，当前由 Sigma 渲染，已改用「${GRAPH_LAYOUT_MAP[used].label}」排布`)
      }

      // 坐标只由「图拓扑 + 布局算法 + 画布尺寸」决定，与主题/配色无关，按此缓存。
      // 切主题/换配色走缓存直接重建渲染，不重跑力导向。
      const cacheKey = `${used}|${width}x${height}`
      let byKey = layoutCacheRef.current.get(graph)
      let positions = byKey?.get(cacheKey)

      if (!positions) {
        // 只有参与布局的节点才跑力导向与重叠松弛。孤立词交给螺旋确定性摆放——
        // 它们间距天然均匀，拉进 relaxOverlaps 纯属 O(n×轮次) 的浪费（实测 7488 词白烧 3 秒）。
        const layoutNodes = hybrid ? linked : graph.nodes
        setStageLabel(hybrid
          ? `计算布局（${linked.length} 个关联节点）`
          : `计算布局（${graph.nodes.length} 个节点）`)
        setProgress(null)
        await nextPaint()
        let laidOut = await layoutSubgraph(used, layoutNodes, graph.links, width, height)
        if (disposed) return
        if (positionedRatio(laidOut) < 0.8) {
          setStageLabel('计算布局（回退力导向）')
          await nextPaint()
          laidOut = await layoutSubgraph('force', layoutNodes, graph.links, width, height)
          if (disposed) return
        }
        // 松弛/拉伸只作用于布局节点，不碰孤立词
        normalizePositions(
          laidOut, originalSizes, labelWidths, width, height,
          !!GRAPH_LAYOUT_MAP[used].forceLike,
        )

        positions = laidOut
        if (hybrid) {
          // 螺旋中心按松弛后的关联子图定，孤立词在外圈环绕，不参与任何迭代松弛
          const b = boundsOf(laidOut)
          positions = new Map<string, Position>([
            ...laidOut,
            ...spiralPositions(isolated, { x: b.cx, y: b.cy }, b.radius + 80),
          ])
        }
        if (!byKey) { byKey = new Map(); layoutCacheRef.current.set(graph, byKey) }
        byKey.set(cacheKey, positions)
      }

      // 树形布局在二部图上会把大量节点堆到同一处，给说明而不是静默展示重叠点
      if (GRAPH_LAYOUT_MAP[layoutType].treeOnly) {
        const pts = [...positions.values()]
        const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y)
        const area = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys))
        if (area < graph.nodes.length * 900) {
          setNotice(`「${GRAPH_LAYOUT_MAP[layoutType].label}」面向树形数据，当前是词↔文档二部图，节点会重叠；建议切回力导向类`)
        }
      }

      // 2. 预加载所有 logo：贴图烘焙需要真实的 HTMLImageElement 尺寸做 cover 裁剪。
      //    按 data URI 去重（同一图标的词很多），并发加载后统一烘焙成不透明贴图。
      setStageLabel(`加载图标（${graph.nodes.length} 个节点）`)
      await nextPaint()
      const iconSources = new Set<string>()
      for (const n of graph.nodes) {
        if (n.kind === 'term' && n.icon && !isolatedIds.has(n.id)) iconSources.add(n.icon)
      }
      const logoImgs = new Map<string, HTMLImageElement | null>()
      await Promise.all([...iconSources].map(async (src) => {
        logoImgs.set(src, await loadLogo(src))
      }))
      if (disposed) return

      // 3. 构造 graphology：业务字段挂 meta，供 tooltip / 点选读取
      setStageLabel(`渲染图谱（${graph.nodes.length} 个节点）`)
      await nextPaint()
      const ng = new Graph()
      const nodeById = new Map<string, TermGraphNode>()
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
      for (const n of graph.nodes) {
        const p = positions.get(n.id) ?? { x: width / 2, y: height / 2 }
        const color = colors[n.category] ?? colors[0] ?? '#888'
        const isIsolated = isolatedIds.has(n.id)
        const logo = n.kind === 'term' && n.icon && !isIsolated ? logoImgs.get(n.icon) : null
        // 单张不透明贴图：底色 + logo / 首字符。不再是 layerFill + layerImage 叠层
        // （后者在 @sigma/node-image@4 下部分节点会丢纹理坐标、显示成纯色圆）。
        const image = logo ? logoTile(logo, n.icon!) : glyphTile(n.name, color)
        const attrs: Record<string, unknown> = {
          x: p.x, y: p.y,
          size: n.symbolSize,
          color,
          // 有 logo 的节点用分类色描边；字符节点词条不描边、非词条用主题主色
          borderColor: logo ? color : (n.kind === 'term' ? 'transparent' : t.main),
          image,
        }
        // 孤立词不显示标签：缺省 label 而不是空串，避免生成空的 label 图元
        if (!isIsolated) attrs.label = n.name
        ng.addNode(n.id, attrs)
        nodeById.set(n.id, n)
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
        minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y)
      }
      bboxRef.current = {
        minX: Number.isFinite(minX) ? minX : 0,
        maxX: Number.isFinite(maxX) ? maxX : width,
        minY: Number.isFinite(minY) ? minY : 0,
        maxY: Number.isFinite(maxY) ? maxY : height,
      }
      const keys: string[] = []
      graph.links.forEach((l, i) => {
        if (!ng.hasNode(l.source) || !ng.hasNode(l.target)) { keys.push(''); return }
        const hierarchy = l.kind === 'hierarchy'
        const key = `e${i}`
        ng.addEdgeWithKey(key, l.source, l.target, {
          color: hierarchy ? colors[2] : (theme === 'dark' ? 'rgba(168,178,225,.6)' : 'rgba(88,88,150,.45)'),
          size: hierarchy ? 2.2 : 1.1,
        } as Record<string, unknown>)
        keys.push(key)
      })
      if (disposed) return
      gRef.current = ng
      nodeByIdRef.current = nodeById
      linkKeysRef.current = keys

      const r = new Sigma(ng, el, {
        primitives: {
          // 没有自环：只注册 pathLine，避免每条边按 pathLoop 的重顶点数计费
          edges: { paths: [pathLine()] },
          nodes: {
            variables: {
              image: { type: 'string', default: '' },
              borderColor: { type: 'color', default: 'transparent' },
            },
            layers: [
              // 单层 layerImage 即可；不要再叠 layerFill ——
              // @sigma/node-image@4 与 layerFill 共用属性纹理时会让部分节点丢纹理坐标。
              // 有 logo 节点贴图为透明底（只画 logo），无 logo 节点贴图自带分类底色。
              layerImage({
                drawingMode: 'image',
                padding: 0,
                textureManagerOptions: { objectFit: 'cover' },
              }),
              // 描边：外圈分类色/主色，内层透明（否则会把图片整个盖住）
              layerBorder({
                borders: [
                  { size: 1.6, color: { attribute: 'borderColor' }, mode: 'pixels' },
                  { size: 0, color: 'transparent', fill: true },
                ],
              }),
            ],
          },
        },
        // Sigma 4 的样式系统默认不绑定 labelColor，display data 里恒为 #000（纯黑）。
        // 必须在 styles 里显式绑定主题文字色——这样 hover/高亮等状态变化时，
        // 即便走样式系统的 lean 刷新路径（不经过 nodeReducer）也能重算出浅色标签。
        // 基于 DEFAULT_STYLES 展开以保留 x/y/size/color/label 等默认绑定。
        styles: {
          nodes: {
            ...DEFAULT_STYLES.nodes,
            labelColor: t.main,
            // Sigma 默认在 hover/选中节点时给标签加一块纯白背板(#ffffff)，
            // 深色模式下浅色字压白底对比度极差。按主题覆盖背板色，让标签始终与画布背景一致。
            backdropColor: t.bg,
            backdropShadowColor: theme === 'dark' ? 'rgba(0,0,0,.55)' : 'rgba(0,0,0,.45)',
          },
          edges: DEFAULT_STYLES.edges,
        },
        settings: {
          hideEdgesOnMove: true,
          hideLabelsOnMove: true,
          renderLabels: true,
          labelRenderedSizeThreshold: 9,
          antialiasEdges: false,
          enableEdgeEvents: false,
          pickingDownSizingRatio: 3,
          // 坐标跨度与画布同量级（约 width×height）：用图坐标解释 size，缩放时节点跟着变大
          itemSizesReference: 'positions',
          minNodeSize: 2,
          enableNodeDrag: false,
        },
        nodeReducer: (key: string, data: NodeDisplayData) => {
          const h = highlightRef.current
          if (!h.active) return data
          if (h.nodes.has(key)) return { ...data, zIndex: 3, highlighted: true }
          return { ...data, opacity: 0.12, labelVisibility: 'hidden', zIndex: -2 }
        },
        edgeReducer: (key: string, data: EdgeDisplayData) => {
          const h = highlightRef.current
          if (!h.active) return data
          if (h.edges.has(key)) return { ...data, color: colors[0], opacity: 0.95, zIndex: 1 }
          return { ...data, opacity: 0.04, zIndex: -2 }
        },
      } as ConstructorParameters<typeof Sigma>[2])
      renderer = r
      rendererRef.current = r

      r.on('clickNode', ({ node }) => {
        const n = nodeByIdRef.current.get(node)
        if (n) onPickRef.current(n)
      })
      r.on('clickStage', () => { setMatched(null); clearHighlight() })
      r.on('enterNode', ({ node, event }) => {
        const n = nodeByIdRef.current.get(node)
        if (!n) return
        const rect = el.getBoundingClientRect()
        const original = event?.original as MouseEvent | undefined
        setTip({
          visible: true,
          x: clamp(4, Math.max(4, rect.width - 260), (original?.clientX ?? 0) - rect.left + 14),
          y: clamp(4, Math.max(4, rect.height - 140), (original?.clientY ?? 0) - rect.top + 14),
          html: tooltipHtml(n),
        })
      })
      r.on('leaveNode', () => setTip((prev) => ({ ...prev, visible: false })))
      r.on('afterRender', () => { drawMinimap() })
      r.getCamera().on('updated', (state) => {
        if (rendererRef.current === r) {
          setActualZoom(state.ratio)
          setZoomScale(state.ratio)
          drawMinimap()
        }
      })
      r.refresh()
      if (!disposed) setBusy(false)
    }

    void init()

    const ro = new ResizeObserver(() => {
      rendererRef.current?.resize()
      drawMinimap()
    })
    ro.observe(el)
    return () => {
      disposed = true
      ro.disconnect()
      renderer?.kill()
      renderer = null
      rendererRef.current = null
      gRef.current = null
      setBusy(false)
      setTip({ visible: false, x: 0, y: 0, html: '' })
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
  /** 鸟瞰图 canvas 像素坐标 → 图坐标 */
  const miniToGraph = (mx: number, my: number) => {
    const { s, ox, oy } = miniTransformRef.current
    const b = bboxRef.current
    return { x: b.minX + (mx - ox) / s, y: b.minY + (my - oy) / s }
  }
  /** 事件 → 鸟瞰图 canvas 像素坐标 */
  const miniEventPos = (e: React.PointerEvent<HTMLCanvasElement> | React.MouseEvent<HTMLCanvasElement>) => {
    const cv = miniRef.current!
    const rect = cv.getBoundingClientRect()
    return {
      x: (e.clientX - rect.left) * (cv.width / rect.width),
      y: (e.clientY - rect.top) * (cv.height / rect.height),
    }
  }
  /** 把某个图坐标点作为视野中心。
   *  Sigma 的 camera.x/y 是「视口中心对应的 framed 图坐标」（~[0,1]），
   *  必须用 graphToFramedGraph 换算；不能用 graphToViewport 的屏幕像素除以尺寸——
   *  屏幕 y 轴朝下、framed y 轴朝上，两者混用会让垂直方向定位上下颠倒。 */
  const centerOnGraphPoint = (gx: number, gy: number, duration = 180) => {
    const r = rendererRef.current
    if (!r) return
    const f = r.graphToFramedGraph({ x: gx, y: gy })
    const target = { x: f.x, y: f.y }
    if (duration > 0) void r.getCamera().animate(target, { duration })
    else r.getCamera().setState(target)
  }

  const onMiniPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = rendererRef.current
    const cv = miniRef.current
    if (!r || !cv) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const { x: mx, y: my } = miniEventPos(e)
    const gp = miniToGraph(mx, my)
    const cam = r.getCamera().getState()
    miniDragRef.current = {
      startGraphX: gp.x, startGraphY: gp.y,
      startCamX: cam.x, startCamY: cam.y,
      moved: false,
    }
    // 点在视口框外：先把视野中心跳到该点，拖拽就从这里继续
    const box = miniRectRef.current
    const inBox = mx >= box.x && mx <= box.x + box.w && my >= box.y && my <= box.y + box.h
    if (!inBox) {
      // 立即跳转（duration=0），随后把起始相机同步到跳转后的状态，
      // 否则拖拽 delta 会叠加到一个过期起点上，产生跳变。
      centerOnGraphPoint(gp.x, gp.y, 0)
      const cam2 = r.getCamera().getState()
      miniDragRef.current.startCamX = cam2.x
      miniDragRef.current.startCamY = cam2.y
    }
  }

  const onMiniPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = miniDragRef.current
    const r = rendererRef.current
    if (!drag || !r) return
    const { x: mx, y: my } = miniEventPos(e)
    const gp = miniToGraph(mx, my)
    // 视口要跟着鼠标走：鼠标在鸟瞰图上移动了 (gp - startGraph)，就把相机中心
    // 平移同样的图坐标距离。camera.x/y 与 framed 图坐标同向（y 朝上），
    // 所以两端都用 graphToFramedGraph 换算后相减，x/y 都不需要额外取反。
    // 关键：绝不能用 graphToViewport（屏幕像素 y 朝下）——那会让垂直拖动反向。
    const startF = r.graphToFramedGraph({ x: drag.startGraphX, y: drag.startGraphY })
    const curF = r.graphToFramedGraph({ x: gp.x, y: gp.y })
    r.getCamera().setState({
      x: drag.startCamX + (curF.x - startF.x),
      y: drag.startCamY + (curF.y - startF.y),
    })
    drag.moved = true
  }

  const onMiniPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    miniDragRef.current = null
  }

  return (
    <div className="relative h-full min-h-[420px] w-full">
      <div ref={hostRef} className="h-full w-full" />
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
      {tip.visible && !busy && (
        <div
          className="surface pointer-events-none absolute z-30 max-w-[250px] rounded-md border border-border/60 px-2 py-1.5 text-[10px] leading-relaxed text-foreground shadow-lg"
          style={{ left: tip.x, top: tip.y }}
          dangerouslySetInnerHTML={{ __html: tip.html }}
        />
      )}
      <div className="surface pointer-events-none absolute left-2 top-2 flex items-center gap-3 rounded-lg border border-border/50 px-2.5 py-1.5 text-[10px] text-muted-foreground">
        <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: legendColors[0] }} />系统词典词</span>
        <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: legendColors[1] }} />用户词典词</span>
        <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: legendColors[2] }} />工程</span>
        <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: legendColors[3] }} />文档</span>
      </div>

      <div className="surface absolute bottom-2 right-2 z-10 overflow-hidden rounded-lg border border-border/50">
        <canvas
          ref={miniRef}
          width={180}
          height={120}
          onPointerDown={onMiniPointerDown}
          onPointerMove={onMiniPointerMove}
          onPointerUp={onMiniPointerUp}
          onPointerCancel={onMiniPointerUp}
          className="block cursor-move touch-none"
          title="鸟瞰图：拖动蓝框平移视野，点击空白处快速定位"
        />
      </div>

      <div className="surface absolute right-2 top-2 flex w-[216px] flex-col gap-1.5 rounded-lg border border-border/50 p-1.5 text-[10px]">
        <div className="flex items-center gap-1">
          <input
            value={search}
            onChange={(e) => { setSearch(e.target.value); runSearch(e.target.value) }}
            placeholder="查找节点并高亮"
            className="h-6 min-w-0 flex-1 rounded border border-border/60 bg-transparent px-1.5 text-[10px] outline-none focus:border-primary/50"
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
          <Select value={String(zoomScale)} onValueChange={(v) => applyZoom(Number(v))}>
            <SelectTrigger className="h-6 min-w-0 flex-1 rounded border border-border/60 bg-transparent px-1 text-[10px]" title="相对「适配视野」的缩放倍率"><SelectValue /></SelectTrigger>
            <SelectContent>{ZOOM_STEPS.map((s) => <SelectItem key={s} value={String(s)}>{Math.round(s * 100)}%</SelectItem>)}</SelectContent>
          </Select>
          <button onClick={() => stepZoom(1)} className="size-6 rounded border border-border/60 hover:bg-accent/40" title="放大">+</button>
          <button onClick={() => { applyZoom(1); void rendererRef.current?.getCamera().reset() }}
            className="h-6 rounded border border-border/60 px-1.5 text-muted-foreground hover:text-foreground" title="回到适配视野">适配</button>
        </div>
        <div className="flex items-center justify-between text-[9px] text-muted-foreground">
          <span>当前缩放 {Math.round(actualZoom * 100)}%</span>
          <span>点节点溯源 · 点空白取消</span>
        </div>
        {notice && <div className="rounded bg-amber-500/12 px-1.5 py-1 text-[9px] leading-relaxed text-amber-400/90">{notice}</div>}
      </div>
    </div>
  )
}
