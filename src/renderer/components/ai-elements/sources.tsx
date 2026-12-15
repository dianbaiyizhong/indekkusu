/** AI Elements · Sources：引用来源折叠列表，支持多知识库标注与原文摘录 */
import { useState } from 'react'
import { BookOpen, ChevronDown, ChevronRight, FileText } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Citation } from '@/shared/types'

export function SourcesTrigger({ count, open }: { count: number; open: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
      {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
      <BookOpen className="size-3.5" />
      引用来源 · {count}
    </span>
  )
}

export function Source({ citation }: { citation: Citation }) {
  return (
    <div className="rounded-lg border border-border/60 bg-background/40 p-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="ai-cite">[{citation.index}]</span>
        <FileText className="size-3 text-primary" />
        <span className="min-w-0 truncate text-[11px] font-medium">{citation.documentName}</span>
        {citation.kbName && (
          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[9px] text-primary">{citation.kbName}</span>
        )}
        <span className="ml-auto shrink-0 text-[9px] text-muted-foreground">
          第 {citation.ordinal + 1} 段 · {citation.score.toFixed(2)}
        </span>
      </div>
      <p className="mt-1.5 line-clamp-3 text-[10px] leading-relaxed text-muted-foreground">{citation.excerpt}…</p>
    </div>
  )
}

export function SourcesContent({ refs, className }: { refs: Citation[]; className?: string }) {
  return (
    <div className={cn('mt-2 grid gap-1.5', className)}>
      {refs.map((r) => <Source key={`${r.chunkId}-${r.index}`} citation={r} />)}
    </div>
  )
}

export function Sources({ refs, className }: { refs: Citation[]; className?: string }) {
  const [open, setOpen] = useState(false)
  if (!refs?.length) return null
  return (
    <div className={cn('mt-2', className)}>
      <button onClick={() => setOpen((v) => !v)} className="transition-colors hover:text-foreground">
        <SourcesTrigger count={refs.length} open={open} />
      </button>
      {open && <SourcesContent refs={refs} />}
    </div>
  )
}
