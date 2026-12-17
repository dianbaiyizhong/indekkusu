/**
 * 布局算法清单与默认参数（共 19 种），供图谱工具条选择。
 * 布局由 @antv/layout 计算，渲染由 Sigma.js 负责；这里只描述算法的输入结构与参数。
 */
import type { TermGraphNode } from '@/shared/types'

/** 传给 @antv/layout 的最小节点结构（替代原 @antv/g6 的 NodeData 类型） */
export interface LayoutNodeData {
  id?: string
  style?: { size?: number | number[] }
  data?: unknown
}

/** 传给 @antv/layout 的最小边结构（替代原 @antv/g6 的 EdgeData 类型） */
export interface LayoutEdgeData {
  source?: string
  target?: string
  data?: unknown
}

export type GraphLayoutGroup = '力导向' | '环形/辐射' | '层次/树形' | '网格/坐标'

export type GraphLayoutType =
  | 'force' | 'd3-force' | 'force-atlas2' | 'fruchterman' | 'combo-combined'
  | 'circular' | 'concentric' | 'radial' | 'mds'
  | 'dagre' | 'antv-dagre' | 'compact-box' | 'dendrogram' | 'indented' | 'mindmap' | 'fishbone'
  | 'grid' | 'snake' | 'random'

export interface GraphLayoutMeta {
  type: GraphLayoutType
  label: string
  group: GraphLayoutGroup
  /** 力导向类收敛成圆形，需要按画布比例拉伸以铺满画布 */
  forceLike?: boolean
  /** 需要树形结构，普通二部图上可能无法布局 */
  treeOnly?: boolean
}

export const GRAPH_LAYOUT_GROUPS: GraphLayoutGroup[] = ['力导向', '环形/辐射', '层次/树形', '网格/坐标']

export const GRAPH_LAYOUTS: GraphLayoutMeta[] = [
  { type: 'force', label: '力导向（库伦）', group: '力导向', forceLike: true },
  { type: 'd3-force', label: 'd3 力导向', group: '力导向', forceLike: true },
  { type: 'force-atlas2', label: 'ForceAtlas2', group: '力导向', forceLike: true },
  { type: 'fruchterman', label: 'Fruchterman', group: '力导向', forceLike: true },
  { type: 'combo-combined', label: '组合力导向', group: '力导向', forceLike: true },
  { type: 'circular', label: '环形', group: '环形/辐射' },
  { type: 'concentric', label: '同心圆', group: '环形/辐射' },
  { type: 'radial', label: '辐射状', group: '环形/辐射' },
  { type: 'mds', label: 'MDS 降维', group: '环形/辐射', forceLike: true },
  { type: 'dagre', label: 'Dagre 层次', group: '层次/树形' },
  { type: 'antv-dagre', label: 'AntV Dagre 层次', group: '层次/树形' },
  { type: 'compact-box', label: '紧凑树', group: '层次/树形', treeOnly: true },
  { type: 'dendrogram', label: '树状图', group: '层次/树形', treeOnly: true },
  { type: 'indented', label: '缩进树', group: '层次/树形', treeOnly: true },
  { type: 'mindmap', label: '思维导图', group: '层次/树形', treeOnly: true },
  { type: 'fishbone', label: '鱼骨图（需树形数据）', group: '层次/树形', treeOnly: true },
  { type: 'grid', label: '网格', group: '网格/坐标' },
  { type: 'snake', label: '蛇形', group: '网格/坐标' },
  { type: 'random', label: '随机', group: '网格/坐标' },
]

export const GRAPH_LAYOUT_MAP: Record<GraphLayoutType, GraphLayoutMeta> =
  Object.fromEntries(GRAPH_LAYOUTS.map((l) => [l.type, l])) as Record<GraphLayoutType, GraphLayoutMeta>

const clamp = (min: number, max: number, v: number) => Math.min(max, Math.max(min, v))

/** 估算节点右侧标签的像素宽度：中文按 1 字宽、西文按 0.55 字宽，超长名截断 */
export function estimateLabelWidth(n?: TermGraphNode): number {
  if (!n) return 0
  const fs = n.kind === 'project' ? 12 : n.kind === 'term' ? 11 : 10
  let units = 0
  for (const ch of n.name || '') units += /[\u2e80-\u9fff]/.test(ch) ? 1 : 0.55
  return Math.min(150, units * fs)
}

export interface AdaptiveSizing {
  /** 布局用的碰撞尺寸：圆直径 + 标签宽度，把「文字」也纳入防重叠计算 */
  nodeSize: (d: LayoutNodeData) => number
  /** 按画布可分配面积与节点平均占位算出的自适应间距 */
  nodeSpacing: number
  /** 连线自然长度随两端节点占位变化 */
  linkDistance: (edge: LayoutEdgeData, source: LayoutNodeData, target: LayoutNodeData) => number
  nodeStrength: number
  edgeStrength: number
  gravity: number
  /** 缩放下限：节点多时保证圆与文字可读，视野外内容靠 Minimap + 拖拽浏览 */
  minZoom: number
}

/**
 * 自适应间距：G6 的 force 布局把 nodeSize 当碰撞直径、nodeSpacing 叠加到碰撞尺寸上，
 * 因此把「节点圆 + 右侧标签」一起喂给 nodeSize，就能让长标签节点自动获得更大间距。
 * 间距量级由 cell（每个节点平均分到的方格边长）与平均占位共同决定，画布/节点数变化时自动伸缩。
 * 布局会写回 style.size，渲染前需还原真实圆直径（见 TermGraphChart.normalizeLayout）。
 */
