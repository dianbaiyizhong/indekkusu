import { useEffect, useState } from 'react'
import { Minus, Square, X, Sparkles, Loader2 } from 'lucide-react'
import type { IndexLoadingStatus } from '@/shared/types'
import { api } from '../api'

export default function TitleBar() {
  const [loading, setLoading] = useState<IndexLoadingStatus | null>(null)
  const winBtn =
    'flex h-8 w-11 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'

  useEffect(() => {
    // 先订阅再查询，避免错过窗口首帧前后发出的事件；查询期间若收到事件则以事件为准
    let gotEvent = false
    const off = api.search.onLoadingStatus((status) => {
      gotEvent = true
      setLoading(status)
    })
    void api.search.loadingStatus().then((result) => {
      if (!gotEvent && result.ok && result.data) setLoading(result.data)
    }).catch(() => {})
    return off
  }, [])

  return (
    <div className="titlebar-drag chrome-panel relative z-30 flex h-11 shrink-0 select-none items-center justify-between border-b border-border/40 px-3">
      <div className="flex items-center gap-2.5">
        <div className="flex size-6 items-center justify-center rounded-[7px] bg-gradient-to-br from-violet-500 via-indigo-500 to-sky-500 shadow-[0_0_16px_-4px] shadow-indigo-500/80">
          <Sparkles className="size-3.5 text-white" strokeWidth={2.4} />
        </div>
        <span className="text-[13px] font-semibold tracking-tight">Indekkusu</span>
        <span className="rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground">
          本地知识库智能体
        </span>
        {loading?.loading && (
          <span
            className="titlebar-no-drag flex items-center gap-1 rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary"
            title={loading.currentKbId ? `正在读回知识库索引：${loading.currentKbId}` : '正在读回磁盘索引'}
          >
            <Loader2 className="size-3 animate-spin" />
            索引加载中 {loading.total > 0 ? `${loading.done}/${loading.total}` : ''}
            {loading.percent > 0 ? ` · ${loading.percent}%` : ''}
          </span>
        )}
      </div>
      <div className="titlebar-no-drag flex items-center gap-0.5">
        <button aria-label="最小化" className={winBtn} onClick={() => void api.window.minimize()}>
          <Minus className="size-3.5" />
        </button>
        <button aria-label="最大化" className={winBtn} onClick={() => void api.window.maximize()}>
          <Square className="size-3" />
        </button>
        <button
          aria-label="关闭"
          className={`${winBtn} hover:!bg-destructive hover:!text-white`}
          onClick={() => void api.window.close()}
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  )
}
