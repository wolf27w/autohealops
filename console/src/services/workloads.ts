import api, { http } from './http'
import { Payload } from './types'
import type {
  AgentEndpoint, AgentEndpointCreated, AgentEndpointDetail, AgentEndpointPayload, AgentInstallInfo,
  AiFeedbackData, Alert, AlertComment, Application, ApplicationHealth, ApplicationPayload, Approval, ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, BatchDecideResult, Cluster, CustomTask, DashboardData, DutyOverride,
  FaultDiagnosisItem, KnowledgeEntry, LogSource, NotificationConfig, NotificationLog, NotifyPolicy, OpResult, PageParams, PageResult, PlatformHealth, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding, ProjectResources, Ticket, TicketComment, TicketDetail, TicketStats, TimelineObjectType, TimelineResponse, User, Workload,
} from '../types'

// ============ 资源 ============

export const getResourceOverview = (clusterId: number) => http.get(`/resources/clusters/${clusterId}/overview`)

export const getClusterDetail = (clusterId: number) => http.get(`/resources/clusters/${clusterId}/detail`)

export const getClusterNamespaces = (clusterId: number) => http.get<string[]>(`/resources/clusters/${clusterId}/namespace-list`)

export const createNamespace = (clusterId: number, data: Payload) => http.post(`/resources/clusters/${clusterId}/namespaces`, data)

export const getNamespacePods = (clusterId: number, ns: string) => http.get(`/resources/clusters/${clusterId}/namespaces/${ns}/pods`)

export const getPodContainers = (clusterId: number, ns: string, pod: string) => http.get<{ containers: string[] }>(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/containers`)

export const getWorkloadEvents = (clusterId: number, params?: PageParams) => http.get(`/resources/clusters/${clusterId}/workload-events`, { params })

// 工作负载实时事件（结构化 + 次数，按 Type+Reason+Message 聚合）

export interface WorkloadRealtimeEventRow {

  type: string

  reason: string

  message: string

  count: number

  first_timestamp: string

  last_timestamp: string

  pods: string[]

}

export const getWorkloadEventsRealtime = (clusterId: number, params?: PageParams) =>

  http.get<{ events: WorkloadRealtimeEventRow[] }>(`/resources/clusters/${clusterId}/workload-events-realtime`, { params })

export const getNamespaces = (clusterId: number) => http.get(`/resources/clusters/${clusterId}/namespaces`)

export const getNamespaceDeployments = (clusterId: number, ns: string) => http.get(`/resources/clusters/${clusterId}/namespaces/${ns}/deployments`)

export const triggerCollect = (clusterId: number) => http.post(`/resources/clusters/${clusterId}/collect`)

export const cleanupEvicted = (clusterId: number) =>

  http.post<{ deleted: number }>(`/resources/clusters/${clusterId}/pods/evicted/cleanup`)



// ============ 指标监控 ============

// R15 工作负载级监控（Deployment × 容器，跨 Pod 拼接；只读 Prometheus）

export const getWorkloadMetrics = (clusterId: number, kind: string, namespace: string, name: string, range = '1h') =>

  http.get(`/monitoring/clusters/${clusterId}/workloads/${kind}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/metrics`, { params: { range }, timeout: 60000 })

export const getPodMetrics = (clusterId: number, ns: string, pod: string, range = '1h') =>

  http.get(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/metrics`, { params: { range } })



export const getPodLogs = (clusterId: number, ns: string, pod: string, container = '', tail = 200, previous = false) =>

  http.get(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/logs`, { params: { container, tail, previous } })

// 容器内日志文件（只读）：列目录 / 读取文件内容（下载）

export const listPodFiles = (clusterId: number, ns: string, pod: string, dir: string, container = '') =>

  http.get(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/files`, { params: { dir, container } })

export const readPodFile = (clusterId: number, ns: string, pod: string, path: string, container = '', maxBytes?: number) =>

  http.get(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/file`, { params: { path, container, max_bytes: maxBytes } })



export const getPodYaml = (clusterId: number, ns: string, pod: string) =>

  http.get(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/yaml`)

export const applyPodYaml = (clusterId: number, ns: string, pod: string, yaml: string) =>

  http.put(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/yaml`, { yaml })

export const execPod = (clusterId: number, ns: string, pod: string, command: string, container = '') =>

  http.post(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/exec`, { command, container })



