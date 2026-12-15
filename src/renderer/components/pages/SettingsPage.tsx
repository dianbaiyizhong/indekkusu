import { useEffect, useState } from 'react'
import { Settings2, Sparkles, Trash2, Pencil, Check, Plus, LockKeyhole, SlidersHorizontal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/renderer/components/ui/button'
import { Badge } from '@/renderer/components/ui/badge'
import { Input } from '@/renderer/components/ui/input'
import { Label } from '@/renderer/components/ui/label'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/renderer/components/ui/card'
import { api, errorMessage, unwrap } from '../../api'
import type { ModelConfig } from '@/shared/types'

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

const emptyForm: FormState = { name: '', baseUrl: '', apiKey: '', model: '', temperature: 0.7, maxTokens: 2048 }

export default function SettingsPage({ notify }: { notify: (msg: string, kind?: 'ok' | 'err') => void }) {
  const [models, setModels] = useState<ModelConfig[]>([])
  const [presetId, setPresetId] = useState('deepseek')
  const [form, setForm] = useState<FormState>(emptyForm)
  const [editingId, setEditingId] = useState<string | null>(null)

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function applyPreset(id: string) {
    const p = PRESETS.find((x) => x.id === id)
    if (!p) return
    setPresetId(id)
    setForm((f) => ({ ...f, name: f.name || p.name, baseUrl: p.baseUrl, model: p.model }))
  }

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }))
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
      }
      await load()
      notify('配置已删除', 'ok')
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
          <span className="text-[11px] text-muted-foreground">支持所有 OpenAI 兼容协议的服务</span>
        </div>

        {/* 模型表单 */}
        <Card className="border-border/70 bg-card/40">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="size-4 text-primary" />
              {editingId ? '编辑模型配置' : '添加模型配置'}
            </CardTitle>
            <CardDescription>可先用预设填充，再按需微调参数。</CardDescription>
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
                <Label htmlFor="cfg-url">Base URL</Label>
                <Input id="cfg-url" value={form.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} placeholder="https://api.example.com/v1" />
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
                  <span className="tabular-nums text-primary">{form.maxTokens}</span>
                </div>
                <input
                  type="range" min={512} max={8192} step={256} value={form.maxTokens}
                  onChange={(e) => set('maxTokens', Number(e.target.value))}
                  className="w-full accent-[var(--primary)]"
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
