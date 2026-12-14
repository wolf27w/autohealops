import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 知识库 ============

export const searchKnowledge = (q: string, topK: number = 5) => http.get('/knowledge/search', { params: { q, top_k: topK } })

export const getKnowledgeList = () => http.get<KnowledgeEntry[]>('/knowledge')

export const getKnowledgeStats = () => http.get('/knowledge/stats')

export const exportKnowledge = () => http.get('/knowledge/export')

export const importKnowledge = (items: Record<string, unknown>[]) => http.post('/knowledge/import', { items })

export const setKnowledgeStatus = (id: number, is_active: boolean) => http.post(`/knowledge/${id}/status`, { is_active })

export const addKnowledge = (data: Payload) => http.post('/knowledge', data)

export const updateKnowledge = (id: number, data: Payload) => http.put(`/knowledge/${id}`, data)

export const deleteKnowledge = (id: number) => http.delete(`/knowledge/${id}`)

export const dedupKnowledge = () => http.post('/knowledge/dedup')



// ============ 审计 ============

export const getAuditTrace = (traceId: string) => http.get(`/audit/trace/${traceId}`)

export const searchAudit = (params: PageParams) => http.get('/audit/search', { params })

export const verifyAuditChain = () => http.post('/audit/verify-chain')