// ============ 工作负载运维（专项 D）============

export const getWorkloads = (clusterId: number, namespace = '') =>

  http.get<Workload[]>(`/resources/clusters/${clusterId}/workloads`, { params: { namespace } })

export const scaleWorkload = (clusterId: number, data: Payload) =>

  http.post(`/resources/clusters/${clusterId}/workloads/scale`, data)

export interface BatchWorkloadItem { namespace: string; name: string }

export interface BatchWorkloadResult {

  results: { namespace: string; name: string; success: boolean; message: string }[]

  ok: number

  total: number

}

export const batchWorkloadOp = (clusterId: number, data: {

  kind: string; action: 'delete' | 'stop' | 'start' | 'scale' | 'restart'

  items: BatchWorkloadItem[]; replicas?: number | null; confirm?: boolean

}) => http.post<BatchWorkloadResult>(`/resources/clusters/${clusterId}/workloads/batch`, data)

export const rolloutWorkload = (clusterId: number, data: Payload) =>

  http.post(`/resources/clusters/${clusterId}/workloads/rollout`, data)

// 2026-11-23 R70：把集群里的 Deployment 直接切回上一个 revision（平台回滚 RPC，不走 Jenkins）

export const rollbackWorkloadImage = (clusterId: number, ns: string, kind: string, name: string, toRevision = 0) =>

  http.post<{ message: string; from_revision: number; to_revision: number; image: string }>(

    `/resources/clusters/${clusterId}/namespaces/${ns}/workloads/${kind}/${name}/rollback`,

    { to_revision: toRevision },

  )

export const getRolloutHistory = (clusterId: number, ns: string, name: string) =>

  http.get(`/resources/clusters/${clusterId}/workloads/${ns}/${name}/history`)

export const updateWorkloadProbe = (clusterId: number, data: Payload) =>

  http.post(`/resources/clusters/${clusterId}/workloads/probe`, data)

export const recreateWorkload = (clusterId: number, data: Payload) =>

  http.post(`/resources/clusters/${clusterId}/workloads/recreate`, data)

// 工作负载（整个服务）YAML：查看 / 应用

export const getWorkloadYaml = (clusterId: number, kind: string, ns: string, name: string) =>

  http.get(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}/yaml`)

export const getWorkloadServiceInfo = (clusterId: number, kind: string, ns: string, name: string) =>

  http.get(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}/service-info`)

export const getWorkloadContainers = (clusterId: number, kind: string, ns: string, name: string) =>

  http.get<{ containers: { name: string; image: string }[] }>(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}/containers`)

export const applyWorkloadYaml = (clusterId: number, kind: string, ns: string, name: string, yaml: string) =>

  http.put(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}/yaml`, { yaml })

// ==================== R57：HPA（弹性伸缩） ====================

export interface HpaMetric {

  type: 'Resource' | 'Pods' | 'Object' | 'External'

  name: string

  target_type: 'Utilization' | 'AverageValue' | 'Value'

  target_utilization?: number

  target_value?: string

  current_value?: string

  current_utilization?: number

  current_available?: boolean

}

export interface HpaInfo {

  namespace: string

  name: string

  target_kind: string

  target_name: string

  target_api_version?: string

  min_replicas: number

  max_replicas: number

  current_replicas: number

  desired_replicas: number

  metrics: HpaMetric[]

  conditions: string[]

  last_scale_time?: string

  scale_up_stabilization_seconds?: number

  scale_down_stabilization_seconds?: number

}

export const listWorkloadHpa = (clusterId: number, ns: string, kind?: string, name?: string) =>

  http.get<{ items: HpaInfo[] }>(`/resources/clusters/${clusterId}/hpa`, { params: { namespace: ns, target_kind: kind, target_name: name } })

export const getHpa = (clusterId: number, ns: string, name: string) =>

  http.get<{ item: HpaInfo; yaml: string }>(`/resources/clusters/${clusterId}/hpa/${ns}/${name}`)

export const applyHpa = (clusterId: number, data: Payload) =>

  http.post<{ message: string; yaml?: string }>(`/resources/clusters/${clusterId}/hpa/apply`, data)

