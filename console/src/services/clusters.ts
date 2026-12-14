import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 集群 ============

export const getClusters = () => http.get<Cluster[]>('/clusters')

export const getCluster = (id: number) => http.get<Cluster>(`/clusters/${id}`)

export const createCluster = (data: Payload) => http.post<Cluster>('/clusters', data)

export const updateCluster = (id: number, data: Payload) => http.put<Cluster>(`/clusters/${id}`, data)

export const deleteCluster = (id: number) => http.delete(`/clusters/${id}`)

export const healthCheckCluster = (id: number) => http.post(`/clusters/${id}/health-check`)

// 一键更新凭据：粘贴新 kubeconfig 覆盖（不删集群不丢历史）

export const replaceClusterKubeconfig = (id: number, kubeconfig: string) => http.put(`/clusters/${id}/kubeconfig`, { kubeconfig })

// 解析 kubeconfig 的 context 列表（批量接入前预览）

export const parseClusterKubeconfig = (kubeconfig: string) => http.post('/clusters/parse-kubeconfig', { kubeconfig })

// 多 context 批量接入

export const importMultiClusters = (data: { kubeconfig: string; contexts: string[]; env_tag: string }) => http.post('/clusters/import-multi', data)

// Agent 接入（M3）：生成令牌 + 安装命令

export const agentOnboardCluster = (data: { name: string; env_tag: string; description?: string; agent_mode?: 'push' | 'pull'; agent_pull_url?: string; agent_pull_token?: string }) => http.post('/clusters/agent-onboard', data)

export interface AgentUpgradeResult {

  cluster_id: number; ok: boolean; previous_version?: string; new_version?: string

  old_image?: string; image?: string; reconnected?: boolean; unchanged?: boolean; error?: string

}

export const getAgentImage = () => http.get<{ image: string }>('/clusters/agent/image')

export const agentUpgrade = (clusterId: number, data: { image?: string; wait?: number }) =>

  http.post<AgentUpgradeResult>(`/clusters/${clusterId}/agent/upgrade`, data)

export const agentsBatchUpgrade = (data: { cluster_ids: number[]; image?: string; wait?: number }) =>

  http.post<{ image: string; ok: number; total: number; results: AgentUpgradeResult[] }>('/clusters/agents/upgrade', data)

// 吊销 Agent 令牌

export const revokeClusterAgent = (id: number) => http.post(`/clusters/${id}/agent/revoke`)

export const regenerateClusterAgentToken = (id: number) =>

  http.post<{ id: number; token: string; install_command: string; token_expires_at?: string }>(`/clusters/${id}/agent/regenerate`)

// R26：集群级自愈开关

export const setClusterAutoHeal = (id: number, enabled: boolean) => http.put(`/clusters/${id}/auto-heal`, { enabled })

export const setupClusterRBAC = (id: number) => http.post(`/clusters/${id}/setup-rbac`)

export const inspectCluster = (id: number) => http.post(`/clusters/${id}/inspect`)

export const getInspectionReports = (id: number, limit = 20) => http.get(`/clusters/${id}/inspection-reports`, { params: { limit } })

export const getClusterInspectProgress = (id: number) => http.get<{ pct: number; step: string }>(`/clusters/${id}/inspect/progress`)

// 下载巡检/诊断报告（Markdown 文件）

export const downloadInspectionReport = (reportId: number) =>

  api.get(`/inspection-reports/${reportId}/download`, { responseType: 'blob' }) as unknown as Promise<Blob>



// ============ 节点管理（P1-R4） ============

export interface K8sNode {

  name: string; ready: string; schedulable: boolean; roles: string

  kubelet_version?: string; cpu_allocatable?: string; mem_allocatable?: string; pods_allocatable?: string

  pods_count?: number; has_metrics?: boolean; cpu_usage_milli?: number; mem_usage_bytes?: number

  cpu_pct?: number | null; mem_pct?: number | null

  internal_ip?: string; created_at?: string

  labels?: Record<string, string>

  taints?: string[]

  taints_detail?: NodeTaint[]

  // 节点 conditions（NotReady / MemoryPressure / DiskPressure / PIDPressure / NetworkUnavailable 等）

  conditions?: { type: string; status: string; reason?: string; message?: string; since?: string }[]

}

export interface NodeTaint { key: string; value: string; effect: 'NoSchedule' | 'PreferNoSchedule' | 'NoExecute' | string; time_added?: string }