export function adaptiveSizing(nodes: TermGraphNode[], width: number, height: number): AdaptiveSizing {
  const count = Math.max(1, nodes.length)
  const area = width * height
  const k = clamp(0.65, 1.8, Math.sqrt(area / (900 * 600)))
  const cell = Math.sqrt(area / count)
  const density = clamp(0.8, 1.55, Math.sqrt(count / 100))
  const avgD = nodes.reduce((a, n) => a + n.symbolSize, 0) / count
  const avgL = nodes.reduce((a, n) => a + estimateLabelWidth(n), 0) / count
  const nodeSize = (d: LayoutNodeData) =>
    Number(d.style?.size ?? 20) + estimateLabelWidth(d.data as unknown as TermGraphNode | undefined)
  return {
    nodeSize,
    nodeSpacing: Math.max(6 * k, cell * 1.45 - (avgD + avgL)) * 2.6,
    linkDistance: (_edge, source, target) => (nodeSize(source) + nodeSize(target)) * 1.05,
    nodeStrength: 1100 * density * k * k * k,
    edgeStrength: 40,
    gravity: 12,
    // 节点越多越需要保底倍率，但上限 0.62 避免过度放大导致全貌看不全
    minZoom: clamp(0.45, 0.62, 0.75 * Math.pow(100 / Math.max(60, count), 0.25)),
  }
}

/**
 * 按布局类型给出 G6 的 layout 配置。
 * 尺度约定（以 900×600 画布为基准）：距离 ∝ k，力导向斥力 ∝ k³，节点数用 density 修正。
 */
export function graphLayoutOptions(
  type: GraphLayoutType,
  width: number,
  height: number,
  nodeCount: number,
  sizing?: AdaptiveSizing,
): Record<string, unknown> {
  const k = clamp(0.65, 1.8, Math.sqrt((width * height) / (900 * 600)))
  const density = clamp(0.8, 1.55, Math.sqrt(nodeCount / 100))
  const base = {
    type,
    nodeSize: (d: LayoutNodeData) => Number(d.style?.size ?? 20),
    width,
    height,
    center: [width / 2, height / 2],
  }
  switch (type) {
    // G6 force 是「库伦斥力 + 胡克弹簧」而非 d3-force：nodeStrength 正值才是斥力
    case 'force':
      return {
        ...base,
        // 自适应间距：碰撞尺寸含标签宽度，间距/连线长度/斥力随画布与节点规模变化
        nodeSize: sizing?.nodeSize ?? base.nodeSize,
        linkDistance: sizing?.linkDistance ?? (140 * k),
        nodeStrength: sizing?.nodeStrength ?? (600 * k * k * k * density),
        edgeStrength: sizing?.edgeStrength ?? 50,
        gravity: sizing?.gravity ?? 30,
        factor: 1,
        preventOverlap: true,
        nodeSpacing: sizing?.nodeSpacing ?? Math.round(16 * density),
        collideStrength: 1,
        // 300 次迭代对这个规模的二部图已足够收敛（实测 385 节点：1000 次 1.6s / 300 次 0.54s），
        // 后续 normalizePositions 的重叠松弛会兜底修正间距，不必为收敛上限白等 1 秒。
        maxIteration: 300,
        minMovement: 0.15,
        damping: 0.9,
      }
    case 'd3-force':
      return {
        ...base,
        manyBody: { strength: -60 * k * k },
        link: { distance: 90 * k },
        preventOverlap: true,
        nodeSpacing: 14 * density,
        maxIteration: 500,
      }
    case 'force-atlas2':
      return { ...base, preventOverlap: true, barnesHut: true, dissuadeHubs: true, maxIteration: 500 }
    case 'fruchterman':
      return { ...base, gravity: 5, speed: 4, maxIteration: 500 }
    case 'combo-combined':
      return { ...base }
    case 'circular':
      // 单圈放不下所有节点时自动分圈，避免节点沿圆周挤成一串
      return {
        ...base,
        radius: Math.min(width, height) * 0.42,
        divisions: Math.max(1, Math.ceil(nodeCount / 45)),
        ordering: 'degree' as const,
      }
    case 'concentric':
      return { ...base, preventOverlap: true, equidistant: true, sortBy: 'degree' as const, nodeSpacing: 8 * density }
    case 'radial':
      return { ...base, linkDistance: 140 * k, preventOverlap: true, unitRadius: 60 * k, maxIteration: 300 }
    case 'mds':
      return { ...base, linkDistance: 100 * k }
    case 'dagre':
    case 'antv-dagre':
      return { ...base, rankdir: 'TB', nodesep: 20, ranksep: 40 }
    case 'compact-box':
    case 'dendrogram':
    case 'indented':
    case 'mindmap':
      return {
        ...base,
        direction: 'LR',
        getHeight: () => 30,
        getWidth: () => 30,
        getVGap: () => 12,
        getHGap: () => 40,
      }
    case 'fishbone':
      return { ...base, direction: 'LR', hGap: 40, vGap: 20 }
    case 'grid':
      return { ...base, preventOverlap: true, condense: false, nodeSpacing: 12 }
    case 'snake':
      return {
        ...base,
        cols: Math.max(4, Math.round(Math.sqrt(nodeCount * (width / height)))),
        padding: 20,
        // 蛇形默认按树路径排序，普通二部图没有路径 → 显式按 id 排序保证能出坐标
        sortBy: (a: LayoutNodeData, b: LayoutNodeData) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0),
      }
    case 'random':
      return { ...base }
  }
}
