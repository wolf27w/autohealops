import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ R41 虚拟机应用（vm-app） ============

export interface VmAppItem {

  id: number

  name: string

  host_id: number

  service_unit: string

  deploy_dir: string

  log_paths: string[]

  ports: number[]

  description: string

  enabled: boolean

  created_at?: string

}

export interface VmAppProbeResult { tool: string; exit_code: number; stdout: string; stderr: string }

export const listVmApps = (hostId?: number) => http.get<VmAppItem[]>('/vm-apps', { params: { host_id: hostId } })

export const createVmApp = (data: Partial<VmAppItem> & { name: string; host_id: number }) => http.post<VmAppItem>('/vm-apps', data)

export const updateVmApp = (id: number, data: Partial<VmAppItem>) => http.put<VmAppItem>(`/vm-apps/${id}`, data)

export const deleteVmApp = (id: number) => http.delete(`/vm-apps/${id}`)

export const probeVmApp = (id: number, tool: 'proc_top' | 'service_status' | 'read_log' | 'disk_usage', params?: Record<string, unknown>) =>

  http.post<VmAppProbeResult>(`/vm-apps/${id}/probe`, { tool, params })



export const getDBConnections = () => http.get('/db-connections')

export const createDBConnection = (data: Payload) => http.post('/db-connections', data)

export const updateDBConnection = (id: number, data: Payload) => http.put(`/db-connections/${id}`, data)

export const deleteDBConnection = (id: number) => http.delete(`/db-connections/${id}`)

export const testDBConnection = (id: number) => http.post(`/db-connections/${id}/test`)

export const getSlowSQL = (connId: number, limit = 50, start?: string, end?: string) =>

  http.get(`/db-connections/${connId}/slow-sql`, { params: { limit, ...(start ? { start } : {}), ...(end ? { end } : {}) } })

export const getDBAnomalies = (connId: number) => http.get(`/db-connections/${connId}/anomalies`)

export const getSlowSQLTrend = (connId: number, hours = 24) => http.get(`/db-connections/${connId}/slow-sql-trend`, { params: { hours } })

export const getSlowSQLDigestTrend = (connId: number, digest: string, hours = 24) => http.get(`/db-connections/${connId}/slow-sql/${encodeURIComponent(digest)}/trend`, { params: { hours } })

/** R3.2 两时间段慢 SQL TopN 并排对比 */

export const compareSlowSQL = (connId: number, p: { a_start?: string; a_end?: string; b_start?: string; b_end?: string; limit?: number }) =>

  http.get(`/db-connections/${connId}/slow-sql-compare`, { params: p })

export const collectSlowSQL = (connId: number) => http.post(`/db-connections/${connId}/collect`)



// ============ 主机凭据库（R43 H2 私钥集中托管）============

export interface HostCredentialItem {

  id: number

  name: string

  cred_type: 'key' | 'password' | string

  username?: string

  has_secret?: boolean

  has_passphrase?: boolean

  description?: string

  created_at?: string

  updated_at?: string

}

export const listHostCredentials = () => http.get<HostCredentialItem[]>('/host-credentials')

export const createHostCredential = (data: { name: string; cred_type: string; username?: string; secret: string; passphrase?: string; description?: string }) =>

  http.post<HostCredentialItem>('/host-credentials', data)

export const updateHostCredential = (id: number, data: { name?: string; cred_type?: string; username?: string; secret?: string; passphrase?: string; description?: string }) =>

  http.put<HostCredentialItem>(`/host-credentials/${id}`, data)

export const deleteHostCredential = (id: number) => http.delete(`/host-credentials/${id}`)



// ============ 会话录制（R43 H4，asciinema cast v2）============

export interface HostSessionItem {

  id: number

  host_id: number

  host_name?: string

  username?: string

  source_ip?: string

  status?: string

  started_at?: string

  ended_at?: string

  duration_sec?: number

  bytes_out?: number

  record_bytes?: number

  record_exists?: boolean

  recorded?: boolean

}

export const listHostSessions = (params?: { host_id?: number; username?: string; status?: string; start?: string; end?: string; page?: number; page_size?: number }) =>

  http.get<{ items: HostSessionItem[]; total: number }>('/host-sessions', { params })

export const getHostSessionCast = (id: number) =>

  http.get<string>(`/host-sessions/${id}/cast`, { responseType: 'text' })



