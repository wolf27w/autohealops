import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 跨库批量诊断（M2）============

export interface DbBatchDiagnoseItem {

  conn_id: number

  status: 'success' | 'failed' | 'skipped'

  message: string

  report_id?: number | null

}

export interface DbBatchDiagnoseResult {

  total: number

  success: number

  failed: number

  skipped: number

  results: DbBatchDiagnoseItem[]

}

export const runDbDiagnoseBatch = (connIds: number[]) =>

  http.post<DbBatchDiagnoseResult>('/db-diagnosis/batch', { conn_ids: connIds })

// connId 可选：传了只返回该实例的报告（后端 /db-diagnosis/reports 支持 conn_id 过滤）

export const getDbDiagnosisReports = (page = 1, pageSize = 20, connId?: number) =>

  http.get<PageResult<{ id: number; conclusion: string; root_cause: string; suggestion: string; created_at: string; db_name?: string; db_type?: string }>>(

    '/db-diagnosis/reports',

    { params: { page, page_size: pageSize, ...(connId ? { conn_id: connId } : {}) } },

  )

export const getDbTrends = (connId: number, metricType: string, hours = 1) => http.get(`/db-diagnosis/${connId}/trends`, { params: { metric_type: metricType, hours } })

export const getDbDiagnosisProgress = (connId: number) => http.get<{ pct: number; step: string; ts: number }>(`/db-diagnosis/${connId}/progress`)

export const getDbLatestMetrics = (connId: number) =>

  http.get<Array<{ metric_type: string; metric_name: string; value: number; detail: string; sampled_at: string }>>(`/db-diagnosis/${connId}/metrics`)



// ============ 数据库连接管理 ============

// R6：agent 库只读查询（平台只发 key+SQL，凭据在 agent 本地）

export const queryDBConnection = (id: number, sql: string, database?: string) =>

  http.post<{ columns?: string[]; rows?: unknown[][]; truncated?: boolean }>(`/db-connections/${id}/query`, { sql, database })

// 执行 SQL（DML/DDL，仅 admin；confirm=true 二次确认）

export const execDBConnection = (id: number, sql: string, database?: string) =>

  http.post<{ columns?: string[]; rows?: unknown[][]; affected_rows?: number; write?: boolean }>(`/db-connections/${id}/exec`, { sql, database, confirm: true })

// 数据库对象：DDL / 导出 / 导入（MySQL）

export const getObjectDDL = (id: number, kind: string, name: string, db?: string) =>

  http.get<{ ddl?: string }>(`/db-connections/${id}/object-ddl`, { params: { kind, name, db } })

export const exportDBObjects = (id: number, data: Record<string, unknown>) =>

  http.post<{ sql?: string; tables?: number; rows?: number; truncated?: boolean; bytes?: number }>(`/db-connections/${id}/export`, data)

export const importDBObjects = (id: number, data: Record<string, unknown>) =>

  http.post<{ executed?: number; skipped?: number }>(`/db-connections/${id}/import`, data)

// 数据库实例分组

export interface DbGroupRow { id: number; name: string; conn_count: number }

export const listDbGroups = () => http.get<DbGroupRow[]>('/db-connections/groups')

export const createDbGroup = (name: string) => http.post<DbGroupRow>('/db-connections/groups', { name })

export const renameDbGroup = (id: number, name: string) => http.put(`/db-connections/groups/${id}`, { name })

export const deleteDbGroup = (id: number) => http.delete(`/db-connections/groups/${id}`)

// SQL 定时任务（每月跑 SQL → 发邮件）

export interface SqlTaskRow {

  id: number; name: string; db_connection_id: number; sql: string

  cron_expression: string; recipients: string; is_enabled: boolean

  last_run_at?: string; last_status?: string; last_error?: string

}

export const getSqlTaskCounts = () =>

  http.get<{ db_connection_id: number; total: number; enabled: number }[]>('/db-connections/sql-task-counts')

export const listSqlTasks = (connId: number) => http.get<SqlTaskRow[]>(`/db-connections/${connId}/sql-tasks`)

