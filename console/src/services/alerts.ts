import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 告警 ============

export const getAlerts = (params?: PageParams) => http.get<Alert[]>('/alerts', { params })

// 服务端分页版：with_total=true 返回 {items,total,page,page_size}（告警列表用）；

// group 透传后端（默认不传=后端默认 true 合并同类型同服务）

export const getAlertsPaged = (params?: PageParams) => http.get<PageResult<Alert>>('/alerts', { params: { ...params, with_total: true } })

export const getAlert = (id: number) => http.get<Alert>(`/alerts/${id}`)

export const resolveAlert = (id: number) => http.post(`/alerts/${id}/resolve`)

export const manualResolveAlert = (id: number, data: Payload) => http.post(`/alerts/${id}/manual-resolve`, data)

export const batchResolveAlerts = (alertIds: number[], resolution: string) => http.post('/alerts/batch-resolve', { alert_ids: alertIds, resolution })

// 手动重新诊断：走 ReAct（会真的调工具取证），最长 180s 预算，客户端超时对应放宽

export const diagnoseAlert = (id: number) => http.post(`/alerts/${id}/diagnose`, undefined, { timeout: 200000 })

export const getDiagnosis = (id: number) => http.get(`/alerts/${id}/diagnosis`)

export const getAlertDescribe = (id: number) => http.get(`/alerts/${id}/describe`)

// 告警协作（C1）：认领 / 确认 / 备注

export const assignAlert = (id: number, assignee?: string) => http.post(`/alerts/${id}/assign`, { assignee })

export const ackAlert = (id: number, acknowledged = true) => http.post(`/alerts/${id}/ack`, { acknowledged })

export const getAlertComments = (id: number) => http.get<AlertComment[]>(`/alerts/${id}/comments`)

export const addAlertComment = (id: number, content: string) => http.post(`/alerts/${id}/comments`, { content })



// ============ 告警策略 ============

export const getAlertPolicies = () => http.get('/alert-policies')

export const createAlertPolicy = (data: Payload) => http.post('/alert-policies', data)

export const updateAlertPolicy = (id: number, data: Payload) => http.put(`/alert-policies/${id}`, data)

export const deleteAlertPolicy = (id: number) => http.delete(`/alert-policies/${id}`)



// ============ 日志告警规则 ============

export const getLogAlertRules = () => http.get('/log-alert-rules')

export const createLogAlertRule = (data: Payload) => http.post('/log-alert-rules', data)

export const updateLogAlertRule = (id: number, data: Payload) => http.put(`/log-alert-rules/${id}`, data)

export const deleteLogAlertRule = (id: number) => http.delete(`/log-alert-rules/${id}`)

// R12：一键导入内置应用故障分类规则（java/go/node/python/all）

export const importBuiltinLogAlertRules = (lang: string) => http.post<{ created: number; skipped: number; lang: string; total: number }>('/log-alert-rules/import-builtin', { lang })



// ============ 告警订阅（用户自配）============

export const getSubscriptions = () => http.get('/subscriptions')

export const addSubscription = (data: Payload) => http.post('/subscriptions', data)

export const deleteSubscription = (id: number) => http.delete(`/subscriptions/${id}`)



// ============ 风险评分策略 ============

export const getRiskPolicy = () => http.get('/decisions/risk-policy')

export const updateRiskPolicy = (data: Payload) => http.put('/decisions/risk-policy', data)



// ============ 告警屏蔽（P2-R11） ============

export interface SilenceMatcher { key: string; op: string; value: string }

export interface AlertSilence {

  id: number; name: string; matchers: SilenceMatcher[]; starts_at: string; ends_at: string

  comment: string; created_by: string; created_at: string; updated_at: string

}

export const getAlertSilences = () => http.get<AlertSilence[]>('/alert-silences')

export const createAlertSilence = (data: Payload) => http.post<AlertSilence>('/alert-silences', data)

export const deleteAlertSilence = (id: number) => http.delete<{ id: number }>(`/alert-silences/${id}`)

export const previewAlertSilence = (data: Payload) => http.post<{ matched: boolean }>('/alert-silences/preview', data)



export const isolatePod = (clusterId: number, ns: string, pod: string, data: Payload = {}) =>

  http.post<{ pod: string; label: string; old_value: string; new_value: string }>(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/isolate`, data)

export const unisolatePod = (clusterId: number, ns: string, pod: string) =>

  http.post<{ pod: string; label: string; restored: string }>(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/unisolate`, {})

export const getIsolatedPods = (clusterId: number, ns: string) =>

  http.get<{ pods: string[] }>(`/resources/clusters/${clusterId}/namespaces/${ns}/isolated`)