export interface NodeChangeResult { changed: { op: string; key?: string; value?: string; effect?: string }[]; outputs?: string[] }

export const setNodeLabels = (clusterId: number, node: string, labels: Record<string, string>, force = false) =>

  http.put<NodeChangeResult>(`/resources/clusters/${clusterId}/nodes/${node}/labels`, { labels, force })

export const setNodeTaints = (clusterId: number, node: string, taints: NodeTaint[]) =>

  http.put<NodeChangeResult>(`/resources/clusters/${clusterId}/nodes/${node}/taints`, { taints })

export const isolateNode = (clusterId: number, node: string, data: { reason?: string; taint?: boolean } = {}) =>

  http.post<NodeChangeResult>(`/resources/clusters/${clusterId}/nodes/${node}/isolate`, data)

export const unisolateNode = (clusterId: number, node: string) =>

  http.post<NodeChangeResult>(`/resources/clusters/${clusterId}/nodes/${node}/unisolate`)

export const getNodes = (clusterId: number) => http.get<K8sNode[]>(`/resources/clusters/${clusterId}/nodes`)

export const scheduleWorkload = (clusterId: number, kind: string, namespace: string, name: string, data: { node: string; preview?: boolean }) =>

  http.post<{ preview: boolean; node: string; old_node_selector: Record<string, string>; new_node_selector: Record<string, string> }>(

    `/resources/clusters/${clusterId}/workloads/${kind}/${namespace}/${name}/schedule`, data)

export interface NodeFinding { code: string; level: 'critical' | 'high' | 'warn' | 'info'; title: string; detail?: string; advice?: string }

export interface NodeDiagnosis {

  ok: boolean; node: string; ready: boolean; pressure: string[]

  findings: NodeFinding[]; summary: string

  metrics: {

    mem_pct?: number | null; load1?: number | null; load5?: number | null; processes?: number | null

    net_err_per_s?: number | null; net_drop_per_s?: number | null; time_offset_s?: number | null

    disk?: { label: string; value: number }[]; inode?: { label: string; value: number }[]

  }

}

export const diagnoseNode = (clusterId: number, node: string, faultType = '') =>

  http.get<NodeDiagnosis>(`/resources/clusters/${clusterId}/nodes/${node}/diagnose`, { params: { fault_type: faultType } })



export const cordonNode = (clusterId: number, node: string) => http.post<{ message: string }>(`/resources/clusters/${clusterId}/nodes/${node}/cordon`)

export const uncordonNode = (clusterId: number, node: string) => http.post<{ message: string }>(`/resources/clusters/${clusterId}/nodes/${node}/uncordon`)

export const drainPreview = (clusterId: number, node: string) =>

  http.get<{ success: boolean; output: string; error: string }>(`/resources/clusters/${clusterId}/nodes/${node}/drain-preview`)

export const drainNode = (clusterId: number, node: string) =>

  http.post<{ success: boolean; output: string; error: string }>(`/resources/clusters/${clusterId}/nodes/${node}/drain`, { confirm: true })

// 日志增强（P1-R5 收尾）：Pod 日志下载(gzip)

export const downloadPodLogs = (clusterId: number, ns: string, pod: string,

  params?: { container?: string; tail?: number; previous?: boolean; all?: boolean; gzip?: number }) =>

  http.get<Blob>(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/logs/download`, { params, responseType: 'blob' })

export const batchNodes = (clusterId: number, op: 'cordon' | 'uncordon', names: string[]) =>

  http.post<{ results: { node: string; success: boolean; message: string }[] }>(`/resources/clusters/${clusterId}/nodes/batch`, { op, names })

export interface BalanceNode { name: string; cpu_pct: number | null; mem_pct: number | null; pods_count: number }

export interface BalancePlan {

  threshold: number

  hot_nodes: BalanceNode[]

  cold_nodes: BalanceNode[]

  batches: { node: string; cpu_pct: number | null; mem_pct: number | null; total_candidates: number;

    candidate_pods: { namespace: string; name: string; owner: string; cpu_request_milli: number; mem_request_bytes: number }[] }[]

  suggestion: string

}

export const getNodeBalancePlan = (clusterId: number, threshold = 80) =>

  http.get<BalancePlan>(`/resources/clusters/${clusterId}/nodes/balance-plan`, { params: { threshold } })