export const createSqlTask = (connId: number, data: Record<string, unknown>) =>

  http.post<SqlTaskRow>(`/db-connections/${connId}/sql-tasks`, data)

export const updateSqlTask = (connId: number, taskId: number, data: Record<string, unknown>) =>

  http.put<SqlTaskRow>(`/db-connections/${connId}/sql-tasks/${taskId}`, data)

export const deleteSqlTask = (connId: number, taskId: number) =>

  http.delete(`/db-connections/${connId}/sql-tasks/${taskId}`)

export const runSqlTask = (connId: number, taskId: number, dryRun = false) =>

  http.post<{ ok?: boolean; error?: string; rows?: number; preview?: unknown[] }>(

    `/db-connections/${connId}/sql-tasks/${taskId}/run`, { dry_run: dryRun })

// SQL 编辑器补全：当前账号可见的 databases + tables（agent 库）

export const getDBSchema = (id: number) =>

  http.get<{ databases?: string[]; tables?: { db: string; name: string; type?: string }[] }>(`/db-connections/${id}/schema`)

// 查询结果导出 CSV（≤5000 行）

export const downloadDBQuery = (id: number, sql: string) =>

  http.post<Blob>(`/db-connections/${id}/query/download`, { sql }, { responseType: 'blob' })



// ============ R17 数据库同步（MySQL → MySQL 单向） ============

export interface DBSyncTaskItem {

  id: number

  name: string

  source_conn_id: number

  target_conn_id: number

  tables: string[]

  status: string

  last_run_at?: string | null

  last_result?: string

  created_at?: string

}

export const listDBSyncTasks = () => http.get<DBSyncTaskItem[]>('/db-sync/tasks')

export const createDBSyncTask = (data: { name: string; source_conn_id: number; target_conn_id: number; tables: string[] }) =>

  http.post<DBSyncTaskItem>('/db-sync/tasks', data)

export const updateDBSyncTask = (id: number, data: { name?: string; source_conn_id?: number; target_conn_id?: number; tables?: string[] }) =>

  http.put<DBSyncTaskItem>(`/db-sync/tasks/${id}`, data)

export const deleteDBSyncTask = (id: number) => http.delete(`/db-sync/tasks/${id}`)

export const runDBSyncTask = (id: number) => http.post(`/db-sync/tasks/${id}/run`)



// ============ 查询结果集导出（R43 H5）============

export const exportQueryResult = (connId: number, body: { sql: string; database?: string; format?: string; max_rows?: number }) =>

  http.post<Blob>(`/db-connections/${connId}/export-result`, body, { responseType: 'blob' })



// ============ 慢 SQL 执行明细（逐次执行，阿里云慢日志样式）============

export interface SlowSqlEventItem {

  id: number

  digest?: string

  sql_text?: string

  /** 2026-11-26：SQL 长度；sql_full=该条已使用补齐的完整 SQL（列表展示统一为单行） */

  sql_len?: number

  sql_full?: boolean

  schema_name?: string

  start_time?: string

  exec_seconds?: number

  lock_seconds?: number

  rows_sent?: number

  rows_examined?: number

  client_host?: string

  db_user?: string

  thread_id?: number

  tables?: string

  tag?: string

}

export interface SlowSqlEventsResult {

  total: number

  supported: boolean

  note: string

  items: SlowSqlEventItem[]

}

export type SlowSqlEventOrder = 'time' | 'exec' | 'rows_examined' | 'time_asc' | 'exec_asc' | 'rows_examined_asc'

export interface SlowSqlEventsQuery {

  start?: string

  end?: string

  schema?: string

  host?: string

  user?: string

  keyword?: string

  min_seconds?: number

  order?: SlowSqlEventOrder

  digest?: string

  tag?: string

  page?: number

  page_size?: number

}

export const getSlowSqlEvents = (connId: number, params: SlowSqlEventsQuery = {}) =>

  http.get<SlowSqlEventsResult>(`/db-connections/${connId}/slow-sql-events`, { params })

export const collectSlowSqlEvents = (connId: number) =>

  http.post<{ collected: number }>(`/db-connections/${connId}/slow-sql-events/collect`)



// ============ 慢 SQL 标签（S2，按 digest 打标，跨连接共享）============

