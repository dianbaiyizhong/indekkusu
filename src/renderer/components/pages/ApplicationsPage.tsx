/**
 * 【应用分析】页：扫描本机已安装应用 → 本机使用统计与真实图标 → 联网检索 + 大模型分析
 * → 作用/类型/同类替代推荐；开源软件标记 GitHub 地址与真实 star 数；分析结果落库缓存。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Boxes, RefreshCw, Play, Square, Trash2, Search, Star, GitBranch, Package,
  ExternalLink, Loader2, Sparkles, Cpu, Layers, CircleAlert, Check, Info, ChevronDown, ChevronRight,
  Activity, Clock3, MousePointerClick, CalendarDays, Timer, MoreHorizontal, ArrowRight,
  Image as ImageIcon, Cloud, LayoutList,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Button } from '@/renderer/components/ui/button'
import { Badge } from '@/renderer/components/ui/badge'
import { Card } from '@/renderer/components/ui/card'
import { UsageInsights } from '@/renderer/components/charts/UsageInsights'
import { api, errorMessage, unwrap } from '../../api'
import type { AppAnalysis, AppAnalyzeProgress, AppUsage, InstalledApp, ModelConfig, UsageCapabilities } from '@/shared/types'

type SortKey = 'name' | 'count' | 'recent' | 'duration'
type AnalyzeScope = 'missing' | 'all' | 'current'
type StepState = 'done' | 'running' | 'pending'

interface Props { notify: (msg: string, kind?: 'ok' | 'err') => void }

function fmtStars(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

function fmtCount(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

function fmtDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || sec <= 0) return '—'
  if (sec < 60) return `${Math.round(sec)} 秒`
  if (sec < 3600) return `${Math.round(sec / 60)} 分钟`
  return `${(sec / 3600).toFixed(1)} 小时`
}

function fmtRelative(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const days = Math.floor((Date.now() - d.getTime()) / 86400000)
  if (days <= 0) return '今天'
  if (days === 1) return '昨天'
  if (days < 30) return `${days} 天前`
  return d.toLocaleDateString('zh-CN')
}

function withinDays(iso: string | null | undefined, days: number): boolean {
  return !!iso && Date.now() - new Date(iso).getTime() <= days * 86400000
}

function GithubLink({ url, stars, compact }: { url: string; stars?: number | null; compact?: boolean }) {
  if (!url) return null
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/8 text-primary transition-colors hover:bg-primary/18',
        compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2.5 py-1.5 text-[11px]',
      )}
      title={url}
    >
      <GitBranch className={compact ? 'size-3' : 'size-3.5'} />
      <span className="max-w-[190px] truncate">{url.replace(/^https?:\/\/github\.com\//, '')}</span>
      {stars !== undefined && (
        <span className="flex items-center gap-0.5 border-l border-primary/25 pl-1.5 font-semibold tabular-nums">
          <Star className={compact ? 'size-2.5' : 'size-3'} />{fmtStars(stars)}
        </span>
      )}
      {!compact && <ExternalLink className="size-3 opacity-60" />}
    </a>
  )
}

function UsageCell({ icon: Icon, label, value, title }: { icon: typeof Activity; label: string; value: string; title?: string }) {
  return (
    <div className="rounded-xl border border-border/60 bg-background/40 p-2.5" title={title}>
      <div className="mb-1 flex items-center gap-1 text-[10px] text-muted-foreground"><Icon className="size-3" />{label}</div>
      <div className="text-[13px] font-semibold tabular-nums">{value}</div>
    </div>
  )
}

/** 流程步骤：完成 / 进行中 / 待办三态，可点击跳到对应动作 */
function FlowStep({ index, title, hint, state, onClick }: {
  index: number; title: string; hint: string; state: StepState; onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors',
        state === 'running' ? 'border-primary/50 bg-primary/12'
          : state === 'done' ? 'border-primary/25 bg-primary/6 hover:bg-primary/12'
            : 'border-border/60 bg-background/30 hover:border-border',
      )}
    >
      <span className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold',
        state === 'done' ? 'bg-emerald-500/15 text-emerald-400'
          : state === 'running' ? 'bg-primary text-primary-foreground'
            : 'bg-muted text-muted-foreground',
      )}>
        {state === 'done' ? <Check className="size-3" /> : state === 'running' ? <Loader2 className="size-3 animate-spin" /> : index}
      </span>
      <span className="min-w-0">
        <span className={cn('block truncate text-[11px] font-medium', state === 'pending' && 'text-muted-foreground')}>{title}</span>
        <span className="block truncate text-[9px] text-muted-foreground">{hint}</span>
      </span>
    </button>
  )
}

