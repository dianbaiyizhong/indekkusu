/** 图表主题色板：跟随应用浅色/深色主题，三套炫彩方案 */
import { useEffect, useState } from 'react'

export type ThemeMode = 'dark' | 'light'
export type PaletteName = 'neon' | 'aurora' | 'lava'

interface Palette { label: string; dark: string[]; light: string[] }

export const PALETTES: Record<PaletteName, Palette> = {
  neon: {
    label: '霓虹紫蓝',
    dark: ['#c4b5fd', '#a78bfa', '#8b5cf6', '#7c6cff', '#818cf8', '#60a5fa', '#38bdf8', '#22d3ee', '#f0abfc', '#fb7185'],
    light: ['#6d28d9', '#7c3aed', '#5b21b6', '#4f46e5', '#4338ca', '#2563eb', '#0284c7', '#0891b2', '#a21caf', '#be123c'],
  },
  aurora: {
    label: '极光青绿',
    dark: ['#5eead4', '#2dd4bf', '#34d399', '#4ade80', '#a3e635', '#67e8f9', '#38bdf8', '#93c5fd', '#c4b5fd', '#f0abfc'],
    light: ['#0f766e', '#0d9488', '#059669', '#16a34a', '#4d7c0f', '#0891b2', '#0284c7', '#2563eb', '#7c3aed', '#a21caf'],
  },
  lava: {
    label: '熔岩暖橙',
    dark: ['#fde68a', '#fbbf24', '#fb923c', '#f97316', '#fb7185', '#f472b6', '#e879f9', '#c084fc', '#a78bfa', '#67e8f9'],
    light: ['#b45309', '#d97706', '#ea580c', '#c2410c', '#be123c', '#be185d', '#a21caf', '#7e22ce', '#6d28d9', '#0e7490'],
  },
}

export function paletteColors(name: PaletteName, theme: ThemeMode): string[] {
  return PALETTES[name][theme]
}

/** 主题由 App 写入 html[data-theme]，这里用 MutationObserver 跟随切换重绘图表 */
export function useThemeMode(): ThemeMode {
  const [theme, setTheme] = useState<ThemeMode>(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')
  useEffect(() => {
    const read = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')
    read()
    const obs = new MutationObserver(read)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [])
  return theme
}

export function chartText(theme: ThemeMode) {
  return theme === 'dark'
    ? { main: '#e9e9f2', sub: '#9b9bb0', line: 'rgba(255,255,255,.08)', bg: 'rgba(24,24,36,.96)', border: 'rgba(160,140,255,.35)' }
    : { main: '#20202e', sub: '#6b6b80', line: 'rgba(0,0,0,.08)', bg: 'rgba(255,255,255,.98)', border: 'rgba(90,70,190,.25)' }
}

export function tooltipBase(theme: ThemeMode) {
  const t = chartText(theme)
  return {
    backgroundColor: t.bg,
    borderColor: t.border,
    borderWidth: 1,
    padding: [8, 11] as [number, number],
    textStyle: { color: t.main, fontSize: 11 },
    extraCssText: 'border-radius:10px;box-shadow:0 12px 32px rgba(0,0,0,.35);backdrop-filter:blur(12px);',
  }
}
