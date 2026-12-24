/**
 * 术语字典页：系统词典 / 用户词典分离维护，每个词带出处（知识库 / 文档 / 路径 / 片段），
 * 并以「术语-文档」关系图谱呈现。
 *
 * 规则：两本词典固定且隔离——系统词典随应用版本升级同步、只读；用户词典唯一一本、可增删改。
 * 全部词条都进入 MiniSearch 整词分词；不做自动发现。用户词典支持 JSON 导入导出。
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import {
  BookMarked, Network, ScanSearch, Download, Upload, Plus, Check, X, Trash2,
  Pencil, MapPin, FileText, Loader2, Layers3, CircleAlert, ExternalLink, Database, ShieldCheck,
  FolderOpen, Copy,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Button } from '@/renderer/components/ui/button'
import { Badge } from '@/renderer/components/ui/badge'
import { Card, CardContent } from '@/renderer/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/renderer/components/ui/tabs'
import { Input } from '@/renderer/components/ui/input'
import { RollingNumber } from '@/renderer/components/cult/rolling-number'
import { api, errorMessage, pullChunked, unwrap, type TermScanProgress } from '../../api'
/** G6 图谱体积较大，切到图谱视图时才加载，避免拖慢首屏 */
const TermGraphChart = lazy(() =>
  import('@/renderer/components/charts/TermGraphChart').then((m) => ({ default: m.TermGraphChart })),
)
import { PALETTES, useThemeMode, type PaletteName } from '@/renderer/components/charts/palette'
import { GRAPH_LAYOUTS, GRAPH_LAYOUT_GROUPS, GRAPH_LAYOUT_MAP, type GraphLayoutType } from '@/renderer/components/charts/graph-layouts'
import type {
  KnowledgeBase, TermCategory, TermDictionary, TermEntry, TermGraph, TermGraphLink, TermGraphNode,
  TermOccurrence, TermScanResult,
} from '@/shared/types'

interface Props { notify: (msg: string, kind?: 'ok' | 'err') => void }

type View = 'table' | 'graph'
interface EditState {
  id?: string
  term: string
  label: string
  category: TermCategory
  note: string
}

const CATEGORY_LABEL: Record<TermCategory, string> = {
  language: '编程语言', framework: '框架/引擎', database: '数据库',
  middleware: '中间件', infra: '基础设施', tool: '工具',
  concept: '技术概念', other: '其他',
}
const control = 'h-8 rounded-lg border border-border/70 bg-transparent px-2 text-[11px] text-foreground outline-none focus:border-primary/50'

function DictionaryBadge({ dictionary }: { dictionary: TermDictionary }) {
  return dictionary === 'system'
    ? <Badge variant="outline" className="border-sky-500/35 bg-sky-500/10 text-[9px] text-sky-400"><ShieldCheck className="mr-1 size-2.5" />系统词典</Badge>
    : <Badge variant="outline" className="border-primary/35 bg-primary/10 text-[9px] text-primary"><BookMarked className="mr-1 size-2.5" />用户词典</Badge>
}

/** 词条 Logo：优先显示词典库里的 base64 图标，加载失败/未采集时用类别首字母兜底 */
function TermLogo({ term, size = 22 }: { term: Pick<TermEntry, 'label' | 'icon'>; size?: number }) {
  const [failed, setFailed] = useState(false)
  // 详情区复用同一个实例，切换词条时要清掉上一次的加载失败标记
  useEffect(() => { setFailed(false) }, [term.icon])
  const style = { width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.5)) }
  if (term.icon && !failed) {
    // 圆形实心外层，logo 按 cover 铺满整圆（与关系图谱节点一致）
    return <span style={style} className="flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-border/60 bg-white/95">
      <img src={term.icon} alt="" className="h-full w-full object-cover" onError={() => setFailed(true)} />
    </span>
  }
  return <span style={style} className="flex shrink-0 items-center justify-center rounded-full bg-primary/12 font-semibold uppercase text-primary">
    {term.label.slice(0, 1) || '?'}
  </span>
}

