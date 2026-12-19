import { useEffect, useState } from 'react'
import { MessageSquareText, LibraryBig, Settings2, Palette, Boxes, ShieldCheck, CheckCircle2, AlertCircle, Network, Wand2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { TooltipProvider } from '@/renderer/components/ui/tooltip'
import TitleBar from './components/TitleBar'
import ChatPage from './components/pages/ChatPage'
import KnowledgePage from './components/pages/KnowledgePage'
import SettingsPage from './components/pages/SettingsPage'
import AppearancePage from './components/pages/AppearancePage'
import ApplicationsPage from './components/pages/ApplicationsPage'
import TermsPage from './components/pages/TermsPage'
import SkillsPage from './components/pages/SkillsPage'
import { api } from './api'

type Tab = 'chat' | 'apps' | 'knowledge' | 'terms' | 'skills' | 'settings' | 'appearance'

const NAV: { id: Tab; label: string; icon: typeof MessageSquareText }[] = [
  { id: 'chat', label: '对话问答', icon: MessageSquareText },
  { id: 'apps', label: '应用分析', icon: Boxes },
  { id: 'knowledge', label: '知识库', icon: LibraryBig },
  { id: 'terms', label: '知识图谱', icon: Network },
  { id: 'skills', label: '技能配置', icon: Wand2 },
  { id: 'settings', label: '模型配置', icon: Settings2 },
  { id: 'appearance', label: '外观设置', icon: Palette },
]

export default function App() {
  const [tab, setTab] = useState<Tab>('chat')
  const [kbId, setKbId] = useState<string | null>(null)
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null)
  /** 知识库检索测试 → 对话页的一次性问题预填 */
  const [pendingQuestion, setPendingQuestion] = useState('')

  const notify = (msg: string, kind: 'ok' | 'err' = 'ok') => setToast({ msg, kind })
  const askQuestion = (question: string) => { setPendingQuestion(question); setTab('chat') }

  useEffect(() => {
    void api.kb.list().then((result) => {
      if (result.ok && result.data && result.data.length > 0) setKbId(result.data[0].id)
    })
    void api.window.getTheme().then((result) => {
      if (result.ok && result.data) {
        document.documentElement.dataset.theme = result.data
        try { localStorage.setItem('indekkusu-theme', result.data) } catch { /* 忽略隐私模式限制 */ }
      }
    })
    void api.window.getOpacity().then((result) => {
      if (result.ok && result.data !== undefined) {
        // 值 = 窗口不透明度（0=全透，1=不透明）；背景与顶部栏/侧边栏共用它，不再反转
        document.documentElement.style.setProperty('--backdrop-opacity', String(result.data))
        try { localStorage.setItem('indekkusu-opacity-v2', String(result.data)) } catch { /* 忽略 */ }
      }
    })
    // 卡片透明度：显式值直接覆盖 CSS 派生（null = 跟随窗口，不动变量）
    void api.window.getCardOpacity().then((result) => {
      if (result.ok && result.data !== undefined && result.data !== null) {
        document.documentElement.style.setProperty('--surface-alpha', String(result.data))
      }
    })
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  return (
    <TooltipProvider delayDuration={200}>
      <div className="relative flex h-screen w-screen flex-col overflow-hidden">
        {/* 背景遮罩层：纯色，与顶部栏/侧边栏共用窗口不透明度 */}
        <div className="window-backdrop" aria-hidden />
        <TitleBar />

        <div className="relative z-10 flex min-h-0 flex-1">
          {/* 侧边导航 */}
          <aside className="chrome-panel flex w-[74px] shrink-0 flex-col items-center gap-1 border-r border-border/40 py-3">
            <nav className="flex w-full flex-col items-center gap-1 px-2">
              {NAV.map((item) => {
                const Icon = item.icon
                const active = tab === item.id
                return (
                  <button
                    key={item.id}
                    onClick={() => setTab(item.id)}
                    title={item.label}
                    className={cn(
                      'group relative flex h-[58px] w-full flex-col items-center justify-center gap-1 rounded-lg text-[10px] font-medium transition-all',
                      active
                        ? 'bg-primary/12 text-primary'
                        : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                    )}
                  >
                    {active && (
                      <span className="absolute -left-2 top-1/2 h-6 w-[3px] -translate-y-1/2 rounded-full bg-primary shadow-[0_0_10px] shadow-primary/70" />
                    )}
                    <Icon className="size-[19px]" strokeWidth={active ? 2.2 : 1.8} />
                    <span>{item.label}</span>
                  </button>
                )
              })}
            </nav>

            <div className="mt-auto flex flex-col items-center gap-1 px-2 text-center">
              <div className="flex size-8 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
                <ShieldCheck className="size-4" />
              </div>
              <span className="text-[9px] leading-tight text-muted-foreground">本地优先<br />数据不上云</span>
            </div>
          </aside>

          {/* 内容区 */}
          <main className="min-h-0 min-w-0 flex-1 overflow-hidden px-5 pb-5 pt-4">
            {tab === 'chat' && (
              <ChatPage kbId={kbId} notify={notify} pendingQuestion={pendingQuestion} onConsumePending={() => setPendingQuestion('')} />
            )}
            {tab === 'apps' && <ApplicationsPage notify={notify} />}
            {tab === 'knowledge' && (
              <KnowledgePage kbId={kbId} onSelectKb={setKbId} notify={notify} onAskQuestion={askQuestion} />
            )}
            {tab === 'terms' && <TermsPage notify={notify} />}
            {tab === 'skills' && <SkillsPage notify={notify} />}
            {tab === 'settings' && <SettingsPage notify={notify} />}
            {tab === 'appearance' && <AppearancePage notify={notify} />}
          </main>
        </div>

        {toast && (
          <div
            className={cn(
              'fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-lg border px-4 py-2.5 text-xs font-medium shadow-2xl backdrop-blur-xl animate-in fade-in slide-in-from-bottom-3',
              toast.kind === 'err'
                ? 'border-destructive/40 bg-destructive/15 text-destructive'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
            )}
          >
            {toast.kind === 'err' ? <AlertCircle className="size-4" /> : <CheckCircle2 className="size-4" />}
            {toast.msg}
          </div>
        )}
      </div>
    </TooltipProvider>
  )
}