export interface SlowSqlTagItem {

  digest: string

  tag: string

  note: string

  created_by: string

  updated_at?: string

}

export const listSlowSqlTags = (connId: number) =>

  http.get<{ items: SlowSqlTagItem[] }>(`/db-connections/${connId}/slow-sql-tags`)

export const setSlowSqlTag = (connId: number, data: { digest: string; tag: string; note?: string }) =>

  http.put<SlowSqlTagItem | null>(`/db-connections/${connId}/slow-sql-tags`, data)

export const clearSlowSqlTag = (connId: number, digest: string) =>

  http.delete<{ removed: boolean }>(`/db-connections/${connId}/slow-sql-tags/${encodeURIComponent(digest)}`)



// ============ 慢 SQL 诊断（AI 优化建议）============

export interface SlowSqlDiagnoseIssue { type: string; detail: string; severity: string }

export interface SlowSqlDiagnoseSuggestion {

  title: string; detail: string; sql_before: string; sql_after: string

  index_ddl: string; impact: string; risk: string

}

export interface SlowSqlDiagnoseExplain {

  available: boolean; db_type: string; mode: string

  rows: Record<string, unknown>[] | null; text: string; error: string

}

export interface SlowSqlDiagnoseIndex { table: string; index: string; columns: string; unique: boolean }

export interface SlowSqlDiagnoseStats {

  avg_latency_ms: number; max_latency_ms: number; exec_count: number; schema_name: string

}

export interface SlowSqlParamSuggestion {

  name: string

  current: string

  suggested: string

  reason: string

  apply: string

  risk: string

}

export interface SlowSqlDiagnoseData {

  digest: string

  /** 2026-11-26：本次诊断用的 SQL 全文；sql_truncated=true 表示采集文本被截断（performance_schema 1024 字符） */

  sql_full?: string

  sql_truncated?: boolean

  /** 库参数建议（确定性规则 + AI 补充） */

  param_suggestions?: SlowSqlParamSuggestion[]

  server_params?: Record<string, string>

  server_stats?: Record<string, string>

  table_sizes?: { table: string; bytes: number; rows: number }[]

  verdict: 'optimizable' | 'maybe' | 'hard'

  verdict_label: string

  summary: string

  risk_level: 'low' | 'medium' | 'high'

  issues: SlowSqlDiagnoseIssue[]

  suggestions: SlowSqlDiagnoseSuggestion[]

  explain: SlowSqlDiagnoseExplain

  indexes: SlowSqlDiagnoseIndex[]

  stats: SlowSqlDiagnoseStats

  model: string

}

// 2026-11-26：快速体检（不调 AI，实测 ~1.5s）——详情抽屉/诊断弹窗首屏用

export const inspectSlowSQL = (connId: number, digest: string, payload: { sql_text?: string; schema_name?: string }) =>

  http.post<SlowSqlDiagnoseData>(`/db-connections/${connId}/slow-sql/${encodeURIComponent(digest)}/inspect`, payload, { timeout: 60000 })

export const diagnoseSlowSQL = (connId: number, digest: string, payload: { sql_text?: string; schema_name?: string }) =>

  http.post<SlowSqlDiagnoseData>(`/db-connections/${connId}/slow-sql/${encodeURIComponent(digest)}/optimize`, payload, { timeout: 180000 })



// ============ SQL 终端（B11-b：库管理 / 导入 SQL / 备份）============

// 建库

interface DBNameResult { name?: string; created?: boolean }

export const createDatabase = (id: number, name: string) =>

  http.post<DBNameResult>(`/db-connections/${id}/databases`, { name })

// 删库（confirm=true 二次确认）

export const dropDatabase = (id: number, name: string) =>

  http.delete<DBNameResult>(`/db-connections/${id}/databases/${encodeURIComponent(name)}`, { params: { confirm: true } })

// 导入 SQL 脚本（逐条执行，mode=stop 遇错即停 / skip 跳过继续）

export interface SqlImportErrorRow { index: number; statement_head: string; error: string }

export interface SqlImportResult {

  executed: number; failed?: number; skipped?: number

