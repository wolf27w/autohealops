import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 工单（N1） ============

export const getTickets = (params?: PageParams) => http.get<PageResult<Ticket>>('/tickets', { params })

export const getTicketStats = (year?: number) => http.get<TicketStats>('/tickets/stats', { params: year ? { year } : {} })

export const getTicket = (id: number) => http.get<TicketDetail>(`/tickets/${id}`)

export const createTicket = (data: Payload) => http.post<Ticket>('/tickets', data)

export const createTicketFromAlert = (alertId: number) => http.post<Ticket>(`/tickets/from-alert/${alertId}`)

export const createTicketFromApproval = (approvalId: number) => http.post<Ticket>(`/tickets/from-approval/${approvalId}`)

export const updateTicket = (id: number, data: Payload) => http.patch<Ticket>(`/tickets/${id}`, data)

export const assignTicket = (id: number, assigneeId: number | null) => http.post<Ticket>(`/tickets/${id}/assign`, { assignee_id: assigneeId })

export const addTicketComment = (id: number, content: string) => http.post<TicketComment>(`/tickets/${id}/comments`, { content })

export const deleteTicket = (id: number) => http.delete<{ id: number }>(`/tickets/${id}`)

export const getTicketComments = (id: number) => http.get<TicketComment[]>(`/tickets/${id}/comments`)

