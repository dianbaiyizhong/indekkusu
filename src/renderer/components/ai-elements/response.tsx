/** AI Elements · Response：Streamdown 流式 Markdown 渲染（未闭合代码块/表格也能稳定排版） */
import { useMemo } from 'react'
import { Streamdown } from 'streamdown'
import { code } from '@streamdown/code'
import { cn } from '@/lib/utils'

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 先转义模型原始 HTML，再把引用编号 [1] 包成可高亮的 span（只放行这一种标签） */
function prepareMarkdown(text: string): string {
  return escapeHtml(text || '').replace(/\[(\d+)\]/g, '<span class="ai-cite">[$1]</span>')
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
      allowedTags={{ span: ['class'] }}
      linkSafety={{ enabled: false }}
      shikiTheme={['github-light', 'github-dark']}
    >
      {markdown}
    </Streamdown>
  )
}
