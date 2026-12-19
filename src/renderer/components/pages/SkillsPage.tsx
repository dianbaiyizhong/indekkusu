/**
 * 技能配置页：管理可复用的指令（技能）。
 * - 启用后的技能在问答里有两种用法：对话里手动勾选（指令直接进系统提示）；
 *   未勾选的也会作为 use_skill 工具暴露给模型，由模型按描述判断是否取用。
 */
import { useEffect, useState } from 'react'
import { Wand2, Plus, Pencil, Trash2, Check, X, Sparkles, FolderUp, Link2, Package, FolderOpen, Loader2, Database, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Button } from '@/renderer/components/ui/button'
import { Badge } from '@/renderer/components/ui/badge'
import { Input } from '@/renderer/components/ui/input'
import { Label } from '@/renderer/components/ui/label'
import { Textarea } from '@/renderer/components/ui/textarea'
import { Switch } from '@/renderer/components/ui/switch'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/renderer/components/ui/card'
import { api, errorMessage, unwrap } from '../../api'
import type { KbSkillPreview, KnowledgeBase, Skill } from '@/shared/types'

interface FormState {
  name: string
  description: string
  instructions: string
  enabled: boolean
}

const emptyForm: FormState = { name: '', description: '', instructions: '', enabled: true }

/** 把字节数格式化成人类可读体积 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const TEMPLATE = `适用场景：说明什么时候该用这个技能。

步骤：
1. 先确认……
2. 再……
3. 输出格式：……`

export default function SkillsPage({ notify }: { notify: (msg: string, kind?: 'ok' | 'err') => void }) {
  const [skills, setSkills] = useState<Skill[]>([])
  const [form, setForm] = useState<FormState>(emptyForm)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [importing, setImporting] = useState(false)
  const [githubUrl, setGithubUrl] = useState('')
  const [overwrite, setOverwrite] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  // 知识库转技能
  const [showKbExport, setShowKbExport] = useState(false)
  const [kbList, setKbList] = useState<KnowledgeBase[]>([])
  const [kbId, setKbId] = useState('')
  const [kbPreview, setKbPreview] = useState<KbSkillPreview | null>(null)
  const [kbName, setKbName] = useState('')
  const [kbDesc, setKbDesc] = useState('')
  const [kbExtra, setKbExtra] = useState('')
  const [kbOverwrite, setKbOverwrite] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [previewing, setPreviewing] = useState(false)

  const load = async () => {
    try {
      const [skillList, kbResult] = await Promise.all([api.skills.list(), api.kb.list()])
      setSkills(unwrap(skillList))
      setKbList(unwrap(kbResult))
    } catch (error) {
      notify(errorMessage(error), 'err')
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function startCreate() {
    setEditingId(null)
    setForm(emptyForm)
    setShowForm(true)
  }

  function startEdit(skill: Skill) {
    setEditingId(skill.id)
    setForm({
      name: skill.name,
      description: skill.description,
      instructions: skill.instructions,
      enabled: skill.enabled,
    })
    setShowForm(true)
  }

  function closeForm() {
    setShowForm(false)
    setEditingId(null)
    setForm(emptyForm)
  }

  async function save() {
    if (!form.name.trim()) { notify('技能名称不能为空', 'err'); return }
    if (!form.instructions.trim()) { notify('技能指令不能为空', 'err'); return }
    setSaving(true)
    try {
      unwrap(await api.skills.save({
        id: editingId ?? undefined,
        name: form.name,
        description: form.description,
        instructions: form.instructions,
        enabled: form.enabled,
      }))
      notify(editingId ? '技能已更新' : '技能已创建', 'ok')
      closeForm()
      await load()
    } catch (error) {
      notify(errorMessage(error), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function remove(skill: Skill) {
    try {
      unwrap(await api.skills.remove(skill.id))
      if (editingId === skill.id) closeForm()
      notify(`已删除技能「${skill.name}」`, 'ok')
      await load()
    } catch (error) {
      notify(errorMessage(error), 'err')
    }
  }

  async function toggle(skill: Skill, enabled: boolean) {
    try {
      const updated = unwrap(await api.skills.toggle(skill.id, enabled))
      setSkills((prev) => prev.map((s) => (s.id === updated.id ? updated : s)))
    } catch (error) {
      notify(errorMessage(error), 'err')
    }
  }

  async function importFromPath(kind: 'dir' | 'zip') {
    setImporting(true)
    try {
      const skill = unwrap(await api.skills.importPath(kind, overwrite))
      if (!skill) return // 用户取消了选择框
      notify(`已导入技能包「${skill.name}」（${skill.files.length} 个文件）`, 'ok')
      setShowImport(false)
      await load()
    } catch (error) {
      notify(errorMessage(error), 'err')
    } finally {
      setImporting(false)
    }
  }

  async function importFromGitHub() {
    const url = githubUrl.trim()
    if (!url) { notify('请粘贴 GitHub 链接', 'err'); return }
    setImporting(true)
    try {
      const skill = unwrap(await api.skills.importGitHub(url, overwrite))
      notify(`已从 GitHub 导入技能包「${skill.name}」（${skill.files.length} 个文件）`, 'ok')
      setGithubUrl('')
      setShowImport(false)
      await load()
    } catch (error) {
      notify(errorMessage(error), 'err')
    } finally {
      setImporting(false)
    }
  }

  /** 选择知识库：拉取预览并预填名称/描述 */
  async function selectKb(id: string) {
    setKbId(id)
    setKbPreview(null)
    setKbName('')
    setKbDesc('')
    if (!id) return
    setPreviewing(true)
    try {
      const preview = unwrap(await api.skills.previewKb(id))
      setKbPreview(preview)
      setKbName(`${preview.kbName}参考`)
      setKbDesc(`用户的问题需要参考知识库「${preview.kbName}」的资料时使用；内含 ${preview.docCount} 份文档原文摘录。`)
    } catch (error) {
      notify(errorMessage(error), 'err')
    } finally {
      setPreviewing(false)
    }
  }

  async function exportFromKb() {
    if (!kbId) { notify('请选择知识库', 'err'); return }
    if (!kbName.trim()) { notify('技能名称不能为空', 'err'); return }
    setExporting(true)
    try {
      const skill = unwrap(await api.skills.exportKb({
        kbId,
        name: kbName.trim(),
        description: kbDesc.trim(),
        extraInstructions: kbExtra.trim(),
        overwrite: kbOverwrite,
      }))
      notify(`已从知识库导出技能「${skill.name}」（${(skill as Skill & { kbDocCount?: number }).kbDocCount ?? 0} 份文档）`, 'ok')
      setShowKbExport(false)
      setKbExtra('')
      await load()
    } catch (error) {
      notify(errorMessage(error), 'err')
    } finally {
      setExporting(false)
    }
  }

  const enabledCount = skills.filter((s) => s.enabled).length

  return (
    <div className="h-full min-h-0 overflow-y-auto pr-1">
      <div className="mx-auto max-w-[920px] space-y-4 pb-2">
        <div className="flex items-center gap-2">
          <Wand2 className="size-[18px] text-primary" />
          <h2 className="text-base font-semibold">技能配置</h2>
          <span className="text-[11px] text-muted-foreground">可复用的指令，问答时手动勾选或由模型按需调用</span>
          <div className="ml-auto flex items-center gap-2">
            <Button
              variant={showKbExport ? 'default' : 'outline'}
              size="sm"
              className="h-7 gap-1 text-[11px]"
              onClick={() => { setShowKbExport((v) => !v); setShowImport(false); setShowForm(false) }}
            >
              <Database className="size-3.5" />知识库转技能
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1 text-[11px]"
              onClick={() => { setShowImport((v) => !v); setShowForm(false); setShowKbExport(false) }}
            >
              <FolderUp className="size-3.5" />导入技能包
            </Button>
            <Button size="sm" className="h-7 gap-1 text-[11px]" onClick={() => { startCreate(); setShowKbExport(false) }}>
              <Plus className="size-3.5" />新建技能
            </Button>
          </div>
        </div>

        <Card className="border-border/70 bg-card/40">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="size-4 text-primary" />技能怎么用
            </CardTitle>
            <CardDescription>
              启用后的技能有两种触发方式：在对话输入框上方手动勾选（指令直接注入系统提示，模型必须遵循）；没勾选的启用技能会作为工具
              <code className="mx-1 rounded bg-muted/60 px-1 py-0.5 text-[10px]">use_skill</code>
              暴露给模型，模型按「描述」判断是否取用。停用的技能两种方式都不会出现。当前启用 {enabledCount} / {skills.length} 个。
              <br />
              <span className="text-foreground/80">文件包技能</span>：导入带 <code className="mx-1 rounded bg-muted/60 px-1 py-0.5 text-[10px]">SKILL.md</code> 的开源技能包，或用「知识库转技能」把现有知识库导出成参考文档包，模型取用时能用
              <code className="mx-1 rounded bg-muted/60 px-1 py-0.5 text-[10px]">read_skill_file</code> 按需读取包内的参考文档、模板与脚本。
            </CardDescription>
          </CardHeader>
        </Card>

        {showKbExport && (
          <Card className="border-primary/40 bg-card/60">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Database className="size-4 text-primary" />从知识库生成技能
              </CardTitle>
              <CardDescription>
                把一个知识库的全部文档导出成标准技能包（<code className="rounded bg-muted/60 px-1 py-0.5 text-[10px]">SKILL.md</code> +
                <code className="mx-1 rounded bg-muted/60 px-1 py-0.5 text-[10px]">references/</code>），问答时就能像其它技能一样勾选或让模型按需读取，作为参考知识库来开发。
                这是<strong className="text-foreground/90">静态快照</strong>，知识库更新后需重新导出。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div>
                <Label className="mb-1.5 block text-xs">选择知识库</Label>
                <Select value={kbId || '__none'} onValueChange={(v) => void selectKb(v === '__none' ? '' : v)}>
                  <SelectTrigger className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">— 请选择 —</SelectItem>
                    {kbList.map((kb) => <SelectItem key={kb.id} value={kb.id}>{kb.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>

              {previewing && (
                <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />正在分析知识库规模…
                </div>
              )}
              {kbPreview && (
                <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
                  <span className="text-foreground/90">{kbPreview.kbName}</span> · {kbPreview.docCount} 份文档 · {kbPreview.chunkCount} 个分块 · 正文约 {formatBytes(kbPreview.totalBytes)}
                  {kbPreview.splitFiles > 0 && <> · {kbPreview.splitFiles} 份文档过大会自动分片</>}
                  {kbPreview.docCount === 0 && <span className="ml-1 text-destructive">（没有可导出的文档，请先在知识库页面建索引）</span>}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label className="mb-1.5 block text-xs">技能名称</Label>
                  <Input value={kbName} onChange={(e) => setKbName(e.target.value)} placeholder="例如：公司规范参考" className="h-8 text-xs" />
                </div>
                <div>
                  <Label className="mb-1.5 block text-xs">描述（何时使用）</Label>
                  <Input value={kbDesc} onChange={(e) => setKbDesc(e.target.value)} placeholder="描述决定模型能否按需选对技能" className="h-8 text-xs" />
                </div>
              </div>
              <div>
                <Label className="mb-1.5 block text-xs">附加说明（可选）</Label>
                <Textarea
                  value={kbExtra}
                  onChange={(e) => setKbExtra(e.target.value)}
                  placeholder="例如：回答时优先引用其中的接口约定；代码要遵循文档里的命名规范…"
                  className="min-h-[80px] text-xs leading-relaxed"
                />
              </div>
              <div className="flex items-center justify-between pt-1">
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Switch checked={kbOverwrite} onCheckedChange={setKbOverwrite} />
                  覆盖同名技能
                </label>
                <div className="flex items-center gap-2">
                  <Button variant="ghost" size="sm" className="h-7 gap-1 text-[11px]" onClick={() => setShowKbExport(false)}>
                    <X className="size-3.5" />收起
                  </Button>
                  <Button size="sm" className="h-7 gap-1 text-[11px]" onClick={() => void exportFromKb()} disabled={exporting || !kbId || !kbPreview || kbPreview.docCount === 0}>
                    {exporting ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                    {exporting ? '导出中…' : '生成技能'}
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {showImport && (
          <Card className="border-primary/40 bg-card/60">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Package className="size-4 text-primary" />导入技能包
              </CardTitle>
              <CardDescription>
                支持标准的开源技能包：包根目录（或其下 3 层内）要有 <code className="rounded bg-muted/60 px-1 py-0.5 text-[10px]">SKILL.md</code>，
                其 YAML frontmatter 里的 <code className="rounded bg-muted/60 px-1 py-0.5 text-[10px]">name</code> / <code className="rounded bg-muted/60 px-1 py-0.5 text-[10px]">description</code> 会成为技能名称与描述，正文即指令。
                整包会复制到应用数据目录，问答时模型可按需读取包内文件。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" className="h-8 gap-1 text-[11px]" onClick={() => void importFromPath('dir')} disabled={importing}>
                  {importing ? <Loader2 className="size-3.5 animate-spin" /> : <FolderUp className="size-3.5" />}
                  选择文件夹
                </Button>
                <Button variant="outline" size="sm" className="h-8 gap-1 text-[11px]" onClick={() => void importFromPath('zip')} disabled={importing}>
                  <Package className="size-3.5" />选择 .zip
                </Button>
                <span className="text-[11px] text-muted-foreground">会自动跳过 node_modules、.git、dist 等目录</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={githubUrl}
                  onChange={(e) => setGithubUrl(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void importFromGitHub() }}
                  placeholder="https://github.com/owner/repo 或 …/tree/main/skills/foo"
                  className="h-8 min-w-[260px] flex-1 text-xs"
                />
                <Button size="sm" className="h-8 gap-1 text-[11px]" onClick={() => void importFromGitHub()} disabled={importing}>
                  {importing ? <Loader2 className="size-3.5 animate-spin" /> : <Link2 className="size-3.5" />}
                  从 GitHub 导入
                </Button>
              </div>
              <div className="flex items-center justify-between pt-1">
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Switch checked={overwrite} onCheckedChange={setOverwrite} />
                  覆盖同名技能包（手写技能不会被覆盖）
                </label>
                <Button variant="ghost" size="sm" className="h-7 gap-1 text-[11px]" onClick={() => setShowImport(false)}>
                  <X className="size-3.5" />收起
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {showForm && (
          <Card className="border-primary/40 bg-card/60">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">{editingId ? '编辑技能' : '新建技能'}</CardTitle>
              <CardDescription>名称与描述决定模型能否选对技能；指令是技能被取用后真正生效的内容。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label className="mb-1.5 block text-xs">名称</Label>
                  <Input
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="例如：周报生成"
                    className="h-8 text-xs"
                  />
                </div>
                <div>
                  <Label className="mb-1.5 block text-xs">描述（何时使用）</Label>
                  <Input
                    value={form.description}
                    onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                    placeholder="例如：用户要写周报、总结本周工作时使用"
                    className="h-8 text-xs"
                  />
                </div>
              </div>
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <Label className="text-xs">指令</Label>
                  <button
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, instructions: f.instructions || TEMPLATE }))}
                    className="text-[10px] text-primary hover:underline"
                  >
                    填入模板
                  </button>
                </div>
                <Textarea
                  value={form.instructions}
                  onChange={(e) => setForm((f) => ({ ...f, instructions: e.target.value }))}
                  placeholder="写清步骤、约束与输出格式，支持 Markdown"
                  className="min-h-[180px] text-xs leading-relaxed"
                />
              </div>
              <div className="flex items-center justify-between pt-1">
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Switch checked={form.enabled} onCheckedChange={(v) => setForm((f) => ({ ...f, enabled: v }))} />
                  保存后立即启用
                </label>
                <div className="flex items-center gap-2">
                  <Button variant="ghost" size="sm" className="h-7 gap-1 text-[11px]" onClick={closeForm}>
                    <X className="size-3.5" />取消
                  </Button>
                  <Button size="sm" className="h-7 gap-1 text-[11px]" onClick={() => void save()} disabled={saving}>
                    <Check className="size-3.5" />{saving ? '保存中…' : '保存'}
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {skills.length === 0 && !showForm && (
          <div className="rounded-xl border border-dashed border-border/70 p-8 text-center text-xs leading-relaxed text-muted-foreground">
            还没有技能。点右上角「新建技能」手写一段指令，点「知识库转技能」把现有知识库导出成参考文档包，或点「导入技能包」把开源的 SKILL.md 技能包收进来。
          </div>
        )}

        <div className="space-y-2">
          {skills.map((skill) => (
            <div
              key={skill.id}
              className={cn(
                'group rounded-xl border px-3.5 py-3 transition-colors',
                skill.enabled ? 'border-border/70 bg-card/40' : 'border-border/40 bg-card/20 opacity-70',
                editingId === skill.id && 'border-primary/50',
              )}
            >
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-medium">{skill.name}</span>
                    <Badge variant={skill.enabled ? 'default' : 'outline'} className="h-4 px-1.5 text-[9px]">
                      {skill.enabled ? '已启用' : '已停用'}
                    </Badge>
                    {skill.source === 'kb' && (
                      <Badge variant="outline" className="h-4 gap-1 px-1.5 text-[9px]">
                        <Database className="size-2.5" />知识库 · {skill.kbDocCount ?? 0} 份文档
                      </Badge>
                    )}
                    {(skill.source === 'package' || skill.source === 'kb') && (
                      <Badge
                        variant="outline"
                        className="h-4 cursor-pointer gap-1 px-1.5 text-[9px]"
                        onClick={() => setExpandedId(expandedId === skill.id ? null : skill.id)}
                        title="点击查看包内文件"
                      >
                        <Package className="size-2.5" />{skill.files.length} 个文件
                      </Badge>
                    )}
                  </div>
                  {skill.description && (
                    <p className="mt-1 truncate text-[11px] text-muted-foreground">{skill.description}</p>
                  )}
                  <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-[11px] leading-relaxed text-muted-foreground/80">
                    {skill.instructions}
                  </p>
                  {(skill.source === 'package' || skill.source === 'kb') && expandedId === skill.id && (
                    <div className="mt-2 rounded-lg border border-border/60 bg-muted/30 p-2">
                      <div className="mb-1 flex items-center gap-2 text-[10px] text-muted-foreground">
                        <span>包内文件</span>
                        {skill.source === 'kb' && <span>· 来自知识库，更新后请重新导出</span>}
                        {skill.sourceUrl && <span className="truncate">· 来源 {skill.sourceUrl}</span>}
                      </div>
                      <div className="max-h-40 overflow-y-auto font-mono text-[10px] leading-relaxed text-muted-foreground/90">
                        {skill.files.map((f) => <div key={f} className="truncate">{f}</div>)}
                      </div>
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Switch
                    checked={skill.enabled}
                    onCheckedChange={(v) => void toggle(skill, v)}
                    aria-label={`启用技能 ${skill.name}`}
                  />
                  {(skill.source === 'package' || skill.source === 'kb') && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      onClick={() => void api.skills.reveal(skill.id).catch((error) => notify(errorMessage(error), 'err'))}
                      title="在文件管理器中打开技能包"
                    >
                      <FolderOpen className="size-3.5" />
                    </Button>
                  )}
                  <Button variant="ghost" size="icon" className="size-7" onClick={() => startEdit(skill)} title="编辑">
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground hover:text-destructive"
                    onClick={() => void remove(skill)}
                    title="删除"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
