import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ AI 模型 ============

export const getAIModels = () => http.get('/ai/models')

export const createAIModel = (data: Payload) => http.post('/ai/models', data)

export const updateAIModel = (id: number, data: Payload) => http.put(`/ai/models/${id}`, data)

export const deleteAIModel = (id: number) => http.delete(`/ai/models/${id}`)

export const setDefaultModel = (id: number) => http.post(`/ai/models/${id}/default`)

export const getAICallLogs = (params?: PageParams) => http.get('/ai/logs', { params })

export const getAICallLogStats = () => http.get('/ai/logs/stats')

export const getAIDashboard = (range_days = 7) => http.get('/stats/ai-dashboard', { params: { range_days } })

export const getAiFeedback = (alertId: number) => http.get<AiFeedbackData>(`/fault-diagnoses/${alertId}/feedback`)

export const addAiFeedback = (alertId: number, rating: number, comment = '') => http.post(`/fault-diagnoses/${alertId}/feedback`, { rating, comment })



// ============ 僵尸服务检测（R20，只读） ============

export interface ZombieItem {

  namespace: string; deployment: string; replicas?: number; ready_replicas?: number

  requests: number | null; status: 'zombie' | 'active' | 'unknown' | 'unmapped'

  evidence: string; matched?: string[]

}

export interface ZombieScanResult {

  cluster_id: number; namespace: string; days: number; threshold: number

  source: 'prometheus' | 'nginx_log' | 'none'; source_note: string

  summary: { deployments: number; zombie: number; active: number; unknown: number; unmapped: number; unattributed_traffic_keys: string[] }

  items: ZombieItem[]; scanned_at: string

}

export const scanZombieServices = (params: { cluster_id: number; namespace?: string; days?: number }) =>

  http.get<ZombieScanResult>('/zombie/scan', { params })

export const getZombieConfig = () => http.get<{ config: Record<string, unknown>; defaults: Record<string, unknown> }>('/zombie/config')

export const updateZombieConfig = (config: Record<string, unknown>) => http.put('/zombie/config', { config })



// ============ AI 诊断助手（会话式 Agent）============

export const createAgentSession = (data: Payload) => http.post('/agent/sessions', data)

// 用已有诊断结果（如 JVM 综合诊断）落一个会话（同目标复用）

export const seedAgentSession = (data: Payload) => http.post<{ id: number; title: string; created: boolean }>('/agent/sessions/seed', data)

export const getAgentSessions = (params?: { cluster_id?: number; category?: string; source?: string }) =>

  http.get('/agent/sessions', { params })

// 告警 → 应用诊断助手（闭环）

export const createAgentSessionFromAlert = (data: { alert_id: number; deep?: boolean }) =>

  http.post<{ id: number; reused?: boolean }>('/agent/sessions/from-alert', data)

export interface ProactiveScanResult {

  skipped?: boolean; reason?: string; clusters?: number; scanned_workloads?: number

  hits?: number; diagnosed?: number; skipped_open_alert?: number; skipped_cooldown?: number

  sessions?: unknown[]

  items?: Array<{ id: number; cluster_id: number; namespace: string; pod: string; workload?: string; kind?: string; reason: string }>

}

export const getProactiveStatus = () => http.get<Record<string, unknown>>('/agent/proactive/status')

export const runProactiveScan = (data?: { cluster_id?: number; namespace?: string; kinds?: string[] }) =>

  http.post<ProactiveScanResult>('/agent/proactive/scan', data || {})



// ============ 监控数据源（按集群覆盖 Prometheus 地址）============

export interface MonitoringSource { cluster_id: number; cluster_name: string; url: string }

export const getMonitoringSources = () => http.get<MonitoringSource[]>('/monitoring/sources')

export const setMonitoringSource = (cluster_id: number, url: string) =>

  http.put<{ cluster_id: number; url: string }>('/monitoring/sources', { cluster_id, url })

export const getAgentMessages = (id: number) => http.get(`/agent/sessions/${id}/messages`)

