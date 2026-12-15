/** Electron 主进程入口 */
import { BrowserWindow, app, shell } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { initDb, listKnowledgeBases } from './db'
import { registerIpc } from './ipc'
import { setIndexLoadingListener, startPersistedIndexLoad } from './search'
import { readTheme } from './appearance'

const isDev = !app.isPackaged
let mainWindow: BrowserWindow | null = null

/**
 * 解析应用图标路径。
 * 开发模式运行的是 node_modules/electron 自带的二进制，不会读取 electron-builder 的
 * build/icon.ico，必须显式把 PNG 交给 BrowserWindow（Win/Linux）或 app.dock（macOS）。
 * 打包后图标已由 electron-builder 写入可执行文件资源，这里只是兜底。
 */
function resolveAppIcon(): string | undefined {
  const candidates = isDev
    ? [path.join(app.getAppPath(), 'build/icon.png')]
    : [path.join(process.resourcesPath, 'icon.png'), path.join(app.getAppPath(), 'build/icon.png')]
  return candidates.find((candidate) => fs.existsSync(candidate))
}

/**
 * macOS Dock 图标专用。app.dock.setIcon 只替换 applicationIconImage，系统不会像处理
 * 打包 app 的 icns 那样自动套圆角遮罩，所以开发模式要用预先裁好超椭圆圆角的透明 PNG。
 */
function resolveDockIcon(): string | undefined {
  if (!isDev) return undefined
  const candidates = [
    path.join(app.getAppPath(), 'build/icon-mac.png'),
    path.join(app.getAppPath(), 'build/icon.png'),
  ]
  return candidates.find((candidate) => fs.existsSync(candidate))
}

function createWindow(icon?: string): void {
  const isMac = process.platform === 'darwin'
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1040,
    minHeight: 680,
    frame: false,
    show: false,
    // macOS 用镂空窗口让桌面透出；Win/Linux 用主题纯色兜底（不支持透明穿透）
    backgroundColor: isMac ? '#00000000' : (readTheme() === 'light' ? '#ffffff' : '#18181b'),
    // macOS: transparent 必开，否则桌面无法透出
    transparent: isMac,
    // Win/Linux 的窗口与任务栏图标；macOS 忽略此选项，改用 app.dock.setIcon
    icon,
    title: 'Indekkusu',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  if (isDev) {
    void mainWindow.loadURL('http://127.0.0.1:5173')
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'))
  }

  // 背景透明度由渲染层纯色遮罩的 CSS 变量控制，不在此处设置窗口 opacity
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
    // 首帧已绘制，此时再把大索引放到后台慢慢读回，避免阻塞窗口出现
    setImmediate(() => startPersistedIndexLoad(listKnowledgeBases().map((kb) => kb.id)))
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
}

app.whenReady().then(async () => {
  const appIcon = resolveAppIcon()
  // macOS 的 Dock 图标来自运行中的 Electron 二进制，开发模式需主动覆盖（圆角透明版）
  if (process.platform === 'darwin') {
    const dockIcon = resolveDockIcon()
    if (dockIcon && app.dock) app.dock.setIcon(dockIcon)
  }

  // initDb() 内部每次启动都会把工程内置词典库整文件覆盖到 userData/lexicon/，
  // 并把用户库里历史 system 行迁走；用户库（知识库/会话/用户词典）不受影响。
  await initDb()
  registerIpc()
  // 索引回读进度推送给所有窗口（渲染层挂载时还会主动查一次当前状态）
  setIndexLoadingListener((status) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.webContents.isDestroyed()) win.webContents.send('search:index-loading', status)
    }
  })
  createWindow(appIcon)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(appIcon)
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
