import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 提示词模板 ============

// ============ R10 提示词场景体系：公共片段 / 路由 / 预览 ============

export interface PromptFragment { id: number; key: string; name: string; category: string; content: string; enabled: boolean }

export interface PromptRouting { id: number; match_type: string; match_value: string; match_mode: string; template_name: string; priority: number; enabled: boolean }

export const getPromptFragments = () => http.get<PromptFragment[]>('/ai/prompt-fragments')

export const createPromptFragment = (d: Payload) => http.post('/ai/prompt-fragments', d)

export const updatePromptFragment = (id: number, d: Payload) => http.put(`/ai/prompt-fragments/${id}`, d)

export const deletePromptFragment = (id: number) => http.delete(`/ai/prompt-fragments/${id}`)

export const getPromptRouting = () => http.get<PromptRouting[]>('/ai/prompt-routing')

export const createPromptRouting = (d: Payload) => http.post('/ai/prompt-routing', d)

export const updatePromptRouting = (id: number, d: Payload) => http.put(`/ai/prompt-routing/${id}`, d)

export const deletePromptRouting = (id: number) => http.delete(`/ai/prompt-routing/${id}`)

export const previewPromptTemplate = (id: number, vars: Record<string, string>) =>

  http.post<{ system_prompt: string; user_prompt: string; missing_vars: string[]; variables: string[] }>(`/ai/prompt-templates/${id}/preview`, { vars })



// ============ R13 提示词模板健康度（采纳率/熔断/回滚） ============

export interface PromptHealth {

  id: number; name: string; scene: string; source: string; status: string; version: number

  invalid_count: number; adoption_rate: number | null; rated: number; useful: number; useless: number

  diagnosis_total: number

  trip_threshold: { min_samples: number; min_rate: number; max_invalid: number; window_days: number }

}

export const getPromptHealth = () => http.get<PromptHealth[]>('/prompt-health')

export const sweepPromptHealth = () => http.post('/prompt-health/sweep', {})

export const getPromptVersions = (id: number) => http.get<{ id: number; version: number; changelog: string; created_at: string }[]>(`/prompt-health/${id}/versions`)

export const rollbackPromptTemplate = (id: number, version?: number) => http.post(`/prompt-health/${id}/rollback`, version ? { version } : {})

export const reactivatePromptTemplate = (id: number) => http.post(`/prompt-health/${id}/reactivate`, {})

export const checkPromptTemplate = (id: number) => http.post(`/prompt-health/${id}/check`, {})



// ============ 提示词建议（R13 未分类故障自学习） ============

export interface PromptSuggestion {

  id: number; fault_type: string; feature: string; hit_count: number

  suggestion_name: string; system_prompt: string | null; user_prompt_template: string | null

  status: 'pending' | 'accepted' | 'ignored'; similarity_note: string

  sample_logs: string | null; root_cause: string | null; source_refs: string | null

  created_at: string | null; decided_at: string | null; created_by: string

}

export const getPromptSuggestions = (status?: string) => http.get<PromptSuggestion[]>('/ai/prompt-suggestions', { params: { status } })

export const updatePromptSuggestion = (id: number, data: Payload) => http.put(`/ai/prompt-suggestions/${id}`, data)

export const acceptPromptSuggestion = (id: number, data: Payload) => http.post<{ template_id: number; name: string }>(`/ai/prompt-suggestions/${id}/accept`, data)

export const ignorePromptSuggestion = (id: number) => http.post(`/ai/prompt-suggestions/${id}/ignore`)



export const getPromptTemplates = () => http.get('/ai/prompt-templates')

export const createPromptTemplate = (data: Payload) => http.post('/ai/prompt-templates', data)

export const updatePromptTemplate = (id: number, data: Payload) => http.put(`/ai/prompt-templates/${id}`, data)



// ============ R10 收尾：灰度 / 版本对比 / 试跑 ============

export interface PromptTemplateVersion {

  id: number; name: string; version: number; gray_pct: number; source: string; created_at: string | null

}

export interface PromptTemplateDiff {

  base: PromptTemplateVersion

  against: PromptTemplateVersion

  system_prompt_diff: string[]

  user_prompt_diff: string[]

}

export interface PromptDryRun {

  system_prompt: string; user_prompt: string; missing_vars: string[]; used_vars: string[]; variables: string[]

}

export const getPromptTemplateVersions = (id: number) => http.get<PromptTemplateVersion[]>(`/ai/prompt-templates/${id}/versions`)

export const getPromptTemplateDiff = (id: number, against: number) =>

  http.get<PromptTemplateDiff>(`/ai/prompt-templates/${id}/diff`, { params: { against } })

export const dryRunPromptTemplate = (id: number, vars: Record<string, string>) =>

  http.post<PromptDryRun>(`/ai/prompt-templates/${id}/dry-run`, { vars })

