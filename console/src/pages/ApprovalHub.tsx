// 统一工单与审批工作台（单表合并）：统计概览 + 审批单 & 系统工单统一列表 + 草稿箱 + 统一发起入口
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Button, Card, Col, Descriptions, Divider, Drawer, Input, List, Modal, Popconfirm, Row, Segmented, Select, Space, Statistic, Tag, message,
} from 'antd'
import { DataTable, FilterBar, PageHeader } from '../components/ui'
import type { ApprovalSummary } from '../services/api'
import type { ColumnsType } from 'antd/es/table'
import api, {
  addTicketComment, approveDbApproval, assignTicket, cancelApproval, decideApproval, executeApproval, getApprovalDetail, getApprovalSummary, getProjectUsers, getTicket, getTickets, getUsers,
  listApprovalCenter, listApprovalProjects, rejectDbApproval, updateTicket, getRequests,
} from '../services/api'
import type {
  ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief, Ticket, TicketDetail,
} from '../types'
import { getCurrentUser, isAdmin } from '../utils/auth'
import { useProject } from '../components/ProjectContext'
import UnifiedApplyModal, {
  loadApprovalDrafts, saveApprovalDrafts, type ApprovalDraft,
} from '../components/UnifiedApplyModal'

type KindFilter = '' | 'approval' | 'ticket' | 'db_approval'
type ViewMode = 'all' | 'pending' | 'done' | 'rejected' | 'draft' | 'claim'