export const deleteHpa = (clusterId: number, ns: string, name: string) =>

  http.delete(`/resources/clusters/${clusterId}/hpa/${ns}/${name}`)



// 创建/编辑工作负载（name 留空=按 YAML 内 metadata.name 创建）

export const applyWorkload = (clusterId: number, data: Payload) =>

  http.post(`/resources/clusters/${clusterId}/workloads/apply`, data)

// 删除工作负载（deployment/statefulset/daemonset/cronjob/pod）

export const deleteWorkload = (clusterId: number, kind: string, ns: string, name: string) =>

  http.delete(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}`)

// 集群 Pod 实时列表（含创建时间）：namespace 空=全部

export interface ClusterPod { namespace: string; name: string; phase?: string; ready?: boolean; restart_count?: number; created_at?: string; node_name?: string; pod_ip?: string; containers?: string[]; init_containers?: string[]; status?: string; ready_containers?: number; total_containers?: number }

export const getClusterPods = (clusterId: number, namespace = '') =>

  http.get<{ pods: ClusterPod[] }>(`/resources/clusters/${clusterId}/pods`, { params: { namespace } })

// 单个 Pod 的事件（k8s Event）

export const getPodEvents = (clusterId: number, ns: string, pod: string) =>

  http.get(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/events`)

// 工作负载维度的历史事件（平台自存 k8s_events，默认最近 7 天；含其下所有 Pod 的事件）

export interface WorkloadEventRow {

  type: string; reason: string; message: string; count: number

  resource_kind: string; resource_name: string; first_timestamp: string; last_timestamp: string

}

export const getWorkloadEventHistory = (clusterId: number, kind: string, ns: string, name: string, hours = 168) =>

  http.get<{ hours: number; events: WorkloadEventRow[] }>(

    `/resources/clusters/${clusterId}/namespaces/${ns}/workloads/${kind}/${name}/events`, { params: { hours } })

// Pod 详情（含容器组内容）

export const getPodDetail = (clusterId: number, ns: string, pod: string) =>

  http.get(`/resources/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/detail`)

// 工作负载挂载/环境变量编辑

export interface EditMountPayload { volume_name: string; mount_path?: string; sub_path?: string; read_only?: boolean; containers?: string[]; source_type?: string; source_name?: string }

export const editWorkloadMount = (clusterId: number, kind: string, ns: string, name: string, data: EditMountPayload) =>

  http.put(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}/mounts`, data)

// 单个环境变量新增/编辑

export interface EnvPayload { container: string; name: string; old_name?: string; value?: string; value_from?: { type: 'configMap' | 'secret' | 'field' | 'resource'; name?: string; key?: string; field_path?: string; resource?: string } }

export const upsertWorkloadEnv = (clusterId: number, kind: string, ns: string, name: string, data: EnvPayload) =>

  http.post(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}/env`, data)

// 批量替换某容器环境变量编辑器整份保存）

export interface EnvEntryRow { name?: string; value?: string; value_from?: EnvPayload['value_from'] }

export const replaceWorkloadEnv = (clusterId: number, kind: string, ns: string, name: string, data: { container: string; envs: EnvEntryRow[] }) =>

  http.put(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}/env`, data)

export const deleteWorkloadEnv = (clusterId: number, kind: string, ns: string, name: string, params: { container: string; var_name: string }) =>

  http.delete(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}/env`, { params })

// 工作负载 Pod 模板的挂载配置（volumes + 各容器 volumeMounts）

export const getWorkloadMounts = (clusterId: number, kind: string, ns: string, name: string) =>

  http.get(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}/mounts`)

// 给工作负载挂载 配置字典/密钥/PVC（mode=volume 挂载为卷；mode=env 注入环境变量 envFrom）

export interface AddMountPayload { mode?: 'volume' | 'env'; source_type: 'configMap' | 'secret' | 'pvc' | 'emptyDir'; source_name?: string; mount_path?: string; sub_path?: string; read_only?: boolean; volume_name?: string; containers?: string[] }

export const addWorkloadMount = (clusterId: number, kind: string, ns: string, name: string, data: AddMountPayload) =>

  http.post(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}/mounts`, data)

// 移除工作负载挂载/环境变量注入

