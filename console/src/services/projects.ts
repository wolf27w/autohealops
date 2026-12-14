import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 项目（应用）管理 ============

export const getProjects = () => http.get('/projects')

export const createProject = (data: Payload) => http.post('/projects', data)

export const updateProject = (id: number, data: Payload) => http.put(`/projects/${id}`, data)

export const deleteProject = (id: number) => http.delete(`/projects/${id}`)

export const getProjectClusterNS = (id: number) => http.get(`/projects/${id}/cluster-ns`)

export const addProjectClusterNS = (id: number, data: Payload) => http.post(`/projects/${id}/cluster-ns`, data)

export const deleteProjectClusterNS = (id: number, itemId: number) => http.delete(`/projects/${id}/cluster-ns/${itemId}`)

export const getProjectDBs = (id: number) => http.get(`/projects/${id}/db`)

export const addProjectDB = (id: number, data: Payload) => http.post(`/projects/${id}/db`, data)

export const deleteProjectDB = (id: number, itemId: number) => http.delete(`/projects/${id}/db/${itemId}`)

export const getProjectUsers = (id: number) => http.get(`/projects/${id}/users`)

export const addProjectUser = (id: number, data: Payload) => http.post(`/projects/${id}/users`, data)

export const addProjectUsers = (id: number, data: Payload) => http.post(`/projects/${id}/users/batch`, data)

export const deleteProjectUser = (id: number, permId: number) => http.delete(`/projects/${id}/users/${permId}`)



// ============ 应用中心（C1：多运行时应用登记）============

export interface ApplicationListParams {

  project_id?: number

  environment?: string

  runtime_type?: string

  status?: string

  page?: number

  page_size?: number

}



export const listApplications = (params?: ApplicationListParams) =>

  http.get<{ items: Application[]; total: number; page: number; page_size: number }>('/applications', { params })

export const createApplication = (data: ApplicationPayload) => http.post<Application>('/applications', data)

export const updateApplication = (id: number, data: Partial<ApplicationPayload>) => http.put<Application>(`/applications/${id}`, data)

export const deleteApplication = (id: number) => http.delete(`/applications/${id}`)

export const refreshApplication = (id: number) => http.post<ApplicationHealth>(`/applications/${id}/refresh`)

export const getApplicationHealth = (id: number) => http.get<ApplicationHealth>(`/applications/${id}/health`)



// ---------- C2 资源总览 / C3 对象时间线 ----------

export const listProjectsBrief = () => http.get<ProjectBrief[]>('/projects')

export const getProjectResources = (id: number) => http.get<ProjectResources>(`/projects/${id}/resources`)

export interface TimelineQuery {

  object_type: TimelineObjectType

  object_id: string | number

  trace_id?: string

  limit?: number

}

export const getTimeline = (params: TimelineQuery) =>

  http.get<TimelineResponse>('/timeline', { params })



// ---------- A3-2 项目资源绑定（主机 / 应用） ----------

export const getProjectHosts = (id: number) =>

  http.get<ProjectHostBinding[]>(`/projects/${id}/hosts`)

export const bindProjectHosts = (id: number, data: { host_ids: number[]; permission: ProjectBindPermission }) =>

  http.post(`/projects/${id}/hosts`, data)

export const unbindProjectHost = (id: number, hostId: number) =>

  http.delete(`/projects/${id}/hosts/${hostId}`)

export const getProjectApps = (id: number) =>

  http.get<ProjectAppBinding[]>(`/projects/${id}/apps`)

export const bindProjectApps = (

  id: number,

  data: { application_ids: number[]; environment: string; permission: ProjectBindPermission },

) => http.post(`/projects/${id}/apps`, data)

export const unbindProjectApp = (id: number, appId: number, environment: string) =>

  http.delete(`/projects/${id}/apps/${appId}`, { params: { environment } })



// ---------- B2 Agent 接入 ----------

export interface AgentEndpointQuery {

  runtime_type?: string

  status?: string

  project_id?: number

  page?: number

  page_size?: number

}

export const listAgentEndpoints = (params?: AgentEndpointQuery) =>

  http.get<PageResult<AgentEndpoint>>('/agent-endpoints', { params })

export const createAgentEndpoint = (data: AgentEndpointPayload) =>

  http.post<AgentEndpointCreated>('/agent-endpoints', data)

export const getAgentEndpoint = (id: number) => http.get<AgentEndpointDetail>(`/agent-endpoints/${id}`)

export const revokeAgentEndpoint = (id: number) => http.delete<{ ok?: boolean }>(`/agent-endpoints/${id}`)

export const rotateAgentEndpointToken = (id: number) =>

  http.post<{ token_once: string }>(`/agent-endpoints/${id}/rotate-token`)

export const getAgentEndpointInstall = (id: number, rotate = false) =>

  http.get<AgentInstallInfo>(`/agent-endpoints/${id}/install`, { params: { rotate } })

