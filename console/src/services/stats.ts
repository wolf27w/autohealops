import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 统计 ============



export interface DashboardParams {

  range?: string

  /** 自定义时间段（与 range 二选一；同时提供时后端优先用 start/end） */

  start?: string

  end?: string

  cluster_id?: number

  /** 后端仍支持，但仪表盘按老板口径只按集群维度，不再传项目 */

  project_id?: number

  /** 环境筛选（qa/uat/release/prod），按该环境的集群过滤 */

  env_tag?: string

  /** AI 诊断结果分布窗口：24h / 7d / 30d / follow(跟随上方时间筛选，默认) */

  ai_range?: string

}



export const getDashboard = (params?: DashboardParams) =>

  http.get<DashboardData>('/stats/dashboard', { params })



/** F2 仪表盘扩展指标：诊断质量 / AI 成本 / 待认领工单（独立快接口，异步补位） */

export interface DashboardExtras {

  range: string

  diagnosis: {

    total: number

    judged: number

    useful: number

    useless: number

    useful_rate: number | null

    low_confidence: number

  }

  ai_cost: {

    today_calls: number

    today_tokens: number

    today_cost: number

    window_calls: number

    window_tokens: number

    window_cost: number

  }

  tickets: { claimable: number }

}



export const getDashboardExtras = (range: string = '24h') =>

  http.get<DashboardExtras>('/stats/dashboard-extras', { params: { range } })

export const getPlatformHealth = () => http.get<PlatformHealth>('/stats/platform-health')

export const getAIEffectiveness = (range: string = '7d') => http.get('/stats/ai-effectiveness', { params: { range } })

export const getModelCost = (range: string = '7d') => http.get('/stats/model-cost', { params: { range } })

// 报表定时推送（C4）

export const getReportSchedules = () => http.get('/report-schedules')

export const createReportSchedule = (data: Payload) => http.post('/report-schedules', data)

export const updateReportSchedule = (id: number, data: Payload) => http.put(`/report-schedules/${id}`, data)

export const deleteReportSchedule = (id: number) => http.delete(`/report-schedules/${id}`)

export const runReportSchedule = (id: number) => http.post(`/report-schedules/${id}/run`)

export const previewReport = (range_days = 7) => http.get('/report-schedules/preview', { params: { range_days } })

