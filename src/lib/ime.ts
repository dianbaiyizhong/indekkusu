/**
 * IME（中文 / 日文 / 韩文输入法）组合输入守卫
 *
 * 经典坑：输入法选字时按 Enter「确定候选词」，浏览器依然会派发 keydown(Enter)。
 * 若把它直接当作发送快捷键，就会把还没打完的拼音串发出去，preventDefault() 还会
 * 反过来打断输入法确认，导致候选词选不上。
 *
 * 三层防护：
 * 1. nativeEvent.isComposing —— 组合期间 Chrome / Safari / Firefox 均为 true
 * 2. nativeEvent.keyCode === 229 —— 组合期间 keydown 统一为 229（老浏览器 / 部分 Windows IME）
 * 3. compositionend 后紧随的一个 Enter —— 部分输入法先结束组合再派发 keydown，
 *    用事件 timeStamp 的极短窗口吞掉这一次，且只吞一次，不影响随后正常的回车发送
 */
import { useCallback, useRef } from 'react'
import type { CompositionEvent, KeyboardEvent } from 'react'

/** compositionend 之后视为「输入法残留」的窗口（ms，与事件 timeStamp 同一时基） */
const TRAILING_ENTER_WINDOW_MS = 60

type NativeKeyEvent = { isComposing?: boolean; keyCode?: number }

export interface ImeGuard {
  /** 直接摊到输入框上：{...imeProps} */
  imeProps: {
    onCompositionStart: (e: CompositionEvent<Element>) => void
    onCompositionEnd: (e: CompositionEvent<Element>) => void
  }
  /** 组合是否正在进行：给 onSubmit / 按钮点击等任意提交入口做兜底 */
  isComposingNow: () => boolean
  /** 该 keydown 能不能作为提交快捷键；只有返回 true 才允许 preventDefault + 提交 */
  shouldSubmitOnEnter: (e: KeyboardEvent<Element>) => boolean
}

export function useImeGuard(): ImeGuard {
  const composingRef = useRef(false)
  const endedAtRef = useRef<number | null>(null)

  const onCompositionStart = useCallback(() => {
    composingRef.current = true
    endedAtRef.current = null
  }, [])

  const onCompositionEnd = useCallback((e: CompositionEvent<Element>) => {
    composingRef.current = false
    endedAtRef.current = e.nativeEvent.timeStamp
  }, [])

  const isComposingNow = useCallback(() => composingRef.current, [])

  const shouldSubmitOnEnter = useCallback((e: KeyboardEvent<Element>) => {
    if (e.key !== 'Enter') return false

    const native = e.nativeEvent as unknown as NativeKeyEvent
    // 组合中：把事件完整交给输入法，绝不 preventDefault
    if (composingRef.current || native.isComposing || native.keyCode === 229) return false

    // 组合刚结束时可能补发一个 Enter（Safari / 部分 Windows 输入法）：只吞一次
    if (endedAtRef.current !== null) {
      const delta = e.nativeEvent.timeStamp - endedAtRef.current
      endedAtRef.current = null
      if (delta >= 0 && delta < TRAILING_ENTER_WINDOW_MS) return false
    }
    return true
  }, [])

  return { imeProps: { onCompositionStart, onCompositionEnd }, isComposingNow, shouldSubmitOnEnter }
}
