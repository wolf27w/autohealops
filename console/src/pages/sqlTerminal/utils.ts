// ---------- SQL 终端纯工具函数与常量（从 SqlTerminal.tsx 结构拆分，逻辑不变） ----------
import type { DbTreeConn } from '../../components/db/DbInstanceTree'

// ---------- 后端返回的连接行类型（getDBConnections 返回 unknown，这里按需断言） ----------
export interface ConnRow {
  id: number
  name: string
  db_type?: string
  database?: string
  group_name?: string
  host?: string
  port?: number
  source?: string
  status?: string
  cluster_id?: number | null
}

export const toTreeConn = (r: ConnRow): DbTreeConn => ({
  id: r.id, name: r.name, db_type: r.db_type, database: r.database,
  group_name: r.group_name, status: r.status, source: r.source,
})

export const SYS_DBS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys'])
const READ_HEADS = new Set(['select', 'show', 'desc', 'describe', 'explain', 'with'])

// 按分号拆分（忽略引号/反引号内的分号）；尾巴无分号视为缺结尾。
// Oracle：`/` 单独成行也是语句结束符（SQL*Plus），结尾单独一个 `/` 不算「缺结尾」（不误报）。
export function splitStatements(text: string, dbType?: string): { list: string[]; tail: string } {
  const list: string[] = []
  let cur = ''
  let quote: string | null = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      cur += ch
      if (ch === quote && text[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue }
    if (ch === ';') { if (cur.trim()) list.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  // 口径（老板 2026-11-16）：只有以 ; 结尾的才算一条 SQL；末尾没写分号的单独返回，不混进 list
  let tail = cur.trim()
  // Oracle：尾部孤立的 `/`（如 `BEGIN ... END;\n/`）是结束符，不当作缺结尾
  if ((dbType || '').toLowerCase() === 'oracle' && tail === '/') tail = ''
  return { list, tail }
}

export const isReadStmt = (st: string) => READ_HEADS.has((st.trim().split(/\s+/)[0] || '').toLowerCase())
// 审批 kind 分类（与后端 sql_guard 口径对齐；WITH...DELETE 归 write/DDL，不误报 query）
const DDL_HEADS = new Set(['create', 'alter', 'drop', 'rename', 'truncate', 'grant', 'revoke', 'set', 'use', 'lock', 'unlock', 'analyze', 'optimize', 'repair', 'flush', 'kill'])
const WRITE_HEADS = new Set(['insert', 'update', 'delete', 'replace', 'merge', 'call', 'load', 'handler', 'import'])
export const classifySql = (st: string): 'query' | 'write' | 'ddl' => {
  const s = st.trim().replace(/^\(+/, '')
  const first = (s.split(/\s+/)[0] || '').toLowerCase()
  if (DDL_HEADS.has(first)) return 'ddl'
  if (WRITE_HEADS.has(first)) return 'write'
  if (first === 'with' && /\b(delete|update|insert|replace|merge|truncate|create|alter|drop)\b/i.test(s)) return 'write'
  return 'query'
}
export const errMsg = (e: unknown) => {
  const x = e as { response?: { data?: { message?: string } }; message?: string }
  return x?.response?.data?.message || x?.message || '执行失败'
}

// ---------- CSV 分片导入（R50）：按行边界切，不把一行切成两半；表头只在第一片带 ----------
// 按 CSV 行边界拆分（尊重双引号包裹的字段内嵌换行/逗号/转义引号 ""），返回逻辑行（原始文本）。
export function splitCsvRows(text: string): string[] {
  let s = text
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
  const rows: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (inQuotes) {
      cur += ch
      if (ch === '"') {
        if (s[i + 1] === '"') { cur += '"'; i++ } else inQuotes = false
      }
      continue
    }
    if (ch === '"') { inQuotes = true; cur += ch; continue }
    if (ch === '\r') {
      if (s[i + 1] === '\n') i++
      rows.push(cur); cur = ''
      continue
    }
    if (ch === '\n') { rows.push(cur); cur = ''; continue }
    cur += ch
  }
  if (cur) rows.push(cur)
  return rows
}

// 解析单个逻辑行（可能含引号内嵌换行）为字段数组。
export function parseCsvRow(line: string): string[] {
  const fields: string[] = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { field += '"'; i++ } else inQuotes = false
      } else field += ch
      continue
    }
    if (ch === '"') { inQuotes = true; continue }
    if (ch === ',') { fields.push(field); field = ''; continue }
    field += ch
  }
  fields.push(field)
  return fields
}

// 导出文件下载（blob + 触发 a 标签下载）
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
export const ts = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')
