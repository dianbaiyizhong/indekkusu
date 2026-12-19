/** AI Elements · Response：Streamdown 流式 Markdown 渲染（未闭合代码块/表格也能稳定排版） */
import { useMemo, type ReactNode } from 'react'
import { Streamdown } from 'streamdown'
import { code } from '@streamdown/code'
import { cn } from '@/lib/utils'

/**
 * 把引用编号 [1] 包成自定义标签 <x-cite>：Streamdown 的 sanitize 只对自定义标签
 * 支持 allowedTags 放行属性（标准 span 的 class 会被剥掉），放行后再在 components
 * 里映射回普通 span。不要对原始文本做 HTML 预转义——Streamdown 自己会安全处理
 * 裸 HTML，预转义会导致代码块/行内代码出现双重转义（显示成 &lt;）。
 */
function prepareMarkdown(text: string): string {
  return (text || '').replace(/\[(\d+)\]/g, '<x-cite class="ai-cite">[$1]</x-cite>')
}

type CiteProps = {
  className?: string
  children?: ReactNode
  node?: unknown
  [key: string]: unknown
}

function Cite({ className, children }: CiteProps) {
  return <span className={className ?? 'ai-cite'}>{children}</span>
}

export function Response({
  children,
  className,
  isAnimating = false,
}: {
  children: string
  className?: string
  isAnimating?: boolean
}) {
  const markdown = useMemo(() => prepareMarkdown(children), [children])
  return (
    <Streamdown
      className={cn('ai-response', className)}
      mode="streaming"
      isAnimating={isAnimating}
      caret="block"
      plugins={{ code }}
      allowedTags={{ 'x-cite': ['class'] }}
      components={{ 'x-cite': Cite }}
      linkSafety={{ enabled: false }}
      shikiTheme={['github-light', 'github-dark']}
    >
      {markdown}
    </Streamdown>
  )
}
