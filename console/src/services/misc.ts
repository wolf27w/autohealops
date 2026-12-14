import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 系统设置 ============

export const getSettings = () => http.get<Record<string, unknown>>('/settings')

export const updateSettings = (data: Payload) => http.put('/settings', data)

// 自动化授权策略（2026-11-26）：模式 + 置信度阈值 + 动作×环境矩阵

// 告警 AI 处置台（2026-11-26）：候选动作 + 判定 / 触发处置

export const getCandidateActions = (id: number) => http.get<Payload>(`/alerts/${id}/candidate-actions`)

export const dispatchAlertAction = (id: number, action: 'ai' | 'manual') => http.post(`/alerts/${id}/dispatch`, { action })

// 按指定动作发起处置（auto 直接执行 / approve 建审批单，批后自动执行）

export const dispatchSpecificAction = (id: number, actionKey: string) => http.post(`/alerts/${id}/actions/${actionKey}/dispatch`)



export const getAutomationPolicy = () => http.get<Payload>('/settings/automation-policy')

export const updateAutomationPolicy = (data: Payload) => http.put('/settings/automation-policy', data)

// Web 终端安全开关（B9）：危险命令拦截 / 允许粘贴 / 显示水印 / 禁止复制

export interface TerminalSecurity {

  block_dangerous: boolean

  allow_paste: boolean

  watermark: boolean

  no_copy: boolean

}

export const getTerminalSecurity = () => http.get<TerminalSecurity>('/terminal/security')

export const updateTerminalSecurity = (data: Partial<TerminalSecurity>) => http.put<TerminalSecurity>('/terminal/security', data)

// Embedding 配置连通性测试（可传未保存配置做「先测再存」）

export const testEmbedding = (data?: Payload) => http.post('/settings/embedding/test', data ?? {})

export const changePassword = (data: Payload) => http.post('/auth/change-password', data)

export const getExternalToken = () => http.get('/external/tickets/token')

export const regenerateExternalToken = () => http.post('/external/tickets/token/regenerate')



// 状态机定义（A3）：前端按钮由后端定义生成，避免两份手写

export const getStateMachine = (name: string) =>

  http.get<{ name: string; initial: string; states: string[]; transitions: Record<string, string[]>; terminal: string[]; labels: Record<string, string> }>(

    `/meta/state-machine/${name}`,

  )



// 统一待办只读视图（A2 第一步）

export interface UnifiedRequest {

  id: number

  kind: string

  kind_label: string

  code: string

  title: string

  status: string

  status_label: string

  project_id: number | null

  actor: string

  assignee: string

  created_at: string

  link: string

}

export const getRequests = (params?: PageParams) =>

  http.get<{ items: UnifiedRequest[]; total: number; counts: Record<string, number> }>('/requests', { params })

