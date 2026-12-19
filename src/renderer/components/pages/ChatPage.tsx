/**
 * 对话页（基于 shadcn AI Elements 组件规范）
 * - 会话内可独立选择模型、多个知识库、一个工作目录
 * - 选择工作目录 = 工作模式：模型可调用文件工具在本地目录中真正干活并输出
 * - 未选择工作目录 = 纯聊天模式：只问答，不给任何文件工具
 */
import { useEffect, useRef, useState } from 'react'
import {
  Plus, Trash2, Sparkles, MessageSquareText, FolderOpen, LibraryBig, Cpu, X,
  Check, Layers, BookOpen, ArrowUpRight, Wrench, ScanSearch, Loader2, CircleAlert, Wand2, Package,
  Paperclip, FileText, Image as ImageIcon, ExternalLink,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useImeGuard } from '@/lib/ime'
import { Button } from '@/renderer/components/ui/button'
import { Badge } from '@/renderer/components/ui/badge'
import { api, errorMessage, unwrap } from '../../api'
import { Conversation, ConversationContent, ConversationEmptyState } from '@/renderer/components/ai-elements/conversation'
import { Message, MessageAvatar, MessageContent, MessageMeta } from '@/renderer/components/ai-elements/message'
import { Response } from '@/renderer/components/ai-elements/response'
import {
  PromptInput, PromptInputBody, PromptInputTextarea, PromptInputFooter,
  PromptInputTools, PromptInputButton, PromptInputSubmit, PromptInputHint,
} from '@/renderer/components/ai-elements/prompt-input'
import { Tool } from '@/renderer/components/ai-elements/tool'
import { Sources } from '@/renderer/components/ai-elements/sources'
import { Loader } from '@/renderer/components/ai-elements/loader'
import { SearchHitList } from '@/renderer/components/search/SearchLab'
import type { AgentEvent, ChatAttachment, ChatMessage, Conversation as ConversationInfo, KnowledgeBase, ModelConfig, SearchHit, Skill } from '@/shared/types'

interface Props {
  kbId: string | null
  notify: (msg: string, kind?: 'ok' | 'err') => void
  pendingQuestion?: string
  onConsumePending?: () => void
}

type Panel = 'model' | 'kb' | 'skill' | 'preview' | null

function upsertEvent(list: AgentEvent[], event: AgentEvent): AgentEvent[] {
  const idx = list.findIndex((e) => e.id === event.id)
  if (idx < 0) return [...list, event]
  const next = [...list]
  next[idx] = event
  return next
}

/**
 * 消息附件缩略展示（用户气泡内 / 输入框内共用）。
 * variant='bubble' 用浅色描边适配 primary 气泡；variant='editor' 用常规边框。
 * 图片带 data URL 时显示缩略图，历史消息里图片 data URL 已被剥离则显示图标。
 */
function AttachmentChips({ attachments, onRemove, variant = 'editor' }: {
  attachments: ChatAttachment[]
  onRemove?: (id: string) => void
  variant?: 'bubble' | 'editor'
}) {
  if (!attachments.length) return null
  const bubble = variant === 'bubble'
  return (
    <div className={cn('mt-1.5 flex flex-wrap gap-1.5', bubble && '[&_button]:text-primary-foreground')}>
      {attachments.map((a) => {
        const thumb = a.kind === 'image' && a.dataUrl
        return (
          <span
            key={a.id}
            title={a.error ?? `${a.name} · ${a.kind === 'image' ? '图片' : '文档'} · ${(a.size / 1024).toFixed(0)} KB`}
            className={cn(
              'inline-flex max-w-[220px] items-center gap-1.5 rounded-md border px-1.5 py-1 text-[10px]',
              a.error
                ? 'border-destructive/40 bg-destructive/10 text-destructive'
                : bubble
                  ? 'border-primary-foreground/30 bg-primary-foreground/10 text-primary-foreground'
                  : 'border-border/60 bg-background/50 text-foreground',
            )}
          >
            {thumb ? (
              <img src={a.dataUrl} alt={a.name} className="size-4 shrink-0 rounded object-cover" />
            ) : a.kind === 'image' ? (
              <ImageIcon className="size-3.5 shrink-0" />
            ) : (
              <FileText className="size-3.5 shrink-0" />
            )}
            <span className="max-w-[150px] truncate">{a.name}</span>
            {a.error && <span className="shrink-0 opacity-70">· 未解析</span>}
            {onRemove && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onRemove(a.id) }}
                className="ml-0.5 shrink-0 opacity-70 hover:opacity-100"
                aria-label={`移除 ${a.name}`}
              >
                <X className="size-3" />
              </button>
            )}
          </span>
        )
      })}
    </div>
  )
}