interface UnifiedRow {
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

const BIZ_LABEL: Record<string, string> = {
  alert_repair: '告警修复', db_change: '数据库', k8s_change: 'K8s',
  vm_change: '虚拟机', ticket: '工单', app_release: '发布', general: '其他',
}

const STATUS_META: Record<string, { label: string; color: string }> = {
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

const PENDING_SET = new Set(['pending', 'approved', 'executing', 'failed', 'open', 'processing'])
const DONE_SET = new Set(['executed', 'resolved', 'closed'])

function prettyJson(v: unknown): string {
  if (v === null || v === undefined || v === '') return '-'
  if (typeof v === 'string') {
    try { return JSON.stringify(JSON.parse(v), null, 2) } catch { return v }
  }
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}

export default function ApprovalHub() {
  const admin = isAdmin()
  const username = getCurrentUser().username || ''
  const { viewMode: projectViewMode, activeProjectId } = useProject()
  const [loading, setLoading] = useState(false)
  const [approvals, setApprovals] = useState<ApprovalListItem[]>([])
  const [summary, setSummary] = useState<ApprovalSummary | null>(null)
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [projects, setProjects] = useState<ApprovalProjectBrief[]>([])

  const [viewMode, setViewMode] = useState<ViewMode>('pending')
  const [year, setYear] = useState<number>(() => new Date().getFullYear())
  const [kindFilter, setKindFilter] = useState<KindFilter>('')
  // 数据库审核单（并入本页，替代原「待办中心」）
  const [dbRows, setDbRows] = useState<{ id: number; code: string; title: string; status: string; status_label: string; actor: string; created_at: string; link: string }[]>([])
  const [dbLoading, setDbLoading] = useState(false)
  const [dbActing, setDbActing] = useState<number | null>(null)
  const [dbRejectModal, setDbRejectModal] = useState<{ id: number; code: string } | null>(null)
  const [dbRejectReason, setDbRejectReason] = useState('')
  const [dbRejecting, setDbRejecting] = useState(false)
  const [projectId, setProjectId] = useState<number | undefined>()

  const [applyOpen, setApplyOpen] = useState(false)
  const [drafts, setDrafts] = useState<ApprovalDraft[]>(() => loadApprovalDrafts())
  const [editingDraft, setEditingDraft] = useState<ApprovalDraft | null>(null)

  const [detailKind, setDetailKind] = useState<'approval' | 'ticket' | null>(null)
  const [approvalDetail, setApprovalDetail] = useState<ApprovalDetailData | null>(null)
  const [ticketDetail, setTicketDetail] = useState<TicketDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  const [decideModal, setDecideModal] = useState<{ id: number; action: 'approve' | 'reject' } | null>(null)
  const [decideComment, setDecideComment] = useState('')
  const [deciding, setDeciding] = useState(false)
  const [commentText, setCommentText] = useState('')
  const [commenting, setCommenting] = useState(false)
  const [assignModal, setAssignModal] = useState<{ kind: 'ticket' | 'approval'; id: number; code: string; projectId?: number | null } | null>(null)
  const [assignUsers, setAssignUsers] = useState<Array<{ id: number; username: string }>>([])
  const [assignUserId, setAssignUserId] = useState<number | undefined>()
  const [assigning, setAssigning] = useState(false)

  const openAssign = (kind: 'ticket' | 'approval', id: number, code: string, rowProjectId?: number | null) => {
    setAssignModal({ kind, id, code, projectId: rowProjectId })
    setAssignUserId(undefined)
    const pid = rowProjectId || (projectViewMode === 'project' ? activeProjectId : undefined)
    const req = pid
      ? getProjectUsers(pid).then((d) => {
          const arr = (d as unknown as Array<{ user_id?: number; id?: number; username?: string }>) || []
          return arr.map((u) => ({ id: Number(u.user_id ?? u.id), username: u.username || `User#${u.user_id ?? u.id}` })).filter((u) => u.id > 0)
        })
      : getUsers().then((d) => ((d as unknown as Array<{ id: number; username: string }>) || []).map((u) => ({ id: u.id, username: u.username })))
    req.then(setAssignUsers).catch(() => setAssignUsers([]))
  }

  const doAssign = async () => {
    if (!assignModal || !assignUserId) {
      message.warning('请选择要指派的成员')
      return
    }
    setAssigning(true)
    try {
      if (assignModal.kind === 'ticket') {
        await assignTicket(assignModal.id, assignUserId)
        message.success('工单已指派')
      } else {
        const picked = assignUsers.find((u) => u.id === assignUserId)
        await api.post(`/approvals/${assignModal.id}/transfer`, { to_username: picked?.username || String(assignUserId) })
        message.success(`已指派给 ${picked?.username || assignUserId}`)
      }
      setAssignModal(null)
      fetchAll()
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : '指派失败')
    } finally {
      setAssigning(false)
    }
  }

  const effectiveProjectId = projectViewMode === 'project' ? (activeProjectId ?? undefined) : projectId

  const fetchAll = useCallback(async () => {
    setLoading(true)
    try {
      const [appRes, tktRes, sumRes] = await Promise.all([
        listApprovalCenter({ page: 1, page_size: 100, project_id: effectiveProjectId }).catch(() => ({ items: [] })),
        getTickets({ page: 1, page_size: 100 }).catch(() => ({ items: [] })),
        getApprovalSummary({ project_id: effectiveProjectId, year }).catch(() => null),
      ])
      setApprovals(appRes.items || [])
      setSummary(sumRes)
      const rawTickets = tktRes.items || []
      setTickets(
        admin
          ? rawTickets
          : rawTickets.filter((t) => t.creator_name === username || t.assignee_name === username),
      )
    } finally {
      setLoading(false)
    }
  }, [effectiveProjectId, year, admin, username])

  useEffect(() => {
    listApprovalProjects().then((r) => setProjects(r || [])).catch(() => {})
  }, [])

  useEffect(() => { fetchAll() }, [fetchAll])

  const projectMap = useMemo(() => {
    const m = new Map<number, string>()
    projects.forEach((p) => m.set(p.id, p.name))
    return m
  }, [projects])

  const allRows: UnifiedRow[] = useMemo(() => {
    const appRows: UnifiedRow[] = approvals.filter((a) => a.status !== 'cancelled').map((a) => ({
      rowKey: `a-${a.id}`,
      kind: 'approval',
      id: a.id,
      code: `AP-${a.id}`,
      subType: BIZ_LABEL[a.biz_type || ''] || a.biz_type || '审批',
      projectId: a.project_id,
      title: a.action || `审批 #${a.id}`,
      actor: a.requested_by || '-',
      status: a.status,
      createdAt: a.created_at || '',
      canDecide: (a as ApprovalListItem & { can_decide?: boolean }).can_decide,
      rawApproval: a,
    }))
    const tktRows: UnifiedRow[] = tickets.map((t) => ({
      rowKey: `t-${t.id}`,
      kind: 'ticket',
      id: t.id,
      code: t.ticket_no || `TK-${t.id}`,
      subType: t.source === 'alert' ? '系统告警' : '人工工单',
      projectId: null,
      title: t.title || `工单 #${t.id}`,
      actor: t.assignee_name || t.creator_name || '-',
      status: t.status,
      createdAt: t.created_at || '',
      rawTicket: t,
    }))
    return [...appRows, ...tktRows].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  }, [approvals, tickets])

  const yearOptions = useMemo(() => {
    const cur = new Date().getFullYear()
    const set = new Set<number>([cur, cur - 1, cur - 2])
    allRows.forEach((r) => {
      const y = Number((r.createdAt || '').slice(0, 4))
      if (y >= 2020 && y <= 2100) set.add(y)
    })
    return Array.from(set).sort((a, b) => b - a)
  }, [allRows])

  const yearRows = useMemo(
    () => allRows.filter((r) => !year || (r.createdAt || '').startsWith(String(year))),
    [allRows, year],
  )

  // 按年统计（优先使用后端权威聚合口径，避免分页截断）
  const stats = useMemo(() => ({
    total: summary ? summary.total : yearRows.length,
    pending: summary ? summary.pending : yearRows.filter((r) => PENDING_SET.has(r.status)).length,
    done: summary ? summary.done : yearRows.filter((r) => DONE_SET.has(r.status)).length,
    rejected: summary ? summary.rejected : yearRows.filter((r) => r.status === 'rejected').length,
    approvalCount: summary ? summary.approval_count : yearRows.filter((r) => r.kind === 'approval').length,
    ticketCount: summary ? summary.ticket_count : yearRows.filter((r) => r.kind === 'ticket').length,
    claimCount: yearRows.filter((r) => r.kind === 'ticket' && r.status === 'open'
      && (r.rawTicket?.assignee_id ?? null) === null
      && (r.rawTicket?.assignee_scope || '') === 'project').length,
  }), [summary, yearRows])

  const fetchDbRows = useCallback(() => {
    setDbLoading(true)
    getRequests({ kind: 'db_approval', page_size: 100 })
      .then((d) => setDbRows((d?.items ?? []) as never))
      .catch(() => {})
      .finally(() => setDbLoading(false))
  }, [])

  useEffect(() => {
    if (kindFilter !== 'db_approval') return
    fetchDbRows()
  }, [kindFilter, fetchDbRows])

  const handleDbApprove = async (id: number) => {
    setDbActing(id)
    try {
      await approveDbApproval(id, { execute_mode: 'immediate' })
      message.success('已通过，变更将立即执行')
      fetchDbRows()
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : '操作失败')
    } finally {
      setDbActing(null)
    }
  }

