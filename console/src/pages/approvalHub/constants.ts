import type { ApprovalListItem, Ticket } from '../../types'

export type KindFilter = '' | 'approval' | 'ticket' | 'db_approval'
export type ViewMode = 'all' | 'pending' | 'done' | 'rejected' | 'draft' | 'claim'

export interface UnifiedRow {
  rowKey: string
  kind: 'approval' | 'ticket'
  id: number
  code: string
  subType: string
  projectId?: number | null
  title: string
  actor: string
  status: string
  createdAt: string
  /** 后端提示：当前用户是否可审批（缺省时前端回退旧逻辑） */
  canDecide?: boolean
  rawApproval?: ApprovalListItem
  rawTicket?: Ticket
}

export const BIZ_LABEL: Record<string, string> = {
  alert_repair: '告警修复', db_change: '数据库', k8s_change: 'K8s',
  vm_change: '虚拟机', ticket: '工单', app_release: '发布', general: '其他',
}

export const STATUS_META: Record<string, { label: string; color: string }> = {
  pending: { label: '待审批', color: 'gold' },
  approved: { label: '已通过', color: 'blue' },
  executing: { label: '执行中', color: 'processing' },
  executed: { label: '已执行', color: 'green' },
  rejected: { label: '已拒绝', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
  failed: { label: '执行失败', color: 'volcano' },
  open: { label: '待受理', color: 'gold' },
  processing: { label: '处理中', color: 'processing' },
  resolved: { label: '已解决', color: 'green' },
  closed: { label: '已关闭', color: 'default' },
}

export const PENDING_SET = new Set(['pending', 'approved', 'executing', 'failed', 'open', 'processing'])
export const DONE_SET = new Set(['executed', 'resolved', 'closed'])

export function prettyJson(v: unknown): string {
  if (v === null || v === undefined || v === '') return '-'
  if (typeof v === 'string') {
    try { return JSON.stringify(JSON.parse(v), null, 2) } catch { return v }
  }
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}
