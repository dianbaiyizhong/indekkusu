import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Cloud, RefreshCw, Loader2, KeyRound, PlugZap, FolderTree, CheckSquare, Square,
  Download, Trash2, HardDrive,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useImeGuard } from '@/lib/ime'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Label } from '@/renderer/components/ui/label'
import { Badge } from '@/renderer/components/ui/badge'
import { api, errorMessage, unwrap, type S3ImportProgress } from '../../api'
import type { S3Config, S3ConfigView, S3ObjectInfo } from '@/shared/types'

interface Props {
  /** panel = 知识库详情内嵌完整面板；picker = 新建向导里配置源并选目录 */
  mode?: 'panel' | 'picker'
  kbId?: string
  onImported?: (stat?: { total: number; imported: number; skipped?: number; truncated?: boolean }) => void
  /** picker 模式：配置与所选对象变化时回传，供向导建库后导入 */
  onSelectionChange?: (sel: { bucket: string; prefix: string; keys: string[]; config: S3Config } | null) => void
  notify: (msg: string, kind?: 'ok' | 'err') => void
}

const EMPTY_VIEW: S3ConfigView = {
  endpoint: '', region: 'us-east-1', bucket: '', accessKeyId: '', forcePathStyle: true, hasSecret: false,
}

export default function S3Panel({ mode = 'panel', kbId, onImported, onSelectionChange, notify }: Props) {
  const isPicker = mode === 'picker'
  const ime = useImeGuard()
  const [view, setView] = useState<S3ConfigView>(EMPTY_VIEW)
  const [secret, setSecret] = useState('')
  const [loading, setLoading] = useState(false)
  const [testing, setTesting] = useState(false)
  const [prefix, setPrefix] = useState('')
  const [objects, setObjects] = useState<S3ObjectInfo[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [importing, setImporting] = useState(false)
  const [progress, setProgress] = useState<S3ImportProgress | null>(null)

  useEffect(() => api.s3.onImportProgress(setProgress), [])

  const configured = !!(view.accessKeyId && view.hasSecret && view.bucket)

  const loadConfig = useCallback(async () => {
    try { setView(unwrap(await api.s3.configGet())) } catch (error) { notify(errorMessage(error), 'err') }
  }, [notify])
  useEffect(() => { void loadConfig() }, [loadConfig])

  /** picker 模式：配置或勾选变化时把当前选择回传向导；空选择回传 null */
  useEffect(() => {
    if (!isPicker) return
    if (!view.bucket || !view.accessKeyId || !view.hasSecret) { onSelectionChange?.(null); return }
    onSelectionChange?.({
      bucket: view.bucket,
      prefix,
      keys: selected, // 空数组表示整目录
      config: {
        endpoint: view.endpoint, region: view.region, bucket: view.bucket,
        accessKeyId: view.accessKeyId, secretAccessKey: secret, forcePathStyle: view.forcePathStyle,
      },
    })
  }, [isPicker, view, prefix, selected, secret, onSelectionChange])

  function field<K extends keyof S3ConfigView>(key: K, value: S3ConfigView[K]) {
    setView((prev) => ({ ...prev, [key]: value }))
  }

  async function saveConfig() {
    if (ime.isComposingNow()) return
    if (!view.accessKeyId.trim()) { notify('请填写 Access Key ID', 'err'); return }
    if (!secret.trim() && !view.hasSecret) { notify('请填写 Secret Access Key', 'err'); return }
    setLoading(true)
    try {
      const saved = unwrap(await api.s3.configSet({
        endpoint: view.endpoint, region: view.region, bucket: view.bucket,
        accessKeyId: view.accessKeyId, secretAccessKey: secret, forcePathStyle: view.forcePathStyle,
      }))
      setView(saved)
      setSecret('')
      notify('S3 配置已保存到本机', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setLoading(false) }
  }

  async function test() {
    setTesting(true)
    try {
      const r = unwrap(await api.s3.test())
      notify(r.message, r.ok ? 'ok' : 'err')
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setTesting(false) }
  }

  async function clearConfig() {
    try {
      unwrap(await api.s3.configClear())
      setView(EMPTY_VIEW)
      setSecret('')
      setObjects([])
      setSelected([])
      notify('S3 配置已清除', 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
  }

  async function list() {
    if (ime.isComposingNow()) return
    if (!view.bucket.trim()) { notify('请填写桶名', 'err'); return }
    setLoading(true)
    try {
      const list = unwrap(await api.s3.list(view.bucket.trim(), prefix))
      setObjects(list)
      setSelected([])
      if (list.length === 0) notify('该目录下没有可索引的文档', 'err')
      else notify(`找到 ${list.length} 个可索引对象`, 'ok')
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setLoading(false) }
  }

  async function doImport() {
    if (!kbId) { notify('请先创建或选择知识库', 'err'); return }
    if (!view.bucket.trim()) { notify('请填写桶名', 'err'); return }
    setImporting(true)
    try {
      const r = unwrap(await api.s3.import({
        kbId, bucket: view.bucket.trim(), prefix,
        keys: selected.length > 0 ? selected : undefined,
      }))
      const suffix = r.truncated ? '（已达上限，部分对象未导入）' : ''
      onImported?.({ total: r.total, imported: r.imported, skipped: r.skipped, truncated: r.truncated })
      notify(`已导入 ${r.imported} / ${r.total} 个对象，跳过 ${r.skipped} 个${suffix}`, r.imported ? 'ok' : 'err')
    } catch (error) { notify(errorMessage(error), 'err') }
    finally { setImporting(false); setProgress(null) }
  }

  function toggle(key: string) {
    setSelected((prev) => prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key])
  }
  const allSelected = objects.length > 0 && selected.length === objects.length
  function toggleAll() { setSelected(allSelected ? [] : objects.map((o) => o.key)) }

  const typeColor = (t: S3ObjectInfo['type']) => t === 'docx' ? 'bg-blue-600' : t === 'markdown' ? 'bg-violet-600' : 'bg-emerald-600'
  const typeLabel = (t: S3ObjectInfo['type']) => t === 'docx' ? 'W' : t === 'markdown' ? 'M' : 'C'

  return (
    <div className="space-y-4">
      {/* 连接状态 */}
      <div className="flex items-center justify-between rounded-lg border border-border/60 bg-background/40 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Cloud className="size-4 text-primary" />
          <span className="text-xs font-medium">S3 对象存储</span>
          {configured
            ? <Badge variant="success" className="gap-1"><span className="size-1.5 rounded-full bg-emerald-400" />已配置</Badge>
            : <Badge variant="secondary">未配置</Badge>}
        </div>
        {view.accessKeyId && (
          <Button size="sm" variant="ghost" className="h-7 text-[11px]" onClick={() => void clearConfig()}>
            <Trash2 className="size-3" />清除
          </Button>
        )}
      </div>

      {/* 配置表单 */}
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <Label className="mb-1.5 block text-[11px]">服务端点 Endpoint <span className="font-normal text-muted-foreground">（AWS 官方 S3 留空；自建填 http://host:port）</span></Label>
          <Input
            value={view.endpoint}
            onChange={(e) => field('endpoint', e.target.value)}
            placeholder="https://s3.amazonaws.com 或 http://localhost:9000"
            className="h-8 text-xs"
          />
        </div>
        <div>
          <Label className="mb-1.5 block text-[11px]">区域 Region</Label>
          <Input value={view.region} onChange={(e) => field('region', e.target.value)} placeholder="us-east-1" className="h-8 text-xs" />
        </div>
        <div>
          <Label className="mb-1.5 block text-[11px]">桶名 Bucket</Label>
          <Input value={view.bucket} onChange={(e) => field('bucket', e.target.value)} placeholder="my-bucket" className="h-8 text-xs" />
        </div>
        <div>
          <Label className="mb-1.5 block text-[11px]">Access Key ID</Label>
          <Input value={view.accessKeyId} onChange={(e) => field('accessKeyId', e.target.value)} placeholder="AKIA..." className="h-8 text-xs" />
        </div>
        <div>
          <Label className="mb-1.5 block text-[11px]">Secret Access Key {view.hasSecret && <span className="font-normal text-emerald-500">（已保存，留空不改动）</span>}</Label>
          <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={view.hasSecret ? '••••••••' : '密钥'} className="h-8 text-xs" />
        </div>
        <label className="col-span-2 flex items-center gap-2 text-[11px] text-muted-foreground">
          <input
            type="checkbox"
            checked={view.forcePathStyle}
            onChange={(e) => field('forcePathStyle', e.target.checked)}
            className="size-3.5 accent-primary"
          />
          强制 Path-Style 寻址（MinIO / 阿里云 OSS / 腾讯云 COS 自建服务通常勾选；AWS 官方取消）
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" className="h-8 text-[11px]" onClick={() => void saveConfig()} disabled={loading}>
          {loading ? <Loader2 className="size-3 animate-spin" /> : <KeyRound className="size-3" />}保存配置
        </Button>
        <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => void test()} disabled={testing || !configured}>
          {testing ? <Loader2 className="size-3 animate-spin" /> : <PlugZap className="size-3" />}测试连接
        </Button>
      </div>

      {/* 目录列举 */}
      <div className="border-t border-border/50 pt-3">
        <Label className="mb-1.5 block text-[11px]">目录前缀 Prefix <span className="font-normal text-muted-foreground">（留空表示桶根目录）</span></Label>
        <div className="flex items-center gap-2">
          <Input
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void list() }}
            placeholder="docs/project-a/"
            className="h-8 flex-1 text-xs"
          />
          <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => void list()} disabled={loading || !configured}>
            {loading ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}列出
          </Button>
        </div>
      </div>

      {objects.length > 0 && (
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-medium">
              <FolderTree className="size-3.5 text-primary" />可索引对象
              <span className="font-normal text-muted-foreground">· 共 {objects.length} 个{selected.length ? `，已选 ${selected.length}` : '（不勾选=全部导入）'}</span>
            </div>
            <Button size="sm" variant="ghost" className="h-7 text-[11px]" onClick={toggleAll}>
              {allSelected ? <CheckSquare className="size-3" /> : <Square className="size-3" />}{allSelected ? '取消全选' : '全选'}
            </Button>
          </div>
          <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-border/60 bg-background/30 p-1.5">
            {objects.map((obj) => (
              <button
                key={obj.key}
                onClick={() => toggle(obj.key)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors',
                  selected.includes(obj.key) ? 'bg-primary/10 text-foreground' : 'hover:bg-accent/50',
                )}
              >
                <span className={cn(
                  'flex size-5 shrink-0 items-center justify-center rounded text-[9px] font-bold text-white', typeColor(obj.type),
                )}>{typeLabel(obj.type)}</span>
                <span className="min-w-0 flex-1 truncate font-mono">{obj.key}</span>
                <span className="shrink-0 text-muted-foreground">{(obj.size / 1024).toFixed(1)} KB</span>
                {selected.includes(obj.key) && <CheckSquare className="size-3.5 shrink-0 text-primary" />}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* panel 模式才直接导入；picker 模式由向导建库后统一导入 */}
      {!isPicker && (
        <div className="flex items-center gap-2 border-t border-border/50 pt-3">
          <Button size="sm" className="text-[11px]" onClick={() => void doImport()} disabled={importing || !configured}>
            {importing ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
            {importing && progress ? `${progress.stage} ${progress.done}/${progress.total}` : '从 S3 导入并建索引'}
          </Button>
          <span className="text-[10px] text-muted-foreground">导入后自动重建检索索引</span>
        </div>
      )}

      <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
        <HardDrive className="size-3" />凭据仅存本机设置，不会上传到任何服务。
      </div>
    </div>
  )
}
