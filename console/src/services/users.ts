import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 用户 ============

export const getUsers = () => http.get<User[]>('/users')

export const createUser = (data: Payload) => http.post('/users', data)

export const updateUser = (id: number, data: Payload) => http.put(`/users/${id}`, data)

export const deleteUser = (id: number) => http.delete(`/users/${id}`)

export const regenerateAPIKey = (id: number) => http.post(`/users/${id}/api-key`)



// ============ 权限管理（admin）============

export const getUserClusterPerms = (userId: number) => http.get(`/permissions/${userId}/clusters`)

export const addUserClusterPerm = (userId: number, data: Payload) => http.post(`/permissions/${userId}/clusters`, data)

export const deleteUserClusterPerm = (permId: number) => http.delete(`/permissions/clusters/${permId}`)

export const getUserDBPerms = (userId: number) => http.get(`/permissions/${userId}/db`)

export const addUserDBPerm = (userId: number, data: Payload) => http.post(`/permissions/${userId}/db`, data)

export const deleteUserDBPerm = (permId: number) => http.delete(`/permissions/db/${permId}`)

export const getUserProjects = (userId: number) => http.get(`/permissions/${userId}/projects`)

// 用户与权限矩阵（admin）：用户 + 平台角色 + 项目角色 + 直接授权数

export interface AccessMatrixUser {

  id: number

  username: string

  role: string

  email: string

  is_active: boolean

  projects: Array<{ id: number; name: string; role: string }>

  direct_cluster_count: number

  direct_db_count: number

}

export const getAccessMatrix = () => http.get<{ users: AccessMatrixUser[] }>('/access-matrix')

