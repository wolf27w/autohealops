import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 日志查询（ES）============

export const searchLogs = (params: PageParams) => http.get('/logs/search', { params })



// ============ 日志源（ES 多实例） ============

export const getLogSources = () => http.get<LogSource[]>('/log-sources')

export const createLogSource = (data: Payload) => http.post<LogSource>('/log-sources', data)

export const updateLogSource = (id: number, data: Payload) => http.put<LogSource>(`/log-sources/${id}`, data)

export const deleteLogSource = (id: number) => http.delete(`/log-sources/${id}`)

export const testLogSource = (data: Payload) => http.post<{ success: boolean; message: string; status_code: number }>('/log-sources/test', data)

export const testLogSourceById = (id: number) => http.post<{ success: boolean; message: string; status_code: number }>(`/log-sources/${id}/test`)

