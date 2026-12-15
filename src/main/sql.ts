/**
 * sql.js（WASM SQLite）的单一初始化入口。
 * db.ts 的用户数据库与 bundled-lexicon.ts 的内置词典数据库共用同一个 SQL 实例。
 */
import initSqlJs, { type SqlJsStatic } from 'sql.js'
import { app } from 'electron'
import path from 'node:path'

let SQL: SqlJsStatic | null = null

/** wasm 随包放在 resources 根目录（见 electron-builder.yml 的 extraResources） */
function wasmLocation(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'sql-wasm.wasm')
  return path.resolve(__dirname, '../../node_modules/sql.js/dist/sql-wasm.wasm')
}

/** 在 app.whenReady() 之后调用一次；重复调用安全 */
export async function initSql(): Promise<SqlJsStatic> {
  if (!SQL) SQL = await initSqlJs({ locateFile: () => wasmLocation() })
  return SQL
}

/** 获取已初始化的 sql.js 构造器；未调用 initSql() 前使用会抛错 */
export function getSql(): SqlJsStatic {
  if (!SQL) throw new Error('SQLite 尚未初始化')
  return SQL
}
