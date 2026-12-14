import { useProject } from '../components/ProjectContext'
// 独立整页 SQL 终端（新标签页打开，不套平台 MainLayout）：客户端级界面。
// 布局：顶部工具栏 + 左侧资源树（实例→库→表/视图/函数/事件）+ 右侧上半 SQL 编辑器 + 下半多结果区。
// 支持：切换当前库、表级操作（DDL/导出/删除）、Ctrl/Cmd+Enter 执行、多结果标签、导入 SQL、导出、备份。
import { useEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'
import {
  Button, Tag, Space, Empty, Popconfirm, Modal, message, Tabs, Input, Alert,
} from 'antd'
import {
  ReloadOutlined, ImportOutlined, ExportOutlined, CloudDownloadOutlined, PlayCircleOutlined, EyeOutlined, DeleteOutlined,
} from '@ant-design/icons'
import DbInstanceTree, { type DbTreeConn, type DbTreeSelectNode } from '../components/db/DbInstanceTree'
import TableDesignerModal from '../components/db/TableDesignerModal'
import ResultGrid from '../components/db/ResultGrid'
import { useSqlSuggest, keywordsFor, referencedTables, MIRROR_STYLE } from '../components/useSqlSuggest'
import { supportsCapability, type DbCapability } from '../utils/dbCapabilities'
import type { DbImportChunkBody } from '../services/api'
import type { Dayjs } from 'dayjs'
import {
  getDBConnections, getProjectResources, queryDBConnection, execDBConnection, getObjectDDL, exportDBObjects,
  importSqlScript, importChunk, downloadDBBackup, getDBSchema, createDatabase, dropDatabase, type SqlImportResult,
  createDbApproval, type DbApprovalKind, getDatabaseInfo, alterDatabase, testDBConnection, getTableSchema,
  exportQueryResult,
} from '../services/api'
import {
  toTreeConn, type ConnRow, SYS_DBS, splitStatements, isReadStmt, classifySql, errMsg, saveBlob, ts,
  splitCsvRows, parseCsvRow,
} from './sqlTerminal/utils'
import ImportModal from './sqlTerminal/ImportModal'
import ExportModal from './sqlTerminal/ExportModal'
import BackupModal from './sqlTerminal/BackupModal'
import ApprovalModal from './sqlTerminal/ApprovalModal'
import EditDbModal from './sqlTerminal/EditDbModal'
import DdlModal from './sqlTerminal/DdlModal'

// ---------- 结果相关类型 ----------
interface ResultItem {
  sql: string
  ok: boolean
  err?: string
  columns?: string[]
  rows?: unknown[][]
  affected?: number
  truncated?: boolean
  elapsed?: number
  pendingApproval?: boolean
}
interface ResultGroup { key: number; label: string; time: string; items: ResultItem[] }

// 提交审核的 payload（execute_mode/scheduled_at 在提交时拼）
type ApprovalSubmitPayload = {
  conn_id: number
  kind: DbApprovalKind
  sql?: string
  /** 执行时切到的库（后端原样存 payload） */
  database?: string
  export?: { databases: string[]; mode: 'structure' | 'data' | 'both'; schema_only?: boolean }
}

// 选中对象（表/视图/函数/事件）→ 右侧对象操作区
interface SelectedObj { kind: 'table' | 'view' | 'routine' | 'event'; db: string; name: string }

// 把树节点 kind 映射到 object-ddl 接口的 kind
const DDL_KIND: Record<SelectedObj['kind'], string> = {
  table: 'table', view: 'view', routine: 'function', event: 'event',
}

// import-chunk 真实返回（data 内含 chunk_result / progress，与 api.ts 的 DbImportChunkResult 有出入）
interface ChunkResp {
  duplicate?: boolean
  chunk_result?: { executed?: number; failed?: number; skipped?: number; errors?: SqlImportResult['errors']; stopped?: boolean }
}
export default function SqlTerminal() {
  const [conns, setConns] = useState<DbTreeConn[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [currentDb, setCurrentDb] = useState<string | null>(null)
  const pendingNodeRef = useRef<DbTreeSelectNode | null>(null)
  const [selObj, setSelObj] = useState<SelectedObj | null>(null)
  // 连接状态（2026-11-16 老板口径）：默认不连接，必须点「连接」后才能执行任何库操作
  const [connState, setConnState] = useState<Record<number, 'off' | 'connecting' | 'on' | 'failed'>>({})
  // ---- SQL 自动补全（2026-11-16）：关键字 + 库/表/视图 + 被引用表的字段 ----
  const [schemaTables, setSchemaTables] = useState<{ db: string; name: string }[]>([])
  const [schemaViews, setSchemaViews] = useState<{ db: string; name: string }[]>([])
  const [tableCols, setTableCols] = useState<Record<string, string[]>>({})
  const taRef = useRef<{ resizableTextArea?: { textArea: HTMLTextAreaElement } } | null>(null)
  const colCacheRef = useRef<Map<string, string[]>>(new Map())

  // 编辑器
  const [sql, setSql] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [selLen, setSelLen] = useState(0)

  // 多结果
  const [groups, setGroups] = useState<ResultGroup[]>([])
  const [activeKey, setActiveKey] = useState<number | null>(null)
  const groupSeq = useRef(0)

  // 库列表（导出/备份多选用）
  const [dbList, setDbList] = useState<string[]>([])

  // 导入 SQL / CSV 弹窗
  const [importOpen, setImportOpen] = useState(false)
  const [importMode, setImportMode] = useState<'stop' | 'skip'>('stop')
  const [importFormat, setImportFormat] = useState<'sql' | 'csv'>('sql')
  const [importTable, setImportTable] = useState('')
  const [importText, setImportText] = useState('')
  const [importLoading, setImportLoading] = useState(false)
  const [importResult, setImportResult] = useState<SqlImportResult | null>(null)
  // 大文件分片导入进度（>5MB 走 import-chunk，每片 4MB、按语句边界切）
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null)

  // 导出弹窗
  const [exportOpen, setExportOpen] = useState(false)
  const [exportMode, setExportMode] = useState<'structure' | 'data' | 'both'>('both')
  const [exportDbs, setExportDbs] = useState<string[]>([])
  const [exportLoading, setExportLoading] = useState(false)

  // 备份弹窗
  const [backupOpen, setBackupOpen] = useState(false)
  const [backupDbs, setBackupDbs] = useState<string[]>([])
  const [backupSchemaOnly, setBackupSchemaOnly] = useState(false)
  const [backupLoading, setBackupLoading] = useState(false)

  // DDL 查看弹窗
  const [ddlOpen, setDdlOpen] = useState(false)
  const [ddlText, setDdlText] = useState('')
  const [ddlTitle, setDdlTitle] = useState('')

  // 表结构设计器（R37 §6.6）
  const [designerOpen, setDesignerOpen] = useState(false)
  // 编辑库（字符集/排序规则）
  const [dbEditOpen, setDbEditOpen] = useState(false)
  const [dbEditName, setDbEditName] = useState('')
  const [dbEditCharset, setDbEditCharset] = useState('')
  const [dbEditCollation, setDbEditCollation] = useState('')
  const [dbEditLoading, setDbEditLoading] = useState(false)
  const [dbEditSaving, setDbEditSaving] = useState(false)

  // 提交审核弹窗（命中 428 审核策略）
  const [approvalOpen, setApprovalOpen] = useState(false)
  const [approvalKind, setApprovalKind] = useState<DbApprovalKind | null>(null)
  const [approvalPreview, setApprovalPreview] = useState('')
  const [approvalMode, setApprovalMode] = useState<'immediate' | 'scheduled'>('immediate')
  const [approvalTime, setApprovalTime] = useState<Dayjs | null>(null)
  const [approvalLoading, setApprovalLoading] = useState(false)
  const approvalPayloadRef = useRef<ApprovalSubmitPayload | null>(null)

  const cur = useMemo(() => conns.find((c) => c.id === selectedId) || null, [conns, selectedId])
  // 能力门控（2026-11-19）：Oracle/PG 直连只开放查询/结构/DDL，导入导出备份建删库的入口直接隐藏，
  // 避免点了才到后端报 400/500。agent 库能力由 agent 侧决定，不受此限制。
  const can = (cap: DbCapability) => supportsCapability(cur?.db_type, cap)
  const connected = !!cur && connState[cur.id] === 'on'
  // 候选词：关键字（按库类型）+ 库名 + 当前库的表/视图 + 已加载字段
  const candidates = useMemo(() => {
    const out: string[] = keywordsFor(cur?.db_type)
    for (const d of dbList) out.push(d)
    const db = currentDb
    for (const t of schemaTables) if (!db || t.db === db) out.push(t.name)
    for (const v of schemaViews) if (!db || v.db === db) out.push(v.name)
    for (const cols of Object.values(tableCols)) out.push(...cols)
    return out
  }, [cur?.db_type, dbList, currentDb, schemaTables, schemaViews, tableCols])

  // 被 SQL 引用的表 → 拉一次字段名（缓存；最多 2 张，避免每敲一个字都过隧道）
  useEffect(() => {
    if (!cur || !connected) return
    const tables = referencedTables(sql).slice(0, 2)
    if (!tables.length) return
    // 当前库（Oracle 下即 schema）：未选库时先取连接默认库；仍为空则反查表所属 schema 降级
    let db = currentDb || cur.database || ''
    const timer = setTimeout(() => {
      for (const t of tables) {
        let dbFor = db
        if (!dbFor) {
          // Oracle 无「当前库」概念时，从已加载的 schema 表/视图里反查该表所属 schema
          const found = schemaTables.find((x) => x.name === t) || schemaViews.find((x) => x.name === t)
          dbFor = found?.db || ''
        }
        if (!dbFor) continue
        const key = `${cur.id}:${dbFor}:${t}`
        if (colCacheRef.current.has(key)) {
          const cols = colCacheRef.current.get(key)!
          setTableCols((prev) => (prev[key] ? prev : { ...prev, [key]: cols }))
          continue
        }
        getTableSchema(cur.id, dbFor, t)
          .then((sch) => {
            const cols = (sch.columns || []).map((c) => c.name)
            if (!cols.length) return
            colCacheRef.current.set(key, cols)
            setTableCols((prev) => ({ ...prev, [key]: cols }))
          })
          .catch(() => { /* 表不存在/无权限：静默 */ })
      }
    }, 400)
    return () => clearTimeout(timer)
  }, [sql, cur?.id, connected, currentDb, schemaTables, schemaViews])

  const suggest = useSqlSuggest(
    () => candidates,
    () => taRef.current?.resizableTextArea?.textArea ?? null,
  )

  const connectCur = async () => {
    if (!cur) return
    setConnState((m) => ({ ...m, [cur.id]: 'connecting' }))
    // 加超时：库不可达时后端探活可能挂很久，不能让按钮一直「连接中」
    const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> => Promise.race([
      p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('连接超时')), ms)),
    ])
    try {
      await withTimeout(testDBConnection(cur.id), 12000)
      setConnState((m) => ({ ...m, [cur.id]: 'on' }))
      message.success(`已连接：${cur.name}`)
    } catch (e) {
      setConnState((m) => ({ ...m, [cur.id]: 'failed' }))
      message.error(`连接失败：${(e as Error)?.message || '请检查网络/凭据'}`)
    }
  }
  const disconnectCur = () => {
    if (!cur) return
    setConnState((m) => ({ ...m, [cur.id]: 'off' }))
    setCurrentDb(null)
    setSelObj(null)
    message.info(`已断开：${cur.name}`)
  }

  const { viewMode, activeProjectId } = useProject()

  const load = () => {
    if (viewMode === 'project' && !activeProjectId) {
      setConns([])
      setSelectedId(null)
      return
    }
    setLoading(true)
    const req = viewMode === 'project' && activeProjectId
      ? Promise.all([getDBConnections(), getProjectResources(activeProjectId)]).then(([d, res]) => {
          const allowed = new Set((res?.db || []).map((x) => x.db_connection_id).filter((id): id is number => id != null))
          return ((d as unknown as ConnRow[]) || []).filter((r) => allowed.has(r.id))
        })
      : getDBConnections().then((d) => (d as unknown as ConnRow[]) || [])

    req
      .then((rows) => {
        const mapped = rows.map(toTreeConn)
        setConns(mapped)
        setSelectedId((prev) => (mapped.some((c) => c.id === prev) ? prev : (mapped[0]?.id ?? null)))
      })
      .catch(() => message.error('加载数据库连接失败'))
      .finally(() => setLoading(false))
  }

  useEffect(() => { load() }, [viewMode, activeProjectId])

  // 切换实例：重置当前库/选中对象，并拉取库列表（导出/备份用）
  useEffect(() => {
    setCurrentDb(null)
    setSelObj(null)
    const pending = pendingNodeRef.current
    if (pending && pending.connId === cur?.id) {
      pendingNodeRef.current = null
      applyNode(pending)
    }
    if (!cur) { setDbList([]); return }
    let alive = true
    getDBSchema(cur.id)
      .then((d) => {
        if (!alive) return
        const raw = d as unknown as { databases?: string[]; tables?: { db: string; name: string }[]; views?: { db: string; name: string }[] }
        setDbList((raw?.databases || []).filter((x) => !SYS_DBS.has(x)))
        setSchemaTables((raw?.tables || []).filter((t) => !SYS_DBS.has(t.db)))
        setSchemaViews((raw?.views || []).filter((v) => !SYS_DBS.has(v.db)))
      })
      .catch(() => { if (alive) setDbList([]) })
    return () => { alive = false }
  }, [cur?.id])

  // ---------- 资源树回调 ----------
  // 跨实例点击（在别的实例下点表）：先切当前实例，等切换 effect 重置完再把选择补回去，
  // 否则 selObj 会带着 B 实例的对象、但操作打到 A 实例的连接上。
  const applyNode = (node: DbTreeSelectNode) => {
    if (node.kind === 'db') {
      setCurrentDb(node.db ?? null)
      setSelObj(null)
    } else {
      if (node.db) setCurrentDb(node.db)
      setSelObj({ kind: node.kind, db: node.db ?? '', name: node.name ?? '' })
      if ((node.kind === 'table' || node.kind === 'view') && node.name) {
        const dbType = (cur?.db_type || '').toLowerCase()
        const isPgOrOra = dbType.includes('postgre') || dbType.includes('pg') || dbType.includes('oracle')
        const target = isPgOrOra ? `"${node.name}"` : `\`${node.name}\``
        const genSql = dbType.includes('oracle')
          ? `SELECT * FROM ${target} FETCH FIRST 100 ROWS ONLY;`
          : `SELECT * FROM ${target} LIMIT 100;`
        setSql(genSql)
      }
    }
  }
  const handleSelectNode = (node: DbTreeSelectNode) => {
    if (node.connId != null && node.connId !== cur?.id) {
      pendingNodeRef.current = node
      setSelectedId(node.connId)
      return
    }
    applyNode(node)
  }

  // ---------- 执行 ----------
  const pushGroup = (items: ResultItem[], label?: string) => {
    const key = ++groupSeq.current
    const g: ResultGroup = { key, label: label || `执行 ${key}`, time: new Date().toLocaleTimeString(), items }
    setGroups((prev) => {
      const next = [...prev, g]
      return next.length > 5 ? next.slice(next.length - 5) : next
    })
    setActiveKey(key)
  }

  const closeGroup = (key: number) => {
    setGroups((prev) => prev.filter((g) => g.key !== key))
  }

  // 取要执行的 SQL：有选中就只跑选中部分（与工作台口径一致）
  const pickSql = (): { text: string; selected: boolean } => {
    const ta = taRef.current?.resizableTextArea?.textArea
    if (ta) {
      const a = ta.selectionStart ?? 0
      const b = ta.selectionEnd ?? 0
      if (b > a) {
        const sel = ta.value.slice(a, b)
        if (sel.trim()) return { text: sel, selected: true }
      }
    }
    return { text: sql, selected: false }
  }

  const run = async () => {
    if (!connected) { message.warning('请先连接数据库'); return }
    if (!cur) return
    const { text } = pickSql()
    const { list, tail } = splitStatements(text, cur?.db_type)
    const stmts = [...list]
    if (!stmts.length && tail) {
      // 整段只有一条且没写分号：仍然执行这一条（避免单条 SQL 完全跑不了）
      stmts.push(tail)
    } else if (tail) {
      message.warning(`最后一段未以分号结尾，未作为语句执行：${tail.slice(0, 40)}`)
    }
    if (!stmts.length) { setErr('SQL 不能为空'); return }

    const writes = stmts.filter((st) => !isReadStmt(st))
    if (writes.length && !window.confirm(`包含 ${writes.length} 条写操作，将真实修改数据库且无法自动回滚，继续？`)) return

    setBusy(true)
    setErr('')

    // 当前库：随请求下发给后端（直连库会在连接时选库；agent 库忽略该参数，沿用 agent 侧默认库）
    const useDb = currentDb || cur.database || undefined
    const multi = stmts.length > 1

    // 每条语句单独一个结果 tab（老板 2026-11-16：多 SQL 结果分不同 tab）
    for (let i = 0; i < stmts.length; i++) {
      const st = stmts[i]
      const head = st.trim().split(/\s+/).slice(0, 3).join(' ').slice(0, 36)
      const label = multi ? `语句 ${i + 1}：${head}` : '执行结果'
      const t0 = Date.now()
      try {
        const d = (isReadStmt(st) ? await queryDBConnection(cur.id, st, useDb) : await execDBConnection(cur.id, st, useDb)) as {
          columns?: string[]; rows?: unknown[][]; affected_rows?: number; truncated?: boolean
        }
        pushGroup([{
          sql: st, ok: true, columns: d?.columns, rows: d?.rows,
          affected: d?.affected_rows, truncated: d?.truncated, elapsed: Date.now() - t0,
        }], label)
      } catch (e) {
        const ea = e as { needApproval?: boolean; approvalData?: { kind?: DbApprovalKind } }
        if (ea?.needApproval) {
          const kind: DbApprovalKind = ea.approvalData?.kind || classifySql(st)
          openApprovalModal(kind, st, { conn_id: cur.id, kind, sql: st })
          pushGroup([{ sql: st, ok: false, pendingApproval: true, elapsed: Date.now() - t0 }], label)
          break
        }
        pushGroup([{ sql: st, ok: false, err: errMsg(e), elapsed: Date.now() - t0 }], label)
      }
    }
    setBusy(false)
  }

  // ---------- 表结构设计器 / 编辑库（R37 §6.6） ----------
  const openDesigner = (o: SelectedObj) => {
    if (!cur) return
    if (o.kind !== 'table') { message.info('只有表支持结构设计'); return }
    setDesignerOpen(true)
  }

  const openDbEdit = async () => {
    if (!cur || !currentDb) return
    setDbEditName(currentDb)
    setDbEditCharset('')
    setDbEditCollation('')
    setDbEditOpen(true)
    setDbEditLoading(true)
    try {
      const info = await getDatabaseInfo(cur.id, currentDb)
      setDbEditCharset(info.charset || '')
      setDbEditCollation(info.collation || '')
    } catch { /* 拦截器已提示 */ } finally { setDbEditLoading(false) }
  }

  const saveDbEdit = async () => {
    if (!cur || !dbEditName) return
    const charset = dbEditCharset.trim()
    const collation = dbEditCollation.trim()
    if (!charset && !collation) { message.warning('至少填写字符集或排序规则'); return }
    setDbEditSaving(true)
    let stmt = ''
    try {
      const p = await alterDatabase(cur.id, dbEditName, { charset, collation, dry_run: true })
      stmt = (p.statements || [])[0] || ''
      await alterDatabase(cur.id, dbEditName, { charset, collation })
      message.success(`已更新库 ${dbEditName}`)
      setDbEditOpen(false)
    } catch (e) {
      const err = e as { needApproval?: boolean }
      if (err?.needApproval) {
        setDbEditOpen(false)
        openApprovalModal('ddl', stmt || `ALTER DATABASE \`${dbEditName}\` ...`,
          { conn_id: cur.id, kind: 'ddl', sql: stmt })
      }
    } finally { setDbEditSaving(false) }
  }

  // ---------- 表级/对象操作 ----------
  const viewDDL = async (o: SelectedObj) => {
    if (!cur) return
    try {
      const r = await getObjectDDL(cur.id, DDL_KIND[o.kind], o.name, o.db)
      if (r?.ddl) { setDdlText(r.ddl); setDdlTitle(`${o.db}.${o.name}`); setDdlOpen(true) }
      else message.warning('未获取到 DDL')
    } catch { /* 拦截器已提示 */ }
  }

  const exportTable = async (o: SelectedObj) => {
    if (!cur) return
    try {
      const r = await exportDBObjects(cur.id, { scope: 'table', table: o.name, rows: 5000 })
      const blob = new Blob([(r as { sql?: string })?.sql || ''], { type: 'text/plain;charset=utf-8' })
      saveBlob(blob, `${o.name}-${ts()}.sql`)
      message.success(`已导出 ${o.name}`)
    } catch { /* 拦截器已提示 */ }
  }

  const dropTable = async (o: SelectedObj) => {
    if (!cur) return
    try {
      await execDBConnection(cur.id, `DROP TABLE \`${o.db}\`.\`${o.name}\``)
      message.success(`已删除表 ${o.db}.${o.name}`)
      setSelObj(null)
    } catch { /* 拦截器已提示 */ }
  }

  // ---------- 导入 SQL / CSV ----------
  const doImport = async () => {
    if (!cur) return
    const text = importText.trim()
    if (!text) { message.error('请选择文件或粘贴内容'); return }
    if (importFormat === 'csv' && !importTable.trim()) { message.error('CSV 导入必须填写表名'); return }
    if (!window.confirm('导入会真实写库且无法自动回滚，确定继续？')) return
    setImportLoading(true)
    setImportResult(null)
    setImportProgress(null)
    try {
      const SINGLE_LIMIT = 5 * 1024 * 1024
      const CHUNK_LIMIT = 4 * 1024 * 1024
      const jobId = `imp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      let executed = 0, failed = 0, skipped = 0
      const errors: SqlImportResult['errors'] = []

      // ---- CSV：按行边界切（不把一行切成两半），表头只在第一片带 ----
      if (importFormat === 'csv') {
        const rows = splitCsvRows(text)
        if (rows.length < 2) { message.error('CSV 至少需要表头 + 1 行数据'); return }
        const columns = parseCsvRow(rows[0]).map((h) => h.trim()).filter(Boolean)
        if (!columns.length) { message.error('CSV 表头为空，无法确定列名'); return }
        const chunks: Array<{ content: string; hasHeader: boolean }> = []
        let buf = ''
        for (const r of rows.slice(1)) {
          const line = r + '\n'
          if (buf && buf.length + line.length > CHUNK_LIMIT) { chunks.push({ content: buf, hasHeader: false }); buf = '' }
          buf += line
        }
        if (buf) chunks.push({ content: buf, hasHeader: false })
        if (!chunks.length) { message.error('CSV 没有数据行'); return }
        // 表头只加到第一片
        chunks[0] = { content: rows[0] + '\n' + chunks[0].content, hasHeader: true }

        setImportProgress({ done: 0, total: chunks.length })
        for (let i = 0; i < chunks.length; i++) {
          const body: DbImportChunkBody = {
            job_id: jobId, chunk_index: i, total_chunks: chunks.length,
            content: chunks[i].content, mode: importMode, confirm: true, db: currentDb || undefined,
            format: 'csv', table: importTable.trim(), columns, has_header: chunks[i].hasHeader,
          }
          const r = (await importChunk(cur.id, body)) as unknown as ChunkResp
          executed += r?.chunk_result?.executed || 0
          skipped += r?.chunk_result?.skipped || 0
          setImportProgress({ done: i + 1, total: chunks.length })
        }
        setImportResult({ executed, failed, skipped, errors, stopped: false })
        message.success(`CSV 分片导入完成：${chunks.length} 片 / ${executed} 行`)
        return
      }

      // ---- SQL ----
      if (text.length <= SINGLE_LIMIT) {
        const r = await importSqlScript(cur.id, text, importMode)
        setImportResult(r)
        return
      }
      // >5MB：按语句边界切成 ≤4MB 的分片顺序上送（不拆语句，DELIMITER 已由后端处理）
      const { list } = splitStatements(text, cur.db_type)
      const chunks: string[] = []
      let buf = ''
      for (const st of list) {
        if (buf && buf.length + st.length + 2 > CHUNK_LIMIT) { chunks.push(buf); buf = '' }
        buf += `${st};\n`
        if (buf.length >= CHUNK_LIMIT) { chunks.push(buf); buf = '' }
      }
      if (buf.trim()) chunks.push(buf)
      if (chunks.length === 0) { message.warning('没有可执行的语句'); return }

      setImportProgress({ done: 0, total: chunks.length })
      for (let i = 0; i < chunks.length; i++) {
        const r = (await importChunk(cur.id, {
          job_id: jobId, chunk_index: i, total_chunks: chunks.length,
          content: chunks[i], mode: importMode, confirm: true, db: currentDb || undefined,
        })) as unknown as ChunkResp
        executed += r?.chunk_result?.executed || 0
        failed += r?.chunk_result?.failed || 0
        skipped += r?.chunk_result?.skipped || 0
        if (r?.chunk_result?.errors?.length) errors.push(...r.chunk_result.errors)
        setImportProgress({ done: i + 1, total: chunks.length })
      }
      setImportResult({ executed, failed, skipped, errors: errors.slice(0, 50), stopped: false })
      message.success(`分片导入完成：${chunks.length} 片`)
    } catch { /* 拦截器已提示 */ }
    finally { setImportLoading(false); setImportProgress(null) }
  }
  // ---------- R43 H5：查询结果集导出（CSV） ----------
  const downloadResult = async (r: ResultItem) => {
    if (!cur) return
    try {
      const blob = await exportQueryResult(cur.id, { sql: r.sql, database: currentDb || undefined })
      const url = URL.createObjectURL(blob as Blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${cur.name}_${Date.now()}.csv`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 3000)
      message.success('结果已导出')
    } catch (e) {
      const err = e as { needApproval?: boolean; message?: string }
      if (err?.needApproval) { message.warning('该实例的结果下载需要审核，请走审批流程'); return }
      message.error(err?.message || '导出失败')
    }
  }

  // ---------- 导出 ----------
  const doExport = async () => {
    if (!cur) return
    if (!exportDbs.length) { message.error('请至少选择一个库'); return }
    setExportLoading(true)
    try {
      const r = await exportDBObjects(cur.id, { mode: exportMode, databases: exportDbs })
      const blob = new Blob([(r as { sql?: string })?.sql || ''], { type: 'text/plain;charset=utf-8' })
      saveBlob(blob, `${cur.name}-export-${ts()}.sql`)
      message.success('导出完成')
      setExportOpen(false)
    } catch (e) {
      if ((e as { needApproval?: boolean })?.needApproval) {
        const modeLabel = exportMode === 'structure' ? '仅结构' : exportMode === 'data' ? '仅数据' : '结构+数据'
        openApprovalModal('export', `导出库：${exportDbs.join('、')}（${modeLabel}）`, {
          conn_id: cur.id, kind: 'export',
          export: { databases: exportDbs, mode: exportMode, schema_only: exportMode === 'structure' },
        })
        setExportOpen(false)
      }
      /* 其它错误由拦截器提示 */
    }
    finally { setExportLoading(false) }
  }

  // ---------- 备份 ----------
  const doBackup = async () => {
    if (!cur) return
    if (!backupDbs.length) { message.error('请至少选择一个库'); return }
    setBackupLoading(true)
    try {
      const blob = await downloadDBBackup(cur.id, backupDbs, backupSchemaOnly)
      saveBlob(blob, `${cur.name}-backup-${ts()}.sql`)
      message.success('备份下载完成')
      setBackupOpen(false)
    } catch { /* 拦截器已提示 */ }
    finally { setBackupLoading(false) }
  }

  // ---------- 提交审核（命中 428 审核策略） ----------
  const openApprovalModal = (kind: DbApprovalKind, previewText: string, payload: ApprovalSubmitPayload) => {
    setApprovalKind(kind)
    setApprovalPreview(previewText)
    setApprovalMode('immediate')
    setApprovalTime(null)
    approvalPayloadRef.current = payload
    setApprovalOpen(true)
  }
  const submitApproval = async () => {
    const p = approvalPayloadRef.current
    if (!p) return
    if (approvalMode === 'scheduled' && !approvalTime) { message.warning('请选择定时执行时间'); return }
    setApprovalLoading(true)
    try {
      await createDbApproval({
        ...p,
        execute_mode: approvalMode,
        scheduled_at: approvalMode === 'scheduled' ? approvalTime!.format('YYYY-MM-DD HH:mm:ss') : undefined,
      })
      message.success('已提交审核，等待审批')
      setApprovalOpen(false)
      approvalPayloadRef.current = null
    } catch { /* 拦截器已提示 */ }
    finally { setApprovalLoading(false) }
  }

  // 建库
  const createDb = () => {
    if (!cur) return
    let name = ''
    Modal.confirm({
      title: '新建数据库',
      content: (
        <Input
          placeholder="库名（字母/数字/下划线，≤64）"
          onChange={(e) => { name = e.target.value }}
          onPressEnter={(e) => { name = (e.target as HTMLInputElement).value }}
        />
      ),
      onOk: async () => {
        if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) {
          message.error('库名仅允许字母/数字/下划线，长度 1~64')
          throw new Error('invalid name')
        }
        await createDatabase(cur.id, name)
        message.success(`已创建数据库 ${name}`)
        load()
      },
    })
  }

  // 删库（当前库）
  const dropDb = () => {
    if (!cur || !currentDb) return
    Modal.confirm({
      title: `删除数据库 ${currentDb}？`,
      content: '将执行 DROP DATABASE，数据不可恢复，请确认已在别处备份。',
      okButtonProps: { danger: true },
      okText: '删除',
      onOk: async () => {
        await dropDatabase(cur.id, currentDb)
        message.success(`已删除数据库 ${currentDb}`)
        setCurrentDb(null)
        load()
      },
    })
  }

  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--surface)' }}>
      {/* 顶部工具栏 */}
      <div style={{
        height: 48, flex: '0 0 48px', display: 'flex', alignItems: 'center',
        padding: '0 16px', borderBottom: '1px solid var(--line)', gap: 12,
      }}>
        <span style={{ fontSize: 16, fontWeight: 600 }}>SQL 终端</span>
        {cur && (
          <>
            <Tag color="blue">{cur.name}</Tag>
            <Tag color={connected ? 'green' : connState[cur.id] === 'failed' ? 'red' : 'default'}>
              {connected ? '已连接' : connState[cur.id] === 'connecting' ? '连接中' : connState[cur.id] === 'failed' ? '连接失败' : '未连接'}
            </Tag>
            <Button size="small" type={connected ? 'default' : 'primary'}
              loading={connState[cur.id] === 'connecting'}
              onClick={() => (connected ? disconnectCur() : connectCur())}>
              {connected ? '断开' : '连接'}
            </Button>
            <span style={{ fontSize: 12, color: 'var(--faint)' }}>
              当前库：<b style={{ color: '#1677ff' }}>{currentDb || (cur.database || '-')}</b>
            </span>
          </>
        )}
        <span style={{ flex: 1 }} />
        <Button icon={<ReloadOutlined />} loading={loading} onClick={load}>刷新</Button>
        {can('create_database') && <Button disabled={!connected} onClick={createDb}>新建库</Button>}
        {can('create_database') && <Button disabled={!connected || !currentDb} onClick={openDbEdit}>编辑库</Button>}
        {can('drop_database') && <Button danger disabled={!connected || !currentDb} onClick={dropDb}>删除库</Button>}
        {can('import') && <Button icon={<ImportOutlined />} disabled={!connected} onClick={() => { setImportResult(null); setImportFormat('sql'); setImportTable(''); setImportText(''); setImportOpen(true) }}>导入</Button>}
        {can('export') && <Button icon={<ExportOutlined />} disabled={!connected} onClick={() => { setExportDbs(currentDb ? [currentDb] : []); setExportOpen(true) }}>导出</Button>}
        {can('backup') && <Button icon={<CloudDownloadOutlined />} disabled={!connected} onClick={() => { setBackupDbs(currentDb ? [currentDb] : []); setBackupOpen(true) }}>备份</Button>}
      </div>

      {/* 主体 */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        {/* 左：资源树 */}
        <div style={{ width: 300, flex: '0 0 300px', borderRight: '1px solid var(--line)', padding: 10, overflow: 'hidden' }}>
          <DbInstanceTree
            conns={conns}
            activeId={selectedId}
            connStates={connState}
            onOpen={(id) => setSelectedId(id)}
            onSelectNode={handleSelectNode}
          />
        </div>

        {/* 右：编辑器 + 结果 */}
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          {/* 编辑器区 */}
          <div style={{ flex: '0 0 auto', padding: '10px 12px 6px', borderBottom: '1px solid var(--line)' }}>
            {selObj && (
              <div style={{
                display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, padding: '6px 10px',
                background: 'var(--bg-soft)', border: '1px solid var(--line)', borderRadius: 6,
              }}>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                  已选 <b>{selObj.kind === 'table' ? '表' : selObj.kind === 'view' ? '视图' : selObj.kind === 'routine' ? '函数' : '事件'}</b>：{selObj.db}.{selObj.name}
                </span>
                <span style={{ flex: 1 }} />
                <Button size="small" icon={<EyeOutlined />} disabled={!connected} onClick={() => viewDDL(selObj)}>查看结构</Button>
                {selObj.kind === 'table' && (
                  <>
                    <Button size="small" disabled={!connected} onClick={() => openDesigner(selObj)}>表结构</Button>
                    <Button size="small" icon={<ExportOutlined />} disabled={!connected} onClick={() => exportTable(selObj)}>导出该表</Button>
                    <Popconfirm title={`确认删除表 ${selObj.db}.${selObj.name}？不可恢复`} onConfirm={() => dropTable(selObj)}>
                      <Button size="small" danger icon={<DeleteOutlined />} disabled={!connected}>删除表</Button>
                    </Popconfirm>
                  </>
                )}
              </div>
            )}
            {!connected && cur && (
              <Alert type="info" showIcon style={{ marginBottom: 8 }}
                message="未连接：点右上角「连接」后才能执行 SQL、建库/删库、导入导出与表结构操作（默认不自动连接）" />
            )}
            <div style={{ position: 'relative' }}>
              <Input.TextArea
                ref={taRef as never}
                value={sql}
                onChange={(e) => { setSql(e.target.value); suggest.syncSuggest(e.target.value, e.target.selectionStart ?? 0) }}
                onKeyUp={(e) => {
                  const el = e.target as HTMLTextAreaElement
                  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
                    suggest.syncSuggest(el.value, el.selectionStart ?? 0)
                  }
                  // Shift 选择 / Ctrl+A 时刷新「将执行选中内容」提示（onSelect 某些场景不触发）
                  if (e.shiftKey || e.key === 'a' || e.key === 'A') {
                    setSelLen(Math.max(0, (el.selectionEnd ?? 0) - (el.selectionStart ?? 0)))
                  }
                }}
                onSelect={(e) => {
                  const el = e.target as HTMLTextAreaElement
                  setSelLen(Math.max(0, (el.selectionEnd ?? 0) - (el.selectionStart ?? 0)))
                }}
                // 鼠标拖选/键盘 Shift 选择时也刷新「将执行选中内容」提示（onSelect 在某些场景不触发）
                onMouseUp={(e) => {
                  const el = e.target as HTMLTextAreaElement
                  setSelLen(Math.max(0, (el.selectionEnd ?? 0) - (el.selectionStart ?? 0)))
                }}
                onBlur={() => setTimeout(() => suggest.close(), 120)}
                placeholder={'select * from information_schema.tables limit 10;\n-- 输入时自动补全（关键字/库/表/字段）· 多条语句用分号分隔 · Ctrl/Cmd+Enter 执行'}
                style={{ fontFamily: 'Menlo, Consolas, monospace', fontSize: 13, resize: 'none', height: 150 }}
                onKeyDown={(e) => {
                  const applied = (next: string, caret: number) => {
                    setSql(next)
                    requestAnimationFrame(() => {
                      const ta = taRef.current?.resizableTextArea?.textArea
                      if (ta) { ta.focus(); ta.setSelectionRange(caret, caret) }
                    })
                  }
                  if (suggest.handleKey(e, sql, applied)) return
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !busy && connected && sql.trim()) { e.preventDefault(); run() }
                }}
              />
              {/* 光标定位用隐藏镜像 */}
              <div ref={suggest.mirrorRef as unknown as React.Ref<HTMLDivElement>} style={MIRROR_STYLE} />
              {suggest.sugg && (
                <div style={{
                  position: 'absolute', top: suggest.caretPos.top, left: suggest.caretPos.left, zIndex: 20, width: 320,
                  background: 'var(--surface)', border: '1px solid var(--line-2)', borderRadius: 6,
                  boxShadow: '0 6px 16px rgba(0,0,0,.12)', maxHeight: 220, overflow: 'auto',
                }}>
                  {suggest.sugg.items.map((it, i) => (
                    <div
                      key={it}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        suggest.applySugg(sql, it, (next, caret) => {
                          setSql(next)
                          requestAnimationFrame(() => {
                            const ta = taRef.current?.resizableTextArea?.textArea
                            if (ta) { ta.focus(); ta.setSelectionRange(caret, caret) }
                          })
                        })
                      }}
                      style={{
                        padding: '4px 10px', fontSize: 12, cursor: 'pointer',
                        fontFamily: 'Menlo, Consolas, monospace',
                        background: i === suggest.sugg!.idx ? 'rgba(22,119,255,0.1)' : 'transparent',
                      }}
                    >{it}</div>
                  ))}
                  <div style={{ padding: '3px 10px', fontSize: 11, color: 'var(--faint)', borderTop: '1px solid var(--line)' }}>
                    ↑↓ 选择 · Enter/Tab 插入 · Esc 关闭
                  </div>
                </div>
              )}
            </div>
            <Space style={{ marginTop: 6 }} wrap>
              <Button type="primary" icon={<PlayCircleOutlined />} loading={busy} disabled={!connected || !sql.trim()} onClick={run}>
                执行（Ctrl/Cmd+Enter）
              </Button>
              <span style={{ fontSize: 12, color: 'var(--faint)' }}>
                {selLen > 0 ? `将只执行选中内容（${selLen} 字符）` : '支持多语句：以 ; 分隔（只有 ; 结尾才算一条）· 选中可只执行选中部分 · 含写操作需确认'}
              </span>
            </Space>
            {err && <div style={{ color: '#ff4d4f', fontSize: 13, marginTop: 4 }}>{err}</div>}
          </div>

          {/* 结果区：多结果标签（最多 5 组，可关闭） */}
          <div style={{ flex: 1, minHeight: 0, padding: '0 12px 12px', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            {groups.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="执行后在这里看结果（每次执行一组，最多保留 5 组）" style={{ marginTop: 40 }} />
            ) : (
              <Tabs
                type="editable-card"
                hideAdd
                size="small"
                style={{ height: '100%' }}
                activeKey={activeKey != null ? String(activeKey) : undefined}
                onChange={(k) => setActiveKey(Number(k))}
                onEdit={(targetKey, action) => { if (action === 'remove') closeGroup(Number(targetKey)) }}
                items={groups.map((g) => ({
                  key: String(g.key),
                  label: `${g.label} ${g.time}`,
                  children: (
                    <div style={{ maxHeight: '100%', overflow: 'auto', padding: '4px 4px 0' }}>
                      {g.items.map((r, i) => (
                        <div key={i} style={{ marginBottom: 14 }}>
                          <div style={{ fontFamily: 'Menlo, Consolas, monospace', fontSize: 12, color: 'var(--muted)', marginBottom: 4, wordBreak: 'break-all' }}>
                            {i + 1}. {r.sql.replace(/\s+/g, ' ').slice(0, 100)}{r.sql.length > 100 ? '…' : ''}
                            {r.elapsed != null ? `（${r.elapsed} ms）` : ''}
                            {r.ok && (r.rows || []).length > 0 && (
                              <Button size="small" type="link" style={{ marginLeft: 8, padding: 0 }}
                                onClick={() => downloadResult(r)}>下载结果 CSV</Button>
                            )}
                          </div>
                          {r.ok ? (
                            (r.rows || []).length === 0 ? (
                              <div style={{ padding: 8, color: 'var(--faint)', fontSize: 13 }}>
                                执行成功{r.affected !== undefined ? `，影响 ${r.affected} 行` : '，无返回行'}
                              </div>
                            ) : (
                              <div>
                                <div style={{ padding: '2px 2px', fontSize: 12, color: 'var(--faint)' }}>
                                  返回 {(r.rows || []).length} 行{r.truncated ? '（已截断）' : ''}
                                </div>
                                <ResultGrid columns={r.columns || []} rows={r.rows || []} />
                              </div>
                            )
                          ) : r.pendingApproval ? (
                            <Alert type="warning" showIcon message="该操作需要审批，已弹出提交审核窗口" description={<code>{r.sql}</code>} />
                          ) : (
                            <Alert type="error" showIcon message={r.err} description={<code>{r.sql}</code>} />
                          )}
                        </div>
                      ))}
                    </div>
                  ),
                }))}
              />
            )}
          </div>
        </div>
      </div>

      <ImportModal
        open={importOpen}
        onOk={doImport}
        onCancel={() => setImportOpen(false)}
        confirmLoading={importLoading}
        importFormat={importFormat}
        onFormatChange={setImportFormat}
        importMode={importMode}
        onModeChange={setImportMode}
        importTable={importTable}
        onTableChange={setImportTable}
        importText={importText}
        onTextChange={setImportText}
        importResult={importResult}
        importProgress={importProgress}
      />

      <ExportModal
        open={exportOpen}
        onOk={doExport}
        onCancel={() => setExportOpen(false)}
        confirmLoading={exportLoading}
        exportMode={exportMode}
        onModeChange={setExportMode}
        exportDbs={exportDbs}
        onDbsChange={setExportDbs}
        dbList={dbList}
      />

      <BackupModal
        open={backupOpen}
        onOk={doBackup}
        onCancel={() => setBackupOpen(false)}
        confirmLoading={backupLoading}
        backupDbs={backupDbs}
        onDbsChange={setBackupDbs}
        backupSchemaOnly={backupSchemaOnly}
        onSchemaChange={setBackupSchemaOnly}
        dbList={dbList}
      />

      <ApprovalModal
        open={approvalOpen}
        onOk={submitApproval}
        onCancel={() => { setApprovalOpen(false); approvalPayloadRef.current = null }}
        confirmLoading={approvalLoading}
        approvalKind={approvalKind}
        approvalPreview={approvalPreview}
        approvalMode={approvalMode}
        onModeChange={setApprovalMode}
        approvalTime={approvalTime}
        onTimeChange={setApprovalTime}
      />

      {/* 表结构设计器 */}
      {cur && selObj && (
        <TableDesignerModal
          open={designerOpen}
          connId={cur.id}
          database={selObj.db}
          table={selObj.name}
          onClose={() => setDesignerOpen(false)}
          onApplied={() => { setDesignerOpen(false); setSelObj(null); load() }}
          onNeedApproval={(sql) => openApprovalModal('ddl', sql, { conn_id: cur.id, kind: 'ddl', sql })}
        />
      )}

      <EditDbModal
        open={dbEditOpen}
        onOk={saveDbEdit}
        onCancel={() => setDbEditOpen(false)}
        confirmLoading={dbEditSaving}
        dbEditName={dbEditName}
        dbEditCharset={dbEditCharset}
        onCharsetChange={setDbEditCharset}
        dbEditCollation={dbEditCollation}
        onCollationChange={setDbEditCollation}
        dbEditLoading={dbEditLoading}
      />

      <DdlModal
        open={ddlOpen}
        onClose={() => setDdlOpen(false)}
        ddlTitle={ddlTitle}
        ddlText={ddlText}
      />
    </div>
  )
}
