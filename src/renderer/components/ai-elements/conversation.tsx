/** AI Elements · Conversation：消息滚动容器，贴近底部时自动跟随新内容 */
import { useEffect, useRef } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function Conversation({ className, children, ...props }: ComponentProps<'div'>) {
  return (
    <div className={cn('relative flex min-h-0 flex-1 flex-col overflow-hidden', className)} {...props}>
      {children}
    </div>
  )
}

export function ConversationContent({ className, children, ...props }: ComponentProps<'div'>) {
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onScroll = () => {
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  // 无依赖数组：每次内容更新都检查是否贴底，贴底才自动滚动
  useEffect(() => {
    if (stick.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight
  })

  return (
    <div ref={ref} className={cn('flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-5', className)} {...props}>
      {children}
    </div>
  )
}

export function ConversationEmptyState({
  className, title, description, children, footer,
}: { className?: string; title: ReactNode; description?: ReactNode; children?: ReactNode; footer?: ReactNode }) {
  return (
    <div className={cn('flex h-full flex-col items-center justify-center gap-3 px-6 text-center', className)}>
      {children}
      <div className="text-base font-semibold">{title}</div>
      {description && <div className="max-w-md text-xs leading-relaxed text-muted-foreground">{description}</div>}
      {footer}
    </div>
  )
}
