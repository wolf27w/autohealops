import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 发布（R19） ============

export interface JenkinsInstance { id: number; name: string; url: string; auth_type: string; username: string; credential_id: string; ignore_ssl: boolean; has_token: boolean; mode?: 'direct' | 'agent'; cluster_id?: number | null }

export interface ReleaseMapping { id: number; cluster_id: number; namespace: string; service_name: string; jenkins_instance_id: number; job_name: string; service_param: string; branch_param: string; enabled: boolean }

export interface BranchChoice { param: string; type?: string; choices: string[]; default?: string; manual?: boolean }

export const getJenkinsInstances = () => http.get<JenkinsInstance[]>('/release/jenkins')

export const createJenkinsInstance = (d: Record<string, unknown>) => http.post<{ id: number }>('/release/jenkins', d)

export const updateJenkinsInstance = (id: number, d: Record<string, unknown>) => http.put(`/release/jenkins/${id}`, d)

export const deleteJenkinsInstance = (id: number) => http.delete(`/release/jenkins/${id}`)

export const getReleaseMappings = (params?: { cluster_id?: number; namespace?: string }) => http.get<ReleaseMapping[]>('/release/mappings', { params })

export const upsertReleaseMapping = (d: Record<string, unknown>) => http.post<{ id: number }>('/release/mappings', d)

export const deleteReleaseMapping = (id: number) => http.delete(`/release/mappings/${id}`)

export const getReleaseBranches = (d: { cluster_id: number; namespace: string; service_name: string }) => http.post<BranchChoice>('/release/branches', d)

export interface JobParam { name: string; type: string; kind: 'text' | 'select' | 'boolean' | 'textarea' | 'file' | 'branch' | 'multiselect'; choices: string[]; default: string; description: string }

export const getReleaseJobs = (instanceId: number) => http.get<{ name: string }[]>('/release/jobs', { params: { instance_id: instanceId } })

export const getReleaseJobParams = (instanceId: number, job: string) => http.get<JobParam[]>('/release/jobs/params', { params: { instance_id: instanceId, job } })

export const triggerRelease = (d: { cluster_id: number; namespace: string; service_name: string; branch?: string }) => http.post<{ build_id: number; build_number: number; job_name: string; auth_mode?: string }>('/release/trigger', d)

export interface BatchReleaseResult { service: string; ok: boolean; build_id?: number; build_number?: number; error?: string }

export const batchTriggerRelease = (d: { cluster_id: number; namespace: string; service_names: string[]; branch?: string }) => http.post<{ results: BatchReleaseResult[]; success: number; failed: number }>('/release/batch-trigger', d)

export const getReleaseBuildStatus = (buildId: number) => http.get<{ build_number: number; building: boolean; result: string; status: string; stages: { name: string; status: string; duration_ms: number }[] }>(`/release/builds/${buildId}/status`)

export const getReleaseBuildLog = (buildId: number, start = 0) => http.get<{ text: string; size: number; has_more: boolean }>(`/release/builds/${buildId}/log`, { params: { start } })

export interface MyJenkinsToken { instance_id: number; instance_name: string; url: string; auth_type: string; username: string; has_token: boolean }

export const getMyJenkinsTokens = () => http.get<MyJenkinsToken[]>('/release/my-tokens')

export const setMyJenkinsToken = (instanceId: number, d: { username?: string; api_token?: string }) => http.put(`/release/my-tokens/${instanceId}`, d)

export interface ReleaseBuild { id: number; cluster_id: number; namespace: string; service_name: string; job_name: string; branch: string; build_number: number; status: string; triggered_by_name: string; created_at: string; rollback_of_build_id?: number | null; rollback_reason?: string }

export const getReleaseBuilds = (params?: { cluster_id?: number; namespace?: string; service_name?: string; limit?: number }) => http.get<ReleaseBuild[]>('/release/builds', { params })

/** R19 回滚：以指定历史构建的分支重新发布 */

export const rollbackRelease = (buildId: number, d?: { branch?: string; reason?: string }) =>

  http.post<{ build_id: number; build_number: number; job_name: string; rollback_of: number; branch: string }>(`/release/builds/${buildId}/rollback`, d || {})

export interface ReleaseStage { id: number; name: string; status: string; start_time?: number; duration_ms?: number }

export const getReleaseStages = (buildId: number) => http.get<ReleaseStage[]>(`/release/builds/${buildId}/stages`)

export const getReleaseStageLog = (buildId: number, stageId: number) => http.get<{ text: string }>(`/release/builds/${buildId}/stages/${stageId}/log`)

