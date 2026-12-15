/** AI Elements · Loader：生成中的三点脉冲指示器 */
import { cn } from '@/lib/utils'

export function Loader({ className, label }: { className?: string; label?: string }) {
  return (
    <div className={cn('flex items-center gap-2 text-[11px] text-muted-foreground', className)}>
      <span className="flex items-center gap-1">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="typing-dot size-1.5 rounded-full bg-primary"
            style={{ animationDelay: `${i * 0.15}s` }}
          />
        ))}
      </span>
      {label ?? '正在生成…'}
    </div>
  )
}
