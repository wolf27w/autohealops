import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 任务 ============

export const getTasks = (params?: PageParams) => http.get('/tasks', { params })

export const getTask = (id: number) => http.get(`/tasks/${id}`)

export const acknowledgeTask = (id: number, data?: Payload) => http.post(`/tasks/${id}/acknowledge`, data)

export const startTask = (id: number, data?: Payload) => http.post(`/tasks/${id}/start`, data)

export const resolveTask = (id: number, data?: Payload) => http.post(`/tasks/${id}/resolve`, data)



// ============ 决策 ============

export const evaluateDecision = (planId: number) => http.post('/decisions/evaluate', null, { params: { plan_id: planId } })

export const getDecisionPolicies = () => http.get('/decisions/policies')

export const createDecisionPolicy = (data: Payload) => http.post('/decisions/policies', data)

export const updateDecisionPolicy = (id: number, data: Payload) => http.put(`/decisions/policies/${id}`, data)



// ============ 执行进度（轮询）============

export const getExecutionStatus = (planId: number, sinceStep: number = 0) =>

  http.get(`/executions/${planId}`, { params: { since_step: sinceStep } })

export const rollbackExecution = (planId: number) => http.post(`/executions/${planId}/rollback`)



// ============ 批量 ============

export const getBatchList = () => http.get('/batch')

export const getBatchDetail = (id: number) => http.get(`/batch/${id}`)

export const createBatch = (data: Payload) => http.post('/batch', data)

export const executeBatch = (id: number) => http.post(`/batch/${id}/execute`)



// ============ 定时任务 ============

export const getCustomTasks = () => http.get<CustomTask[]>('/custom-tasks')

export const createCustomTask = (data: Payload) => http.post('/custom-tasks', data)

export const updateCustomTask = (id: number, data: Payload) => http.put(`/custom-tasks/${id}`, data)

export const deleteCustomTask = (id: number) => http.delete(`/custom-tasks/${id}`)

export const toggleCustomTask = (id: number) => http.post(`/custom-tasks/${id}/toggle`)

export const runCustomTaskNow = (id: number) => http.post(`/custom-tasks/${id}/run-now`)

export const getCustomTaskLogs = (id: number) => http.get(`/custom-tasks/${id}/logs`)



// ============ 处理记录（任务+审批合并）============

export const getRepairRecords = (params?: PageParams) => http.get('/repair-records', { params })



export const getSelfHealRules = () => http.get('/self-heal-rules')

export const createSelfHealRule = (data: Payload) => http.post('/self-heal-rules', data)

export const updateSelfHealRule = (id: number, data: Payload) => http.put(`/self-heal-rules/${id}`, data)

export const deleteSelfHealRule = (id: number) => http.delete(`/self-heal-rules/${id}`)

