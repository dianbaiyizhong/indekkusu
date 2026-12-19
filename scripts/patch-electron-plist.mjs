#!/usr/bin/env node
/**
 * 把 dev 模式使用的 Electron 二进制（node_modules/electron/dist/Electron.app）
 * 的 Info.plist 改成应用名。
 *
 * 背景：macOS 上 Dock 图标悬停名称与菜单栏应用名来自 bundle 的
 * CFBundleName / CFBundleDisplayName，运行时 app.setName() 改不了它们，
 * 所以 dev 模式下会显示 "Electron"。打包后的 app 由 electron-builder
 * 按 productName 生成，无此问题——本脚本只服务 dev 体验。
 *
 * 挂在 postinstall 上：每次 npm install 后自动执行，幂等可重复运行。
 * 不改 CFBundleIdentifier（保持 com.github.Electron），避免影响
 * TCC 权限 / LaunchServices 缓存等系统级状态。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const plist = path.join(root, 'node_modules/electron/dist/Electron.app/Contents/Info.plist')
const appName = 'Indekkusu'

if (process.platform !== 'darwin' || !fs.existsSync(plist)) {
  process.exit(0)
}

const PB = '/usr/libexec/PlistBuddy'
const print = (key) => {
  try {
    return execFileSync(PB, ['-c', `Print :${key}`, plist], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}
const setOrAdd = (key, value) => {
  const args = print(key)
    ? ['-c', `Set :${key} ${value}`]
    : ['-c', `Add :${key} string ${value}`]
  execFileSync(PB, [...args, plist])
}

let changed = false
for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
  if (print(key) !== appName) {
    setOrAdd(key, appName)
    changed = true
  }
}
if (changed) {
  console.log(`[patch-electron-plist] Info.plist 应用名已改为 ${appName}（重启 dev 生效）`)
} else {
  console.log('[patch-electron-plist] Info.plist 已是目标应用名，跳过')
}