  const handleDbRejectSubmit = async () => {
    if (!dbRejectModal) return
    setDbRejecting(true)
    try {
      await rejectDbApproval(dbRejectModal.id, dbRejectReason.trim())
      message.success('已驳回')
      setDbRejectModal(null)
      setDbRejectReason('')
      fetchDbRows()
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : '操作失败')
    } finally {
      setDbRejecting(false)
    }
  }

  const visibleRows = useMemo(() => {
    return yearRows.filter((r) => {
      if (kindFilter && r.kind !== kindFilter) return false
      if (viewMode === 'pending') return PENDING_SET.has(r.status)
      if (viewMode === 'done') return DONE_SET.has(r.status)
      if (viewMode === 'rejected') return r.status === 'rejected'
      if (viewMode === 'claim') {
        return r.kind === 'ticket' && r.status === 'open'
          && (r.rawTicket?.assignee_id ?? null) === null
          && (r.rawTicket?.assignee_scope || '') === 'project'
      }
      return true
    })
  }, [yearRows, kindFilter, viewMode])

  const openDetail = async (row: UnifiedRow) => {
    setDetailKind(row.kind)
    setApprovalDetail(null)
    setTicketDetail(null)
    setDetailLoading(true)
    try {
      if (row.kind === 'approval') {
        setApprovalDetail(await getApprovalDetail(row.id))
      } else {
        setTicketDetail(await getTicket(row.id))
      }
    } catch {
      message.error('加载详情失败')
    } finally {
      setDetailLoading(false)
    }
  }

  const handleDecideSubmit = async () => {
    if (!decideModal) return
    setDeciding(true)
    try {
      await decideApproval(decideModal.id, { action: decideModal.action, comment: decideComment.trim() })
      const isApprove = decideModal.action === 'approve'
      message.success(isApprove ? '已批准，正在自动执行...' : '已拒绝')
      setDecideModal(null)
      setDecideComment('')
      fetchAll()
      if (isApprove) {
        window.setTimeout(() => { void fetchAll() }, 1500)
        window.setTimeout(() => { void fetchAll() }, 4000)
      }
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : '操作失败')
    } finally {
      setDeciding(false)
    }
  }

  const handleTicketStatus = async (id: number, status: string, label: string) => {
    try {
      await updateTicket(id, { status })
      message.success(`工单已${label}`)
      fetchAll()
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : '状态更新失败')
    }
  }

  // 审批按钮显隐：优先用后端 can_decide；字段缺失（旧接口/缓存）时回退旧逻辑（非本人申请）
  const canDecideRow = (r: UnifiedRow) => (r.canDecide ?? (r.actor !== username))

  const columns: ColumnsType<UnifiedRow> = [
    { title: '单号', dataIndex: 'code', width: 130, responsive: ['md'] },
    {
      title: '来源', key: 'kind', width: 110, responsive: ['md'],
      render: (_: unknown, r: UnifiedRow) => (
        <Tag color={r.kind === 'approval' ? 'blue' : 'purple'}>
          {r.kind === 'approval' ? '审批单' : '系统工单'}
        </Tag>
      ),
    },
    {
      title: '分类 / 项目', key: 'sub', width: 170, responsive: ['lg'],
      render: (_: unknown, r: UnifiedRow) => (
        <Space size={4} wrap>
          <Tag>{r.subType}</Tag>
          {r.projectId && projectMap.get(r.projectId) ? <Tag color="geekblue">{projectMap.get(r.projectId)}</Tag> : null}
        </Space>
      ),
    },
    { title: '标题 / 申请说明', dataIndex: 'title', ellipsis: true },
    { title: '申请人 / 处理人', dataIndex: 'actor', width: 120, responsive: ['lg'] },
    {
      title: '状态', dataIndex: 'status', width: 100,
      render: (v: string) => {
        const m = STATUS_META[v] || { label: v, color: 'default' }
        return <Tag color={m.color}>{m.label}</Tag>
      },
    },
    { title: '创建时间', dataIndex: 'createdAt', width: 170, responsive: ['lg'] },
    {
      title: '操作', key: 'op', width: 220, fixed: 'right',
      render: (_: unknown, r: UnifiedRow) => (
        <Space size={4} wrap>
          <Button size="small" type="link" onClick={() => openDetail(r)}>详情</Button>
          {r.kind === 'approval' && r.status === 'pending' && canDecideRow(r) && (
            <Button size="small" type="primary" onClick={() => { setDecideComment(''); setDecideModal({ id: r.id, action: 'approve' }) }}>批准</Button>
          )}
          {r.kind === 'approval' && r.status === 'pending' && r.actor !== username && (
            <Button size="small" onClick={() => openAssign('approval', r.id, r.code, r.projectId)}>指派</Button>
          )}
          {r.kind === 'approval' && r.status === 'pending' && canDecideRow(r) && (
            <Button size="small" danger onClick={() => { setDecideComment(''); setDecideModal({ id: r.id, action: 'reject' }) }}>拒绝</Button>
          )}
          {r.kind === 'approval' && (r.status === 'approved' || r.status === 'failed') && (
            <Button size="small" type="primary" onClick={async () => { await executeApproval(r.id); message.success(r.status === 'failed' ? '已重新触发执行' : '已触发执行'); fetchAll() }}>
              {r.status === 'failed' ? '重新执行' : '执行'}
            </Button>
          )}
          {r.kind === 'approval' && r.status === 'pending' && r.actor === username && (
            <Button size="small" danger onClick={async () => { await cancelApproval(r.id, '申请人撤回'); message.success('已撤回关闭'); fetchAll() }}>
              撤回
            </Button>
          )}
          {r.kind === 'approval' && (r.status === 'failed' || r.status === 'executing') && (
            <Button size="small" danger onClick={async () => { await cancelApproval(r.id, r.status === 'failed' ? '删除失败单据' : '终止执行'); message.success(r.status === 'failed' ? '已删除' : '已终止'); fetchAll() }}>
              {r.status === 'failed' ? '删除' : '终止'}
            </Button>
          )}
          {r.kind === 'approval' && r.status === 'rejected' && (r.actor === username || admin) && (
            <Button size="small" danger onClick={async () => { await cancelApproval(r.id, '删除已驳回单据'); message.success('已删除'); fetchAll() }}>
              删除
            </Button>
          )}
          {r.kind === 'ticket' && (r.status === 'open' || r.status === 'pending') && (
            <Button size="small" type="primary" onClick={() => handleTicketStatus(r.id, 'processing', '受理')}>接单</Button>
          )}
          {r.kind === 'ticket' && r.status !== 'closed' && (
            <Button size="small" onClick={() => openAssign('ticket', r.id, r.code, r.projectId)}>指派</Button>
          )}
          {r.kind === 'ticket' && r.status !== 'resolved' && r.status !== 'closed' && (
            <Button size="small" onClick={() => handleTicketStatus(r.id, 'resolved', '解决')}>解决</Button>
          )}
          {r.kind === 'ticket' && r.status !== 'closed' && (
            <Button size="small" danger onClick={() => handleTicketStatus(r.id, 'closed', '关闭')}>关闭</Button>
          )}
        </Space>
      ),
    },
  ]

  return (
    <div>
      <PageHeader
        title="工单与审批"
        subtitle={`本年度共 ${stats.total} 条单据 · 待处理 ${stats.pending} · 已完成 ${stats.done} · 已拒绝 ${stats.rejected} · 草稿 ${drafts.length}`}
        roleTag={{ label: admin ? '管理员视图' : '成员视图', color: admin ? 'gold' : 'blue' }}
        extra={(
          <>
            <Button onClick={() => fetchAll()}>刷新</Button>
            <Button type="primary" onClick={() => { setEditingDraft(null); setApplyOpen(true) }}>
              {admin ? '新建工单' : '发起申请'}
            </Button>
          </>
        )}
      />

      {/* 统计概览卡片 */}
      <Row gutter={12} style={{ marginBottom: 12 }}>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" hoverable onClick={() => { setViewMode('all'); setKindFilter('') }}>
            <Statistic title="全部单据" value={stats.total} />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" hoverable onClick={() => setViewMode('pending')}>
            <Statistic title="未完成" value={stats.pending} valueStyle={{ color: '#faad14' }} />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" hoverable onClick={() => setViewMode('done')}>
            <Statistic title="已完成" value={stats.done} valueStyle={{ color: '#52c41a' }} />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" hoverable onClick={() => setViewMode('rejected')}>
            <Statistic title="已拒绝" value={stats.rejected} valueStyle={{ color: '#ff4d4f' }} />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" hoverable onClick={() => { setViewMode('all'); setKindFilter('approval') }}>
            <Statistic title="审批单" value={stats.approvalCount} valueStyle={{ color: '#1677ff' }} />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" hoverable onClick={() => { setViewMode('all'); setKindFilter('ticket') }}>
            <Statistic title="系统工单" value={stats.ticketCount} valueStyle={{ color: '#722ed1' }} />
          </Card>
        </Col>
      </Row>

      {/* 视图切换与筛选栏 */}
      <FilterBar
        extra={(
          <>
            <Select
              style={{ width: 100 }}
              value={year}
              onChange={(v) => setYear(v)}
              options={yearOptions.map((y) => ({ value: y, label: `${y} 年` }))}
            />
            <Select
              placeholder="全部来源" allowClear style={{ width: 130 }}
              value={kindFilter || undefined}
              onChange={(v) => setKindFilter((v as KindFilter) || '')}
              options={[
                { value: 'approval', label: '审批单' },
                { value: 'ticket', label: '系统工单' },
                { value: 'db_approval', label: '数据库审核' },
              ]}
            />
            {projectViewMode !== 'project' && (
              <Select
                placeholder="全部项目" allowClear style={{ width: 170 }}
                value={projectId}
                onChange={(v) => setProjectId(v)}
                options={projects.map((p) => ({ value: p.id, label: p.name }))}
              />
            )}
          </>
        )}
      >
        <Segmented
          value={viewMode}
          onChange={(v) => setViewMode(v as ViewMode)}
          options={[
            { label: '全部', value: 'all' },
            { label: `未完成 (${stats.pending})`, value: 'pending' },
            { label: `待认领 (${stats.claimCount})`, value: 'claim' },
            { label: `已完成 (${stats.done})`, value: 'done' },
            { label: `已拒绝 (${stats.rejected})`, value: 'rejected' },
            { label: `未提交 (${drafts.length})`, value: 'draft' },
          ]}
        />
      </FilterBar>

      {/* 单表列表 / 草稿箱 */}
      <Card size="small">
        {viewMode === 'draft' ? (
          <DataTable<ApprovalDraft>
            rowKey="id"
            dataSource={drafts}
            pagination={false}
            emptyTitle="暂无未提交草稿"
            emptyDescription="在发起申请时选择「暂存草稿」即可回到这里继续编辑"
            columns={[
              { title: '所属项目', dataIndex: 'project_name', width: 160, render: (v) => v || '-' },
              {
                title: '目标资源', dataIndex: 'kind', width: 120,
                render: (v: string) => ({ db: '数据库', vm: '虚拟机', k8s: 'K8s', other: '其他' }[v] || v),
              },
              {
                title: '申请说明', key: 'comment', ellipsis: true,
                render: (_: unknown, r: ApprovalDraft) => String(r.values?.comment || r.values?.other_title || r.values?.sql || r.values?.command || '-'),
              },
              { title: '暂存时间', dataIndex: 'updated_at', width: 180 },
              {
                title: '操作', key: 'op', width: 180,
                render: (_: unknown, r: ApprovalDraft) => (
                  <Space size={4}>
                    <Button size="small" type="primary" onClick={() => { setEditingDraft(r); setApplyOpen(true) }}>继续编辑</Button>
                    <Button
                      size="small" danger
                      onClick={() => {
                        const next = drafts.filter((d) => d.id !== r.id)
                        saveApprovalDrafts(next)
                        setDrafts(next)
                        message.success('草稿已删除')
                      }}
                    >删除</Button>
                  </Space>
                ),
              },
            ]}
          />
        ) : kindFilter === 'db_approval' ? (
          <DataTable
            rowKey="id"
            loading={dbLoading}
            dataSource={dbRows}
            emptyTitle="没有数据库审核单"
            emptyDescription="当前筛选下暂无待处理的数据库变更审核"
            columns={[
              { title: '单号', dataIndex: 'code', width: 110, responsive: ['md'] },
              { title: '内容', dataIndex: 'title', ellipsis: true },
              { title: '状态', dataIndex: 'status_label', width: 100 },
              { title: '申请人', dataIndex: 'actor', width: 120, responsive: ['lg'] },
              { title: '时间', dataIndex: 'created_at', width: 170, responsive: ['lg'], render: (v: string) => v ? v.slice(0, 19) : '-' },
              {
                title: '操作', width: 220,
                render: (_: unknown, r: { id: number; code: string; status: string; link: string }) => (
                  <Space size={4} wrap>
                    {r.status === 'pending' && (
                      <>
                        <Popconfirm
                          title="确认通过该数据库审核单？"
                          description="通过后将立即执行变更。"
                          okText="确认通过"
                          cancelText="取消"
                          onConfirm={() => handleDbApprove(r.id)}
                        >
                          <Button size="small" type="primary" loading={dbActing === r.id}>通过</Button>
                        </Popconfirm>
                        <Button
                          size="small" danger
                          onClick={() => { setDbRejectReason(''); setDbRejectModal({ id: r.id, code: r.code }) }}
                        >驳回</Button>
                      </>
                    )}
                    <a href={r.link}>{r.status === 'pending' ? '去处理' : '详情'}</a>
                  </Space>
                ),
              },
            ]}
          />
        ) : (
          <DataTable<UnifiedRow>
            rowKey="rowKey"
            loading={loading}
            columns={columns}
            dataSource={visibleRows}
            scroll={{ x: 1100 }}
            emptyTitle="当前筛选下暂无单据"
            emptyDescription="试试切换视图、年份或来源筛选"
            pagination={{ pageSize: 20, showSizeChanger: true, showTotal: (t) => `共 ${t} 条` }}
          />
        )}
      </Card>

      {/* 详情抽屉 */}
      <Drawer
        title={detailKind === 'approval' ? `审批详情 #${approvalDetail?.approval?.id ?? ''}` : `工单详情 ${ticketDetail?.ticket?.ticket_no ?? ''}`}
        open={detailKind !== null}
        onClose={() => setDetailKind(null)}
        width={620}
        loading={detailLoading}
      >
        {detailKind === 'approval' && approvalDetail?.approval && (
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label="类型">{BIZ_LABEL[approvalDetail.approval.biz_type || ''] || approvalDetail.approval.biz_type}</Descriptions.Item>
            <Descriptions.Item label="动作">{approvalDetail.approval.action || '-'}</Descriptions.Item>
            <Descriptions.Item label="状态">{STATUS_META[approvalDetail.approval.status]?.label || approvalDetail.approval.status}</Descriptions.Item>
            <Descriptions.Item label="申请人">{approvalDetail.approval.requested_by || '-'}</Descriptions.Item>
            <Descriptions.Item label="申请说明">{approvalDetail.approval.comments || '-'}</Descriptions.Item>
            <Descriptions.Item label="目标参数">
              <pre style={{ margin: 0, maxHeight: 220, overflow: 'auto', fontSize: 12 }}>{prettyJson(approvalDetail.approval.target)}</pre>
            </Descriptions.Item>
            <Descriptions.Item label="执行结果">
              <pre style={{ margin: 0, maxHeight: 220, overflow: 'auto', fontSize: 12 }}>{approvalDetail.approval.result || '-'}</pre>
            </Descriptions.Item>
          </Descriptions>
        )}
        {detailKind === 'ticket' && ticketDetail?.ticket && (
          <>
            <Descriptions column={1} bordered size="small">
              <Descriptions.Item label="工单号">{ticketDetail.ticket.ticket_no}</Descriptions.Item>
              <Descriptions.Item label="标题">{ticketDetail.ticket.title}</Descriptions.Item>
              <Descriptions.Item label="状态">{STATUS_META[ticketDetail.ticket.status]?.label || ticketDetail.ticket.status}</Descriptions.Item>
              <Descriptions.Item label="处理人">{ticketDetail.ticket.assignee_name || '-'}</Descriptions.Item>
              <Descriptions.Item label="描述">
                <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12 }}>{ticketDetail.ticket.description || '-'}</pre>
              </Descriptions.Item>
            </Descriptions>
            <Divider orientation="left" style={{ marginTop: 16, marginBottom: 8, fontSize: 13 }}>引用与处理记录</Divider>
            <List
              size="small"
              locale={{ emptyText: '暂无引用或处理记录' }}
              dataSource={ticketDetail.comments || []}
              renderItem={(c) => (
                <List.Item style={{ padding: '6px 0' }}>
                  <div style={{ width: '100%' }}>
                    <div style={{ fontSize: 12, color: 'var(--faint)', marginBottom: 2 }}>
                      <b>{c.username || '系统'}</b> · {c.created_at}
                      {c.type === 'action' && <Tag style={{ marginLeft: 6 }}>系统留痕</Tag>}
                    </div>
                    <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12 }}>{c.content}</pre>
                  </div>
                </List.Item>
              )}
            />
            {ticketDetail.ticket.status === 'open' && (
              <div style={{ marginTop: 12, color: 'var(--faint)', fontSize: 12 }}>
                请先点击「接单」受理该工单后，再添加引用或处理说明。
              </div>
            )}
            {ticketDetail.ticket.status === 'processing' && (
              <div style={{ marginTop: 12 }}>
                <Input.TextArea
                  rows={3}
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder="添加引用（如日志片段、诊断结论、关联单号）或处理说明..."
                />
                <div style={{ marginTop: 8, textAlign: 'right' }}>
                  <Button
                    type="primary"
                    size="small"
                    loading={commenting}
                    disabled={!commentText.trim()}
                    onClick={async () => {
                      const tid = ticketDetail.ticket.id
                      setCommenting(true)
                      try {
                        await addTicketComment(tid, commentText.trim())
                        setCommentText('')
                        setTicketDetail(await getTicket(tid))
                        message.success('已添加引用/处理说明')
                      } catch (e: unknown) {
                        message.error(e instanceof Error ? e.message : '添加失败')
                      } finally {
                        setCommenting(false)
                      }
                    }}
                  >
                    添加引用 / 留言
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Drawer>

      {/* 批准/拒绝弹窗 */}
      <Modal
        title={decideModal?.action === 'approve' ? '批准审批单' : '拒绝审批单'}
        open={decideModal !== null}
        onOk={handleDecideSubmit}
        onCancel={() => setDecideModal(null)}
        confirmLoading={deciding}
      >
        <Input.TextArea
          rows={3}
          value={decideComment}
          onChange={(e) => setDecideComment(e.target.value)}
          placeholder="填写审批意见（可选）"
        />
      </Modal>

      {/* 数据库审核单驳回弹窗 */}
      <Modal
        title={`驳回数据库审核单 ${dbRejectModal?.code || ''}`}
        open={dbRejectModal !== null}
        onOk={handleDbRejectSubmit}
        onCancel={() => setDbRejectModal(null)}
        confirmLoading={dbRejecting}
        okText="确认驳回"
        okButtonProps={{ danger: true }}
      >
        <Input.TextArea
          rows={3}
          value={dbRejectReason}
          onChange={(e) => setDbRejectReason(e.target.value)}
          placeholder="填写驳回理由（可选）"
        />
      </Modal>

      {/* 指派工单弹窗 */}
      <Modal
        title={`指派工单 ${assignModal?.code || ''}`}
        open={assignModal !== null}
        onOk={doAssign}
        onCancel={() => setAssignModal(null)}
        confirmLoading={assigning}
        okText="确认指派"
      >
        <Select
          showSearch
          optionFilterProp="label"
          style={{ width: '100%' }}
          placeholder={projectViewMode === 'project' ? '选择本项目下的成员' : '选择处理人'}
          value={assignUserId}
          onChange={(v) => setAssignUserId(v)}
          options={assignUsers.map((u) => ({ value: u.id, label: u.username }))}
        />
      </Modal>

      <UnifiedApplyModal
        open={applyOpen}
        projects={projects}
        defaultProjectId={effectiveProjectId}
        editingDraft={editingDraft}
        onClose={() => { setApplyOpen(false); setEditingDraft(null) }}
        onSuccess={() => fetchAll()}
        onDraftSaved={() => setDrafts(loadApprovalDrafts())}
      />
    </div>
  )
}
