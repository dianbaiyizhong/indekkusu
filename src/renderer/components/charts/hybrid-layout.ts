/**
 * 全量模式（显示所有词典）的混合布局。
 *
 * 背景实测（7873 节点 / 384 边，Node 里直接跑 @antv/layout）：
 *   - 只对有出处的子图（385 节点）跑 force：1.2s
 *   - 全图跑 force（迭代降到 120）：27.4s；d3-force 15.6s；force-atlas2 509s
 *   - 7488 个孤立节点按网格摆放：1ms
 * 结论：瓶颈在布局算法而非渲染。无出处的词没有任何边，对力导向只有斥力贡献，
 * 却把 O(n²) 的代价放大了 20 倍。G6 渲染上万节点本身没问题。
 *
 * 做法：子图照常交给所选布局算法（语义不变），孤立节点用黄金角螺旋 O(n) 摆在外圈，
 * 最后把坐标直接写进节点 style.x/y、构造 Graph 时不传 layout（preset），跳过布局引擎。
 */
import {
  AntVDagreLayout, CircularLayout, ComboCombinedLayout, ConcentricLayout, D3ForceLayout,
  DagreLayout, ForceAtlas2Layout, ForceLayout, FruchtermanLayout, GridLayout, MDSLayout,
  RadialLayout, RandomLayout,
} from '@antv/layout'
import { adaptiveSizing, graphLayoutOptions, type GraphLayoutType } from './graph-layouts'
import type { TermGraph, TermGraphNode } from '@/shared/types'

/** 孤立节点超过这个数就走混合布局；小图保持原有「全部节点参与布局」的行为 */
export const HYBRID_ISOLATED_THRESHOLD = 200

interface LayoutInstance {
  execute: (data: { nodes: unknown[]; edges: unknown[] }) => Promise<void>
  context: { graph: { node: (id: string) => { x?: number; y?: number } | undefined } }
}

const LAYOUT_CTORS: Record<string, new (options?: Record<string, unknown>) => LayoutInstance> = {
  force: ForceLayout as never,
  'd3-force': D3ForceLayout as never,
  'force-atlas2': ForceAtlas2Layout as never,
  fruchterman: FruchtermanLayout as never,
  'combo-combined': ComboCombinedLayout as never,
  circular: CircularLayout as never,
  concentric: ConcentricLayout as never,
  radial: RadialLayout as never,
  mds: MDSLayout as never,
  dagre: DagreLayout as never,
  'antv-dagre': AntVDagreLayout as never,
  grid: GridLayout as never,
  random: RandomLayout as never,
}

/** G6 内部实现、@antv/layout 里没有的布局：混合模式下用语义最接近的算法替代 */
export const HYBRID_FALLBACK: Partial<Record<GraphLayoutType, GraphLayoutType>> = {
  'compact-box': 'antv-dagre',
  dendrogram: 'antv-dagre',
  indented: 'antv-dagre',
  mindmap: 'antv-dagre',
  fishbone: 'antv-dagre',
  snake: 'grid',
}

export interface SplitGraph {
  /** 至少有一条边的节点（词↔文档↔工程），交给布局算法 */
  linked: TermGraphNode[]
  /** 没有任何边的孤立词，只做 O(n) 摆放 */
  isolated: TermGraphNode[]
}

/** 按「是否连着边」把节点拆成两组 */
export function splitGraph(graph: TermGraph): SplitGraph {
  const linkedIds = new Set<string>()
  for (const l of graph.links) { linkedIds.add(l.source); linkedIds.add(l.target) }
  const linked: TermGraphNode[] = []
  const isolated: TermGraphNode[] = []
  for (const n of graph.nodes) (linkedIds.has(n.id) ? linked : isolated).push(n)
  return { linked, isolated }
}

/** 混合模式下实际使用的布局算法（没有对应实现时回退） */
export function hybridLayoutType(type: GraphLayoutType): GraphLayoutType {
  if (LAYOUT_CTORS[type]) return type
  return HYBRID_FALLBACK[type] ?? 'force'
}

/** 只对子图跑所选布局算法，返回 id → 坐标（坐标在布局引擎的 model 节点上，不写回原数据） */
export async function layoutSubgraph(
  type: GraphLayoutType,
  linked: TermGraphNode[],
  links: TermGraph['links'],
  width: number,
  height: number,
): Promise<Map<string, { x: number; y: number }>> {
  const out = new Map<string, { x: number; y: number }>()
  if (!linked.length) return out
  const Ctor = LAYOUT_CTORS[hybridLayoutType(type)]
  const sizing = adaptiveSizing(linked, width, height)
  const layout = new Ctor(graphLayoutOptions(hybridLayoutType(type), width, height, linked.length, sizing))
  await layout.execute({
    nodes: linked.map((n) => ({ id: n.id, data: { ...n }, style: { size: n.symbolSize } })),
    edges: links.map((l) => ({ source: l.source, target: l.target, data: { ...l } })),
  })
  const model = layout.context.graph
  for (const n of linked) {
    const m = model.node(n.id)
    const x = Number(m?.x ?? NaN), y = Number(m?.y ?? NaN)
    out.set(n.id, Number.isFinite(x) && Number.isFinite(y) ? { x, y } : { x: width / 2, y: height / 2 })
  }
  return out
}

/**
 * 孤立节点：黄金角螺旋（向日葵排布），从 innerRadius 开始向外铺。
 * 每个节点按自身占位（圆直径 + 一圈间隙）决定半径增量，O(n) 且不会堆在圆心。
 */
export function spiralPositions(
  isolated: TermGraphNode[],
  center: { x: number; y: number },
  innerRadius: number,
): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
  // 螺旋上相邻两点的间距 ≈ 取节点直径 + 间隙；用平均直径保证整体均匀
  const avg = isolated.reduce((a, n) => a + n.symbolSize, 0) / Math.max(1, isolated.length)
  const spacing = Math.max(14, avg + 10)
  isolated.forEach((n, i) => {
    const r = innerRadius + spacing * Math.sqrt(i + 0.5)
    const a = i * GOLDEN_ANGLE
    out.set(n.id, { x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) })
  })
  return out
}

/** 子图坐标的包围盒中心与外接半径，用来给螺旋定起点 */
export function boundsOf(positions: Map<string, { x: number; y: number }>): { cx: number; cy: number; radius: number } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const p of positions.values()) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  if (!Number.isFinite(minX)) return { cx: 0, cy: 0, radius: 0 }
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, radius: Math.hypot(maxX - minX, maxY - minY) / 2 }
}
