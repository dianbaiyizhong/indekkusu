/** AI Elements · PromptInput：输入框容器 + 底部工具条（模型 / 知识库 / 工作目录 / 发送） */
import type { ComponentProps, FormEvent, ReactNode } from 'react'
import { CornerDownLeft, Loader2, Send } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Textarea } from '@/renderer/components/ui/textarea'

export function PromptInput({ onSubmit, className, children, ...props }: ComponentProps<'form'> & { onSubmit: (e: FormEvent) => void }) {
  return (
    <form
      onSubmit={onSubmit}
      className={cn('surface shrink-0 rounded-2xl border border-border/70 p-2.5', className)}
      {...props}
    >
      {children}
    </form>
  )
}

export function PromptInputBody({ className, children, ...props }: ComponentProps<'div'>) {
  return <div className={cn('', className)} {...props}>{children}</div>
}

export const PromptInputTextarea = function PromptInputTextarea({
  className, ...props
}: ComponentProps<'textarea'>) {
  return (
    <Textarea
      rows={2}
      className={cn('min-h-[56px] max-h-36 flex-1 resize-none border-0 bg-transparent px-2 shadow-none focus-visible:ring-0', className)}
      {...props}
    />
  )
}

export function PromptInputFooter({ className, children, ...props }: ComponentProps<'div'>) {
  return <div className={cn('mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2', className)} {...props}>{children}</div>
}

export function PromptInputTools({ className, children, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex min-w-0 flex-1 flex-wrap items-center gap-1.5', className)} {...props}>{children}</div>
}

export function PromptInputButton({
  active, className, children, ...props
}: ComponentProps<'button'> & { active?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex h-7 max-w-[220px] items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-all',
        active
          ? 'border-primary/45 bg-primary/12 text-primary'
          : 'border-border/60 bg-background/40 text-muted-foreground hover:border-primary/35 hover:text-foreground',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  )
}

export function PromptInputSubmit({ disabled, loading, className }: { disabled?: boolean; loading?: boolean; className?: string }) {
  return (
    <button
      type="submit"
      disabled={disabled}
      className={cn(
        'flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/70 text-primary-foreground shadow-lg shadow-primary/25 transition-all hover:bg-primary/85 disabled:pointer-events-none disabled:opacity-40',
        className,
      )}
    >
      {loading ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
    </button>
  )
}

export function PromptInputHint({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('mt-1.5 flex items-center gap-1 pl-2 text-[10px] text-muted-foreground/70', className)}>
      <CornerDownLeft className="size-3" />
      {children}
    </div>
  )
}