/** 运行事件时间线：阶段状态 + 检索统计 + 可折叠工具卡片 */
function AgentTimeline({ events, streaming }: { events: AgentEvent[]; streaming?: boolean }) {
  if (!events.length) return null
  const status = events.filter(
    (e): e is Extract<AgentEvent, { type: 'status' }> => e.type === 'status' && (streaming ? e.state === 'running' : false),
  )
  const retrievals = events.filter((e) => e.type === 'retrieval')
  const tools = events.filter((e) => e.type === 'tool')
  return (
    <div className="mb-2.5 space-y-1.5">
      {status.map((e) => (
        <div key={e.id} className="flex items-center gap-1.5 text-[10px] text-primary">
          <Loader label={e.text} />
        </div>
      ))}
      {retrievals.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {retrievals.map((e) => e.type === 'retrieval' && (
            <span key={e.id} className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-background/40 px-2 py-0.5 text-[10px] text-muted-foreground">
              <BookOpen className="size-3" />{e.kbName} · {e.count} 段
            </span>
          ))}
        </div>
      )}
      {tools.map((e) => e.type === 'tool' && (
        <Tool key={e.id} name={e.name} args={e.args} state={e.state} result={e.result} error={e.error} />
      ))}
    </div>
  )
}

export default function ChatPage({ kbId, notify, pendingQuestion, onConsumePending }: Props) {
  const [conversations, setConversations] = useState<ConversationInfo[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [attachments, setAttachments] = useState<ChatAttachment[]>([])
  const [preparing, setPreparing] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [loading, setLoading] = useState(false)
  const [liveEvents, setLiveEvents] = useState<AgentEvent[]>([])
  const [models, setModels] = useState<ModelConfig[]>([])
  const [knowledgeBases, setKnowledgeBases] = useState<KnowledgeBase[]>([])
  const [modelId, setModelId] = useState('')
  const [selectedKbs, setSelectedKbs] = useState<string[]>([])
  const [workDir, setWorkDir] = useState('')
  /** 顶栏工作目录入口的小菜单：打开目录 / 更换目录 */
  const [dirMenuOpen, setDirMenuOpen] = useState(false)
  const [skills, setSkills] = useState<Skill[]>([])
  const [selectedSkills, setSelectedSkills] = useState<string[]>([])
  const [panel, setPanel] = useState<Panel>(null)
  const [previewHits, setPreviewHits] = useState<SearchHit[]>([])
  const [previewPerKb, setPreviewPerKb] = useState<{ name: string; count: number }[]>([])
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewDone, setPreviewDone] = useState(false)
  const [previewQuery, setPreviewQuery] = useState('')

  const streamIdRef = useRef<string | null>(null)
  const loadingRef = useRef(false)
  const activeRef = useRef<string | null>(null)
  const defaultModelRef = useRef('')
  const errorHandledRef = useRef(false)
  const lastConfigRef = useRef('')
  // 中文输入法选字按「确定」时也会派发 Enter，必须区分组合态与真正的发送意图
  const ime = useImeGuard()

  const configKey = (m: string, kbs: string[], dir: string, sk: string[]) =>
    JSON.stringify({ modelId: m, kbIds: kbs, workDir: dir, skillIds: sk })

  const isWorkMode = !!workDir
  const activeModel = models.find((m) => m.id === modelId)
  const activeKbs = knowledgeBases.filter((k) => selectedKbs.includes(k.id))

  const loadConversations = async () => {
    try { setConversations(unwrap(await api.conversations.listAll())) }
    catch (error) { notify(errorMessage(error), 'err') }
  }

  const loadMessages = async (id: string) => {
    if (loadingRef.current) return
    try { setMessages(unwrap(await api.messages.list(id))) }
    catch (error) { notify(errorMessage(error), 'err') }
  }

  useEffect(() => {
    void (async () => {
      try {
        const [modelList, kbList, convList, skillList] = await Promise.all([
          api.models.list(), api.kb.list(), api.conversations.listAll(), api.skills.list(),
        ])
        const ms = unwrap(modelList)
        const kbs = unwrap(kbList)
        const convs = unwrap(convList)
        const allSkills = unwrap(skillList).filter((s) => s.enabled)
        setModels(ms); setKnowledgeBases(kbs); setConversations(convs); setSkills(allSkills)
        const defaultModel = ms.find((m) => m.isActive)?.id ?? ms[0]?.id ?? ''
        defaultModelRef.current = defaultModel
        setModelId(defaultModel)
        const initialKbs = kbId && kbs.some((k) => k.id === kbId) ? [kbId] : []
        setSelectedKbs(initialKbs)
        const first = convs[0] ?? null
        if (first) {
          activeRef.current = first.id
          setActiveId(first.id)
          setModelId(first.modelId || defaultModel)
          const restoredKbs = first.kbIds ?? (first.kbId ? [first.kbId] : [])
          setSelectedKbs(restoredKbs)
          setWorkDir(first.workDir ?? '')
          const restoredSkills = (first.skillIds ?? []).filter((id) => allSkills.some((s) => s.id === id))
          setSelectedSkills(restoredSkills)
          lastConfigRef.current = configKey(first.modelId || defaultModel, restoredKbs, first.workDir ?? '', restoredSkills)
          await loadMessages(first.id)
        } else {
          lastConfigRef.current = configKey(defaultModel, initialKbs, '', [])
        }
      } catch (error) {
        notify(errorMessage(error), 'err')
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 在知识库页选中某个库后，若对话还未选任何库，把它作为默认检索范围
  useEffect(() => {
    if (kbId) setSelectedKbs((prev) => (prev.length ? prev : [kbId]))
  }, [kbId])

  // 从知识库「检索测试」带过来的问题，预填输入框等待发送
  useEffect(() => {
    if (!pendingQuestion) return
    setInput(pendingQuestion)
    onConsumePending?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingQuestion])

  /** 把本地路径交给主进程解析为附件（图片 data URL / 文档文本），合并进当前列表 */
  async function addFilePaths(filePaths: string[]) {
    const room = 9 - attachments.length
    if (room <= 0) { notify('单次最多 9 个附件，请先移除部分附件', 'err'); return }
    const paths = filePaths.slice(0, room)
    if (filePaths.length > room) notify(`单次最多 9 个附件，已忽略多余文件`, 'err')
    setPreparing(true)
    try {
      const prepared = unwrap(await api.attachments.prepare(paths))
      setAttachments((prev) => [...prev, ...prepared].slice(0, 9))
      const failed = prepared.filter((a) => a.error).length
      if (failed > 0) notify(`${failed} 个附件无法解析，已标注在附件栏`, 'err')
    } catch (error) {
      notify(errorMessage(error), 'err')
    } finally {
      setPreparing(false)
    }
  }

  /** 点击「附加文件」按钮：弹系统对话框选文件 */
  async function pickAttachments() {
    try {
      const paths = unwrap(await api.attachments.pick())
      if (paths.length) await addFilePaths(paths)
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  /** 拖拽文件到对话区：取本地绝对路径后走同一套解析 */
  async function onDropFiles(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(false)
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (!files.length) return
    const paths = files.map((f) => api.getPathForFile(f)).filter(Boolean) as string[]
    if (paths.length) await addFilePaths(paths)
  }

  function removeAttachment(id: string) {
    setAttachments((prev) => prev.filter((a) => a.id !== id))
  }

  /** 发送前预览：调用的正是问答时同一套 MiniSearch 检索接口 */
  async function runPreview() {
    const q = input.trim()
    if (!q) { notify('先在输入框写一句问题，再看会检索到什么', 'err'); return }
    if (!selectedKbs.length) { notify('请先选择至少一个知识库', 'err'); return }
    setPreviewQuery(q)
    setPanel('preview')
    setPreviewLoading(true)
    setPreviewDone(false)
    setPreviewHits([])
    try {
      const all: SearchHit[] = []
      const per: { name: string; count: number }[] = []
      for (const id of selectedKbs) {
        const found = unwrap(await api.search.query(id, q, 8))
        per.push({ name: knowledgeBases.find((k) => k.id === id)?.name ?? id, count: found.length })
        all.push(...found)
      }
      all.sort((a, b) => b.score - a.score)
      setPreviewHits(all.slice(0, 10))
      setPreviewPerKb(per)
      setPreviewDone(true)
    } catch (error) { notify(errorMessage(error), 'err'); setPanel(null) }
    finally { setPreviewLoading(false) }
  }

  // 选择器变更即写入会话配置（切换会话后可还原）
  useEffect(() => {
    if (!activeId) return
    const key = configKey(modelId, selectedKbs, workDir, selectedSkills)
    if (key === lastConfigRef.current) return
    lastConfigRef.current = key
    void api.conversations.setConfig(activeId, { modelId, kbIds: selectedKbs, workDir, skillIds: selectedSkills })
      .catch((error) => notify(errorMessage(error), 'err'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, modelId, selectedKbs, workDir, selectedSkills])

  useEffect(() => { activeRef.current = activeId }, [activeId])

  // 点击面板/触发按钮之外的地方关闭配置面板
  useEffect(() => {
    if (!panel) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element | null
      if (!target?.closest?.('[data-chat-config]')) setPanel(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [panel])

  // 流式事件订阅只注册一次，用 ref 判断当前会话，避免切换会话的时序问题
  useEffect(() => {
    const offEvent = api.chat.onEvent(({ conversationId, event }) => {
      if (conversationId !== activeRef.current) return
      setLiveEvents((prev) => upsertEvent(prev, event))
    })
    const offChunk = api.chat.onChunk(({ conversationId, delta }) => {
      const id = streamIdRef.current
      if (!id || conversationId !== activeRef.current) return
      setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, content: m.content + delta } : m)))
    })
    const offDone = api.chat.onDone(({ conversationId, message }) => {
      if (conversationId !== activeRef.current) return
      // updater 会在渲染阶段才执行，那时 ref 已被清空；必须先固化到本地常量，
      // 否则占位的流式消息没被过滤，正式回答再追加一次 → 一次提问出现两条回答
      const streamId = streamIdRef.current
      setMessages((prev) => [...prev.filter((m) => m.id !== streamId && m.id !== message.id), message])
      if (streamIdRef.current === streamId) streamIdRef.current = null
      loadingRef.current = false
      setLoading(false)
      setLiveEvents([])
      void loadConversations()
    })
    const offError = api.chat.onError(({ conversationId, error }) => {
      if (conversationId !== activeRef.current) return
      const streamId = streamIdRef.current
      setMessages((prev) => (streamId ? prev.filter((m) => m.id !== streamId) : prev))
      streamIdRef.current = null
      loadingRef.current = false
      setLoading(false)
      setLiveEvents([])
      errorHandledRef.current = true
      notify(error, 'err')
    })
    return () => { offEvent(); offChunk(); offDone(); offError() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function selectConversation(conv: ConversationInfo) {
    if (loadingRef.current) return
    activeRef.current = conv.id
    setActiveId(conv.id)
    const restoredModel = conv.modelId || defaultModelRef.current
    const restoredKbs = conv.kbIds ?? (conv.kbId ? [conv.kbId] : [])
    const restoredSkills = (conv.skillIds ?? []).filter((id) => skills.some((s) => s.id === id))
    lastConfigRef.current = configKey(restoredModel, restoredKbs, conv.workDir ?? '', restoredSkills)
    setModelId(restoredModel)
    setSelectedKbs(restoredKbs)
    setWorkDir(conv.workDir ?? '')
    setSelectedSkills(restoredSkills)
    setLiveEvents([])
    await loadMessages(conv.id)
  }

  async function newChat() {
    if (loadingRef.current) return
    try {
      const conv = unwrap(await api.conversations.create('', '新对话', {
        modelId, kbIds: selectedKbs, workDir, skillIds: selectedSkills,
      }))
      activeRef.current = conv.id
      lastConfigRef.current = configKey(modelId, selectedKbs, workDir, selectedSkills)
      setConversations((prev) => [conv, ...prev])
      setActiveId(conv.id)
      setMessages([])
      setLiveEvents([])
      setPanel(null)
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function removeConversation(id: string) {
    try {
      await unwrap(await api.conversations.remove(id))
      if (activeId === id) {
        activeRef.current = null
        setActiveId(null)
        setMessages([])
        setLiveEvents([])
      }
      await loadConversations()
      notify('会话已删除', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function pickWorkDir() {
    try {
      const dir = unwrap(await api.dialog.pickDirectory('选择工作目录（AI 将在此目录内读写文件）'))
      if (!dir) return
      setPanel(null)
      setWorkDir(dir)
      notify(`已切换为工作模式：${dir.split(/[\\/]/).pop()}`, 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  /** 用系统文件管理器打开当前工作目录 */
  function openWorkDirInManager() {
    void api.app.openPath(workDir)
      .then((r) => { if (!r.ok) notify(errorMessage(r.error), 'err') })
      .catch((error) => notify(errorMessage(error), 'err'))
  }

  function toggleKb(id: string) {
    setSelectedKbs((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])
  }

  function toggleSkill(id: string) {
    setSelectedSkills((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])
  }

  async function send() {
    if (ime.isComposingNow() || loadingRef.current) return
    const question = input.trim()
    // 允许「只有附件、无文字」的提问；至少要有问题文本或有效附件之一
    const validAttachments = attachments.filter((a) => !a.error)
    if ((!question && validAttachments.length === 0) || loading) return
    if (!modelId) { notify('请先在「模型配置」页面添加一个模型', 'err'); return }
    // 同步锁：覆盖 await create 期间，避免双击 / 双入口发出两次 chat:ask
    loadingRef.current = true

    const title = question.slice(0, 24) || (validAttachments[0]?.name ?? '附件对话').slice(0, 24)
    let convId = activeRef.current
    if (!convId) {
      try {
        const conv = unwrap(await api.conversations.create('', title, {
          modelId, kbIds: selectedKbs, workDir, skillIds: selectedSkills,
        }))
        activeRef.current = conv.id
        lastConfigRef.current = configKey(modelId, selectedKbs, workDir, selectedSkills)
        setActiveId(conv.id)
        setConversations((prev) => [conv, ...prev])
        convId = conv.id
      } catch (error) { loadingRef.current = false; notify(errorMessage(error), 'err'); return }
    }

    const stamp = Date.now()
    const tmpId = `stream-${stamp}`
    errorHandledRef.current = false
    streamIdRef.current = tmpId
    setLiveEvents([])
    // 临时消息带上完整 attachments（含图片 dataUrl），保证乐观渲染与历史一致；落库时主进程会剥离图片数据
    const sentAttachments = attachments
    setMessages((prev) => [
      ...prev,
      { id: `user-${stamp}`, conversationId: convId!, role: 'user', content: question, refs: [], attachments: sentAttachments, createdAt: new Date().toISOString() },
      { id: tmpId, conversationId: convId!, role: 'assistant', content: '', refs: [], events: [], createdAt: new Date().toISOString() },
    ])
    setInput('')
    setAttachments([])
    setLoading(true)

    const result = await api.chat.ask({ conversationId: convId!, question, modelId, kbIds: selectedKbs, workDir, skillIds: selectedSkills, attachments: sentAttachments })
    if (!result.ok) {
      // chat:error 已负责清理与提示，这里只做兜底；把附件还给用户避免丢失
      setMessages((prev) => prev.filter((m) => m.id !== tmpId))
      setAttachments((prev) => [...sentAttachments, ...prev].slice(0, 9))
      streamIdRef.current = null
      loadingRef.current = false
      setLoading(false)
      setLiveEvents([])
      // chat:error 事件已提示过，避免重复 toast
      if (!errorHandledRef.current) notify(result.error || '问答失败', 'err')
      errorHandledRef.current = false
    }
  }

  return (
    <div className="flex h-full min-h-0 gap-4">
      {/* 会话列表 */}
      <div className="flex w-[196px] shrink-0 flex-col">
        <div className="mb-3 flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <MessageSquareText className="size-4 text-primary" />
            <h2 className="text-sm font-semibold">对话</h2>
          </div>
          <Button size="icon" variant="ghost" className="size-7" onClick={() => void newChat()} title="新对话">
            <Plus className="size-4" />
          </Button>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
          {conversations.map((conv) => (
            <div
              key={conv.id}
              onClick={() => void selectConversation(conv)}
              className={cn(
                'group flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 transition-colors',
                activeId === conv.id
                  ? 'bg-accent/70 text-foreground shadow-sm'
                  : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
              )}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2">
                {conv.workDir ? <Wrench className="size-3.5 shrink-0 text-primary opacity-80" /> : <MessageSquareText className="size-3.5 shrink-0 opacity-60" />}
                <span className="truncate text-xs">{conv.title}</span>
              </span>
              <button
                onClick={(e) => { e.stopPropagation(); void removeConversation(conv.id) }}
                className="shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                aria-label="删除会话"
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
          {conversations.length === 0 && (
            <div className="rounded-lg border border-dashed border-border/70 p-3 text-center text-[11px] leading-relaxed text-muted-foreground">
              还没有会话<br />直接输入需求即可开始
            </div>
          )}
        </div>
      </div>

      {/* 主区 */}
      <div
        className="surface relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/70"
        onDragOver={(e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); setDragOver(true) } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false) }}
        onDrop={(e) => void onDropFiles(e)}
      >
        {dragOver && (
          <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center rounded-xl border-2 border-dashed border-primary/60 bg-primary/10">
            <div className="flex flex-col items-center gap-2 text-primary">
              <Paperclip className="size-7" />
              <span className="text-sm font-medium">松开以添加为附件</span>
            </div>
          </div>
        )}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-border/60 px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">
              <Sparkles className="size-4" />
            </div>
            <span className="shrink-0 text-[13px] font-semibold">智能体对话</span>
            {isWorkMode ? (
              <Badge variant="default" className="gap-1"><Wrench className="size-3" />工作模式</Badge>
            ) : (
              <Badge variant="outline" className="gap-1"><MessageSquareText className="size-3" />聊天模式</Badge>
            )}
          </div>
          <div className="flex min-w-0 items-center gap-2 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1 truncate"><Cpu className="size-3" />{activeModel?.name ?? '未选择模型'}</span>
            <span className="text-border">|</span>
            <span className="flex items-center gap-1"><Layers className="size-3" />{selectedKbs.length} 个知识库</span>
            {isWorkMode && (
              <>
                <span className="text-border">|</span>
                <div className="relative">
                  <button
                    onClick={() => setDirMenuOpen((v) => !v)}
                    className={cn(
                      'flex max-w-[180px] cursor-pointer items-center gap-1 truncate rounded px-1 py-0.5 transition-colors hover:text-foreground',
                      dirMenuOpen && 'bg-muted/50 text-foreground',
                    )}
                    title={`工作目录：${workDir}（点击打开或更换）`}
                  >
                    <FolderOpen className="size-3 shrink-0" />{workDir.split(/[\\/]/).pop()}
                  </button>
                  {dirMenuOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setDirMenuOpen(false)} />
                      <div className="absolute right-0 top-full z-50 mt-1 w-48 overflow-hidden rounded-lg border border-border/60 bg-popover py-1 shadow-md">
                        <div className="break-all px-3 pb-1.5 pt-1 text-[9px] leading-snug text-muted-foreground" title={workDir}>{workDir}</div>
                        <button
                          onClick={() => { setDirMenuOpen(false); openWorkDirInManager() }}
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] transition-colors hover:bg-muted/50"
                        >
                          <ExternalLink className="size-3 shrink-0 text-muted-foreground" />在文件管理器中打开
                        </button>
                        <button
                          onClick={() => { setDirMenuOpen(false); void pickWorkDir() }}
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] transition-colors hover:bg-muted/50"
                        >
                          <FolderOpen className="size-3 shrink-0 text-muted-foreground" />更换工作目录…
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        <Conversation>
          <ConversationContent>
            {messages.length === 0 && (
              <ConversationEmptyState
                title={isWorkMode ? '描述你的需求，让 AI 在工作目录中动手' : '向知识库提问，或直接开始聊天'}
                description={isWorkMode
                  ? (
                    <>
                      工作目录：
                      <button
                        onClick={() => void api.app.openPath(workDir).then((r) => { if (!r.ok) notify(errorMessage(r.error), 'err') }).catch((error) => notify(errorMessage(error), 'err'))}
                        className="break-all text-left text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:decoration-primary"
                        title="点击在文件管理器中打开"
                      >{workDir}</button>
                      。AI 可以浏览、读取、修改和生成目录内的文件，并结合所选知识库一起工作。
                    </>
                  )
                  : `当前模型：${activeModel?.name ?? '未配置'}；检索范围：${activeKbs.length ? activeKbs.map((k) => k.name).join('、') : '未选择知识库'}。选择工作目录后即可切换为工作模式。`}
                footer={
                  <div className="mt-2 flex flex-wrap justify-center gap-1.5">
                    {(isWorkMode
                      ? ['分析当前项目结构并生成说明文档', '为我新建一个 README.md', '找出配置文件并总结其作用']
                      : ['这份文档讲了什么？', '帮我总结核心要点', '解释一下架构设计']
                    ).map((q) => (
                      <button
                        key={q}
                        onClick={() => setInput(q)}
                        className="rounded-full border border-border/70 bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                }
              >
                <div className="flex size-16 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 shadow-[0_0_40px_-12px] shadow-primary/60">
                  {isWorkMode ? <Wrench className="size-7 text-primary" strokeWidth={1.8} /> : <Sparkles className="size-7 text-primary" strokeWidth={1.8} />}
                </div>
              </ConversationEmptyState>
            )}

            {messages.map((m) => {
              const streaming = m.id === streamIdRef.current
              const events = streaming ? liveEvents : (m.events ?? [])
              return m.role === 'user' ? (
                <Message key={m.id} from="user">
                  <MessageContent from="user">
                    {m.content}
                    <AttachmentChips attachments={m.attachments ?? []} variant="bubble" />
                  </MessageContent>
                  <MessageAvatar from="user" />
                </Message>
              ) : (
                <Message key={m.id} from="assistant">
                  <MessageAvatar from="assistant" />
                  <MessageContent from="assistant">
                    <MessageMeta>
                      <span className="font-semibold">Index</span>
                      <span className="text-muted-foreground/60">
                        {new Date(m.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </MessageMeta>
                    <AgentTimeline events={events} streaming={streaming} />
                    {m.content ? (
                      <Response isAnimating={streaming}>{m.content}</Response>
                    ) : streaming ? (
                      <Loader label={isWorkMode ? '正在检索与规划任务…' : '检索知识库中…'} />
                    ) : null}
                    {!streaming && <Sources refs={m.refs} />}
                  </MessageContent>
                </Message>
              )
            })}
          </ConversationContent>
        </Conversation>

        {/* 配置面板 */}
        {panel && panel !== 'preview' && (
          <div data-chat-config className="absolute bottom-[160px] left-3 z-30 w-[300px] overflow-hidden rounded-xl border border-border/70 surface">
            <div className="flex items-center justify-between border-b border-border/60 px-3 py-2">
              <span className="text-[11px] font-semibold">
                {panel === 'model' ? '选择模型' : panel === 'skill' ? '启用技能（可多选）' : '选择知识库（可多选）'}
              </span>
              <button onClick={() => setPanel(null)} className="text-muted-foreground hover:text-foreground"><X className="size-3.5" /></button>
            </div>
            <div className="max-h-64 space-y-1 overflow-y-auto p-2">
              {panel === 'model' && (models.length === 0 ? (
                <div className="p-3 text-center text-[11px] text-muted-foreground">还没有模型，请到「模型配置」添加</div>
              ) : models.map((m) => (
                <button
                  key={m.id}
                  onClick={() => { setModelId(m.id); setPanel(null) }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors',
                    modelId === m.id ? 'bg-primary/12 text-foreground' : 'hover:bg-accent/50',
                  )}
                >
                  <Cpu className={cn('size-3.5 shrink-0', modelId === m.id ? 'text-primary' : 'text-muted-foreground')} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] font-medium">{m.name}</span>
                    <span className="block truncate text-[10px] text-muted-foreground">{m.model}</span>
                  </span>
                  {modelId === m.id && <Check className="size-3.5 shrink-0 text-primary" />}
                </button>
              )))}
              {panel === 'kb' && (knowledgeBases.length === 0 ? (
                <div className="p-3 text-center text-[11px] text-muted-foreground">还没有知识库，请到「知识库」创建</div>
              ) : knowledgeBases.map((k) => {
                const checked = selectedKbs.includes(k.id)
                return (
                  <button
                    key={k.id}
                    onClick={() => toggleKb(k.id)}
                    className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors', checked ? 'bg-primary/10' : 'hover:bg-accent/50')}
                  >
                    <span className={cn('flex size-3.5 shrink-0 items-center justify-center rounded border', checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border')}>
                      {checked && <Check className="size-2.5" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11px] font-medium">{k.name}</span>
                      <span className="block truncate text-[10px] text-muted-foreground">{k.docCount ?? 0} 个文档 · {k.sourceType}</span>
                    </span>
                    <LibraryBig className="size-3 shrink-0 text-muted-foreground" />
                  </button>
                )
              }))}
              {panel === 'skill' && (skills.length === 0 ? (
                <div className="p-3 text-center text-[11px] text-muted-foreground">还没有启用的技能，请到「技能配置」新建</div>
              ) : skills.map((s) => {
                const checked = selectedSkills.includes(s.id)
                return (
                  <button
                    key={s.id}
                    onClick={() => toggleSkill(s.id)}
                    className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors', checked ? 'bg-primary/10' : 'hover:bg-accent/50')}
                  >
                    <span className={cn('flex size-3.5 shrink-0 items-center justify-center rounded border', checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border')}>
                      {checked && <Check className="size-2.5" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11px] font-medium">{s.name}</span>
                      <span className="block truncate text-[10px] text-muted-foreground">{s.description || '（无描述）'}</span>
                    </span>
                    {s.source === 'package' || s.source === 'kb'
                      ? <Package className="size-3 shrink-0 text-primary" />
                      : <Wand2 className="size-3 shrink-0 text-muted-foreground" />}
                  </button>
                )
              }))}
            </div>
            {panel === 'kb' && (
              <div className="flex items-center justify-between border-t border-border/60 px-3 py-2 text-[10px] text-muted-foreground">
                <span>已选 {selectedKbs.length} 个</span>
                <button onClick={() => setPanel(null)} className="flex items-center gap-1 text-primary hover:underline">完成 <ArrowUpRight className="size-3" /></button>
              </div>
            )}
            {panel === 'skill' && (
              <div className="flex items-center justify-between gap-2 border-t border-border/60 px-3 py-2 text-[10px] text-muted-foreground">
                <span className="truncate">已选 {selectedSkills.length} 个 · 未勾选的模型仍可按需调用</span>
                <button onClick={() => setPanel(null)} className="flex shrink-0 items-center gap-1 text-primary hover:underline">完成 <ArrowUpRight className="size-3" /></button>
              </div>
            )}
          </div>
        )}

        {/* 发送前检索预览：先看 MiniSearch 命中，再决定是否发送 */}
        {panel === 'preview' && (
          <div data-chat-config className="absolute bottom-[160px] left-3 z-30 w-[460px] overflow-hidden rounded-xl border border-primary/35 surface">
            <div className="flex items-center justify-between border-b border-border/60 px-3 py-2">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold"><ScanSearch className="size-3.5 text-primary" />MiniSearch 检索预览</span>
              <button onClick={() => setPanel(null)} className="text-muted-foreground hover:text-foreground"><X className="size-3.5" /></button>
            </div>
            <div className="border-b border-border/50 px-3 py-2">
              <div className="truncate text-[10px] text-muted-foreground">查询：{previewQuery}</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {previewPerKb.map((p) => (
                  <span key={p.name} className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-background/40 px-2 py-0.5 text-[9px] text-muted-foreground">
                    <BookOpen className="size-2.5" />{p.name} · {p.count} 段
                  </span>
                ))}
              </div>
            </div>
            <div className="max-h-[340px] space-y-1 overflow-y-auto p-2.5">
              {previewLoading && (
                <div className="flex items-center justify-center gap-2 py-8 text-[11px] text-muted-foreground"><Loader2 className="size-3.5 animate-spin text-primary" />正在检索…</div>
              )}
              {previewDone && !previewLoading && previewHits.length === 0 && (
                <div className="rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-3 text-[10px] leading-relaxed text-amber-300/90">
                  <div className="flex items-center gap-1.5 font-medium"><CircleAlert className="size-3.5" />没有命中任何片段</div>
                  <p className="mt-1.5 text-amber-200/75">发送后模型将基于自身知识回答（不会带引用）。可到「知识库 → 检索测试」检查分块与分词，或换更贴近原文的关键词。</p>
                </div>
              )}
              {previewDone && !previewLoading && previewHits.length > 0 && <SearchHitList hits={previewHits} query={previewQuery} />}
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-border/60 px-3 py-2">
              <span className="text-[9px] text-muted-foreground">发送后这些片段会以 [1][2] 编号注入模型上下文</span>
              <Button size="sm" className="h-6 shrink-0 text-[10px]" onClick={() => { setPanel(null); void send() }} disabled={loading}>发送这个问题</Button>
            </div>
          </div>
        )}

        <div className="surface surface-flat shrink-0 border-t border-border/60 p-3">
          <PromptInput className="surface-flat" onSubmit={(e) => { e.preventDefault(); if (!ime.isComposingNow()) void send() }}>
            <PromptInputBody>
              {(attachments.length > 0 || preparing) && (
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-2">
                  {preparing && <span className="text-[10px] text-muted-foreground">正在解析附件…</span>}
                  <AttachmentChips attachments={attachments} onRemove={removeAttachment} />
                </div>
              )}
              <PromptInputTextarea
                value={input}
                {...ime.imeProps}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  // 组合态的 Enter 属于输入法「确定候选词」，放行且不能 preventDefault
                  if (ime.shouldSubmitOnEnter(e) && !e.shiftKey) { e.preventDefault(); void send() }
                }}
                placeholder={isWorkMode ? '输入需求，或拖入文件作为附件…' : '输入问题，或拖入文件/图片作为附件（Enter 发送）'}
              />
            </PromptInputBody>
            <PromptInputFooter>
              <PromptInputTools>
                <PromptInputButton onClick={() => void pickAttachments()} disabled={preparing} title="添加附件：图片 / 文档 / 代码，或直接拖入对话区">
                  <Paperclip className="size-3.5 shrink-0" />
                  <span className="truncate">{attachments.length ? `附件 · ${attachments.length}` : '附件'}</span>
                </PromptInputButton>
                <PromptInputButton data-chat-config active={panel === 'model'} onClick={() => setPanel(panel === 'model' ? null : 'model')} title="选择本次对话使用的模型">
                  <Cpu className="size-3.5 shrink-0" />
                  <span className="truncate">{activeModel?.name ?? '选择模型'}</span>
                </PromptInputButton>
                <PromptInputButton data-chat-config active={panel === 'kb' || selectedKbs.length > 0} onClick={() => setPanel(panel === 'kb' ? null : 'kb')} title="选择检索的知识库（可多选）">
                  <Layers className="size-3.5 shrink-0" />
                  <span className="truncate">{selectedKbs.length ? `知识库 · ${selectedKbs.length}` : '选择知识库'}</span>
                </PromptInputButton>
                <PromptInputButton data-chat-config active={panel === 'skill' || selectedSkills.length > 0} onClick={() => setPanel(panel === 'skill' ? null : 'skill')} title="选择本次对话启用的技能（可多选）">
                  <Wand2 className="size-3.5 shrink-0" />
                  <span className="truncate">{selectedSkills.length ? `技能 · ${selectedSkills.length}` : '技能'}</span>
                </PromptInputButton>
                <PromptInputButton data-chat-config active={panel === 'preview'} onClick={() => void runPreview()} title="发送前预览 MiniSearch 会命中哪些片段">
                  <ScanSearch className="size-3.5 shrink-0" /><span className="truncate">检索预览</span>
                </PromptInputButton>
                {isWorkMode ? (
                  <div className="inline-flex h-7 max-w-[220px] items-center gap-1.5 rounded-lg border border-primary/45 bg-primary/12 px-2 text-[11px] font-medium text-primary">
                    <FolderOpen className="size-3.5 shrink-0" />
                    <span className="truncate" title={workDir}>{workDir.split(/[\\/]/).pop()}</span>
                    <button type="button" onClick={() => setWorkDir('')} title="退出工作模式" className="shrink-0 hover:text-foreground"><X className="size-3" /></button>
                  </div>
                ) : (
                  <PromptInputButton onClick={() => void pickWorkDir()} title="选择工作目录后进入工作模式">
                    <FolderOpen className="size-3.5 shrink-0" /><span>工作目录</span>
                  </PromptInputButton>
                )}
              </PromptInputTools>
              <PromptInputSubmit disabled={(!input.trim() && attachments.length === 0) || loading || preparing} loading={loading} />
            </PromptInputFooter>
            <PromptInputHint>Enter 发送 · Shift + Enter 换行 · 拖入文件/图片作为附件 · 图片需模型支持视觉能力</PromptInputHint>
          </PromptInput>
        </div>
      </div>
    </div>
  )
}