export default function ApplicationsPage({ notify }: Props) {
  const [apps, setApps] = useState<InstalledApp[]>([])
  const [analyses, setAnalyses] = useState<Record<string, AppAnalysis>>({})
  const [models, setModels] = useState<ModelConfig[]>([])
  const [modelId, setModelId] = useState('')
  const [scanning, setScanning] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const [progress, setProgress] = useState<AppAnalyzeProgress | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('全部')
  const [sort, setSort] = useState<SortKey>('name')
  const [showSources, setShowSources] = useState(false)
  const [usage, setUsage] = useState<Record<string, AppUsage>>({})
  const [capabilities, setCapabilities] = useState<UsageCapabilities | null>(null)
  const [icons, setIcons] = useState<Record<string, string>>({})
  const [usageLoading, setUsageLoading] = useState(false)
  const [iconsPending, setIconsPending] = useState(false)
  /** 图标采集结束的反馈方式：首次加载静默，手动刷新才提示 */
  const iconRefreshRef = useRef(false)
  /** 使用数据与图标两路都结束后才算采集完成（图标改为流式逐条推送） */
  const extrasLoading = usageLoading || iconsPending
  const [dismissHint, setDismissHint] = useState(false)
  const [scope, setScope] = useState<AnalyzeScope>('missing')
  const [menuOpen, setMenuOpen] = useState(false)
  const [view, setView] = useState<'list' | 'insight'>('list')
  const modelSelectRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menuOpen])

  useEffect(() => {
    void (async () => {
      try {
        const [modelList, cached] = await Promise.all([api.models.list(), api.apps.cached()])
        const ms = unwrap(modelList)
        setModels(ms)
        setModelId(ms.find((m) => m.isActive)?.id ?? ms[0]?.id ?? '')
        const list = unwrap(cached)
        setAnalyses(Object.fromEntries(list.map((a) => [a.appId, a])))
      } catch (error) { notify(errorMessage(error), 'err') }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const offResult = api.apps.onResult((a) => setAnalyses((prev) => ({ ...prev, [a.appId]: a })))
    const offProgress = api.apps.onProgress((p) => setProgress(p))
    const offDone = api.apps.onDone((p) => {
      setAnalyzing(false)
      setProgress(null)
      notify(p.status === 'stopped' ? `已停止，完成 ${p.done}/${p.total} 个` : `分析完成：${p.done} 个应用`, 'ok')
    })
    const offError = api.apps.onError(({ message }) => notify(message, 'err'))
    const offIcon = api.apps.onIcon(({ appId, dataUrl }) => setIcons((prev) => ({ ...prev, [appId]: dataUrl })))
    const offIconsDone = api.apps.onIconsDone(({ total, error }) => {
      setIconsPending(false)
      if (error) { notify(`图标采集失败：${error}`, 'err'); return }
      if (iconRefreshRef.current) {
        iconRefreshRef.current = false
        notify(`应用图标已刷新（${total} 个）`, 'ok')
      }
    })
    return () => { offResult(); offProgress(); offDone(); offError(); offIcon(); offIconsDone() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** 使用统计与图标与扫描解耦：扫描结果一到就后台异步补齐，不阻塞列表显示。
   *  图标走流式：invoke 只启动任务，图标经 apps:icon 事件逐条到达（onIconsDone 收尾）。 */
  async function loadExtras(list: InstalledApp[]) {
    if (!list.length) return
    setUsageLoading(true)
    setIconsPending(true)
    try {
      const ur = unwrap(await api.apps.usage(list))
      setUsage(ur.usage)
      setCapabilities(ur.capabilities)
    } catch (error) { notify(`使用数据采集失败：${errorMessage(error)}`, 'err') }
    finally { setUsageLoading(false) }
    const ir = await api.apps.icons(list)
    if (!ir.ok) { setIconsPending(false); notify(`图标采集失败：${ir.error || '未知错误'}`, 'err') }
  }

  async function scan(silent = false) {
    if (scanning) return
    setScanning(true)
    try {
      const list = unwrap(await api.apps.scan())
      setApps(list)
      setSelectedId((prev) => prev && list.some((a) => a.id === prev) ? prev : (list[0]?.id ?? null))
      if (!silent) notify(`扫描到 ${list.length} 个已安装应用`, 'ok')
      void loadExtras(list)
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setScanning(false) }
  }

  // 首次进入页面自动扫描一次（system_profiler 可能耗时数秒，界面有明确状态提示）
  useEffect(() => { void scan(true) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  /** 三个入口统一走这里：待分析 / 全部重新分析 / 仅当前应用 */
  async function analyze(target: AnalyzeScope = scope) {
    if (!modelId) { notify('请先在「模型配置」页面添加一个模型', 'err'); return }
    const current = apps.find((a) => a.id === selectedId)
    const targets = target === 'missing'
      ? apps.filter((a) => !analyses[a.id] || analyses[a.id].error)
      : target === 'current' ? (current ? [current] : []) : apps
    if (!targets.length) {
      notify(target === 'missing' ? '所有应用都已分析，可在「分析范围」中选择重新分析' : '请先扫描本机应用', 'err')
      return
    }
    try {
      unwrap(await api.apps.analyze({ apps: targets, modelId, force: target !== 'missing' }))
      setAnalyzing(true)
      setMenuOpen(false)
      setProgress({ done: 0, total: targets.length, current: targets[0].name, status: 'running' })
      notify(`开始分析 ${targets.length} 个应用`, 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function stop() {
    try { unwrap(await api.apps.stop()); notify('正在停止…', 'ok') }
    catch (error) { notify(errorMessage(error), 'err') }
  }

  async function clearCache() {
    try {
      unwrap(await api.apps.clearCache())
      setAnalyses({})
      setMenuOpen(false)
      notify('分析缓存已清空', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function refreshIcons() {
    setMenuOpen(false)
    try {
      unwrap(await api.apps.clearIcons())
      setIcons({})
      iconRefreshRef.current = true
      setIconsPending(true)
      const ir = await api.apps.icons(apps, true)
      if (!ir.ok) {
        iconRefreshRef.current = false
        setIconsPending(false)
        notify(`图标采集失败：${ir.error || '未知错误'}`, 'err')
      }
      // 成功的结束反馈由 onIconsDone 统一给出
    } catch (error) {
      iconRefreshRef.current = false
      setIconsPending(false)
      notify(errorMessage(error), 'err')
    }
  }

  const categories = useMemo(() => {
    const set = new Set<string>()
    for (const a of Object.values(analyses)) if (a.category && a.category !== '分析失败' && a.category !== '未分类') set.add(a.category)
    return ['全部', '未分析', '开源', '常用', '近 7 天', ...[...set].sort()]
  }, [analyses])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = apps.filter((app) => {
      const a = analyses[app.id]
      const u = usage[app.id]
      if (q && !`${app.name} ${app.publisher} ${a?.category ?? ''}`.toLowerCase().includes(q)) return false
      if (category === '未分析' && a && !a.error) return false
      if (category === '开源' && !a?.githubUrl) return false
      if (category === '常用' && !(u?.launchCount && u.launchCount >= 100)) return false
      if (category === '近 7 天' && !withinDays(u?.lastUsedAt, 7)) return false
      if (!['全部', '未分析', '开源', '常用', '近 7 天'].includes(category) && a?.category !== category) return false
      return true
    })
    if (sort !== 'name') {
      const val = (id: string, key: SortKey): number => {
        const u = usage[id]
        if (key === 'count') return u?.launchCount ?? -1
        if (key === 'duration') return u?.usageSeconds ?? -1
        return u?.lastUsedAt ? new Date(u.lastUsedAt).getTime() : 0
      }
      list.sort((a, b) => val(b.id, sort) - val(a.id, sort))
    }
    return list
  }, [apps, analyses, usage, query, category, sort])

  const selected = apps.find((a) => a.id === selectedId) ?? null
  const detail = selectedId ? analyses[selectedId] : undefined
  const activeModel = models.find((m) => m.id === modelId)
  const analyzedCount = apps.filter((a) => analyses[a.id] && !analyses[a.id].error).length
  const openSourceCount = Object.values(analyses).filter((a) => a.githubUrl).length
  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0
  const usageList = Object.values(usage)
  const usedCount = usageList.filter((u) => u.launchCount !== null).length
  const totalLaunches = usageList.reduce((s, u) => s + (u.launchCount ?? 0), 0)
  const totalHours = usageList.reduce((s, u) => s + (u.usageSeconds ?? 0), 0) / 3600
  const selectedUsage = selectedId ? usage[selectedId] : undefined

  const missing = apps.filter((a) => !analyses[a.id] || analyses[a.id].error)
  const scopeCount = scope === 'missing' ? missing.length : scope === 'current' ? (selected ? 1 : 0) : apps.length
  const canAnalyze = !!modelId && scopeCount > 0 && !scanning && !analyzing
  const statusText = scanning ? '正在扫描' : analyzing ? '分析中' : extrasLoading ? '采集中' : '就绪'
  const step1: StepState = scanning ? 'running' : apps.length ? 'done' : 'pending'
  const step2: StepState = modelId ? 'done' : 'pending'
  const step3: StepState = analyzing ? 'running' : analyzedCount > 0 ? 'done' : 'pending'
  const stepHints = [
    scanning ? '扫描中…' : apps.length ? `${apps.length} 个应用` : '未扫描',
    modelId ? (activeModel?.name ?? '已选择') : '请选择一个模型',
    analyzing ? `${progress?.done ?? 0}/${progress?.total ?? scopeCount} 个`
      : analyzedCount ? `已分析 ${analyzedCount}/${apps.length}` : `待分析 ${missing.length} 个`,
  ]

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* 标题 + 三步流程（可点击跳到对应动作）+ 次要操作收纳 */}
      <div className="flex shrink-0 items-center gap-3">
        <Boxes className="size-[18px] text-primary" />
        <h2 className="shrink-0 text-base font-semibold">应用分析</h2>
        <span className={cn(
          'shrink-0 rounded-full border px-2 py-0.5 text-[10px]',
          scanning || analyzing || extrasLoading ? 'border-primary/40 bg-primary/10 text-primary' : 'border-border/60 text-muted-foreground',
        )}>{statusText}</span>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <FlowStep index={1} title="扫描本机应用" hint={stepHints[0]} state={step1} onClick={() => { if (!scanning) void scan() }} />
          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground/50" />
          <FlowStep index={2} title="选择分析模型" hint={stepHints[1]} state={step2} onClick={() => modelSelectRef.current?.focus()} />
          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground/50" />
          <FlowStep index={3} title="分析并查看" hint={stepHints[2]} state={step3} onClick={() => { if (canAnalyze) void analyze() }} />
        </div>
        <div className="relative shrink-0" ref={menuRef}>
          <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => setMenuOpen((v) => !v)} title="更多操作">
            <MoreHorizontal className="size-3.5" />更多
          </Button>
          {menuOpen && (
            <div className="surface absolute right-0 top-9 z-40 w-[190px] overflow-hidden rounded-xl border border-border/70">
              {([
                { icon: RefreshCw, label: '重新扫描本机应用', disabled: scanning || analyzing, action: () => { setMenuOpen(false); void scan() } },
                { icon: ImageIcon, label: '刷新应用图标', disabled: !apps.length, action: () => void refreshIcons() },
                { icon: Trash2, label: '清空分析缓存', disabled: analyzing, action: () => void clearCache() },
              ]).map((item) => (
                <button
                  key={item.label}
                  disabled={item.disabled}
                  onClick={item.action}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-[11px] transition-colors hover:bg-accent/50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <item.icon className="size-3.5 text-muted-foreground" />{item.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 主操作条：模型 + 范围 + 唯一主按钮；分析中就地显示进度 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-card/40 px-3 py-2">
        <span className="shrink-0 text-[10px] text-muted-foreground">分析模型</span>
        <Select value={modelId || '__none'} onValueChange={(v) => setModelId(v === '__none' ? '' : v)}>
          <SelectTrigger ref={modelSelectRef} className="h-7 max-w-[150px] w-auto rounded-lg border border-border/70 bg-transparent px-2 text-[11px]" title="分析使用的模型"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__none">选择模型</SelectItem>
            {models.map((m) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <span className="ml-1 shrink-0 text-[10px] text-muted-foreground">分析范围</span>
        <Select value={scope} onValueChange={(v) => setScope(v as AnalyzeScope)}>
          <SelectTrigger className="h-7 max-w-[210px] w-auto rounded-lg border border-border/70 bg-transparent px-2 text-[11px]" title="本次分析覆盖哪些应用"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="missing">待分析的应用（{missing.length}）</SelectItem>
            <SelectItem value="all">全部应用（{apps.length}，重新分析）</SelectItem>
            {selected && <SelectItem value="current">仅当前应用（{selected.name}）</SelectItem>}
          </SelectContent>
        </Select>
        {analyzing ? (
          <div className="flex min-w-0 flex-1 items-center gap-2 px-2">
            <Loader2 className="size-3 shrink-0 animate-spin text-primary" />
            <span className="max-w-[150px] shrink-0 truncate text-[10px] text-primary">{progress?.current || '准备中…'}</span>
            <div className="h-1.5 min-w-[60px] flex-1 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
            </div>
            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">{progress?.done ?? 0}/{progress?.total ?? 0} · {pct}%</span>
          </div>
        ) : (
          <div className="min-w-0 flex-1 truncate px-2 text-[10px] text-muted-foreground">
            {!modelId ? '请先在「模型配置」页添加一个模型'
              : scope === 'missing' && missing.length === 0 ? '所有应用都已分析；切换「分析范围」可重新分析'
                : scope === 'all' ? `忽略缓存，用 ${activeModel?.name ?? '所选模型'} 重新分析全部 ${apps.length} 个应用`
                  : scope === 'current' ? `仅重新分析当前选中的 ${selected?.name ?? '应用'}`
                    : `由 ${activeModel?.name ?? '所选模型'} 逐个联网检索并分析，已有结果直接读取缓存`}
          </div>
        )}
        {analyzing ? (
          <Button size="sm" variant="destructive" className="h-8 shrink-0 text-[11px]" onClick={() => void stop()}>
            <Square className="size-3" />停止分析
          </Button>
        ) : (
          <Button size="sm" className="h-8 shrink-0 text-[11px]" onClick={() => void analyze()} disabled={!canAnalyze} title="按所选范围开始分析">
            <Play className="size-3.5" />开始分析
            {scopeCount > 0 && <span className="ml-1 rounded bg-primary-foreground/20 px-1.5 py-0.5 text-[10px] tabular-nums">{scopeCount}</span>}
          </Button>
        )}
      </div>

      {/* 本机使用概览 */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border/60 bg-card/40 px-3 py-2 text-[11px]">
        <span className="flex items-center gap-1.5 font-medium text-foreground"><Activity className="size-3.5 text-primary" />本机使用概览</span>
        <span className="text-muted-foreground">有记录 <b className="font-semibold text-foreground">{usedCount}</b> 个</span>
        <span className="text-muted-foreground">累计使用 <b className="font-semibold text-foreground">{fmtCount(totalLaunches)}</b> 次</span>
        <span className="text-muted-foreground">前台时长 <b className="font-semibold text-foreground">{totalHours > 0 ? `${totalHours.toFixed(1)} 小时` : '—'}</b></span>
        <span className="text-muted-foreground">图标 <b className="font-semibold text-foreground">{Object.keys(icons).length}</b> 个</span>
        {extrasLoading && <span className="flex items-center gap-1 text-primary"><Loader2 className="size-3 animate-spin" />正在采集使用数据与图标…</span>}
        {!extrasLoading && capabilities && (
          <span className="text-muted-foreground/70">
            数据源：{[
              capabilities.spotlight ? 'Spotlight 元数据' : '',
              capabilities.knowledge ? '系统使用事件' : '',
              capabilities.userAssist ? '系统使用记录' : '',
            ].filter(Boolean).join(' + ') || '不可用'}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5 rounded-lg border border-border/70 bg-background/40 p-0.5" title="切换查看方式">
          <button
            onClick={() => setView('list')}
            className={cn(
              'flex items-center gap-1 rounded-md px-2 py-1 text-[10px] transition-colors',
              view === 'list' ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <LayoutList className="size-3" />应用清单
          </button>
          <button
            onClick={() => setView('insight')}
            className={cn(
              'flex items-center gap-1 rounded-md px-2 py-1 text-[10px] transition-colors',
              view === 'insight' ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Cloud className="size-3" />使用洞察
          </button>
        </div>
      </div>

      {capabilities?.hint && !dismissHint && (
        <div className="flex shrink-0 items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[10px] leading-relaxed text-amber-300/90">
          <Info className="mt-0.5 size-3 shrink-0" />
          <span className="flex-1">{capabilities.hint}</span>
          <button className="shrink-0 opacity-60 hover:opacity-100" onClick={() => setDismissHint(true)} title="不再提示">×</button>
        </div>
      )}

      {view === 'list' ? (
      <div className="flex min-h-0 flex-1 gap-4">
        {/* 应用列表 */}
        <Card className="flex w-[340px] shrink-0 flex-col overflow-hidden border-border/70 bg-card/50">
          <div className="shrink-0 space-y-2.5 border-b border-border/60 p-3">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>共 {apps.length} 个应用</span>
              <span>已分析 {analyzedCount} · 开源 {openSourceCount}</span>
            </div>
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索应用 / 发布者 / 类型"
                className="h-8 w-full rounded-lg border border-border/70 bg-transparent pl-8 pr-2 text-[11px] outline-none focus:border-primary/50"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-[10px] text-muted-foreground">排序</span>
              <Select value={sort} onValueChange={(v) => setSort(v as SortKey)}>
                <SelectTrigger className="h-7 min-w-0 flex-1 rounded-lg border border-border/70 bg-transparent px-2 text-[10px]" title="按本机使用数据排序"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="name">名称（默认）</SelectItem>
                  <SelectItem value="count">使用次数 ↓</SelectItem>
                  <SelectItem value="recent">最近使用 ↓</SelectItem>
                  <SelectItem value="duration">使用时长 ↓</SelectItem>
                </SelectContent>
              </Select>
              <span className="shrink-0 text-[10px] text-muted-foreground/70">{filtered.length} 项</span>
            </div>
            <div className="flex flex-wrap gap-1">
              {categories.map((c) => (
                <button
                  key={c}
                  onClick={() => setCategory(c)}
                  className={cn(
                    'rounded-full border px-2 py-0.5 text-[10px] transition-colors',
                    category === c ? 'border-primary/50 bg-primary/12 text-primary' : 'border-border/60 text-muted-foreground hover:text-foreground',
                  )}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
            {scanning && apps.length === 0 && (
              <div className="flex items-center justify-center gap-2 py-10 text-[11px] text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin text-primary" />正在读取本机应用列表…
              </div>
            )}
            {!scanning && apps.length === 0 && (
              <div className="rounded-lg border border-dashed border-border/70 p-5 text-center text-[11px] leading-relaxed text-muted-foreground">
                未读取到应用<br />点击「重新扫描」重试
              </div>
            )}
            {filtered.map((app) => {
              const a = analyses[app.id]
              const u = usage[app.id]
              const active = app.id === selectedId
              return (
                <button
                  key={app.id}
                  onClick={() => { setSelectedId(app.id); setShowSources(false) }}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-all',
                    active ? 'border-primary/50 bg-primary/10' : 'border-transparent hover:border-border/60 hover:bg-accent/30',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {icons[app.id] ? (
                      <img src={icons[app.id]} alt="" className="size-6 shrink-0 rounded-[6px]" />
                    ) : (
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-muted/50">
                        <Package className={cn('size-3.5', active ? 'text-primary' : 'text-muted-foreground')} />
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium">{app.name}</span>
                    {a?.error ? <CircleAlert className="size-3 shrink-0 text-destructive" />
                      : a ? <span className="size-1.5 shrink-0 rounded-full bg-emerald-400" />
                        : <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />}
                  </div>
                  <div className="flex flex-wrap items-center gap-1 pl-8">
                    {app.version && <span className="text-[9px] text-muted-foreground/70">v{app.version}</span>}
                    {a?.category && !a.error && <span className="rounded bg-muted/60 px-1.5 py-0.5 text-[9px] text-muted-foreground">{a.category}</span>}
                    {u?.launchCount !== null && u?.launchCount !== undefined && (
                      <span className="flex items-center gap-0.5 rounded bg-sky-500/12 px-1.5 py-0.5 text-[9px] text-sky-400" title={`累计使用 ${u.launchCount} 次`}>
                        <MousePointerClick className="size-2.5" />{fmtCount(u.launchCount)} 次
                      </span>
                    )}
                    {u?.lastUsedAt && <span className="text-[9px] text-muted-foreground/60" title={new Date(u.lastUsedAt).toLocaleString('zh-CN')}>{fmtRelative(u.lastUsedAt)}</span>}
                    {a?.githubUrl && (
                      <span className="flex items-center gap-0.5 rounded bg-primary/10 px-1.5 py-0.5 text-[9px] text-primary">
                        <Star className="size-2.5" />{fmtStars(a.stars)}
                      </span>
                    )}
                  </div>
                </button>
              )
            })}
            {apps.length > 0 && filtered.length === 0 && (
              <div className="p-5 text-center text-[11px] text-muted-foreground">没有符合条件的应用</div>
            )}
          </div>
        </Card>

        {/* 详情 */}
        <Card className="min-w-0 flex-1 overflow-y-auto border-border/70 bg-card/50">
          {!selected ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
              <div className="flex size-14 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10"><Boxes className="size-6 text-primary" /></div>
              <div className="text-sm font-semibold">选择一个应用查看分析</div>
              <div className="max-w-sm text-[11px] leading-relaxed text-muted-foreground">
                点击「分析未分析」批量跑一遍：会联网检索该软件的作用与类型，让大模型给出同类可替换软件，并为开源软件标记 GitHub 地址与 star 数。
              </div>
            </div>
          ) : (
            <div className="space-y-4 p-5">
              {/* 头部 */}
              <div className="flex items-start justify-between gap-3 border-b border-border/60 pb-4">
                <div className="flex min-w-0 items-start gap-3">
                  {icons[selected.id] ? (
                    <img src={icons[selected.id]} alt="" className="size-10 shrink-0 rounded-xl shadow-sm" />
                  ) : (
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border/60 bg-muted/40">
                      <Package className="size-5 text-muted-foreground" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-lg font-semibold">{selected.name}</h3>
                      {detail && !detail.error && <Badge variant="default">{detail.category}</Badge>}
                      {detail?.githubUrl && <Badge variant="success" className="gap-1"><GitBranch className="size-3" />开源</Badge>}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
                      {selected.version && <span>版本 {selected.version}</span>}
                      {selected.publisher && <span>发布者 {selected.publisher}</span>}
                      <span>平台 {selected.platform === 'darwin' ? 'macOS' : selected.platform === 'win32' ? 'Windows' : 'Linux'}</span>
                    </div>
                    {selected.path && <div className="mt-1 truncate text-[10px] text-muted-foreground/60" title={selected.path}>{selected.path}</div>}
                  </div>
                </div>
                <Button size="sm" variant="outline" className="h-8 shrink-0 text-[11px]" onClick={() => void analyze('current')} disabled={analyzing}>
                  {analyzing ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                  {detail && !detail.error ? '重新分析' : '分析此应用'}
                </Button>
              </div>

              {!detail ? (
                <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border/70 py-12 text-center">
                  <Info className="size-6 text-muted-foreground/60" />
                  <div className="text-xs font-medium">尚未分析</div>
                  <div className="max-w-md text-[11px] leading-relaxed text-muted-foreground">
                    分析会先用{activeModel?.name ?? '当前模型'}联网检索这个软件的资料，再给出作用、类型、同类替代推荐，以及开源仓库与 star 数。
                  </div>
                </div>
              ) : detail.error ? (
                <div className="rounded-xl border border-destructive/30 bg-destructive/8 p-4 text-[11px] text-destructive">
                  {detail.description}
                </div>
              ) : (
                <>
                  {/* 本机使用情况 */}
                  <div>
                    <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold">
                      <Activity className="size-3.5 text-primary" />本机使用情况
                      {selectedUsage?.sources?.length ? (
                        <span className="text-[10px] font-normal text-muted-foreground">
                          · {selectedUsage.sources.includes('spotlight') ? 'Spotlight 元数据' : ''}
                          {selectedUsage.sources.includes('knowledge') ? (selectedUsage.sources.includes('spotlight') ? ' + 系统使用事件' : '系统使用事件') : ''}
                          {selectedUsage.sources.includes('userassist') ? '系统使用记录' : ''}
                        </span>
                      ) : null}
                    </div>
                    {!selectedUsage ? (
                      <div className="rounded-xl border border-dashed border-border/70 p-3 text-center text-[11px] text-muted-foreground">
                        未检测到该应用的使用记录（macOS 需 Spotlight 已建立索引）
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                          <UsageCell icon={MousePointerClick} label="累计使用" value={`${fmtCount(selectedUsage.launchCount)} 次`} />
                          <UsageCell icon={Clock3} label="最后使用" value={fmtRelative(selectedUsage.lastUsedAt)} title={selectedUsage.lastUsedAt ? new Date(selectedUsage.lastUsedAt).toLocaleString('zh-CN') : undefined} />
                          <UsageCell icon={CalendarDays} label="活跃天数" value={selectedUsage.usedDays !== null ? `${selectedUsage.usedDays} 天` : '—'} />
                          <UsageCell icon={Timer} label="前台时长" value={fmtDuration(selectedUsage.usageSeconds)} />
                        </div>
                        {selectedUsage.sessions !== null && selectedUsage.sessions > 0 && (
                          <div className="mt-2 text-[10px] text-muted-foreground">
                            系统记录的会话数 <b className="font-semibold text-foreground">{selectedUsage.sessions}</b>
                            {selectedUsage.usageSeconds ? ` · 平均每次 ${fmtDuration(selectedUsage.usageSeconds / selectedUsage.sessions)}` : ''}
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {/* 概览卡 */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl border border-border/60 bg-background/40 p-3">
                      <div className="mb-1.5 flex items-center gap-1.5 text-[10px] text-muted-foreground"><Layers className="size-3" />软件类型</div>
                      <div className="text-sm font-semibold">{detail.category}</div>
                    </div>
                    <div className="rounded-xl border border-border/60 bg-background/40 p-3">
                      <div className="mb-1.5 flex items-center gap-1.5 text-[10px] text-muted-foreground"><GitBranch className="size-3" />开源仓库 / Star</div>
                      {detail.githubUrl ? (
                        <GithubLink url={detail.githubUrl} stars={detail.stars} />
                      ) : (
                        <div className="text-xs text-muted-foreground">未确认开源仓库</div>
                      )}
                      {detail.license && <div className="mt-1.5 text-[10px] text-muted-foreground">许可证 {detail.license}</div>}
                    </div>
                  </div>

                  {/* 作用 */}
                  <div>
                    <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold"><Sparkles className="size-3.5 text-primary" />作用与特点</div>
                    <p className="rounded-xl border border-border/60 bg-background/40 p-3.5 text-[12px] leading-[1.8] text-foreground/90">{detail.description}</p>
                  </div>

                  {/* 同类替换 */}
                  <div>
                    <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold"><Boxes className="size-3.5 text-primary" />同类可替换软件</div>
                    {detail.alternatives.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border/70 p-4 text-center text-[11px] text-muted-foreground">暂无推荐</div>
                    ) : (
                      <div className="grid gap-2 md:grid-cols-2">
                        {detail.alternatives.map((alt, i) => (
                          <div key={`${alt.name}-${i}`} className="rounded-xl border border-border/60 bg-background/40 p-3">
                            <div className="flex items-center gap-1.5">
                              <span className="min-w-0 flex-1 truncate text-[12px] font-semibold">{alt.name}</span>
                              {alt.openSource && <span className="shrink-0 rounded bg-emerald-500/12 px-1.5 py-0.5 text-[9px] text-emerald-400">开源</span>}
                            </div>
                            <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">{alt.reason}</p>
                            {alt.githubUrl && <div className="mt-2"><GithubLink url={alt.githubUrl} stars={alt.stars} compact /></div>}
                            {!alt.githubUrl && alt.license && <div className="mt-1.5 text-[10px] text-muted-foreground">{alt.license}</div>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 检索来源 */}
                  {detail.sources.length > 0 && (
                    <div>
                      <button onClick={() => setShowSources((v) => !v)} className="flex items-center gap-1.5 text-xs font-semibold hover:text-primary">
                        {showSources ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                        网络检索来源 · {detail.sources.length}
                      </button>
                      {showSources && (
                        <div className="mt-2 space-y-1">
                          {detail.sources.map((s, i) => (
                            <a key={`${s.url}-${i}`} href={s.url} target="_blank" rel="noopener noreferrer"
                              className="block rounded-lg border border-border/60 bg-background/40 px-3 py-2 transition-colors hover:border-primary/40">
                              <div className="flex items-center gap-1.5 text-[11px] font-medium"><ExternalLink className="size-3 text-primary" />{s.title}</div>
                              {s.snippet && <div className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-muted-foreground">{s.snippet}</div>}
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 分析元信息 */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-3 text-[10px] text-muted-foreground">
                    <span className="flex items-center gap-1"><Cpu className="size-3" />{detail.modelName || '未知模型'}</span>
                    <span className="flex items-center gap-1">
                      {detail.evidence === 'web' ? <Check className="size-3 text-emerald-400" /> : <Info className="size-3" />}
                      {detail.evidence === 'web' ? '含网络检索证据' : '网络检索未命中，基于模型知识'}
                    </span>
                    <span>{new Date(detail.analyzedAt).toLocaleString('zh-CN')}</span>
                  </div>
                </>
              )}
            </div>
          )}
        </Card>
      </div>
      ) : (
        <UsageInsights
          apps={apps}
          usage={usage}
          analyses={analyses}
          icons={icons}
          capabilities={capabilities}
          loading={extrasLoading || scanning}
          onPickApp={(id) => { setSelectedId(id); setShowSources(false); setView('list') }}
        />
      )}
    </div>
  )
}
