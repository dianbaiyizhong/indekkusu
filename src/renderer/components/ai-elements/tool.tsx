/** AI Elements · Tool：可折叠的工具调用卡片（工作目录 Agent 的每一步操作） */
import { useState } from 'react'
import { Check, ChevronDown, ChevronRight, CircleAlert, FilePenLine, FileSearch, FolderTree, Loader2, Search, Terminal, Wrench } from 'lucide-react'
import { cn } from '@/lib/utils'

/** 工具名 → 中文标签（与主进程 workspace.ts 保持一致） */
const TOOL_LABELS: Record<string, string> = {
  list_files: '浏览目录',
  read_file: '读取文件',
  write_file: '写入文件',
  search_files: '搜索文件',
  run_command: '执行命令',
}

export type ToolState = 'running' | 'done' | 'error'

export interface ToolProps {
  name: string
  args: Record<string, unknown>
  state: ToolState
  result?: string
  error?: string
  className?: string
}

const ICONS: Record<string, typeof Wrench> = {
  list_files: FolderTree,
  read_file: FileSearch,
  write_file: FilePenLine,
  search_files: Search,
  run_command: Terminal,
}

/** 头部摘要：让用户在未展开时也能知道操作对象 */
export function toolSummary(args: Record<string, unknown>): string {
  const p = typeof args.path === 'string' ? args.path : ''
  const q = typeof args.query === 'string' ? args.query : ''
  const c = typeof args.command === 'string' ? args.command : ''
  return p || q || c || ''
}

export function ToolHeader({ name, state, summary }: { name: string; state: ToolState; summary?: string }) {
  const Icon = ICONS[name] ?? Wrench
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <Icon className="size-3.5 shrink-0 text-primary" />
      <span className="shrink-0 text-[11px] font-semibold">{TOOL_LABELS[name] ?? name}</span>
      {summary && <span className="truncate font-mono text-[10px] text-muted-foreground">{summary}</span>}
      <span className="ml-auto shrink-0">
        {state === 'running' && <Loader2 className="size-3.5 animate-spin text-primary" />}
        {state === 'done' && <Check className="size-3.5 text-emerald-400" />}
        {state === 'error' && <CircleAlert className="size-3.5 text-destructive" />}
      </span>
    </div>
  )
}

export function ToolContent({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('space-y-2 border-t border-border/60 px-3 py-2.5', className)}>{children}</div>
}

export function Tool({ name, args, state, result, error, className }: ToolProps) {
  const [open, setOpen] = useState(false)
  const summary = toolSummary(args)
  const body = result ?? error ?? ''
  return (
    <div className={cn('overflow-hidden rounded-xl border border-border/60 bg-background/40', state === 'running' && 'border-primary/30', className)}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 px-3 py-2 text-left transition-colors hover:bg-accent/30"
      >
        {open ? <ChevronDown className="size-3 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3 shrink-0 text-muted-foreground" />}
        <ToolHeader name={name} state={state} summary={summary} />
      </button>
      {open && (
        <ToolContent>
          {Object.keys(args).length > 0 && (
            <div>
              <div className="mb-1 text-[10px] font-medium text-muted-foreground">输入参数</div>
              <pre className="max-h-32 overflow-auto rounded-lg bg-muted/40 p-2 font-mono text-[10px] leading-relaxed whitespace-pre-wrap break-all text-foreground/80">
                {JSON.stringify(args, null, 2)}
              </pre>
            </div>
          )}
          {body && (
            <div>
              <div className={cn('mb-1 text-[10px] font-medium', error ? 'text-destructive' : 'text-muted-foreground')}>
                {error ? '错误' : '返回结果'}
              </div>
              <pre className="max-h-52 overflow-auto rounded-lg bg-muted/40 p-2 font-mono text-[10px] leading-relaxed whitespace-pre-wrap break-all text-foreground/80">
                {body.slice(0, 4000)}
              </pre>
            </div>
          )}
          {state === 'running' && <div className="text-[10px] text-muted-foreground">正在执行…</div>}
        </ToolContent>
      )}
    </div>
  )
}
