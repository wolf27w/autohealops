import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 审批 ============

export const getApprovals = (params?: PageParams) => http.get<PageResult<Approval>>('/approvals', { params })

export const batchDecideApprovals = (ids: number[], action: 'approve' | 'reject', comment = '') =>

  http.post<BatchDecideResult>('/approvals/batch-decide', { ids, action, comment })

export const addApprover = (id: number, username: string) => http.post<OpResult>(`/approvals/${id}/add-approver`, { username })

export const transferApproval = (id: number, to_username: string) => http.post<OpResult>(`/approvals/${id}/transfer`, { to_username })

export const getApprovalCommentTemplates = () => http.get<string[]>('/approvals/comment-templates')

export const updateApprovalCommentTemplates = (templates: string[]) => http.put('/approvals/comment-templates', { templates })

export const getApproval = (id: number) => http.get<Approval>(`/approvals/${id}`)

export const createApproval = (data: Payload) => http.post('/approvals', data)

export const decideApproval = (id: number, data: Payload) => http.post(`/approvals/${id}/decide`, data)

export const getApprovalFlows = () => http.get('/approval-flows')

export const createApprovalFlow = (data: Payload) => http.post('/approval-flows', data)

export const updateApprovalFlow = (id: number, data: Payload) => http.put(`/approval-flows/${id}`, data)

export const deleteApprovalFlow = (id: number) => http.delete(`/approval-flows/${id}`)

export const resetDefaultApprovalFlow = () => http.post('/approval-flows/reset-default')

export const getIMGroups = () => http.get('/im-groups')

export const createIMGroup = (data: Payload) => http.post('/im-groups', data)

export const updateIMGroup = (id: number, data: Payload) => http.put(`/im-groups/${id}`, data)

export const deleteIMGroup = (id: number) => http.delete(`/im-groups/${id}`)

export const getResourceAlertRules = () => http.get('/resource-alert-rules')

export const createResourceAlertRule = (data: Payload) => http.post('/resource-alert-rules', data)

export const updateResourceAlertRule = (id: number, data: Payload) => http.put(`/resource-alert-rules/${id}`, data)

export const deleteResourceAlertRule = (id: number) => http.delete(`/resource-alert-rules/${id}`)

export const runDbDiagnosis = (connId: number) => http.post(`/db-diagnosis/${connId}/run`)



// ============ 数据库操作审核机制（B12） ============

export interface DbApprovalPolicy { need_query: boolean; need_write: boolean; need_ddl: boolean; need_export: boolean }

export const getDbApprovalPolicy = (connId: number) =>

  http.get<DbApprovalPolicy>(`/db-connections/${connId}/approval-policy`)

export const updateDbApprovalPolicy = (connId: number, payload: Partial<DbApprovalPolicy>) =>

  http.put<DbApprovalPolicy>(`/db-connections/${connId}/approval-policy`, payload)



export type DbApprovalKind = 'query' | 'write' | 'ddl' | 'export'

export type DbApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed' | 'expired'

export interface DbApprovalItem {

  id: number

  conn_id: number

  conn_name?: string

  db_name?: string

  kind: DbApprovalKind

  sql?: string

  payload?: string

  status: DbApprovalStatus

  requested_by?: string

  requested_at?: string

  approved_by?: string

  approved_at?: string

  reject_reason?: string

  execute_mode?: 'immediate' | 'scheduled'

  scheduled_at?: string

  executed_at?: string

  result_summary?: string

  download_token?: string

  download_expires_at?: string

  download_used?: boolean

  /** 当前用户是否可审批（后端按 admin / 项目管理员计算） */

  can_approve?: boolean

  /** 审核单归属项目（一库多项目时取排序后第一个；未归属为 0） */

  project_id?: number

  /** 审核单归属项目名（多项目逗号拼接；未归属为空串） */

  project_name?: string

}

export interface DbApprovalCreatePayload {

  conn_id: number

  kind: DbApprovalKind

  sql?: string

  /** 执行时切到的库（后端原样存 payload，执行链路会用它） */

  database?: string

  export?: { databases: string[]; mode: 'structure' | 'data' | 'both'; schema_only?: boolean }

  execute_mode: 'immediate' | 'scheduled'

  scheduled_at?: string

}

export const createDbApproval = (payload: DbApprovalCreatePayload) =>

  http.post<{ id: number }>('/db-approvals', payload)

export const listDbApprovals = (params: { status?: string; conn_id?: number; mine?: number; scope?: string; project_id?: number; page?: number; page_size?: number }) =>

  http.get<{ items: DbApprovalItem[]; total: number; page: number; page_size: number }>('/db-approvals', { params })

export interface DbApprovalProject { id: number; name: string; conn_count: number }

export const listDbApprovalProjects = () =>

  http.get<DbApprovalProject[]>('/db-approvals/projects')

export const approveDbApproval = (id: number, body: { execute_mode?: 'immediate' | 'scheduled'; scheduled_at?: string }) =>

  http.post(`/db-approvals/${id}/approve`, body)

export const rejectDbApproval = (id: number, reason: string) =>

  http.post(`/db-approvals/${id}/reject`, { reason })

export const dbApprovalDownloadUrl = (id: number, token: string) =>

  `/api/v1/db-approvals/${id}/download?token=${encodeURIComponent(token)}`



// ---------- 审批中心（A2-4） ----------

export interface ApprovalCenterQuery {

  status?: string

  biz_type?: string

  project_id?: number

  page?: number

  page_size?: number

}

export const listApprovalCenter = (params?: ApprovalCenterQuery) =>

  http.get<PageResult<ApprovalListItem>>('/approvals', { params })

export interface ApprovalSummary {

  total: number

  pending: number

  done: number

  rejected: number

  approval_count: number

  ticket_count: number

  year?: number | null

}

export const getApprovalSummary = (params?: { project_id?: number; year?: number }) =>

  http.get<ApprovalSummary>('/approvals/summary', { params })

export const getApprovalDetail = (id: number) => http.get<ApprovalDetailData>(`/approvals/${id}`)

export const cancelApproval = (id: number, reason = '') =>

  http.post<{ status: string }>(`/approvals/${id}/cancel`, { reason })

export const executeApproval = (id: number) => http.post<{ status: string }>(`/approvals/${id}/execute`)

export const listApprovalProjects = () => http.get<ApprovalProjectBrief[]>('/projects')

