/** AI Elements · Message：user / assistant 两种排布，assistant 为无边框流式内容 */
import type { ComponentProps, ReactNode } from 'react'
import { User } from 'lucide-react'
import indexAvatar from '@/renderer/assets/index-avatar.png'
import { cn } from '@/lib/utils'

export type MessageFrom = 'user' | 'assistant'

export function Message({ from, className, children, ...props }: ComponentProps<'div'> & { from: MessageFrom }) {
  return (
    <div
      className={cn('message-in flex w-full gap-3', from === 'user' ? 'justify-end' : 'justify-start', className)}
      {...props}
    >
      {children}
    </div>
  )
}

export function MessageAvatar({ from, className }: { from: MessageFrom; className?: string }) {
  if (from === 'assistant') {
    return (
      <div
        className={cn(
          'mt-0.5 size-7 shrink-0 overflow-hidden rounded-lg border border-primary/25 bg-primary/10',
          className,
        )}
      >
        <img src={indexAvatar} alt="Index" className="size-full object-cover" />
      </div>
    )
  }
  return (
    <div
      className={cn(
        'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/60 text-muted-foreground',
        className,
      )}
    >
      <User className="size-4" />
    </div>
  )
}

export function MessageContent({
  from, className, children, ...props
}: ComponentProps<'div'> & { from: MessageFrom }) {
  return (
    <div
      className={cn(
        'min-w-0',
        from === 'user'
          ? 'max-w-[82%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words text-primary-foreground shadow-lg shadow-primary/15'
          : 'flex-1 text-[13px] leading-[1.8]',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  )
}

export function MessageMeta({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('mb-1.5 flex items-center gap-2 text-[10px] text-muted-foreground', className)}>{children}</div>
}