export const removeWorkloadMount = (clusterId: number, kind: string, ns: string, name: string, params: { mode?: 'volume' | 'env'; volume_name?: string; source_name?: string; container?: string; mount_path?: string }) =>

  http.delete(`/resources/clusters/${clusterId}/workloads/${kind}/${ns}/${name}/mounts`, { params })

// 集群管理其它资源：服务/路由/ConfigMap/Secret/存储(PVC)

export const getMiscResources = (clusterId: number, namespace = '') =>

  http.get(`/resources/clusters/${clusterId}/misc-resources`, { params: { namespace } })

// 服务账户（K8s ServiceAccount）列表：executor 侧 list + 角色/关联 secret 反查

export interface ServiceAccountRow { name: string; namespace: string; role: string; secrets: string[]; created_at: string }

export const getServiceAccounts = (clusterId: number, namespace = '') =>

  http.get<{ items: ServiceAccountRow[] }>(`/clusters/${clusterId}/service-accounts`, { params: { namespace } })

// 配置类对象（ConfigMap/Secret）YAML：查看 / 创建·编辑

export const getObjectYaml = (clusterId: number, kind: string, ns: string, name: string) =>

  http.get(`/resources/clusters/${clusterId}/objects/${kind}/${ns}/${name}/yaml`)

export const applyObjectYaml = (clusterId: number, kind: string, yaml: string) =>

  http.put(`/resources/clusters/${clusterId}/objects/${kind}/yaml`, { yaml })

export const deleteObject = (clusterId: number, kind: string, ns: string, name: string) =>

  http.delete(`/resources/clusters/${clusterId}/objects/${kind}/${ns}/${name}`)

// 批量删除命名空间级对象（Service/Ingress/ConfigMap/Secret/PVC/ServiceAccount）

export const batchDeleteObjects = (clusterId: number, data: {

  kind: string; items: BatchWorkloadItem[]; confirm?: boolean

}) => http.post<BatchWorkloadResult>(`/resources/clusters/${clusterId}/objects/batch-delete`, data)

export const getObjectDetail = (clusterId: number, kind: string, ns: string, name: string) =>

  http.get(`/resources/clusters/${clusterId}/objects/${kind}/${ns}/${name}/detail`)

export const updateObjectMetadata = (clusterId: number, kind: string, ns: string, name: string, labels: Record<string, string>, annotations: Record<string, string>) =>

  http.put(`/resources/clusters/${clusterId}/objects/${kind}/${ns}/${name}/metadata`, { labels, annotations })

export const updateObjectData = (clusterId: number, kind: string, ns: string, name: string, data: Record<string, string>, type?: string) =>

  http.put(`/resources/clusters/${clusterId}/objects/${kind}/${ns}/${name}/data`, { data, type })

export const updateObjectSpec = (clusterId: number, kind: string, ns: string, name: string, spec: Record<string, unknown>) =>

  http.put(`/resources/clusters/${clusterId}/objects/${kind}/${ns}/${name}/spec`, { spec })

export const applyObject = (clusterId: number, kind: string, object: Record<string, unknown>) =>

  http.post(`/resources/clusters/${clusterId}/objects/${kind}/apply`, { object })



// 命名空间资源限制（LimitRange 默认值 + ResourceQuota 总量；创建才生效）

export interface NsLimitStatus {

  namespace: string; limitrange_installed: boolean; quota_installed: boolean

  limitrange_yaml: string; quota_yaml: string

  others: { limitrange: string[]; resourcequota: string[] }; hint: string

}

export const getNsLimitStatus = (clusterId: number, namespace: string) =>

  http.get<NsLimitStatus>('/resource-governance/ns-limit/status', { params: { cluster_id: clusterId, namespace } })

export const previewNsLimit = (data: Payload) =>

  http.post<Payload>('/resource-governance/ns-limit/preview', data)

export const applyNsLimit = (data: Payload) =>

  http.post<Payload>('/resource-governance/ns-limit/apply', data)

export const deleteNsLimit = (data: Payload) =>

  http.post<Payload>('/resource-governance/ns-limit/delete', data)



// ============ 工作负载管控表（R1）============

export interface ResourceGovernanceEntry {

  id: number

  cluster_id: number

  namespace: string

  workload_kind: string

  workload_name: string

  demand_replicas: number

  limit_replicas: number

  cpu_request: string

  cpu_limit: string

  memory_request: string

  memory_limit: string

