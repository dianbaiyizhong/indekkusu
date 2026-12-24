/**
 * Cult UI 组件效果演示块（临时试验用途）。
 * 展示 src/renderer/components/cult/ 下的五个组件：TextAnimate / Typewriter /
 * RollingNumber / CopyButton / BorderBeamCard。确认效果后由用户决定去留。
 */
import { useState } from "react"
import { Button } from "@/renderer/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/renderer/components/ui/card"
import { TextAnimate } from "./text-animate"
import { Typewriter } from "./typewriter"
import { RollingNumber } from "./rolling-number"
import { CopyButton } from "./copy-button"
import { BorderBeamCard, BorderBeamCardContent, BorderBeamCardDescription, BorderBeamCardHeader, BorderBeamCardTitle } from "./border-beam-card"

export function CultDemo() {
  const [count, setCount] = useState(12345)
  const [bump, setBump] = useState(0)

  return (
    <Card className="border-primary/40">
      <CardHeader>
        <CardTitle className="text-sm">Cult UI 动画组件预览</CardTitle>
        <CardDescription className="text-[11px]">
          五个组件：文字进场 / 打字机 / 数字滚动 / 复制按钮 / 边框流光卡片（motion 驱动）
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {/* 1. TextAnimate：逐字进场（点击 replay 重新触发） */}
        <div className="space-y-2 rounded-lg border border-border/50 bg-background/40 p-3">
          <TextAnimate key={bump} text="知识库驱动的智能体" type="calmInUp" className="text-xl font-bold" />
          <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => setBump((b) => b + 1)}>
            重放进场动画
          </Button>
        </div>

        {/* 2. Typewriter：打字机 + 多文本轮换 */}
        <div className="rounded-lg border border-border/50 bg-background/40 p-3 text-sm">
          <span className="text-muted-foreground">Index 正在</span>{" "}
          <Typewriter
            delay={0.4}
            texts={["检索本地知识库…", "整理检索结果…", "结合工作目录写代码…", "生成回答并标注出处…"]}
            baseText=""
          />
        </div>

        {/* 3. RollingNumber：数字弹簧滚动 */}
        <div className="flex items-center gap-3 rounded-lg border border-border/50 bg-background/40 p-3 text-sm">
          <span className="text-muted-foreground">今日索引分块</span>
          <span className="text-lg font-bold tabular-nums text-primary">
            <RollingNumber value={count} />
          </span>
          <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => setCount((c) => c + Math.floor(Math.random() * 500) + 50)}>
            模拟更新
          </Button>
        </div>

        {/* 4. CopyButton + 5. BorderBeamCard */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex items-center justify-between rounded-lg border border-border/50 bg-background/40 p-3 text-sm">
            <span className="truncate text-muted-foreground">点击复制示例文本</span>
            <CopyButton value="cult-ui demo text" />
          </div>
          <BorderBeamCard beamSize="md">
            <BorderBeamCardHeader>
              <BorderBeamCardTitle className="text-sm">BorderBeamCard</BorderBeamCardTitle>
              <BorderBeamCardDescription className="text-[11px]">边框流光持续划过</BorderBeamCardDescription>
            </BorderBeamCardHeader>
            <BorderBeamCardContent className="text-[11px] text-muted-foreground">
              适合 featured 计划、活跃任务等需要强调的场景。
            </BorderBeamCardContent>
          </BorderBeamCard>
        </div>
      </CardContent>
    </Card>
  )
}
