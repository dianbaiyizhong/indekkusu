import { useEffect, useMemo, useState } from 'react'
import { Settings2, Sparkles, Trash2, Pencil, Check, Plus, LockKeyhole, SlidersHorizontal, RefreshCw, Loader2, X, Infinity as InfinityIcon, Network } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/renderer/components/ui/button'
import { Badge } from '@/renderer/components/ui/badge'
import { Input } from '@/renderer/components/ui/input'
import { Label } from '@/renderer/components/ui/label'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/renderer/components/ui/card'
import { api, errorMessage, unwrap } from '../../api'
import type { EmbeddingConfig, ModelConfig } from '@/shared/types'

interface Preset {
  id: string
  name: string
  baseUrl: string
  model: string
}

const PRESETS: Preset[] = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'qwen', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'glm', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { id: 'moonshot', name: 'Moonshot', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { id: 'ollama', name: 'Ollama 本地', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' },
  { id: 'custom', name: '自定义兼容', baseUrl: '', model: '' },
]

interface FormState {
  name: string
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
  maxTokens: number
}

const emptyForm: FormState = { name: '', baseUrl: '', apiKey: '', model: '', temperature: 0.7, maxTokens: 0 }

export default function SettingsPage({ notify }: { notify: (msg: string, kind?: 'ok' | 'err') => void }) {
  const [models, setModels] = useState<ModelConfig[]>([])
  const [presetId, setPresetId] = useState('deepseek')
  const [form, setForm] = useState<FormState>(emptyForm)
  const [editingId, setEditingId] = useState<string | null>(null)
  /** 从服务端 /models 拉到的模型 id（本页临时状态，不落库） */
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [modelFilter, setModelFilter] = useState('')
  const [loadingModels, setLoadingModels] = useState(false)
  /** Agent 最大工具调用轮数（settings: agentMaxRounds），默认无限制；agentRounds 仅作关闭无限制时的数值兜底 */
  const [agentRounds, setAgentRounds] = useState('50')
  const [roundsUnlimited, setRoundsUnlimited] = useState(true)
  /** 向量检索（RAG）的 embedding 配置（settings: embeddingConfig）；留空 = 未启用 */
  const [embedForm, setEmbedForm] = useState<EmbeddingConfig>({ baseUrl: '', apiKey: '', model: '' })
  const [embedSaving, setEmbedSaving] = useState(false)
  const [embedTesting, setEmbedTesting] = useState(false)
  /** embedding 服务拉到的可选模型 id */
  const [embedModels, setEmbedModels] = useState<string[]>([])

  /** 已加载模型按输入过滤，大小写不敏感 */
  const filteredModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase()
    return q ? fetchedModels.filter((id) => id.toLowerCase().includes(q)) : fetchedModels
  }, [fetchedModels, modelFilter])

  const load = async () => {
    try {
      setModels(unwrap(await api.models.list()))
    } catch (error) {
      notify(errorMessage(error), 'err')
    }
  }

  useEffect(() => {
    void load()
    applyPreset('deepseek')
    void api.settings
      .get('agentMaxRounds')
      .then((res) => {
        const raw = unwrap(res)
        if (raw == null || raw === '' || raw === '0') {
          // 无存档 / 显式 0 → 默认无限制
          setRoundsUnlimited(true)
        } else {
          const n = Number(raw)
          if (Number.isFinite(n) && n > 0) {
            setAgentRounds(String(Math.floor(n)))
            setRoundsUnlimited(false)
          }
        }
      })
      .catch(() => {})
    void api.settings
      .get('embeddingConfig')
      .then((res) => {
        const raw = unwrap(res)
        if (raw) setEmbedForm(JSON.parse(raw) as EmbeddingConfig)
      })
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function applyPreset(id: string) {
    const p = PRESETS.find((x) => x.id === id)
    if (!p) return
    setPresetId(id)
    setForm((f) => ({ ...f, name: f.name || p.name, baseUrl: p.baseUrl, model: p.model }))
    // 换了服务地址，之前拉到的模型列表已不适用
    setFetchedModels([])
    setModelFilter('')
  }

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }))
  }

  /** 用当前 Base URL + API Key 拉取服务端模型列表，供下拉选择 */
  async function fetchModels() {
    if (!form.baseUrl.trim()) {
      notify('请先填写 Base URL，再加载模型列表', 'err')
      return
    }
    setLoadingModels(true)
    try {
      const ids = unwrap(await api.models.fetchModels({ baseUrl: form.baseUrl, apiKey: form.apiKey }))
      setFetchedModels(ids)
      setModelFilter('')
      notify(`已加载 ${ids.length} 个模型`, 'ok')
    } catch (error) {
      notify(errorMessage(error), 'err')
    } finally {
      setLoadingModels(false)
    }
  }

  async function save() {
    if (!form.name.trim() || !form.baseUrl.trim() || !form.model.trim()) {
      notify('请填写配置名称、Base URL 和模型名', 'err')
      return
    }
    try {
      const saved = unwrap(
        await api.models.save({
          ...(editingId ? { id: editingId } : {}),
          name: form.name.trim(),
          baseUrl: form.baseUrl.trim(),
          apiKey: form.apiKey.trim(),
          model: form.model.trim(),
          temperature: form.temperature,
          maxTokens: form.maxTokens,
          isActive: editingId ? models.find((m) => m.id === editingId)?.isActive ?? false : models.length === 0,
        }),
      )
      if (saved.isActive) await api.models.activate(saved.id)
      setEditingId(null)
      setForm(emptyForm)
      setFetchedModels([])
      setModelFilter('')
      await load()
      notify(`模型「${saved.name}」已保存`, 'ok')
    } catch (error) {
      notify(errorMessage(error), 'err')
    }
  }

  function edit(cfg: ModelConfig) {
    setEditingId(cfg.id)
    setPresetId('custom')
    setForm({
      name: cfg.name, baseUrl: cfg.baseUrl, apiKey: cfg.apiKey,
      model: cfg.model, temperature: cfg.temperature, maxTokens: cfg.maxTokens,
    })
    setFetchedModels([])
    setModelFilter('')
  }

  async function activate(id: string) {
    try {
      await api.models.activate(id)
      await load()
      notify('已切换当前模型', 'ok')
    } catch (error) {
      notify(errorMessage(error), 'err')
    }
  }

  async function remove(id: string) {
    try {
      await api.models.remove(id)
      if (editingId === id) {
        setEditingId(null)
        setForm(emptyForm)
        setFetchedModels([])
        setModelFilter('')
      }
      await load()
      notify('配置已删除', 'ok')
    } catch (error) {
      notify(errorMessage(error), 'err')
    }
  }

  /** 持久化 Agent 最大工具调用轮数；0 = 无限制 */
  async function saveAgentRounds(unlimited: boolean, raw: string) {
    const value = unlimited ? '0' : String(Math.max(1, Math.floor(Number(raw) || 1)))
    try {
      await unwrap(await api.settings.set('agentMaxRounds', value))
    } catch (error) {
      notify(errorMessage(error), 'err')
    }
  }

  function toggleRoundsUnlimited() {
    const next = !roundsUnlimited
    setRoundsUnlimited(next)
    void saveAgentRounds(next, agentRounds)
  }

  function commitAgentRounds(raw: string) {
    const n = Math.max(1, Math.floor(Number(raw) || 1))
    setAgentRounds(String(n))
    void saveAgentRounds(false, String(n))
  }

  function setEmbed<K extends keyof EmbeddingConfig>(key: K, value: EmbeddingConfig[K]) {
    setEmbedForm((f) => ({ ...f, [key]: value }))
  }

  /** 保存向量模型配置；清空即停用（检索回退纯 BM25） */
  async function saveEmbedding() {
    const cfg: EmbeddingConfig = {
      baseUrl: embedForm.baseUrl.trim(),
      apiKey: embedForm.apiKey.trim(),
      model: embedForm.model.trim(),
    }
    setEmbedSaving(true)
    try {
      await unwrap(await api.settings.set('embeddingConfig', JSON.stringify(cfg)))
      notify(cfg.baseUrl && cfg.model ? '向量模型配置已保存；已有知识库需「重建索引」才会生成向量' : '向量检索已停用（配置为空）', 'ok')
    } catch (error) {
      notify(errorMessage(error), 'err')
    } finally {
      setEmbedSaving(false)
    }
  }

  /** 测试 /embeddings 连通性，返回向量维度 */
  async function testEmbedding() {
    if (!embedForm.baseUrl.trim() || !embedForm.model.trim()) {
      notify('请先填写 Base URL 和模型名再测试', 'err')
      return
    }
    setEmbedTesting(true)
    try {
      const { dim } = unwrap(await api.embeddings.test({ baseUrl: embedForm.baseUrl.trim(), apiKey: embedForm.apiKey.trim(), model: embedForm.model.trim() }))
      notify(`连接成功，向量维度 ${dim}`, 'ok')
    } catch (error) {
      notify(errorMessage(error), 'err')
    } finally {
      setEmbedTesting(false)
    }
  }

  /** 用当前 Base URL + API Key 拉取 embedding 服务模型列表 */
  async function fetchEmbedModels() {
    if (!embedForm.baseUrl.trim()) {
      notify('请先填写 Base URL，再加载模型列表', 'err')
      return
    }
    try {
      const ids = unwrap(await api.models.fetchModels({ baseUrl: embedForm.baseUrl.trim(), apiKey: embedForm.apiKey.trim() }))
      setEmbedModels(ids)
      notify(`已加载 ${ids.length} 个模型`, 'ok')
    } catch (error) {
      notify(errorMessage(error), 'err')
    }
  }

  return (
    <div className="flex h-full min-h-0 gap-5">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        <div className="flex items-center gap-2">
          <Settings2 className="size-[18px] text-primary" />
          <h2 className="text-base font-semibold">模型配置</h2>
          <span className="text-[11px] text-muted-foreground">支持 OpenAI 兼容协议 · 可自动拉取模型列表</span>
        </div>

        {/* 模型表单 */}
        <Card className="border-border/70 bg-card/40">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="size-4 text-primary" />
              {editingId ? '编辑模型配置' : '添加模型配置'}
            </CardTitle>
            <CardDescription>可先用预设填充，再填好 Base URL / 密钥点「加载模型列表」直接点选模型，最后按需微调参数。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label className="mb-2 block">快速预设</Label>
              <div className="flex flex-wrap gap-1.5">
                {PRESETS.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => applyPreset(p.id)}
                    className={cn(
                      'rounded-full border px-3 py-1 text-[11px] font-medium transition-all',
                      presetId === p.id
                        ? 'border-primary/50 bg-primary/15 text-primary'
                        : 'border-border/60 text-muted-foreground hover:border-primary/40 hover:text-foreground',
                    )}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-x-4 gap-y-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="cfg-name">配置名称</Label>
                <Input id="cfg-name" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="例如：DeepSeek 主力" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cfg-model">模型名</Label>
                <Input id="cfg-model" value={form.model} onChange={(e) => set('model', e.target.value)} placeholder="deepseek-chat" />
              </div>
              <div className="col-span-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="cfg-url">Base URL</Label>
                  <button
                    type="button"
                    disabled={loadingModels || !form.baseUrl.trim()}
                    onClick={() => void fetchModels()}
                    title="从该服务的 /models 接口拉取可用模型列表"
                    className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary transition-colors hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {loadingModels ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
                    {loadingModels ? '加载中…' : '加载模型列表'}
                  </button>
                </div>
                <Input id="cfg-url" value={form.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} placeholder="https://api.example.com/v1" />
                {fetchedModels.length > 0 && (
                  <div className="rounded-lg border border-border/70 bg-background/30 p-2">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="text-[10px] text-muted-foreground">
                        服务返回 {fetchedModels.length} 个模型，点选即可填入上方模型名
                      </span>
                      <button
                        type="button"
                        onClick={() => { setFetchedModels([]); setModelFilter('') }}
                        className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3" />收起
                      </button>
                    </div>
                    <Input
                      value={modelFilter}
                      onChange={(e) => setModelFilter(e.target.value)}
                      placeholder="搜索模型…"
                      className="h-7 text-[11px]"
                    />
                    <div className="mt-1.5 grid max-h-40 grid-cols-2 gap-1 overflow-y-auto pr-0.5">
                      {filteredModels.map((id) => (
                        <button
                          key={id}
                          type="button"
                          title={id}
                          onClick={() => { set('model', id); setFetchedModels([]); setModelFilter('') }}
                          className={cn(
                            'flex items-center gap-1 rounded px-2 py-1 text-left text-[11px] transition-colors',
                            form.model === id
                              ? 'bg-primary/15 text-primary'
                              : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                          )}
                        >
                          {form.model === id && <Check className="size-3 shrink-0" />}
                          <span className="truncate">{id}</span>
                        </button>
                      ))}
                      {filteredModels.length === 0 && (
                        <div className="col-span-2 py-2 text-center text-[10px] text-muted-foreground">没有匹配的模型</div>
                      )}
                    </div>
                  </div>
                )}
              </div>
              <div className="col-span-2 space-y-1.5">
                <Label htmlFor="cfg-key" className="flex items-center gap-1.5">
                  <LockKeyhole className="size-3" />API Key
                </Label>
                <Input id="cfg-key" type="password" value={form.apiKey} onChange={(e) => set('apiKey', e.target.value)} placeholder="sk-...（Ollama 可留空）" />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-5 pt-1">
              <div className="space-y-2">
                <div className="flex justify-between text-xs">
                  <Label>温度 temperature</Label>
                  <span className="tabular-nums text-primary">{form.temperature.toFixed(1)}</span>
                </div>
                <input
                  type="range" min={0} max={2} step={0.1} value={form.temperature}
                  onChange={(e) => set('temperature', Number(e.target.value))}
                  className="w-full accent-[var(--primary)]"
                />
              </div>
              <div className="space-y-2">
                <div className="flex justify-between text-xs">
                  <Label>最大 tokens</Label>
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums text-primary">{form.maxTokens > 0 ? form.maxTokens : '无限制'}</span>
                    <button
                      type="button"
                      title={form.maxTokens > 0 ? '不限制输出长度（不向服务端发送 max_tokens）' : '恢复固定上限'}
                      onClick={() => set('maxTokens', form.maxTokens > 0 ? 0 : 2048)}
                      className={cn(
                        'inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                        form.maxTokens <= 0
                          ? 'border-primary/50 bg-primary/15 text-primary'
                          : 'border-border/60 text-muted-foreground hover:border-primary/40 hover:text-foreground',
                      )}
                    >
                      <InfinityIcon className="size-3" />无限制
                    </button>
                  </div>
                </div>
                <input
                  type="range" min={512} max={8192} step={256} disabled={form.maxTokens <= 0}
                  value={form.maxTokens > 0 ? form.maxTokens : 2048}
                  onChange={(e) => set('maxTokens', Number(e.target.value))}
                  className="w-full accent-[var(--primary)] disabled:opacity-40"
                />
              </div>
            </div>

            <div className="flex items-center gap-2.5 pt-2">
              <Button onClick={() => void save()}>
                {editingId ? <Check className="size-4" /> : <Plus className="size-4" />}
                {editingId ? '保存修改' : '添加模型'}
              </Button>
              {editingId && (
                <Button variant="ghost" onClick={() => { setEditingId(null); setForm(emptyForm) }}>
                  取消编辑
                </Button>
              )}
              <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                <LockKeyhole className="size-3" />密钥仅保存在本机
              </span>
            </div>
          </CardContent>
        </Card>

        {/* Agent 参数 */}
        <Card className="border-border/70 bg-card/40">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <SlidersHorizontal className="size-4 text-primary" />
              Agent 参数
            </CardTitle>
            <CardDescription>控制工作模式下模型的自主循环行为，对所有模型配置生效。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="cfg-rounds">最大工具调用轮数</Label>
              <button
                type="button"
                title={roundsUnlimited ? '恢复固定轮数上限' : '不设上限，模型会一直执行到任务完成'}
                onClick={toggleRoundsUnlimited}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors',
                  roundsUnlimited
                    ? 'border-primary/50 bg-primary/15 text-primary'
                    : 'border-border/60 text-muted-foreground hover:border-primary/40 hover:text-foreground',
                )}
              >
                <InfinityIcon className="size-3" />无限制
              </button>
            </div>
            {roundsUnlimited ? (
              <p className="text-[11px] text-muted-foreground">
                已设为无限制：模型会循环调用工具直到任务完成。注意每轮都是一次模型请求，复杂任务可能消耗大量 token。
              </p>
            ) : (
              <Input
                id="cfg-rounds"
                type="number"
                min={1}
                value={agentRounds}
                onChange={(e) => setAgentRounds(e.target.value)}
                onBlur={(e) => commitAgentRounds(e.target.value)}
                className="h-8 w-32 text-xs"
              />
            )}
          </CardContent>
        </Card>

        {/* 向量检索（RAG） */}
        <Card className="border-border/70 bg-card/40">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Network className="size-4 text-primary" />
              向量检索（RAG）
            </CardTitle>
            <CardDescription>
              配置 OpenAI 兼容的 /embeddings 接口后，提问会用 BM25 + 向量语义两路召回并融合排序，「意思相近但字面不同」的内容也能命中。留空则只用关键词检索。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="cfg-embed-url">Base URL</Label>
                <Input
                  id="cfg-embed-url"
                  placeholder="https://api.example.com/v1"
                  value={embedForm.baseUrl}
                  onChange={(e) => setEmbed('baseUrl', e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cfg-embed-model">Embedding 模型</Label>
                <div className="flex gap-1.5">
                  <Input
                    id="cfg-embed-model"
                    placeholder="如 text-embedding-3-small / bge-m3"
                    value={embedForm.model}
                    onChange={(e) => setEmbed('model', e.target.value)}
                    className="h-8 min-w-0 flex-1 text-xs"
                  />
                  <Button type="button" variant="outline" size="sm" className="h-8 shrink-0 gap-1 text-[11px]" onClick={fetchEmbedModels}>
                    <RefreshCw className="size-3" />列表
                  </Button>
                </div>
                {embedModels.length > 0 && (
                  <select
                    value=""
                    onChange={(e) => { if (e.target.value) setEmbed('model', e.target.value) }}
                    className="h-7 w-full rounded-md border border-border/60 bg-background/60 px-2 text-[11px] text-muted-foreground"
                  >
                    <option value="">从 {embedModels.length} 个模型中选择…</option>
                    {embedModels.map((id) => (
                      <option key={id} value={id}>{id}</option>
                    ))}
                  </select>
                )}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cfg-embed-key">API Key（可留空）</Label>
              <Input
                id="cfg-embed-key"
                type="password"
                placeholder="sk-…"
                value={embedForm.apiKey}
                onChange={(e) => setEmbed('apiKey', e.target.value)}
                className="h-8 text-xs"
              />
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" className="h-7 gap-1 text-[11px]" disabled={embedSaving} onClick={saveEmbedding}>
                {embedSaving ? <Loader2 className="size-3 animate-spin" /> : <Check className="size-3" />}
                保存配置
              </Button>
              <Button variant="outline" size="sm" className="h-7 gap-1 text-[11px]" disabled={embedTesting} onClick={testEmbedding}>
                {embedTesting ? <Loader2 className="size-3 animate-spin" /> : <Network className="size-3" />}
                测试连接
              </Button>
              <span className="text-[10px] text-muted-foreground">保存后到知识库页点「重建索引」生成向量</span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 已配置模型 */}
      <div className="w-[286px] shrink-0 overflow-y-auto pr-1">
        <div className="mb-3 flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">已配置模型</h3>
          </div>
          <Badge variant="secondary">{String(models.length)}</Badge>
        </div>
        <div className="space-y-2.5">
          {models.length === 0 && (
            <div className="rounded-lg border border-dashed border-border/70 bg-card/30 p-6 text-center text-xs text-muted-foreground">
              还没有模型配置<br />请先在左侧添加
            </div>
          )}
          {models.map((m) => (
            <Card key={m.id} className={cn('border-border/60 bg-card/40', m.isActive && 'border-primary/40')}>
              <CardContent className="p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-xs font-semibold">{m.name}</span>
                      {m.isActive && <Badge variant="success" className="gap-1"><span className="size-1.5 rounded-full bg-emerald-400" />使用中</Badge>}
                    </div>
                    <div className="mt-1 truncate text-[11px] text-muted-foreground">{m.model}</div>
                    <div className="mt-0.5 truncate text-[10px] text-muted-foreground/60">{m.baseUrl}</div>
                  </div>
                </div>
                <div className="mt-3 flex gap-1.5">
                  <Button
                    size="sm" variant={m.isActive ? 'secondary' : 'default'}
                    className="h-7 flex-1 text-[11px]"
                    onClick={() => void activate(m.id)}
                    disabled={m.isActive}
                  >
                    {m.isActive ? <><Check className="size-3" />当前使用</> : '启用'}
                  </Button>
                  <Button size="icon" variant="outline" className="size-7" onClick={() => edit(m)} title="编辑">
                    <Pencil className="size-3" />
                  </Button>
                  <Button size="icon" variant="outline" className="size-7 hover:border-destructive/50 hover:text-destructive" onClick={() => void remove(m.id)} title="删除">
                    <Trash2 className="size-3" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  )
}
