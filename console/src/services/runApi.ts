// 故障处理 Run（R4）：接口层
// 注意：src/services/api.ts 的响应拦截器已把 AxiosResponse 解包为 body.data，
// 因此这里直接把返回值断言成业务类型，不再取 res.data.data。
import api from './api'

export type RunStatus = 'pending' | 'running' | 'resolved' | 'failed'
export type RunOutcome = 'in_progress' | 'healed' | 'recovered' | 'awaiting_approval' | 'ticketed' | 'manual_required' | 'diagnosis_failed'
export type RunSource = 'alert' | 'manual' | 'proactive' | 'inspection'
export type RunResourceType = 'auto' | 'k8s' | 'docker' | 'jar' | 'db' | 'node'
export type StepStatus = 'running' | 'done' | 'failed' | 'blocked'

/** Run 的处理步骤（后端可能放在 steps / agent_steps 两个字段名下） */
export interface AgentStep {
  id: number
  run_id: number
  seq: number
  agent?: string
  call_no?: number
  depth?: number
  status: StepStatus
  action?: string
  tool?: string
  result_summary?: string
  params?: unknown
  result?: unknown
  tokens?: number
  duration_ms?: number | null
  started_at?: string
  finished_at?: string
}

export interface Run {
  id: number
  title: string
  source: RunSource
  resource_type: RunResourceType | string
  object_name?: string
  target?: unknown
  status: RunStatus
  outcome?: RunOutcome
  outcome_reason?: string
  progress?: number
  confidence?: number
  conclusion?: string
  result?: unknown
  cause?: unknown
  action?: unknown
  alert_id?: number
  created_by?: string
  started_at?: string
  resolved_at?: string
  created_at: string
  updated_at?: string
  /** 详情接口返回的步骤列表 */
  steps?: AgentStep[]
  agent_steps?: AgentStep[]
  /** R5：当前用户在该 Run 上的追问会话 id */
  session_id?: number | null
}

/** 诊断会话消息（追问抽屉复用现有诊断助手消息结构） */
export interface RunMessage {
  id: number
  role: 'user' | 'assistant' | 'tool' | string
  content?: string
  tool_name?: string
  tool_args?: string
  tool_output?: string
  created_at?: string
}

export interface RunListResult {
  items: Run[]
  total: number
  page: number
  page_size: number
}

export interface RunListParams {
  status?: string
  source?: string
  resource_type?: string
  project_id?: number
  include_archived?: boolean
  page?: number
  page_size?: number
}

export interface CreateRunPayload {
  description: string
  resource_type: RunResourceType
  title?: string
  target?: string
}

export interface ResolveRunPayload {
  conclusion: string
  confidence?: number
  result?: unknown
  cause?: unknown
  action?: unknown
}

/** 拦截器已解包 data，这里统一做类型收敛 */
const unwrap = <T>(p: Promise<unknown>): Promise<T> => p as Promise<T>

export const listRuns = (params?: RunListParams) =>
  unwrap<RunListResult>(api.get('/runs', { params }))

export const getRun = (id: number | string) =>
  unwrap<Run>(api.get(`/runs/${id}`))

export const createRun = (data: CreateRunPayload) =>
  unwrap<Run>(api.post('/runs', data))

export const updateRunStep = (runId: number | string, stepId: number | string, data: { status: StepStatus; result_summary?: string }) =>
  unwrap<AgentStep>(api.patch(`/runs/${runId}/steps/${stepId}`, data))

export const resolveRun = (runId: number | string, data: ResolveRunPayload) =>
  unwrap<Run>(api.post(`/runs/${runId}/resolve`, data))

// ===== R5：报告内追问（复用诊断助手会话） =====

export const openRunSession = (runId: number | string) =>
  unwrap<{ session_id: number; reused: boolean }>(api.post(`/runs/${runId}/session`))

export const listSessionMessages = (sessionId: number | string) =>
  unwrap<RunMessage[]>(api.get(`/agent/sessions/${sessionId}/messages`))

export const sendSessionMessage = (sessionId: number | string, content: string) =>
  unwrap<{ diagnosing: boolean }>(api.post(`/agent/sessions/${sessionId}/messages`, { content }))

export const rerunRun = (runId: number | string) =>
  unwrap<Run>(api.post(`/runs/${runId}/rerun`))

export const rebuildRun = (runId: number | string, action: 'rolling_restart' | 'delete_pod') =>
  unwrap<{ approval_id: number; existed: boolean }>(api.post(`/runs/${runId}/rebuild`, { action }))

// ===== P5 / D4：调用树与诊断报告 =====

export interface TraceNode extends AgentStep {
  children: TraceNode[]
}

export interface RunTrace {
  run_id: number
  status: string
  summary: { steps: number; tokens: number; duration_ms: number }
  tree: TraceNode[]
}

export interface RunReport {
  run_id: number
  title: string
  resource_type: string
  object_name?: string
  status: string
  confidence: number
  root_cause: string
  evidence: { id: number; agent: string; source: string; summary: string; confidence: number; risk?: string }[]
  timeline: { seq: number; agent: string; action: string; status: string; duration_ms?: number; tokens?: number }[]
  gaps: { missing: string[]; score: number; recommendations: string[] }
  rollback: string[]
  markdown: string
}

export const getRunTrace = (id: number | string) => unwrap<RunTrace>(api.get(`/runs/${id}/trace`))
export const getRunReport = (id: number | string) => unwrap<RunReport>(api.get(`/runs/${id}/report`))
