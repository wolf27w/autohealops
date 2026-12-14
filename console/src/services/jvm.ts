import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ JVM 诊断（P0-R2） ============

export interface JvmAction { action: string; label: string; desc: string; file: boolean }

export interface JvmProcess { pid: number; target: string; is_jcmd: boolean }

// R2：JVM 诊断结果（jstack/jcmd 返回 output 文本；jfr/heapdump 返回 file_path 产物路径）

export interface JvmDiagResult {

  success: boolean; output: string; file_path: string; error: string

}



export const getJvmActions = () => http.get<JvmAction[]>('/jvm/actions')

export const getJvmProcesses = (clusterId: number, ns: string, pod: string, container = '') =>

  http.get<{ raw: string; processes: JvmProcess[]; backend?: string; hint?: string }>(`/jvm/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/processes`, { params: { container } })

export const jvmDiagnose = (clusterId: number, ns: string, pod: string, payload: Payload) =>

  http.post<JvmDiagResult>(`/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/jvm/diagnose`, payload, { timeout: 180000 })

// R2：采集 JVM 启动参数（java_version + -Xms/-Xmx/-Xss/-XX:MaxMetaspaceSize）

export interface JvmParamsResult { success: boolean; params: string; error: string }

export const jvmParams = (clusterId: number, ns: string, pod: string, container = '') =>

  http.get<JvmParamsResult>(`/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/jvm/params`, { params: { container } })

// JVM 综合诊断（把已采集的 JVM 证据发 AI 做应用健康诊断）

export interface JvmAiAnalysis { root_cause?: string; suggestions?: string[]; risk_level?: string; confidence?: number; model_used?: string }

export const jvmAiAnalyze = (clusterId: number, ns: string, pod: string, payload: { evidence: string; container?: string; severity?: string }) =>

  http.post<JvmAiAnalysis>(`/jvm/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/ai-analyze`, payload, { timeout: 300000 })

export interface JvmCollectItem { action: string; label: string; ok: boolean; output: string; message?: string }

export interface JvmAiAnalyzeAll { items: JvmCollectItem[]; analysis: JvmAiAnalysis | null }

// 一键：自动跑完所有轻量 JVM 动作 → 汇总证据发 AI 综合诊断

export const jvmAiAnalyzeAll = (clusterId: number, ns: string, pod: string, payload: { container?: string; pid?: string | number; severity?: string }) =>

  http.post<JvmAiAnalyzeAll>(`/jvm/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/ai-analyze-all`, payload, { timeout: 300000 })



export interface JvmParams { xms: string | null; xmx: string | null; xss: string | null; max_metaspace: string | null; others: string[] }

export interface JvmParamsContainer { container: string; image: string; params: JvmParams; command: string[]; args: string[] }

export const getJvmParams = (clusterId: number, ns: string, deployment: string, container = '') =>

  http.get<{ deployment: string; namespace: string; containers: JvmParamsContainer[] }>(

    `/jvm/clusters/${clusterId}/namespaces/${ns}/deployments/${deployment}/params`, { params: { container } })



// R2.3 JVM 堆/GC 指标

export interface JvmMetricItem { metric: Record<string, string>; value: number }

export interface JvmMetrics {

  metrics: Record<string, { label: string; unit: string; items: JvmMetricItem[] }>

  connected: boolean; hint: string

}

export const getJvmMetrics = (clusterId: number, ns: string, pod: string) =>

  http.get<JvmMetrics>(`/jvm/clusters/${clusterId}/jvm-metrics`, { params: { namespace: ns, pod } })