  jvm_xms: string

  jvm_xmx: string

  new_service_exempt: boolean

  exempt_start: string | null

  exempt_end: string | null

  remark: string

  created_at: string

  updated_at: string

}

export interface CtlBatchResultItem {

  id: number

  cluster_id?: number

  namespace: string

  kind?: string

  name: string

  target_replicas?: number

  success: boolean

  message: string

}

export const getResourceGovernanceEntries = (params?: { cluster_id?: number; namespace?: string; workload_kind?: string; workload_name?: string }) =>

  http.get<ResourceGovernanceEntry[]>('/resource-governance/ctl', { params })

export const createResourceGovernanceEntry = (data: Payload) =>

  http.post<ResourceGovernanceEntry>('/resource-governance/ctl', data)

export const updateResourceGovernanceEntry = (id: number, data: Payload) =>

  http.put<ResourceGovernanceEntry>(`/resource-governance/ctl/${id}`, data)

export const deleteResourceGovernanceEntry = (id: number) =>

  http.delete(`/resource-governance/ctl/${id}`)

export const batchScaleResourceGovernance = (data: { cluster_id?: number; namespace?: string; workload_ids?: number[]; force?: boolean }) =>

  http.post<CtlBatchResultItem[]>('/resource-governance/ctl/batch-scale', data)

export const batchRestartResourceGovernance = (data: { cluster_id?: number; namespace?: string; workload_ids?: number[] }) =>

  http.post<CtlBatchResultItem[]>('/resource-governance/ctl/batch-restart', data)



export const updateWorkloadImage = (clusterId: number, kind: string, namespace: string, name: string, data: Payload) =>

  http.post<{ container: string; old_image: string; new_image: string }>(`/resources/clusters/${clusterId}/workloads/${kind}/${namespace}/${name}/image`, data)



// 镜像仓库标签（R3）：Docker Registry v2（Harbor/ACR/SWR）

export interface RegistryTags { host: string; repository: string; current_tag: string; tags: string[]; total: number }

export const getRegistryTags = (image: string, limit = 100, ctx?: { cluster_id?: number; namespace?: string; kind?: string; name?: string }) =>

  http.get<RegistryTags>('/resources/registry/tags', { params: { image, limit, ...(ctx || {}) } })



// 集群监控（Prometheus 即时查询）

export interface MonitoringMetric { metric: string; label: string; unit: string; scope: string }

export interface MonitoringItem { metric: Record<string, string>; value: number | null }

export const getMonitoringMetrics = () => http.get<MonitoringMetric[]>('/monitoring/metrics')

export const getClusterMetric = (clusterId: number, metric: string, filters?: { namespace?: string; pod?: string; container?: string }) =>

  http.get<{ metric: string; label: string; unit: string; items: MonitoringItem[] }>(

    `/monitoring/clusters/${clusterId}/metrics/${metric}`, { params: filters })



// 趋势曲线（range）：Netdata 式

export interface RangeSeries { metric: Record<string, string>; values: [number, number][] }

export const getClusterMetricRange = (clusterId: number, metric: string, minutes = 30, step = 60, filters?: { namespace?: string; pod?: string; container?: string }) =>

  http.get<{ metric: string; label: string; unit: string; series: RangeSeries[] }>(

    `/monitoring/clusters/${clusterId}/metrics/${metric}/range`, { params: { minutes, step, ...filters } })

export const getClusterContainers = (clusterId: number, namespace = '') =>

  http.get<{ containers: string[] }>(`/monitoring/clusters/${clusterId}/containers`, { params: { namespace } })

export const getClusterRange = (clusterId: number, promql: string, minutes = 30, step = 60) =>

  http.get<{ series: RangeSeries[] }>(`/monitoring/clusters/${clusterId}/range`, { params: { promql, minutes, step } })



export interface AggLogPod { pod: string; phase: string; success: boolean; logs: string; error: string }

export const getWorkloadLogs = (clusterId: number, namespace: string, kind: string, name: string, params?: { container?: string; tail?: number; previous?: boolean }) =>

  http.get<{ kind: string; name: string; tail: number; previous: boolean; pods: AggLogPod[] }>(

    `/resources/clusters/${clusterId}/namespaces/${namespace}/workloads/${kind}/${name}/logs`, { params })

