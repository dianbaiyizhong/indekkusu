/**
 * 外观偏好：主题（浅色/深色）与窗口不透明度，均持久化到 settings 表。
 * 注意：不透明度由渲染层的「背景遮罩层」实现（只影响桌面透出量，不影响任何组件），
 * 绝不使用 BrowserWindow.setOpacity()——那会让所有文字/卡片一起变透明。
 *
 * 语义（v2）：windowOpacity = 窗口不透明度，值越大桌面透出越少；背景与顶部栏/侧边栏共用它。
 * 渲染层只有一张 .window-backdrop 纯色遮罩，其 opacity 直接等于该值（无反转、无磨砂层）。
 * 下限 6%：再低遮罩就托不住文字（文字直接压在桌面纹理上会发虚），且这只是透明度，
 * 不引入任何模糊/阴影/采样等渲染算法。
 */
import { getSetting, setSetting } from './db'

export const THEME_KEY = 'theme'
// v2：语义由「透明度」改为「不透明度」，用新 key 隔离旧值，避免升级后视觉突变
export const OPACITY_KEY = 'windowOpacityV2'

export type ThemeChoice = 'dark' | 'light'

/** 窗口不透明度下限：6%（再低文字会压在桌面纹理上发虚），1 = 完全不透明 */
export const MIN_OPACITY = 0.06

/** 首次启动默认不透明度：80%（桌面仍能透出两成，文字又足够清晰） */
export const DEFAULT_OPACITY = 0.8

function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_OPACITY
  return Math.min(1, Math.max(MIN_OPACITY, value))
}

export function readTheme(): ThemeChoice {
  return getSetting(THEME_KEY) === 'light' ? 'light' : 'dark'
}

export function applyTheme(theme: ThemeChoice): ThemeChoice {
  const next: ThemeChoice = theme === 'light' ? 'light' : 'dark'
  setSetting(THEME_KEY, next)
  return next
}

/** 读取窗口不透明度（0.06~1，值越大桌面透出越少；首次启动默认 80%） */
export function readOpacity(): number {
  const saved = getSetting(OPACITY_KEY)
  return clampOpacity(saved === null ? DEFAULT_OPACITY : Number(saved))
}

/** 仅持久化偏好；实际视觉由渲染层 CSS 变量 --backdrop-opacity 控制（纯色遮罩） */
export function applyOpacity(value: number): number {
  const next = clampOpacity(value)
  setSetting(OPACITY_KEY, String(next))
  return next
}

/** 卡片透明度（v2）：null = 跟随窗口（渲染层按「背景与菜单栏中点」派生） */
export const CARD_OPACITY_KEY = 'cardOpacityV2'

/**
 * 读取卡片透明度；未显式设置（或存了空串）返回 null，表示「跟随窗口」。
 * 渲染层在 null 时用派生公式 o+(1-o)*0.125（背景与菜单栏的中点）。
 */
export function readCardOpacity(): number | null {
  const saved = getSetting(CARD_OPACITY_KEY)
  if (saved === null || saved === '') return null
  const v = Number(saved)
  return Number.isFinite(v) ? clampOpacity(v) : null
}

/** 持久化卡片透明度；传 null 清除显式值（回到跟随窗口） */
export function applyCardOpacity(value: number | null): number | null {
  if (value === null) {
    setSetting(CARD_OPACITY_KEY, '')
    return null
  }
  const next = clampOpacity(value)
  setSetting(CARD_OPACITY_KEY, String(next))
  return next
}
