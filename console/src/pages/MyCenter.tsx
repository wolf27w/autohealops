// 我的工作台：个人视角聚合「我的工单 / 我的审批 / 我的诊断」
// 只读页面：只做筛选与跳转查看，不提供审批/处理动作
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Alert, Button, Card, Empty, Space, Spin, Table, Tabs, Tag, Typography, theme } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { ReloadOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { getTickets, listApprovalCenter } from '../services/api'
import { listRuns, type Run } from '../services/runApi'
import type { ApprovalListItem, Ticket } from '../types'
import { getCurrentUser } from '../utils/auth'

const TICKET_STATUS: Record<string, { label: string; color: string }> = {
  open: { label: '待受理', color: 'gold' },
  processing: { label: '处理中', color: 'processing' },
  resolved: { label: '已解决', color: 'green' },
  closed: { label: '已关闭', color: 'default' },
}

const APPROVAL_STATUS: Record<string, { label: string; color: string }> = {
  pending: { label: '待审批', color: 'gold' },
  approved: { label: '已通过', color: 'blue' },
  executing: { label: '执行中', color: 'processing' },
  executed: { label: '已执行', color: 'green' },
  rejected: { label: '已拒绝', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
  failed: { label: '执行失败', color: 'volcano' },
}

const BIZ_LABEL: Record<string, string> = {
  alert_repair: '告警修复',
  db_change: '数据库变更',
  k8s_change: 'K8s 变更',
  vm_change: '主机变更',
  ticket: '工单处理',
  app_release: '应用发布',
}

const RUN_OUTCOME: Record<string, { label: string; color: string }> = {
  in_progress: { label: '诊断中', color: 'processing' },
  healed: { label: '已治愈', color: 'green' },
  recovered: { label: '已恢复', color: 'cyan' },
  awaiting_approval: { label: '待审批', color: 'gold' },
  ticketed: { label: '已转工单', color: 'purple' },
  manual_required: { label: '需人工', color: 'volcano' },
  diagnosis_failed: { label: '诊断失败', color: 'red' },
}

const RUN_STATUS: Record<string, { label: string; color: string }> = {
  pending: { label: '待处理', color: 'default' },
  running: { label: '处理中', color: 'processing' },
  resolved: { label: '已解决', color: 'green' },
  failed: { label: '失败', color: 'red' },
}

interface LoadState {
  loading: boolean
  error: string
}

const IDLE: LoadState = { loading: true, error: '' }

function fmtTime(s?: string | null): string {
  if (!s) return '-'
  const d = new Date(String(s).replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return String(s)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function errText(e: unknown): string {
  const data = (e as { response?: { data?: { message?: string; detail?: string } } })?.response?.data
  const msg = data?.message || data?.detail
  if (msg) return String(msg)
  if (e instanceof Error && e.message) return e.message
  return '加载失败，请稍后重试'
}

export default function MyCenter() {
  const navigate = useNavigate()
  const { token } = theme.useToken()
  const me = getCurrentUser()
  const username = me?.username || ''

  const [tickets, setTickets] = useState<Ticket[]>([])
  const [ticketState, setTicketState] = useState<LoadState>(IDLE)
  const [approvals, setApprovals] = useState<ApprovalListItem[]>([])
  const [approvalState, setApprovalState] = useState<LoadState>(IDLE)
  const [runs, setRuns] = useState<Run[]>([])
  const [runState, setRunState] = useState<LoadState>(IDLE)

  const loadTickets = useCallback(async () => {
    setTicketState({ loading: true, error: '' })
    try {
      const res = await getTickets({ page: 1, page_size: 50 })
      setTickets(res?.items || [])
      setTicketState({ loading: false, error: '' })
    } catch (e) {
      setTickets([])
      setTicketState({ loading: false, error: errText(e) })
    }
  }, [])

  const loadApprovals = useCallback(async () => {
    setApprovalState({ loading: true, error: '' })
    try {
      const res = await listApprovalCenter({ page: 1, page_size: 50 })
      setApprovals(res?.items || [])
      setApprovalState({ loading: false, error: '' })
    } catch (e) {
      setApprovals([])
      setApprovalState({ loading: false, error: errText(e) })
    }
  }, [])

  const loadRuns = useCallback(async () => {
    setRunState({ loading: true, error: '' })
    try {
      const res = await listRuns({ page: 1, page_size: 50 })
      setRuns(res?.items || [])
      setRunState({ loading: false, error: '' })
    } catch (e) {
      setRuns([])
      setRunState({ loading: false, error: errText(e) })
    }
  }, [])

  const reloadAll = useCallback(() => {
    loadTickets()
    loadApprovals()
    loadRuns()
  }, [loadTickets, loadApprovals, loadRuns])

  useEffect(() => {
    reloadAll()
  }, [reloadAll])

  // 工单：我创建的 + 我处理的
  const myTickets = useMemo(() => {
    if (!username) return []
    return tickets.filter((t) => t.creator_name === username || t.assignee_name === username)
  }, [tickets, username])

  // 审批：我发起的（接口查询参数不支持 requested_by，按返回结果前端筛选）
  const myApprovals = useMemo(() => {
    if (!username) return []
    return approvals.filter((a) => a.requested_by === username)
  }, [approvals, username])

  // 诊断：Run 带 created_by 时按当前用户过滤，否则展示全部并加说明
  const runView = useMemo(() => {
    const hasOwner = runs.some((r) => !!r.created_by)
    if (!hasOwner) return { rows: runs, unowned: true }
    if (!username) return { rows: [] as Run[], unowned: false }
    return { rows: runs.filter((r) => r.created_by === username), unowned: false }
  }, [runs, username])

  const withStates = (state: LoadState, empty: boolean, emptyText: string, content: ReactNode) => {
    if (state.loading) {
      return (
        <div style={{ padding: 48, textAlign: 'center' }}>
          <Spin />
        </div>
      )
    }
    if (state.error) {
      return (
        <Alert
          type="error"
          showIcon
          message="加载失败"
          description={state.error}
          action={<Button size="small" onClick={reloadAll}>重试</Button>}
        />
      )
    }
    if (empty) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={<span style={{ color: token.colorTextSecondary }}>{emptyText}</span>}
        />
      )
    }
    return content
  }

  const ticketColumns: ColumnsType<Ticket> = [
    {
      title: '单号',
      dataIndex: 'ticket_no',
      width: 180,
      render: (v: string | undefined, r) => v || `TK-${r.id}`,
    },
    {
      title: '标题',
      dataIndex: 'title',
      ellipsis: true,
      render: (v: string | undefined, r) => v || `工单 #${r.id}`,
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      render: (v: string) => {
        const meta = TICKET_STATUS[v]
        return <Tag color={meta?.color || 'default'}>{meta?.label || v || '-'}</Tag>
      },
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      width: 170,
      render: (v: string | undefined) => fmtTime(v),
    },
    {
      title: '操作',
      key: 'op',
      width: 80,
      render: (_: unknown, r) => (
        <Button type="link" size="small" style={{ padding: 0 }} onClick={() => navigate(`/alerts/tickets?id=${r.id}`)}>
          查看
        </Button>
      ),
    },
  ]

  const approvalColumns: ColumnsType<ApprovalListItem> = [
    {
      title: '单号',
      key: 'code',
      width: 140,
      render: (_: unknown, r) => `AP-${r.id}`,
    },
    {
      title: '事项',
      key: 'action',
      ellipsis: true,
      render: (_: unknown, r) => {
        if (r.action) return r.action
        if (r.biz_type) return BIZ_LABEL[r.biz_type] || r.biz_type
        return `审批 #${r.id}`
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      render: (v: string) => {
        const meta = APPROVAL_STATUS[v]
        return <Tag color={meta?.color || 'default'}>{meta?.label || v || '-'}</Tag>
      },
    },
    {
      title: '时间',
      dataIndex: 'created_at',
      width: 170,
      render: (v: string | null | undefined) => fmtTime(v),
    },
    {
      title: '操作',
      key: 'op',
      width: 80,
      render: () => (
        <Button type="link" size="small" style={{ padding: 0 }} onClick={() => navigate('/approvals')}>
          查看
        </Button>
      ),
    },
  ]

  const runColumns: ColumnsType<Run> = [
    {
      title: '对象',
      key: 'object',
      ellipsis: true,
      render: (_: unknown, r) => r.object_name || r.title || `诊断 #${r.id}`,
    },
    {
      title: '结论',
      key: 'outcome',
      width: 140,
      render: (_: unknown, r) => {
        const meta = (r.outcome && RUN_OUTCOME[r.outcome]) || RUN_STATUS[r.status]
        return <Tag color={meta?.color || 'default'}>{meta?.label || r.outcome || r.status || '-'}</Tag>
      },
    },
    {
      title: '时间',
      dataIndex: 'created_at',
      width: 170,
      render: (v: string | undefined) => fmtTime(v),
    },
    {
      title: '操作',
      key: 'op',
      width: 80,
      render: (_: unknown, r) => (
        <Button type="link" size="small" style={{ padding: 0 }} onClick={() => navigate(`/runs/${r.id}`)}>
          详情
        </Button>
      ),
    },
  ]

  const ticketEmpty = username ? '当前账号暂无相关工单' : '未获取到当前账号信息'
  const approvalEmpty = username ? '当前账号暂无发起的审批' : '未获取到当前账号信息'
  const runEmpty = username ? '当前账号暂无诊断记录' : '未获取到当前账号信息'

  const tableProps = {
    size: 'small' as const,
    rowKey: 'id',
    pagination: { pageSize: 10, showSizeChanger: false, hideOnSinglePage: true },
  }

  const items = [
    {
      key: 'tickets',
      label: '我的工单',
      children: withStates(
        ticketState,
        myTickets.length === 0,
        ticketEmpty,
        <Table<Ticket> {...tableProps} columns={ticketColumns} dataSource={myTickets} />,
      ),
    },
    {
      key: 'approvals',
      label: '我的审批',
      children: withStates(
        approvalState,
        myApprovals.length === 0,
        approvalEmpty,
        <Table<ApprovalListItem> {...tableProps} columns={approvalColumns} dataSource={myApprovals} />,
      ),
    },
    {
      key: 'runs',
      label: '我的诊断',
      children: withStates(
        runState,
        runView.rows.length === 0,
        runEmpty,
        <>
          {runView.unowned && (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message="诊断记录暂未记录发起人，以下展示全部记录"
            />
          )}
          <Table<Run> {...tableProps} columns={runColumns} dataSource={runView.rows} />
        </>,
      ),
    },
  ]

  const anyLoading = ticketState.loading || approvalState.loading || runState.loading

  return (
    <Card
      style={{ boxShadow: 'none' }}
      title={
        <Space size={12} wrap>
          <Typography.Title level={5} style={{ margin: 0 }}>我的工作台</Typography.Title>
          <Typography.Text style={{ color: token.colorTextSecondary, fontWeight: 400 }}>
            {username ? `当前账号：${username}` : '未获取到账号信息'}
          </Typography.Text>
        </Space>
      }
      extra={<Button icon={<ReloadOutlined />} loading={anyLoading} onClick={reloadAll}>刷新</Button>}
    >
      <Tabs items={items} />
    </Card>
  )
}