export const sendAgentMessage = (id: number, content: string, deep = false) => http.post(`/agent/sessions/${id}/messages`, { content, deep })

export const closeAgentSession = (id: number) => http.post(`/agent/sessions/${id}/close`)

// 会话定时采集开关（针对绑定的容器周期采集信息追加到会话）

export const updateSessionCollect = (id: number, data: Payload) =>

  http.put<{ id: number; collect_enabled: boolean; collect_interval_min: number; collect_items: string; collect_last_at: string | null }>(`/agent/sessions/${id}/collect`, data)

export const deleteAgentSession = (id: number) => http.delete<{ id: number }>(`/agent/sessions/${id}`)



// ============ 诊断中心（任务/报告）============

export const getDiagnosticTasks = () => http.get('/diagnostic-tasks')

export const createDiagnosticTask = (data: Payload) => http.post('/diagnostic-tasks', data)

export const deleteDiagnosticTask = (id: number) => http.delete(`/diagnostic-tasks/${id}`)

export const runDiagnosticTask = (id: number) => http.post(`/diagnostic-tasks/${id}/run`)

export const getDiagnosticReports = (taskId?: number) => http.get('/diagnostic-reports', { params: taskId ? { task_id: taskId } : {} })



// ============ 故障诊断（针对告警的 AI 诊断）============

export const getFaultDiagnoses = (params?: PageParams & { category?: string }) => http.get<FaultDiagnosisItem[]>('/fault-diagnoses', { params })

export const getFaultDiagnosesPaged = (params?: PageParams & { category?: string }) =>

  http.get<PageResult<FaultDiagnosisItem>>('/fault-diagnoses', { params: { ...params, with_total: true } })

export const getFaultDiagnosis = (alertId: number) => http.get<FaultDiagnosisItem>(`/fault-diagnoses/${alertId}`)

// 诊断失败记录 + 诊断质量（A-3 / B1，2026-10-29）

export const getDiagnosisFailures = (params?: { page?: number; page_size?: number; days?: number }) =>

  http.get('/fault-diagnoses/failures', { params })

export const getDiagnosisFailureStats = (days = 7) =>

  http.get('/fault-diagnoses/failures/stats', { params: { days } })

export const getDiagnosisQuality = (days = 7) =>

  http.get('/fault-diagnoses/quality', { params: { days } })



// 低质量诊断自动进评测集（A2 质量闭环）

export const autoEnrollLowQuality = (days = 7) =>

  http.post<{ added: number; total: number; set_id: string | null; name: string; reason?: string }>(

    '/eval/auto-enroll', undefined, { params: { days } },

  )



// 评测趋势（A2）

export const getEvalHistory = (limit = 30) =>

  http.get<{ at: string; set_name: string; total: number; scored: number; accuracy_pct: number; by: string }[]>(

    '/eval/history', { params: { limit } },

  )



// 按修复结果自动标注（A2 质量闭环）

export const autoAnnotateFromOutcomes = (days = 7) =>

  http.post<{ added: number; skipped: number; candidates: number }>(

    '/eval/auto-annotate', undefined, { params: { days } },

  )



// AI 用量与诊断配额（2026-12-12）

export interface AIUsageSummary {

  days: number

  scope: 'all' | 'mine'

  total: { calls: number; tokens: number; cost: number }

  today: { calls: number; tokens: number; cost: number }

  by_model: { model: string; calls: number; tokens: number }[]

  by_day: { date: string; calls: number; tokens: number }[]

  by_project: { project_id: number | null; calls: number; tokens: number }[]

  quota: {

    user_daily_limit: number

    user_used_today: number

    user_remaining: number | null

    project_daily_limit: number

    project_used_today: Record<string, number>

  }

}

export const getAIUsageSummary = (days = 7) => http.get<AIUsageSummary>('/ai-usage/summary', { params: { days } })

export const getAIUsageLogs = (params?: PageParams) =>

  http.get<{ items: Record<string, unknown>[]; total: number }>('/ai-usage/logs', { params })

