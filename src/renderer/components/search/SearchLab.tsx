/**
 * MiniSearch 检索交互层
 * - SearchHitList：可复用的命中片段列表（分数条 / 文档 / 段落 / 关键词高亮）
 * - SearchLab：知识库页的「检索测试」面板，展示索引状态、支持试搜、重建索引、一键去提问
 */
import { Fragment, useEffect, useState } from 'react'
import {
  Search, RefreshCw, Loader2, FileText, Database, Sparkles, Send, CircleAlert, Layers3,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useImeGuard } from '@/lib/ime'
import { Button } from '@/renderer/components/ui/button'
import { Badge } from '@/renderer/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Card, CardContent } from '@/renderer/components/ui/card'
import { api, errorMessage, unwrap } from '../../api'
import type { SearchHit, SearchIndexStatus } from '@/shared/types'

/** 从查询里提取用于高亮的词：中文连续段 + 英文/数字单词 */
export function extractTerms(query: string): string[] {
  const terms: string[] = []
  const re = /[\u3400-\u9fff]+|[a-z0-9_]+/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(query)) !== null) {
    const seg = m[0]
    if (seg.length >= 2) terms.push(seg.toLowerCase())
  }
  return [...new Set(terms)].sort((a, b) => b.length - a.length).slice(0, 12)
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const terms = extractTerms(query)
  if (!terms.length) return <>{text}</>
  const re = new RegExp(`(${terms.map(escapeRe).join('|')})`, 'gi')
  return (
    <>
      {text.split(re).map((part, i) => (
        terms.includes(part.toLowerCase())
          ? <mark key={i} className="rounded bg-primary/25 px-0.5 text-primary">{part}</mark>
          : <Fragment key={i}>{part}</Fragment>
      ))}
    </>
  )
}

export function SearchHitList({ hits, query, className }: { hits: SearchHit[]; query: string; className?: string }) {
  const max = Math.max(...hits.map((h) => h.score), 0.001)
  return (
    <div className={cn('space-y-2', className)}>
      {hits.map((h, i) => (
        <div key={`${h.id}-${i}`} className="rounded-lg border border-border/60 bg-background/40 p-3 transition-colors hover:border-primary/35">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex size-5 shrink-0 items-center justify-center rounded bg-primary/15 text-[10px] font-semibold text-primary">{i + 1}</span>
            <FileText className="size-3 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate text-[11px] font-medium">{h.documentName}</span>
            <span className="shrink-0 rounded bg-muted/60 px-1.5 py-0.5 text-[9px] text-muted-foreground">第 {h.ordinal + 1} 段</span>
            <span className="ml-auto shrink-0 text-[10px] font-semibold tabular-nums text-primary" title="MiniSearch 相关度分数">{h.score.toFixed(2)}</span>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted/70">
            <div className="h-full rounded-full bg-gradient-to-r from-primary/60 to-primary" style={{ width: `${Math.max(4, h.score / max * 100)}%` }} />
          </div>
          <p className="mt-2 line-clamp-4 text-[11px] leading-relaxed text-muted-foreground">
            <Highlighted text={h.content} query={query} />
          </p>
        </div>
      ))}
    </div>
  )
}

