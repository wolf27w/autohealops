import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 通知 ============

export const getNotificationConfigs = () => http.get<NotificationConfig[]>('/notifications/configs')

export const createNotificationConfig = (data: Payload) => http.post('/notifications/configs', data)

export const updateNotificationConfig = (id: number, data: Payload) => http.put(`/notifications/configs/${id}`, data)

export const deleteNotificationConfig = (id: number) => http.delete(`/notifications/configs/${id}`)

export const testNotificationConfig = (id: number) => http.post(`/notifications/configs/${id}/test`)

export const listFeishuChats = (data: Payload) => http.post<{ chat_id: string; name: string }[]>('/notifications/feishu/chats', data)

export const getNotificationLogs = (params?: PageParams) => http.get<PageResult<NotificationLog>>('/notifications/logs', { params })

export const getNotifyPolicy = () => http.get<NotifyPolicy>('/notifications/policy')

export const updateNotifyPolicy = (data: NotifyPolicy) => http.put('/notifications/policy', data)



// ============ 站内消息 ============

export const getUnreadCount = () => http.get<{ count: number }>('/in-app-messages/unread-count')

export const getInAppMessages = (params?: PageParams) => http.get('/in-app-messages', { params })

export const markInAppRead = (id: number) => http.post(`/in-app-messages/${id}/read`)

export const markAllInAppRead = () => http.post('/in-app-messages/read-all')



// ============ 值班排班 ============

export const getOnDuty = () => http.get('/on-duty')

export const createOnDuty = (data: Payload) => http.post('/on-duty', data)

export const updateOnDuty = (id: number, data: Payload) => http.put(`/on-duty/${id}`, data)

export const deleteOnDuty = (id: number) => http.delete(`/on-duty/${id}`)

export const getHolidays = () => http.get('/holidays')

// 值班日历 / 换班代班（C6）

export const getDutyCalendar = (params?: PageParams) => http.get('/on-duty/calendar', { params })

export const getDutyOverrides = (params?: PageParams) => http.get<DutyOverride[]>('/on-duty/overrides', { params })

export const createDutyOverride = (data: Payload) => http.post('/on-duty/overrides', data)

export const deleteDutyOverride = (id: number) => http.delete(`/on-duty/overrides/${id}`)

export const createHoliday = (data: Payload) => http.post('/holidays', data)

export const deleteHoliday = (id: number) => http.delete(`/holidays/${id}`)

