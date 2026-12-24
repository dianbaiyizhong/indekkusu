/**
 * Cult UI · BorderBeamCard：带边框流光动画的卡片（基于 npm 包 border-beam + shadcn Card）
 * 来源：https://www.cult-ui.com（MIT）。
 * 适配：Card 别名指向本项目 ui 目录；本项目 Card 无 CardAction，相关导出已删除。
 */
import type { ComponentProps, CSSProperties } from "react"
import { forwardRef } from "react"
import {
  BorderBeam,
  type BorderBeamProps,
  type BorderBeamSize,
} from "border-beam"

import { cn } from "@/lib/utils"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/renderer/components/ui/card"

/**
 * Outer rim matches `Card`'s `rounded-2xl` (1rem); `p-px` reserves the 1px track for the beam.
 */
const borderBeamCardShellClass = cn(
  "relative w-full rounded-2xl p-px",
  "before:pointer-events-none before:absolute before:inset-0 before:rounded-[inherit] before:shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]",
  "dark:before:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
)

/** Inner radius = outer `rounded-2xl` − 1px padding (concentric corners). */
const borderBeamCardInnerCurveClass = "rounded-[calc(1rem-1px)]"

/** Layered, low-contrast depth — works on varied backgrounds. */
const borderBeamCardSurfaceClass =
  "shadow-[0_1px_0_rgba(0,0,0,0.04),0_1px_2px_-0.5px_rgba(0,0,0,0.07)] dark:shadow-[0_1px_0_rgba(255,255,255,0.06),0_1px_2px_-0.5px_rgba(0,0,0,0.45)]"

export type BorderBeamCardProps = Omit<BorderBeamProps, "children" | "size"> & {
  children: React.ReactNode
  /** Card layout density — same as `Card` `size` (`default` | `sm`). */
  size?: "default" | "sm"
  /** Beam preset — passed to `BorderBeam` as `size` (`sm` | `md` | `line`). */
  beamSize?: BorderBeamSize
  /** Classes merged onto the inner `Card`. */
  cardClassName?: string
}

export const BorderBeamCard = forwardRef<HTMLDivElement, BorderBeamCardProps>(
  function BorderBeamCard(
    {
      children,
      className,
      cardClassName,
      size: cardSize = "default",
      beamSize = "md",
      theme = "auto",
      borderRadius,
      style: beamStyle,
      ...beamProps
    },
    ref
  ) {
    const explicitBeamRadius = borderRadius

    const beamMergedStyle: CSSProperties | undefined =
      explicitBeamRadius != null || beamStyle != null
        ? {
            ...beamStyle,
            ...(explicitBeamRadius != null
              ? { borderRadius: explicitBeamRadius }
              : {}),
          }
        : undefined

    const cardRadiusStyle: CSSProperties | undefined =
      explicitBeamRadius != null
        ? { borderRadius: explicitBeamRadius }
        : undefined

    return (
      <div
        className={borderBeamCardShellClass}
        ref={ref}
        style={
          explicitBeamRadius != null
            ? { borderRadius: explicitBeamRadius + 1 }
            : undefined
        }
      >
        <BorderBeam
          borderRadius={explicitBeamRadius}
          className={cn(
            "block w-full!",
            explicitBeamRadius == null
              ? borderBeamCardInnerCurveClass
              : undefined,
            className
          )}
          size={beamSize}
          style={beamMergedStyle}
          theme={theme}
          {...beamProps}
        >
          <Card
            className={cn(
              borderBeamCardSurfaceClass,
              explicitBeamRadius == null && "rounded-[calc(1rem-1px)]!",
              cardSize === "sm" &&
                "gap-3 py-3 text-sm *:[data-slot=card-content]:px-3",
              cardClassName
            )}
            style={cardRadiusStyle}
          >
            {children}
          </Card>
        </BorderBeam>
      </div>
    )
  }
)

BorderBeamCard.displayName = "BorderBeamCard"

export function BorderBeamCardHeader(props: ComponentProps<typeof CardHeader>) {
  return <CardHeader {...props} />
}
BorderBeamCardHeader.displayName = "BorderBeamCardHeader"

export function BorderBeamCardTitle({
  className,
  ...props
}: ComponentProps<typeof CardTitle>) {
  return <CardTitle className={cn("text-balance", className)} {...props} />
}
BorderBeamCardTitle.displayName = "BorderBeamCardTitle"

export function BorderBeamCardDescription({
  className,
  ...props
}: ComponentProps<typeof CardDescription>) {
  return <CardDescription className={cn("text-pretty", className)} {...props} />
}
BorderBeamCardDescription.displayName = "BorderBeamCardDescription"

export function BorderBeamCardContent(
  props: ComponentProps<typeof CardContent>
) {
  return <CardContent {...props} />
}
BorderBeamCardContent.displayName = "BorderBeamCardContent"

export function BorderBeamCardFooter(props: ComponentProps<typeof CardFooter>) {
  return <CardFooter {...props} />
}
BorderBeamCardFooter.displayName = "BorderBeamCardFooter"