export function IndexStatusBar({
  status, busy, onRebuild, compact,
}: { status: SearchIndexStatus | null; busy?: boolean; onRebuild: () => void; compact?: boolean }) {
  const building = status?.building?.running ? status.building : null
  const pct = building && building.total > 0 ? Math.round((building.done / building.total) * 100) : 0
  // 向量阶段复用同一进度条（done 会从 0 重新爬升），标签区分让用户知道在算 embedding
  const phaseLabel = building?.phase === 'embedding' ? '向量索引' : '后台构建'
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border/60 bg-card/40 px-3 py-2', compact && 'px-2.5 py-1.5')}>
      <span className="flex items-center gap-1.5 text-[11px] font-medium"><Database className="size-3.5 text-primary" />MiniSearch 索引</span>
      {status?.loading
        ? <Badge variant="default" className="gap-1 text-[9px]"><Loader2 className="size-2.5 animate-spin" />磁盘读回中</Badge>
        : building
          ? <Badge variant="default" className="gap-1 text-[9px]"><Loader2 className="size-2.5 animate-spin" />{phaseLabel} {building.total > 0 ? `${pct}%（${building.done}/${building.total}）` : '启动中'}</Badge>
          : status?.indexed
            ? <Badge variant="success" className="gap-1 text-[9px]"><Sparkles className="size-2.5" />已就绪</Badge>
            : <Badge variant="outline" className="gap-1 text-[9px]"><CircleAlert className="size-2.5" />后台预热中</Badge>}
      <span className="text-[10px] text-muted-foreground">文档 <b className="text-foreground">{status?.documents ?? 0}</b></span>
      <span className="text-[10px] text-muted-foreground">分块 <b className="text-foreground">{status?.chunks ?? 0}</b></span>
      <span className="text-[10px] text-muted-foreground/80">{status?.tokenizer ?? '中文 2-gram + 英文单词'}</span>
      {!compact && <span className="text-[10px] text-muted-foreground/70">前缀匹配 · 模糊 0.15 · OR 合并</span>}
      <Button size="sm" variant="outline" className="ml-auto h-6 text-[10px]" onClick={onRebuild} disabled={busy || !!building} title={building ? '正在后台构建，无需手动重建' : '丢弃内存索引并从分块表重建'}>
        {busy || building ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}重建索引
      </Button>
    </div>
  )
}

interface Props {
  kbId: string
  kbName: string
  notify: (msg: string, kind?: 'ok' | 'err') => void
  onAsk: (question: string) => void
}