// ============ 主机/虚拟机纳管（N11）============

export interface HostCan { view: boolean; operate: boolean; manage: boolean; delete: boolean }

export interface HostItem {

  id: number; name: string; address: string; ssh_port: number; ssh_user: string

  has_password: boolean; has_key: boolean; has_key_passphrase: boolean

  auth_type: 'password' | 'key'; description?: string

  ssh_key_path: string

  process_paths: { name: string; path: string }[]

  enabled: boolean; status: string; last_seen?: string | null; last_error?: string

  kind: 'host' | 'vm'; group_id: number | null; group_name?: string; env_tag?: string

  source: 'direct' | 'agent'; cluster_id: number | null; source_key?: string

  last_metrics?: { ts?: string; online?: boolean; paths?: { name: string; path: string; running: boolean; pid_count: number; cpu_pct: number; mem_mb: number }[] } | null

  can: HostCan

}

export interface HostCheckResult { online: boolean; error: string; paths: { name: string; path: string; running: boolean; pid_count: number; cpu_pct: number; mem_mb: number }[] }

export interface HostGroup {

  id: number; name: string; description: string; parent_id: number | null; sort: number

  is_default: boolean; member_count: number; host_count: number; my_role: 'admin' | 'operator' | 'viewer' | null

}

export interface HostGroupMember { id: number; user_id: number; username: string; role: string }

export const clearUngroupedHosts = () => http.post('/hosts/clear-ungrouped')

export const getHosts = (params?: { group_id?: number; kind?: string; source?: string; keyword?: string }) =>

  http.get<HostItem[]>('/hosts', { params })

export const createHost = (d: Record<string, unknown>) => http.post<HostItem>('/hosts', d)

export const updateHost = (id: number, d: Record<string, unknown>) => http.put<HostItem>(`/hosts/${id}`, d)

export const deleteHost = (id: number) => http.delete<{ id: number }>(`/hosts/${id}`)

export const checkHost = (id: number) => http.post<{ host: HostItem; check: HostCheckResult }>(`/hosts/${id}/check`)

export const getHostGroups = () => http.get<{ is_admin: boolean; groups: HostGroup[] }>('/host-groups')

export const createHostGroup = (d: Record<string, unknown>) => http.post<{ id: number }>('/host-groups', d)

export const updateHostGroup = (id: number, d: Record<string, unknown>) => http.put<{ id: number }>(`/host-groups/${id}`, d)

export const deleteHostGroup = (id: number) => http.delete<{ id: number }>(`/host-groups/${id}`)

export const getHostGroupMembers = (id: number) => http.get<HostGroupMember[]>(`/host-groups/${id}/members`)

export const addHostGroupMember = (id: number, d: Record<string, unknown>) => http.post<Record<string, unknown>>(`/host-groups/${id}/members`, d)

export const removeHostGroupMember = (id: number, userId: number) => http.delete<Record<string, unknown>>(`/host-groups/${id}/members/${userId}`)



// ============ 主机批量导入（R8.2）============

export interface HostImportRow { line: number; name: string; address: string; status: 'created' | 'updated' | 'skipped' | 'failed'; reason: string }

export interface HostImportResult {

  total: number; success: number; skipped: number; failed: number

  rows: HostImportRow[]; groups_created: string[]; dry_run: boolean

}

export const importHosts = (d: {

  content: string; format?: 'csv' | 'table'; on_duplicate?: 'skip' | 'update'

  default_group_id?: number | null; dry_run?: boolean

}) => http.post<HostImportResult>('/hosts/import', d)

// 下载导入模板（CSV）。该接口直接返回文件流（非 {code,message,data} 包装），

// 走 fetch + Authorization 头 + Blob 下载，避免经过 http 拦截器解包。

export const getHostImportTemplate = async () => {

  const token = localStorage.getItem('token')

  const resp = await fetch('/api/v1/hosts/import/template', {

    headers: token ? { Authorization: `Bearer ${token}` } : {},

  })

  if (!resp.ok) throw new Error(`模板下载失败（HTTP ${resp.status}）`)

  const blob = await resp.blob()

  const url = URL.createObjectURL(blob)

  const a = document.createElement('a')

  a.href = url

  a.download = 'hosts-import-template.csv'

  document.body.appendChild(a)

  a.click()

  a.remove()

  URL.revokeObjectURL(url)

}