  errors: SqlImportErrorRow[]; stopped: boolean

}

export const importSqlScript = (id: number, sql: string, mode: 'stop' | 'skip') =>

  http.post<SqlImportResult>(`/db-connections/${id}/import-sql`, { sql, mode })



// ============ 大文件分片导入（R16§16.8 A2-2）：>5MB SQL 前端切片顺序上传 ============

export interface DbImportChunkBody {

  job_id: string

  chunk_index: number

  total_chunks: number

  content: string

  mode: 'stop' | 'skip'

  confirm: boolean

  db?: string

  /** R50：分片导入格式（sql 默认；csv 时需传 table，首片 has_header） */

  format?: 'sql' | 'csv'

  table?: string

  /** CSV 首片解析出的列名（后续片沿用） */

  columns?: string[]

  has_header?: boolean

}

export interface DbImportChunkResult {

  executed?: number

  failed?: number

  skipped?: number

  /** 后端实际把逐片结果放在 chunk_result 里（扁平字段仅作兼容） */

  chunk_result?: { executed?: number; failed?: number; skipped?: number; errors?: SqlImportErrorRow[] }

  duplicate?: boolean

  errors?: SqlImportErrorRow[]

  stopped?: boolean

}

export interface DbImportJobProgress {

  total_chunks: number

  done_chunks: number

  executed: number

  skipped: number

  failed: number

  complete: boolean

}

export const importChunk = (id: number, body: DbImportChunkBody) =>

  http.post<DbImportChunkResult>(`/db-connections/${id}/import-chunk`, body)

export const getImportJob = (id: number, jobId: string) =>

  http.get<DbImportJobProgress>(`/db-connections/${id}/import-job/${encodeURIComponent(jobId)}`)

// ============ R37 §6.6 表结构设计器 / 编辑库（2026-11-16） ============

export interface DbTableColumn {

  name: string

  type: string

  nullable: boolean

  default?: string | number | null

  extra?: string

  comment?: string

  key?: string

  charset?: string

  collation?: string

}

export interface DbTableIndex { name: string; unique: boolean; type?: string; columns: string[] }

export interface DbTableSchema {

  database: string

  table: string

  db_type?: string

  engine?: string

  charset?: string

  collation?: string

  comment?: string

  rows?: number

  columns: DbTableColumn[]

  indexes: DbTableIndex[]

}

export interface DbTableChanges {

  add_columns?: Array<DbTableColumn & { after?: string }>

  drop_columns?: string[]

  modify_columns?: DbTableColumn[]

  change_columns?: Array<DbTableColumn & { from: string }>

  add_indexes?: Array<{ name?: string; columns: string[]; unique?: boolean }>

  drop_indexes?: string[]

  rename_table?: string

  comment?: string

  engine?: string

  charset?: string

  collation?: string

}

export const getTableSchema = (id: number, database: string, table: string) =>

  http.get<DbTableSchema>(`/db-connections/${id}/table-schema`, { params: { database, table } })

// 改表结构：dry_run=true 只回 DDL 预览；命中审核策略时抛 needApproval（428）

export const alterTable = (id: number, body: { database: string; table: string; changes: DbTableChanges; dry_run?: boolean }) =>

  http.post<{ statements: string[] }>(`/db-connections/${id}/table-alter`, body)

export interface DbInfo { name: string; charset: string; collation: string }

export const getDatabaseInfo = (id: number, name: string) =>

  http.get<DbInfo>(`/db-connections/${id}/databases/${encodeURIComponent(name)}/info`)

export const alterDatabase = (id: number, name: string, body: { charset?: string; collation?: string; dry_run?: boolean }) =>

  http.post<{ statements: string[] }>(`/db-connections/${id}/databases/${encodeURIComponent(name)}/alter`, body)



// 备份下载（文件流 → blob，带 Authorization）

export const downloadDBBackup = (id: number, databases: string[], schemaOnly = false) =>

  api.get(`/db-connections/${id}/backup`, {

    params: { databases: databases.join(','), schema_only: schemaOnly ? '1' : '0' },

    responseType: 'blob',

  }) as unknown as Promise<Blob>