export default function SearchLab({ kbId, kbName, notify, onAsk }: Props) {
  const [status, setStatus] = useState<SearchIndexStatus | null>(null)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(6)
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searched, setSearched] = useState(false)
  const [searching, setSearching] = useState(false)
  const [rebuilding, setRebuilding] = useState(false)
  const ime = useImeGuard()

  useEffect(() => {
    setHits([]); setSearched(false)
    void api.search.status(kbId).then((r) => { if (r.ok && r.data) setStatus(r.data) }).catch(() => {})
  }, [kbId])

  // 磁盘读回 / 后台构建期间轮询进度，结束后自动变「已就绪」
  const building = status?.building?.running ?? false
  const loadingIndex = status?.loading ?? false
  useEffect(() => {
    if (!building && !loadingIndex) return
    const timer = setInterval(() => {
      void api.search.status(kbId).then((r) => { if (r.ok && r.data) setStatus(r.data) }).catch(() => {})
    }, 800)
    return () => clearInterval(timer)
  }, [kbId, building, loadingIndex])

  async function rebuild() {
    setRebuilding(true)
    try {
      setStatus(unwrap(await api.search.rebuild(kbId)))
      notify('索引后台重建已启动（异步分批，不影响其它操作）', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setRebuilding(false) }
  }

  async function runSearch(q = query) {
    if (ime.isComposingNow()) return
    const text = q.trim()
    if (!text) { notify('先输入要检索的词或问题', 'err'); return }
    setQuery(text)
    setSearching(true)
    try {
      setHits(unwrap(await api.search.query(kbId, text, limit)))
      setSearched(true)
      setStatus(unwrap(await api.search.status(kbId)))
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setSearching(false) }
  }

  const control = 'h-8 rounded-lg border border-border/70 bg-transparent px-2 text-[11px] text-foreground outline-none focus:border-primary/50'

  return (
    <div className="flex flex-col gap-3">
      {/* 第 1 层：索引可观测状态 */}
      <IndexStatusBar status={status} busy={rebuilding} onRebuild={() => void rebuild()} />
      <div className="flex items-start gap-2 rounded-lg border border-border/50 bg-background/25 px-3 py-2 text-[10px] leading-relaxed text-muted-foreground">
        <Layers3 className="mt-0.5 size-3 shrink-0 text-primary" />
        <span>导入文档会被切成 800 字（重叠 100 字）的分块写入本地数据库，并使该库的内存索引失效；首次检索或点击「重建索引」时，MiniSearch 会从分块表重新构建索引。问答走的正是下面这次检索的同一套结果。</span>
      </div>

      {/* 第 2 层：试搜输入 */}
      <Card className="border-border/70 bg-card/40">
        <CardContent className="space-y-2.5 p-3.5">
          <div className="flex items-center gap-2">
            <Search className="size-3.5 text-primary" />
            <span className="text-[11px] font-semibold">检索测试</span>
            <span className="text-[10px] text-muted-foreground">在「{kbName}」中验证 MiniSearch 会命中哪些片段</span>
          </div>
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <input
                value={query}
                {...ime.imeProps}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => { if (ime.shouldSubmitOnEnter(e)) void runSearch() }}
                placeholder="输入关键词或一句问题，例如：这个文档讲了什么"
                className={cn(control, 'h-9 w-full pl-3 pr-3')}
              />
            </div>
            <Select value={String(limit)} onValueChange={(v) => setLimit(Number(v))}>
              <SelectTrigger className={cn(control, 'w-auto')} title="返回条数"><SelectValue /></SelectTrigger>
              <SelectContent>{[3, 6, 10, 15].map((n) => <SelectItem key={n} value={String(n)}>Top {n}</SelectItem>)}</SelectContent>
            </Select>
            <Button size="sm" className="h-9 shrink-0 text-[11px]" onClick={() => void runSearch()} disabled={searching || !query.trim()}>
              {searching ? <Loader2 className="size-3.5 animate-spin" /> : <Search className="size-3.5" />}检索
            </Button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {['这个文档讲了什么', '架构设计', '使用方法', '配置'].map((q) => (
              <button key={q} onClick={() => void runSearch(q)} className="rounded-full border border-border/60 px-2 py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground">
                {q}
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* 第 3 层：命中结果 */}
      <Card className="border-border/70 bg-card/40">
        <CardContent className="p-3.5">
          <div className="mb-2.5 flex items-center gap-2">
            <span className="text-[11px] font-semibold">命中片段</span>
            {searched && <Badge variant={hits.length ? 'default' : 'outline'} className="text-[9px]">{hits.length} 条</Badge>}
            {searched && hits.length > 0 && (
              <Button size="sm" variant="outline" className="ml-auto h-6 text-[10px]" onClick={() => onAsk(query)} title="带着这个问题切到对话页">
                <Send className="size-3" />用此问题提问
              </Button>
            )}
          </div>

          {!searched && (
            <div className="flex flex-col items-center rounded-xl border border-dashed border-border/60 px-6 py-8 text-center">
              <div className="flex size-11 items-center justify-center rounded-xl border border-dashed border-border bg-muted/30">
                <Search className="size-5 text-muted-foreground/60" />
              </div>
              <div className="mt-3 text-xs font-medium">还没试过检索</div>
              <p className="mt-1 max-w-[420px] text-[11px] leading-relaxed text-muted-foreground">
                输入一个词或问题，看看导入的 md 会被切成哪些片段、MiniSearch 给出多少分。问答时这些片段会以 [1][2] 编号注入模型上下文。
              </p>
            </div>
          )}

          {searched && hits.length === 0 && (
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-3 text-[11px] leading-relaxed text-amber-300/90">
              <div className="flex items-center gap-1.5 font-medium"><CircleAlert className="size-3.5" />没有命中任何片段</div>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-[10px] text-amber-200/75">
                <li>确认该知识库已有文档且分块数大于 0（看上方索引状态）</li>
                <li>中文按 2-gram 切分，尽量用文档中出现过的连续词；英文支持前缀与 0.15 模糊</li>
                <li>刚导入完可点「重建索引」，再换更短的关键词重试</li>
              </ul>
            </div>
          )}

          {searched && hits.length > 0 && <SearchHitList hits={hits} query={query} />}
        </CardContent>
      </Card>
    </div>
  )
}