export default function TermsPage({ notify }: Props) {
  const [terms, setTerms] = useState<TermEntry[]>([])
  const [graph, setGraph] = useState<TermGraph>({ nodes: [], links: [], categories: [], stats: { terms: 0, projects: 0, documents: 0, links: 0 } })
  const [occurrences, setOccurrences] = useState<TermOccurrence[]>([])
  const [kbs, setKbs] = useState<KnowledgeBase[]>([])
  const [view, setView] = useState<View>('graph')
  const [dictionary, setDictionary] = useState<TermDictionary>('user')
  const [busy, setBusy] = useState(false)
  /** 重建出处实时进度（载入分块 → 词典匹配 → 写回出处） */
  const [scanProgress, setScanProgress] = useState<TermScanProgress | null>(null)
  /**
   * 图谱 / 全量出处的分块拉取进度：这两份数据量大（节点带 base64 图标、出处带片段），
   * 一次性 IPC 返回会触发 ValueSerializer 序列化崩溃，所以逐块拉并显示进度。
   */
  const [graphLoading, setGraphLoading] = useState<{ label: string; done: number; total: number } | null>(null)
  /** 全量出处的聚合口径（总数 / 覆盖文档数）与本地缓存是否被截断；统计用，详情按需查单词条 */
  const [occMeta, setOccMeta] = useState<{ count: number; docs: number; capped: boolean } | null>(null)
  const [query, setQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<'all' | TermCategory>('all')
  const [onlyIcons, setOnlyIcons] = useState(false)
  /**
   * 词典表分页：系统词典有 7000+ 条，一次性全渲染（每行还带一个 base64 logo）会明显卡顿。
   * 数据已在内存里，这里只是切片渲染，不额外发请求。
   */
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const tableScrollRef = useRef<HTMLDivElement>(null)
  /** 图谱节点范围：默认只画有出处的词，切换后把词典里无出处的词也画成孤立节点 */
  const [showAllTerms, setShowAllTerms] = useState(false)
  const [editing, setEditing] = useState<EditState | null>(null)
  const [detail, setDetail] = useState<TermOccurrence[] | null>(null)
  const [detailTitle, setDetailTitle] = useState('')
  const [pickedNode, setPickedNode] = useState<TermGraphNode | null>(null)
  const [graphKb, setGraphKb] = useState('')
  /** 图谱范围是否已确定：等知识库列表回来、默认选中第一个库后再加载图谱，避免首帧按「全部」加载 */
  const [graphKbReady, setGraphKbReady] = useState(false)
  const [layoutType, setLayoutType] = useState<GraphLayoutType>('force')
  const [paletteName, setPaletteName] = useState<PaletteName>('neon')
  const [dbInfo, setDbInfo] = useState<{ path: string; dir: string } | null>(null)
  const theme = useThemeMode()

  const load = async () => {
    try {
      // 图谱与全量出处都走「token 元信息 + 分块拉取」：整包一次过 IPC 会触发
      // V8 ValueSerializer 序列化超大 payload 的主进程 SIGTRAP 闪退（渲染图谱即闪退的根因）
      const [t, m, om, p] = await Promise.all([
        api.terms.list(),
        api.terms.graph({ kbId: graphKb || undefined }),
        api.terms.occurrencesBegin(),
        api.app.dataPath(),
      ])
      setTerms(unwrap(t))
      setDbInfo(unwrap(p))

      const meta = unwrap(m)
      const total = meta.nodeCount + meta.linkCount
      setGraphLoading({ label: '加载图谱', done: 0, total })
      let got = 0
      const onPart = (n: number) => {
        got += n
        setGraphLoading({ label: '加载图谱', done: got, total })
      }
      // 同一 token 下的 nodes / links 全部拉完才释放主进程缓存
      const [nodes, links] = await Promise.all([
        pullChunked<TermGraphNode>(meta.token, 'nodes', onPart),
        pullChunked<TermGraphLink>(meta.token, 'links', onPart),
      ])
      void window.api.terms.pullRelease(meta.token)
      setGraph({
        nodes, links, categories: meta.categories, stats: meta.stats,
        truncated: meta.truncated,
      })
      setGraphLoading(null)

      const occMeta = unwrap(om)
      const occRows = await pullChunked<TermOccurrence>(occMeta.token, 'items')
      void window.api.terms.pullRelease(occMeta.token)
      setOccurrences(occRows)
      setOccMeta({ count: occMeta.count, docs: occMeta.docs, capped: occMeta.capped })
    } catch (error) {
      notify(errorMessage(error), 'err')
      setGraphLoading(null)
    }
  }

  // 先拉知识库列表：默认选中第一个库（而非「全部」），范围确定后再加载图谱
  useEffect(() => {
    void (async () => {
      try {
        const list = unwrap(await api.kb.list())
        setKbs(list)
        // 默认按第一个知识库显示；用户之后可手动切回「全部知识库」
        if (list.length > 0) setGraphKb(list[0].id)
      } catch (error) {
        notify(errorMessage(error), 'err')
      } finally {
        setGraphKbReady(true)
      }
    })()
  }, [])
  useEffect(() => { if (graphKbReady) void load() }, [graphKb, graphKbReady])

  // 订阅主进程的重建出处进度（terms:progress）
  useEffect(() => api.terms.onScanProgress(setScanProgress), [])

  const stats = useMemo(() => ({
    total: terms.length,
    system: terms.filter((t) => t.dictionary === 'system').length,
    user: terms.filter((t) => t.dictionary === 'user').length,
    // 出处总数 / 覆盖文档数用主进程聚合口径：本地缓存大库时会截断，不能拿它算统计
    occurrences: occMeta?.count ?? 0,
    docs: occMeta?.docs ?? 0,
    icons: terms.filter((t) => t.icon).length,
  }), [terms, occMeta])

  const filtered = useMemo(() => terms.filter((t) => {
    const q = query.trim().toLowerCase()
    if (t.dictionary !== dictionary) return false
    if (q && !t.term.includes(q) && !t.label.toLowerCase().includes(q) && !t.note.toLowerCase().includes(q)) return false
    if (categoryFilter !== 'all' && t.category !== categoryFilter) return false
    if (onlyIcons && !t.icon) return false
    return true
  }).sort((a, b) => b.docCount - a.docCount || a.term.localeCompare(b.term)),
  [terms, dictionary, query, categoryFilter, onlyIcons])

  const detailTerm = terms.find((t) => t.label === detailTitle)

  /** 分页：页码随筛选条件重置，筛选变化后不会停在一个不存在的页上 */
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pageCount)
  const paged = useMemo(
    () => filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [filtered, currentPage, pageSize],
  )
  useEffect(() => { setPage(1) }, [dictionary, query, categoryFilter, onlyIcons, pageSize])
  // 翻页后回到表格顶部，否则停在上页滚动位置会看不到新一页的开头
  useEffect(() => { tableScrollRef.current?.scrollTo({ top: 0 }) }, [currentPage, pageSize])

  /** 无出处的词条数（= 词典总数 − 图谱里已有的词节点），用于开关提示 */
  const isolatedCount = useMemo(() => {
    const linked = new Set(graph.nodes.filter((n) => n.kind === 'term').map((n) => n.id))
    return terms.reduce((n, t) => (linked.has(`term:${t.id}`) ? n : n + 1), 0)
  }, [graph, terms])

  /**
   * 图谱数据：默认只画有出处的词；打开「所有词典」后把无出处的词也补成孤立节点。
   * 孤立词只加节点不加连线，布局与渲染压力集中在节点数上（组件侧对大图做了保护）。
   */
  const displayGraph = useMemo<TermGraph>(() => {
    if (!showAllTerms || !terms.length) return graph
    const linked = new Set(graph.nodes.filter((n) => n.kind === 'term').map((n) => n.id))
    const extra: TermGraphNode[] = []
    for (const t of terms) {
      const id = `term:${t.id}`
      if (linked.has(id)) continue
      extra.push({
        id, name: t.label, kind: 'term',
        category: t.dictionary === 'user' ? 1 : 0,
        value: 0, symbolSize: 12,
        dictionary: t.dictionary, categoryName: t.category, docCount: 0,
        icon: t.icon || undefined,
      })
    }
    if (!extra.length) return graph
    return {
      nodes: [...graph.nodes, ...extra],
      links: graph.links,
      categories: graph.categories,
      stats: { ...graph.stats, terms: graph.stats.terms + extra.length },
      truncated: graph.truncated,
    }
  }, [graph, terms, showAllTerms])

  async function openDataDir() {
    try { unwrap(await api.app.openDataDir()); notify('已在文件管理器中定位 indekkusu.db', 'ok') }
    catch (error) { notify(errorMessage(error), 'err') }
  }

  async function copyPath() {
    if (!dbInfo) return
    try { await navigator.clipboard.writeText(dbInfo.path); notify('数据库路径已复制', 'ok') }
    catch (error) { notify(errorMessage(error), 'err') }
  }

  async function scan() {
    setBusy(true)
    setScanProgress(null)
    try {
      const r: TermScanResult = unwrap(await api.terms.scan())
      notify(`出处重建完成：${r.documents} 个文档、${r.occurrences} 条出处`, 'ok')
      await load()
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setBusy(false); setScanProgress(null) }
  }

  async function removeTerm(t: TermEntry) {
    try {
      await unwrap(await api.terms.remove(t.id))
      notify(`已从用户词典删除「${t.label}」及其出处`)
      if (detailTitle === t.label) setDetail(null)
      await load()
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function saveEdit() {
    if (!editing) return
    if (!editing.term.trim()) { notify('词条不能为空', 'err'); return }
    try {
      await unwrap(await api.terms.save({
        id: editing.id, term: editing.term.trim(), label: editing.label.trim() || editing.term.trim(),
        category: editing.category, note: editing.note,
      }))
      notify(editing.id ? '用户词典词条已更新' : '已补录词条并加入分词表')
      setEditing(null)
      await load()
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function exportFile() {
    try {
      const p = unwrap(await api.terms.exportFile())
      notify(p ? `用户词典已导出到 ${p}` : '已取消导出')
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function importFile() {
    try {
      const r = unwrap(await api.terms.importFile())
      if (!r) { notify('已取消导入'); return }
      notify(`导入完成：新增 ${r.added}、跳过 ${r.skipped}（已有词不覆盖）`)
      await load()
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function showTermDetail(t: TermEntry) {
    setDetailTitle(t.label)
    setPickedNode(null)
    setView('table')
    // 大库时本地出处缓存是按词频截断的子集，词条详情必须按需查询单词条
    try { setDetail(unwrap(await api.terms.occurrences(t.id))) }
    catch (error) { notify(errorMessage(error), 'err') }
  }

  async function onPickNode(node: TermGraphNode) {
    setPickedNode(node)
    setDetailTitle(node.name)
    if (node.kind === 'term') {
      const id = node.id.replace('term:', '')
      try { setDetail(unwrap(await api.terms.occurrences(id))) }
      catch (error) { notify(errorMessage(error), 'err') }
      return
    }
    // 工程 / 文档详情用本地缓存过滤（截断时为词频 Top 子集，界面已提示）
    if (node.kind === 'project') {
      const id = node.id.replace('project:', '')
      setDetail(occurrences.filter((o) => o.kbId === id))
    } else {
      const id = node.id.replace('doc:', '')
      setDetail(occurrences.filter((o) => o.documentId === id))
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* 头部：统计 + 主操作 */}
      <div className="flex shrink-0 items-center gap-3">
        <div className="flex items-center gap-2">
          <BookMarked className="size-4 text-primary" />
          <h1 className="text-sm font-semibold">知识图谱</h1>
          <span className="text-[10px] text-muted-foreground">分词表 · 出处地图</span>
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <Button size="sm" className="h-8 text-[11px]" onClick={() => void scan()} disabled={busy} title="按整本词典重新匹配所有知识库分块，重建出处（不会新增词条）">
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <ScanSearch className="size-3.5" />}重建出处
          </Button>
          <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => void importFile()} title="从 JSON 合并到用户词典（只新增不覆盖）"><Upload className="size-3.5" />导入</Button>
          <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => void exportFile()} title="导出用户词典为 JSON"><Download className="size-3.5" />导出</Button>
          <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => setEditing({ term: '', label: '', category: 'other', note: '' })} title="在用户词典里补录词条"><Plus className="size-3.5" />补录词条</Button>
          <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => void openDataDir()} title="在文件管理器中定位 SQLite 数据库文件"><FolderOpen className="size-3.5" />数据文件</Button>
        </div>
      </div>

      {/* 重建出处进度条：文档 / 分块多时扫描耗时明显，实时反馈避免「卡住」观感 */}
      {busy && scanProgress && (() => {
        const p = scanProgress
        const stageText = p.stage === 'load' ? `载入知识库分块 ${p.done} / ${p.total} 库`
          : p.stage === 'match' ? `词典匹配分块 ${p.done} / ${p.total}`
          : `写回出处 ${p.done} / ${p.total}`
        const percent = p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null
        return (
          <div className="flex shrink-0 items-center gap-3 rounded-lg border border-primary/30 bg-primary/8 px-3 py-2">
            <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
            <span className="shrink-0 text-[11px] font-medium text-foreground">正在重建出处</span>
            <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
              {percent !== null ? (
                <div className="h-full rounded-full bg-primary transition-[width] duration-150" style={{ width: `${percent}%` }} />
              ) : (
                <div className="h-full w-1/3 animate-pulse rounded-full bg-primary/60" />
              )}
            </div>
            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
              {stageText}{percent !== null ? ` · ${percent}%` : ''}
            </span>
          </div>
        )
      })()}

      {/* 图谱 / 出处分块加载进度条：数据大时逐块拉取，实时反馈避免「卡住」观感 */}
      {graphLoading && (() => {
        const gl = graphLoading
        const percent = gl.total > 0 ? Math.min(100, Math.round((gl.done / gl.total) * 100)) : null
        return (
          <div className="flex shrink-0 items-center gap-3 rounded-lg border border-primary/30 bg-primary/8 px-3 py-2">
            <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
            <span className="shrink-0 text-[11px] font-medium text-foreground">正在{gl.label}</span>
            <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
              {percent !== null ? (
                <div className="h-full rounded-full bg-primary transition-[width] duration-150" style={{ width: `${percent}%` }} />
              ) : (
                <div className="h-full w-1/3 animate-pulse rounded-full bg-primary/60" />
              )}
            </div>
            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
              {gl.done} / {gl.total}{percent !== null ? ` · ${percent}%` : ''}
            </span>
          </div>
        )
      })()}

      <div className="grid shrink-0 grid-cols-6 gap-2">
        {[
          { label: '词条总数', value: stats.total, cls: 'text-foreground' },
          { label: '系统词典', value: stats.system, cls: 'text-sky-400' },
          { label: '用户词典', value: stats.user, cls: 'text-primary' },
          { label: '词条图标', value: stats.icons, cls: 'text-emerald-400' },
          { label: '出处记录', value: stats.occurrences, cls: 'text-foreground' },
          { label: '覆盖文档', value: stats.docs, cls: 'text-foreground' },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border border-border/60 bg-card/40 px-3 py-2">
            <div className="text-[9px] text-muted-foreground">{s.label}</div>
            <div className={cn('mt-0.5 text-lg font-semibold tabular-nums', s.cls)}>
              <RollingNumber value={s.value} />
            </div>
          </div>
        ))}
      </div>

      {/* <div className="flex shrink-0 flex-col gap-1.5">
        <div className="flex shrink-0 items-start gap-2 rounded-lg border border-border/50 bg-background/25 px-3 py-2 text-[10px] leading-relaxed text-muted-foreground">
          <Database className="mt-0.5 size-3 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <span>词条存 SQLite 的 <code className="text-foreground">terms</code> 表，<code className="text-foreground">dictionary='system'|'user'</code> 分两本：<b className="text-sky-400">系统词典</b>随应用版本升级同步（只读），<b className="text-primary">用户词典</b>由你自己维护，升级<b className="text-foreground">绝不会覆盖它</b>。不做自动发现；两本词典的全部词条都进入 MiniSearch 整词分词，「重建出处」只用词典去匹配知识库分块、不会新增词条。</span>
            <div className="mt-1 flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 text-[9px] text-muted-foreground/80">数据文件</span>
              <code className="min-w-0 truncate rounded bg-foreground/5 px-1.5 py-0.5 text-[10px] text-foreground" title={dbInfo?.path}>{dbInfo?.path ?? '读取中…'}</code>
              <button onClick={() => void copyPath()} className="flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[9px] text-primary hover:bg-primary/10" title="复制数据库完整路径"><Copy className="size-2.5" />复制</button>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-1.5 text-[10px] leading-relaxed text-amber-300/90">
          <CircleAlert className="mt-0.5 size-3 shrink-0" />
          <span>系统词典是开发者内置发布物：每次启动都会用随包内置库整文件覆盖到 <code>userData/lexicon/</code>，改它下次启动会被还原。自己的词请写进用户词典；用户库（此文件路径）不会被覆盖。直接改库请先完全退出应用，改完点「重建出处」。</span>
        </div>
      </div> */}

      {/* 主区：左（Tab 菜单：关系图谱 / 词典表）+ 右（出处详情） */}
      <div className="flex min-h-0 flex-1 gap-3">
        <Card className="flex min-w-0 flex-1 flex-col border-border/70 bg-card/40">
          <Tabs value={view} onValueChange={(v) => setView(v as View)} className="relative flex min-h-0 flex-1 flex-col">
            {/* 标签栏：两个平级页面，用菜单语义切换（而不是一个按钮来回换皮） */}
            <div className="flex shrink-0 items-center gap-2.5 border-b border-border/50 px-2.5 py-1.5">
              <TabsList className="h-8 bg-background/60 p-0.5">
                <TabsTrigger value="graph" className="h-7 gap-1.5 px-2.5 text-[11px]">
                  <Network className="size-3.5" />关系图谱
                </TabsTrigger>
                <TabsTrigger value="table" className="h-7 gap-1.5 px-2.5 text-[11px]">
                  <BookMarked className="size-3.5" />词典表
                </TabsTrigger>
              </TabsList>
              <span className="min-w-0 truncate text-[10px] text-muted-foreground">
                {view === 'graph' ? '词 ↔ 文档 ↔ 工程 的关系网络，点节点看它的出处' : '维护词条：搜索、筛选、编辑、导入导出'}
              </span>
            </div>

            {/* 关系图谱：forceMount 保持挂载，切到词典表再回来不用重新布局渲染 */}
            <TabsContent
              value="graph"
              forceMount
              className={cn(
                'mt-0 min-h-0 flex-1 flex-col',
                view === 'graph' ? 'flex' : 'pointer-events-none invisible absolute inset-0 flex',
              )}
            >
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-2.5 py-1.5">
                <div className="flex rounded-lg border border-border/60 bg-background/40 p-0.5" title="图谱节点范围：默认只画在文档里出现过（有出处）的词；切到「所有词典」会把词典里无出处的词也画成孤立节点">
                  <button onClick={() => setShowAllTerms(false)} className={cn('rounded-md px-2.5 py-1 text-[10px] transition-colors', !showAllTerms ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground')}>有关联节点</button>
                  <button onClick={() => setShowAllTerms(true)} className={cn('rounded-md px-2.5 py-1 text-[10px] transition-colors', showAllTerms ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground')}>所有词典</button>
                </div>
                <Select value={graphKb || '__all'} onValueChange={(v) => setGraphKb(v === '__all' ? '' : v)}>
                  <SelectTrigger className={cn(control, 'w-auto')} title="只看某个知识库"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all">全部知识库</SelectItem>
                    {kbs.map((k) => <SelectItem key={k.id} value={k.id}>{k.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Select value={layoutType} onValueChange={(v) => setLayoutType(v as GraphLayoutType)}>
                  <SelectTrigger className={cn(control, 'w-auto')} title={GRAPH_LAYOUT_MAP[layoutType].label}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {GRAPH_LAYOUT_GROUPS.map((group) => (
                      <SelectGroup key={group}>
                        <SelectLabel>{group}</SelectLabel>
                        {GRAPH_LAYOUTS.filter((l) => l.group === group).map((l) => (
                          <SelectItem key={l.type} value={l.type}>{l.label}</SelectItem>
                        ))}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={paletteName} onValueChange={(v) => setPaletteName(v as PaletteName)}>
                  <SelectTrigger className={cn(control, 'w-auto')} title="图谱配色"><SelectValue /></SelectTrigger>
                  <SelectContent>{(Object.keys(PALETTES) as PaletteName[]).map((p) => <SelectItem key={p} value={p}>{PALETTES[p].label}</SelectItem>)}</SelectContent>
                </Select>
                <span className="text-[10px] text-muted-foreground">{displayGraph.stats.terms} 词 · {displayGraph.stats.projects} 工程 · {displayGraph.stats.documents} 文档 · {displayGraph.stats.links} 连线</span>
                {displayGraph.truncated && (
                  <span className="text-[10px] text-amber-400" title="出处远多于渲染上限：已按词频优先保留最高频的词-文档关系，文档节点同样封顶，避免布局卡死。点词条看完整出处。">
                    关系过多（{displayGraph.truncated.from} 条），已按词频优先展示 {displayGraph.stats.links} 条
                  </span>
                )}
                {showAllTerms && isolatedCount > 0 && (
                  <span className="text-[10px] text-amber-400">含 {isolatedCount} 个无出处的词条（螺旋排在外圈、不画标签，悬停看名称）</span>
                )}
              </div>
              <div className="min-h-[420px] min-w-0 flex-1 p-2">
                <Suspense fallback={<div className="flex h-full min-h-[420px] items-center justify-center text-xs text-muted-foreground">图谱组件加载中…</div>}>
                  <TermGraphChart graph={displayGraph} theme={theme} paletteName={paletteName} layoutType={layoutType} onPick={onPickNode} />
                </Suspense>
              </div>
            </TabsContent>

            {/* 词典表 */}
            <TabsContent value="table" className="mt-0 flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-2.5 py-1.5">
                <div className="flex rounded-lg border border-border/60 bg-background/40 p-0.5" title="切换词典">
                  <button onClick={() => setDictionary('system')} className={cn('rounded-md px-2.5 py-1 text-[10px] transition-colors', dictionary === 'system' ? 'bg-sky-500/15 text-sky-400' : 'text-muted-foreground hover:text-foreground')}>系统词典（只读）</button>
                  <button onClick={() => setDictionary('user')} className={cn('rounded-md px-2.5 py-1 text-[10px] transition-colors', dictionary === 'user' ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground')}>用户词典</button>
                </div>
                <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索词 / 显示名 / 备注" className={cn(control, 'w-[190px]')} />
                <Select value={categoryFilter} onValueChange={(v) => setCategoryFilter(v as typeof categoryFilter)}>
                  <SelectTrigger className={cn(control, 'w-auto')} title="按词条类别筛选"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部类别</SelectItem>
                    {(Object.keys(CATEGORY_LABEL) as TermCategory[]).map((c) => <SelectItem key={c} value={c}>{CATEGORY_LABEL[c]}</SelectItem>)}
                  </SelectContent>
                </Select>
                <button onClick={() => setOnlyIcons((v) => !v)} className={cn('rounded-lg border px-2.5 py-1 text-[10px] transition-colors', onlyIcons ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400' : 'border-border/60 bg-background/40 text-muted-foreground hover:text-foreground')} title="只看带 Logo 的词条">
                  只看有图标
                </button>
                {dictionary === 'system' && <span className="text-[10px] text-sky-400">系统词典是开发者内置发布物、每次启动覆盖，只读；要加自己的词请切到「用户词典」</span>}
              </div>
              <div ref={tableScrollRef} className="min-h-0 flex-1 overflow-y-auto">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur">
                    <tr className="border-b border-border/60 text-[10px] text-muted-foreground">
                      <th className="px-2 py-2">词条</th>
                      <th className="px-2 py-2">类别</th>
                      <th className="px-2 py-2">词典</th>
                      <th className="px-2 py-2 text-right">出处文档</th>
                      <th className="px-2 py-2 text-right">提及</th>
                      <th className="px-2 py-2">备注</th>
                      <th className="px-2 py-2 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paged.map((t) => (
                      <tr key={t.id} className="border-b border-border/40 transition-colors hover:bg-accent/30">
                        <td className="px-2 py-1.5">
                          <div className="flex items-center gap-2">
                            <TermLogo term={t} />
                            <div className="min-w-0">
                              <button onClick={() => showTermDetail(t)} className="font-medium text-foreground hover:text-primary hover:underline" title="查看出处文档与路径">{t.label}</button>
                              <div className="text-[9px] text-muted-foreground">{t.term}</div>
                            </div>
                          </div>
                        </td>
                        <td className="px-2 py-1.5 text-muted-foreground">{CATEGORY_LABEL[t.category]}</td>
                        <td className="px-2 py-1.5"><DictionaryBadge dictionary={t.dictionary} /></td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{t.docCount}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">{t.hitCount}</td>
                        <td className="max-w-[180px] truncate px-2 py-1.5 text-[10px] text-muted-foreground" title={t.note}>{t.note || '—'}</td>
                        <td className="px-2 py-1.5">
                          <div className="flex items-center justify-end gap-0.5">
                            {t.dictionary === 'user' ? (
                              <>
                                <Button size="icon" variant="ghost" className="size-6" title="编辑" onClick={() => setEditing({ id: t.id, term: t.term, label: t.label, category: t.category, note: t.note })}><Pencil className="size-3" /></Button>
                                <Button size="icon" variant="ghost" className="size-6" title="删除词条及出处" onClick={() => void removeTerm(t)}><Trash2 className="size-3 text-destructive" /></Button>
                              </>
                            ) : <span className="text-[9px] text-muted-foreground/70">只读</span>}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {filtered.length === 0 && (
                      <tr><td colSpan={7} className="px-3 py-10 text-center text-[11px] text-muted-foreground">这本词典还没有词条，试试放宽筛选或用「补录词条」/「导入」</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              {/* 分页条：数据已在内存里，这里只是切片渲染，不额外发请求 */}
              <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/50 px-2.5 py-1.5 text-[10px] text-muted-foreground">
                <span className="tabular-nums">
                  第 {filtered.length ? (currentPage - 1) * pageSize + 1 : 0}–{Math.min(currentPage * pageSize, filtered.length)} 条 / 共 {filtered.length} 条
                </span>
                <div className="ml-auto flex items-center gap-1">
                  <button onClick={() => setPage(1)} disabled={currentPage <= 1} className="h-6 rounded border border-border/60 px-1.5 transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-40" title="第一页">«</button>
                  <button onClick={() => setPage(currentPage - 1)} disabled={currentPage <= 1} className="h-6 rounded border border-border/60 px-1.5 transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-40">上一页</button>
                  <Select value={String(currentPage)} onValueChange={(v) => setPage(Number(v))}>
                    <SelectTrigger className="h-6 w-auto rounded border border-border/60 bg-transparent px-1 text-[10px]" title="跳到指定页"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: pageCount }, (_, i) => i + 1).map((n) => (
                        <SelectItem key={n} value={String(n)}>第 {n} 页</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="tabular-nums">/ {pageCount} 页</span>
                  <button onClick={() => setPage(currentPage + 1)} disabled={currentPage >= pageCount} className="h-6 rounded border border-border/60 px-1.5 transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-40">下一页</button>
                  <button onClick={() => setPage(pageCount)} disabled={currentPage >= pageCount} className="h-6 rounded border border-border/60 px-1.5 transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-40" title="最后一页">»</button>
                  <Select value={String(pageSize)} onValueChange={(v) => setPageSize(Number(v))}>
                    <SelectTrigger className="ml-1 h-6 w-auto rounded border border-border/60 bg-transparent px-1 text-[10px]" title="每页条数"><SelectValue /></SelectTrigger>
                    <SelectContent>{[20, 50, 100, 200, 500].map((n) => <SelectItem key={n} value={String(n)}>{n} 条/页</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
            </TabsContent>
          </Tabs>
        </Card>

        {/* 右侧出处详情 */}
        <Card className="flex w-[330px] shrink-0 flex-col border-border/70 bg-card/40">
          <CardContent className="flex min-h-0 flex-1 flex-col p-3">
            <div className="mb-2 flex items-center gap-1.5 border-b border-border/50 pb-2">
              <MapPin className="size-3.5 text-primary" />
              <span className="text-[11px] font-semibold">出处详情</span>
              {detailTerm && <TermLogo term={detailTerm} size={24} />}
              {detailTitle && <Badge variant="outline" className="ml-auto max-w-[170px] truncate text-[9px]">{detailTitle}</Badge>}
            </div>
            {pickedNode && (
              <div className="mb-2 rounded-lg border border-primary/25 bg-primary/8 px-2.5 py-2 text-[10px] leading-relaxed">
                <div className="font-medium text-primary">
                  {pickedNode.kind === 'term' ? '术语节点' : pickedNode.kind === 'project' ? '工程节点' : '文档节点'} · {pickedNode.name}
                </div>
                {pickedNode.path && <div className="mt-1 break-all text-muted-foreground">{pickedNode.path}</div>}
                {pickedNode.kind === 'project' && (
                  <div className="mt-1 text-muted-foreground">{pickedNode.docCount ?? 0} 份文档 · {pickedNode.value ?? 0} 个词条</div>
                )}
              </div>
            )}
            {!detail && (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-[10px] leading-relaxed text-muted-foreground">
                <FileText className="size-8 text-muted-foreground/40" />
                <span>点击词条名称或图谱节点，查看它出现在哪些文档、路径与上下文片段</span>
                <div className="mt-2 space-y-1 text-left">
                  <div><span className="text-sky-400">●</span> 系统词典词</div>
                  <div><span className="text-primary">●</span> 用户词典词</div>
                  <div><span className="text-rose-400">●</span> 工程节点（知识库 / 仓库）</div>
                  <div><span className="text-emerald-400">●</span> 文档节点</div>
                </div>
              </div>
            )}
            {detail && (
              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
                <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>{detail.length} 处出处</span>
                  <button onClick={() => { setDetail(null); setPickedNode(null) }} className="hover:text-foreground">关闭</button>
                </div>
                {detail.length === 0 && (
                  <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/8 px-2.5 py-2 text-[10px] text-amber-300/90"><CircleAlert className="size-3" />暂无出处记录，点「重建出处」后生成</div>
                )}
                {detail.map((o) => (
                  <div key={o.id} className="rounded-lg border border-border/60 bg-background/40 p-2.5">
                    <div className="flex items-center gap-1.5">
                      <FileText className="size-3 shrink-0 text-primary" />
                      <span className="min-w-0 flex-1 truncate text-[11px] font-medium" title={o.documentName}>{o.documentName}</span>
                      <Badge variant="outline" className="shrink-0 text-[9px]">×{o.count}</Badge>
                    </div>
                    <div className="mt-1 flex items-center gap-1 text-[9px] text-muted-foreground"><Layers3 className="size-2.5" />{o.kbName}</div>
                    <div className="mt-1 break-all text-[9px] leading-relaxed text-primary/80" title={o.path}>
                      <MapPin className="mr-1 inline size-2.5" />{o.path}
                      {o.path.startsWith('http') && <ExternalLink className="ml-1 inline size-2.5" />}
                    </div>
                    <div className="mt-1.5 border-l-2 border-primary/30 pl-2 text-[10px] leading-relaxed text-muted-foreground">{o.snippet}</div>
                    <div className="mt-1 text-[9px] text-muted-foreground/70">段落 #{o.ordinal} · 词：{o.term}</div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 补录 / 编辑弹窗（始终写用户词典） */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => setEditing(null)}>
          <div className="surface w-[420px] rounded-xl border border-border/70 p-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center gap-2">
              <BookMarked className="size-4 text-primary" />
              <span className="text-sm font-semibold">{editing.id ? '编辑词条' : '补录词条'}</span>
              <DictionaryBadge dictionary="user" />
              <button className="ml-auto text-muted-foreground hover:text-foreground" onClick={() => setEditing(null)}><X className="size-4" /></button>
            </div>
            <div className="space-y-2.5">
              <div>
                <label className="mb-1 block text-[10px] text-muted-foreground">匹配词（小写规范化，必填）</label>
                <Input value={editing.term} onChange={(e) => setEditing({ ...editing, term: e.target.value })} placeholder="例如 hadoop / spring boot" className="h-8 text-xs" />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-muted-foreground">显示名</label>
                <Input value={editing.label} onChange={(e) => setEditing({ ...editing, label: e.target.value })} placeholder="留空则用匹配词" className="h-8 text-xs" />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-muted-foreground">类别</label>
                <Select value={editing.category} onValueChange={(v) => setEditing({ ...editing, category: v as TermCategory })}>
                  <SelectTrigger className={cn(control, 'w-full')}><SelectValue /></SelectTrigger>
                  <SelectContent>{(Object.keys(CATEGORY_LABEL) as TermCategory[]).map((c) => <SelectItem key={c} value={c}>{CATEGORY_LABEL[c]}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-muted-foreground">备注</label>
                <Input value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value })} placeholder="可选：用途、来源说明" className="h-8 text-xs" />
              </div>
              <p className="rounded-lg border border-border/50 bg-background/40 px-2.5 py-2 text-[10px] leading-relaxed text-muted-foreground">
                词条写入<b className="text-primary">用户词典</b>，保存后立即进入 MiniSearch 整词分词。系统词典由应用版本维护，不会被这里修改，也不会在升级时覆盖用户词典。
              </p>
            </div>
            <div className="mt-3 flex justify-end gap-2">
              <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => setEditing(null)}>取消</Button>
              <Button size="sm" className="h-8 text-[11px]" onClick={() => void saveEdit()}><Check className="size-3.5" />保存</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
