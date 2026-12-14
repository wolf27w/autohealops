import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 认证 ============

export const login = (data: { username: string; password: string; auth_type?: string }) =>

  http.post<{ token: string; user: User }>('/auth/login', data)

export const getMe = () => http.get<User>('/auth/me')

export const logout = () => http.post('/auth/logout')

/** 换一次性 WS/SSE ticket（JWT 不进 URL；ticket TTL 60s 用后即删，重连需重换） */
export async function fetchWsTicket(): Promise<string> {
  const jwt = localStorage.getItem('token') || ''
  const resp = await fetch('/api/v1/auth/ws-ticket', {
    method: 'POST',
    headers: jwt ? { Authorization: `Bearer ${jwt}` } : {},
  })
  const body = (await resp.json().catch(() => ({}))) as { data?: { ticket?: string }; message?: string }
  const ticket = body?.data?.ticket
  if (!resp.ok || !ticket) throw new Error(body?.message || '换取 WS ticket 失败')
  return ticket
}

