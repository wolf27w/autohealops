// 项目工作台：同一页面壳 + 按角色（manager / operate / read）装配模块
// 角色不再拆三个页面，模块顺序与可见性由 ROLE_MODULES 决定
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, Card, Col, Empty, Row, Space, Spin, Statistic, Table, Tag, Typography, theme } from 'antd'
import { useNavigate } from 'react-router-dom'
import { useProject, projectPathPrefix } from '../components/ProjectContext'
import { EmptyState, PageHeader } from '../components/ui'
import {
  getAlertsPaged, getApprovalSummary, getProjectApps, getProjectHosts, getProjectResources, getTickets, listApprovalCenter,
} from '../services/api'
import { listRuns, type Run } from '../services/runApi'
import type {
  Alert, ApprovalListItem, ProjectAppBinding, ProjectHostBinding, ProjectResources, Ticket,
} from '../types'
import { getCurrentUser } from '../utils/auth'
const PENDING_APPROVAL = new Set(['pending', 'approved', 'executing', 'failed'])
const PENDING_TICKET = new Set(['open', 'processing', 'pending', 'in_progress', 'pending_approval'])

type WorkspaceRole = 'manager' | 'operate' | 'read'
type WorkspaceModule = 'coverage' | 'alerts' | 'runs' | 'queues' | 'adminTools' | 'requestHelp'

// 角色 → 模块配置（唯一差异来源）
const ROLE_MODULES: Record<WorkspaceRole, WorkspaceModule[]> = {
  manager: ['coverage', 'alerts', 'runs', 'queues', 'adminTools'],
  operate: ['coverage', 'alerts', 'runs', 'queues'],
  read: ['coverage', 'alerts', 'runs', 'requestHelp'],
}

const ROLE_META: Record<WorkspaceRole, { label: string; color: string }> = {
  manager: { label: '项目管理员', color: 'blue' },
  operate: { label: '运维成员', color: 'cyan' },
  read: { label: '只读成员', color: 'default' },
}

interface TodoItem {
  key: string
  kind: 'approval' | 'ticket'
  code: string
  title: string
  status: string
  createdAt: string
}

const STATUS_LABEL: Record<string, { label: string; color: string }> = {
  pending: { label: '待审批', color: 'gold' },
  approved: { label: '已通过', color: 'blue' },
  executing: { label: '执行中', color: 'processing' },
  failed: { label: '执行失败', color: 'volcano' },
  open: { label: '待受理', color: 'gold' },
  processing: { label: '处理中', color: 'processing' },
  in_progress: { label: '处理中', color: 'processing' },
  pending_approval: { label: '待审批', color: 'gold' },
}

const SEVERITY_COLOR: Record<string, string> = {
  critical: 'red',
  high: 'volcano',
  medium: 'orange',
  low: 'blue',
}

const OUTCOME_LABEL: Record<string, { label: string; color: string }> = {
  healed: { label: '已自愈', color: 'green' },
  recovered: { label: '已恢复', color: 'cyan' },
  awaiting_approval: { label: '待审批', color: 'gold' },
  ticketed: { label: '已转工单', color: 'purple' },
  manual_required: { label: '需人工', color: 'volcano' },
  diagnosis_failed: { label: '诊断失败', color: 'red' },
  in_progress: { label: '诊断中', color: 'processing' },
}

const SECTION_STYLE = { marginBottom: 12, boxShadow: 'none' } as const

function formatClock(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
}

export default function ProjectWorkspace() {
  const navigate = useNavigate()
  const { token } = theme.useToken()
  const { activeProject, activeProjectId, setViewMode } = useProject()
  const me = getCurrentUser()
  const username = me?.username || ''
  const isPlatformAdmin = me?.role === 'admin'
  const projectRole = activeProject?.my_role

  // 角色判定：平台管理员按 manager 处理；其余按项目角色，未知一律 read
  const role: WorkspaceRole = isPlatformAdmin
    ? 'manager'
    : projectRole === 'manager'
      ? 'manager'
      : projectRole === 'operate'
        ? 'operate'
        : 'read'
  const readOnly = role === 'read'
  const modules = ROLE_MODULES[role]
  const roleMeta = ROLE_META[role]

  const [loading, setLoading] = useState(false)
  const [lastUpdated, setLastUpdated] = useState('')
  const [resources, setResources] = useState<ProjectResources | null>(null)
  const [hosts, setHosts] = useState<ProjectHostBinding[]>([])
  const [apps, setApps] = useState<ProjectAppBinding[]>([])
  const [approvals, setApprovals] = useState<ApprovalListItem[]>([])
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [activeAlerts, setActiveAlerts] = useState<Alert[]>([])
  const [activeAlertTotal, setActiveAlertTotal] = useState(0)
  const [recentRuns, setRecentRuns] = useState<Run[]>([])
  const [pendingTotal, setPendingTotal] = useState<number | null>(null)
  // 项目待认领自动单（2026-12-12）
  const [claimable, setClaimable] = useState<Ticket[]>([])

  useEffect(() => {
    if (!activeProjectId) {
      setResources(null)
      setHosts([])
      setApps([])
      setApprovals([])
      setTickets([])
      setActiveAlerts([])
      setActiveAlertTotal(0)
      setRecentRuns([])
      setPendingTotal(null)
      setClaimable([])
      setLastUpdated('')
      return
    }
    let alive = true
    setLoading(true)
    Promise.all([
      getProjectResources(activeProjectId).catch(() => null),
      getProjectHosts(activeProjectId).catch(() => []),
      getProjectApps(activeProjectId).catch(() => []),
      listApprovalCenter({ project_id: activeProjectId, page: 1, page_size: 50 }).catch(() => ({ items: [] })),
      getTickets({ page: 1, page_size: 50 }).catch(() => ({ items: [] })),
      getAlertsPaged({ status: 'active', project_id: activeProjectId, page: 1, page_size: 5 }).catch(() => ({ items: [], total: 0 })),
      listRuns({ project_id: activeProjectId, page: 1, page_size: 5 }).catch(() => ({ items: [], total: 0 })),
      getApprovalSummary({ project_id: activeProjectId }).catch(() => null),
      // 只读成员没有待认领处理权限，不发起 unassigned 请求
      readOnly
        ? Promise.resolve({ items: [] as Ticket[] })
        : getTickets({ page: 1, page_size: 20, unassigned: 1 }).catch(() => ({ items: [] })),
    ]).then(([res, hostList, appList, appRes, tktRes, alertRes, runRes, sumRes, claimRes]) => {
      if (!alive) return
      setResources(res)
      setHosts(Array.isArray(hostList) ? hostList : [])
      setApps(Array.isArray(appList) ? appList : [])
      setApprovals(appRes?.items || [])
      setTickets(tktRes?.items || [])
      setActiveAlerts(alertRes?.items || [])
      setActiveAlertTotal(alertRes?.total ?? (alertRes?.items?.length || 0))
      setRecentRuns(runRes?.items || [])
      setPendingTotal(sumRes ? sumRes.pending : null)
      setClaimable(claimRes?.items || [])
    }).finally(() => {
      if (alive) {
        setLoading(false)
        setLastUpdated(formatClock())
      }
    })
    return () => { alive = false }
  }, [activeProjectId, readOnly])

  const clusterCount = useMemo(() => {
    const ids = new Set<number>()
    ;(resources?.cluster_ns || []).forEach((c) => ids.add(c.cluster_id))
    return ids.size
  }, [resources])

  const dbCount = (resources?.db || []).length
  const hostCount = hosts.length
  const appCount = apps.length

  // 个人待办汇总（本项目未完成审批 + 与自己相关的未完成工单）
  const myTodos: TodoItem[] = useMemo(() => {
    const pendingApps: TodoItem[] = approvals
      .filter((a) => PENDING_APPROVAL.has(a.status))
      .map((a) => ({
        key: `a-${a.id}`,
        kind: 'approval',
        code: `AP-${a.id}`,
        title: a.action || `审批 #${a.id}`,
        status: a.status,
        createdAt: a.created_at || '',
      }))

    const pendingTkts: TodoItem[] = tickets
      .filter((t) => {
        if (!PENDING_TICKET.has(t.status)) return false
        if (isPlatformAdmin) return true
        return t.assignee_name === username || t.creator_name === username
      })
      .map((t) => ({
        key: `t-${t.id}`,
        kind: 'ticket',
        code: t.ticket_no || `TK-${t.id}`,
        title: t.title || `工单 #${t.id}`,
        status: t.status,
        createdAt: t.created_at || '',
      }))

    return [...pendingApps, ...pendingTkts].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  }, [approvals, tickets, isPlatformAdmin, username])

  // 待认领自动单（系统转人工、还没人接）
  const claimTodos: TodoItem[] = useMemo(() => claimable.map((t) => ({
    key: `c-${t.id}`,
    kind: 'ticket' as const,
    code: t.ticket_no || `TK-${t.id}`,
    title: `[待认领] ${t.title || `工单 #${t.id}`}`,
    status: t.status,
    createdAt: t.created_at || '',
  })), [claimable])

  // 队列：manager 合并「待我审批 + 待认领 + 我提交/处理中」；operate 仅与自己相关
  const queueItems = useMemo(() => {
    const merged = role === 'manager' ? [...claimTodos, ...myTodos] : myTodos
    const seen = new Set<string>()
    return merged.filter((item) => {
      if (seen.has(item.code)) return false
      seen.add(item.code)
      return true
    }).slice(0, 10)
  }, [role, claimTodos, myTodos])

  if (!activeProjectId) {
    return (
      <EmptyState
        title="请选择一个项目"
        description="从「项目管理」进入项目后，这里会显示项目资源、告警、诊断与待办。"
      />
    )
  }

  const coverageItems = [
    // B3：项目内集群入口带 /p/:id 前缀，刷新/分享不丢项目上下文
    { key: 'cluster', title: '授权集群', value: clusterCount, path: `${projectPathPrefix(activeProjectId)}/clusters` },
    { key: 'db', title: '授权数据库', value: dbCount, path: '/resources/databases' },
    { key: 'host', title: '授权虚拟机', value: hostCount, path: '/resources/hosts' },
    { key: 'app', title: '授权应用', value: appCount, path: '/resources/applications' },
  ]

  const renderModule = (module: WorkspaceModule): ReactNode => {
    switch (module) {
      case 'coverage':
        return (
          <Row gutter={[12, 12]} style={{ marginBottom: 12 }} key="coverage">
            {coverageItems.map((item) => (
              <Col xs={12} sm={6} key={item.key}>
                <Card
                  size="small"
                  onClick={readOnly ? undefined : () => navigate(item.path)}
                  style={{ height: '100%', boxShadow: 'none', cursor: readOnly ? 'default' : 'pointer' }}
                >
                  <Statistic
                    title={item.title}
                    value={item.value}
                    valueStyle={{ fontVariantNumeric: 'tabular-nums' }}
                  />
                </Card>
              </Col>
            ))}
          </Row>
        )

      case 'alerts':
        return (
          <Card
            key="alerts"
            size="small"
            style={SECTION_STYLE}
            title={`本项目活跃告警（${activeAlertTotal}）`}
            extra={<Button size="small" type="link" onClick={() => navigate('/alerts/handling')}>全部告警</Button>}
          >
            <Table<Alert>
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={activeAlerts}
              locale={{ emptyText: '当前无活跃告警' }}
              columns={[
                {
                  title: '级别', dataIndex: 'severity', width: 76,
                  render: (v: string) => <Tag color={SEVERITY_COLOR[v] || 'default'}>{v}</Tag>,
                },
                { title: '资源', dataIndex: 'resource_name', ellipsis: true },
                { title: '故障类型', dataIndex: 'fault_type', width: 140, ellipsis: true },
                {
                  title: '操作', key: 'op', width: 68,
                  render: () => (
                    <Button size="small" type="link" onClick={() => navigate('/alerts/handling')}>
                      {readOnly ? '查看' : '处理'}
                    </Button>
                  ),
                },
              ]}
            />
          </Card>
        )

      case 'runs':
        return (
          <Card
            key="runs"
            size="small"
            style={SECTION_STYLE}
            title="最近诊断记录"
            extra={<Button size="small" type="link" onClick={() => navigate('/diagnose/insights')}>全部诊断</Button>}
          >
            <Table<Run>
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={recentRuns}
              locale={{ emptyText: '暂无诊断记录' }}
              columns={[
                {
                  title: '对象', key: 'obj', ellipsis: true,
                  render: (_: unknown, r: Run) => r.object_name || r.title || `Run #${r.id}`,
                },
                {
                  title: '结论/状态', key: 'outcome', width: 100,
                  render: (_: unknown, r: Run) => {
                    const m = OUTCOME_LABEL[r.outcome || ''] || { label: r.status || '-', color: 'default' }
                    return <Tag color={m.color}>{m.label}</Tag>
                  },
                },
                {
                  title: '操作', key: 'op', width: 68,
                  render: (_: unknown, r: Run) => (
                    <Button size="small" type="link" onClick={() => navigate(`/runs/${r.id}`)}>详情</Button>
                  ),
                },
              ]}
            />
          </Card>
        )

      case 'queues':
        return (
          <Card
            key="queues"
            size="small"
            style={SECTION_STYLE}
            title={role === 'manager'
              ? `待办队列（待我审批 ${pendingTotal ?? 0} · 待认领 ${claimTodos.length} · 我提交/处理中 ${myTodos.length}）`
              : `我的待办（${myTodos.length}）`}
            extra={<Button size="small" type="link" onClick={() => navigate('/approvals')}>全部处理</Button>}
          >
            <Table<TodoItem>
              rowKey="key"
              size="small"
              pagination={false}
              dataSource={queueItems}
              locale={{ emptyText: '当前没有待处理的工单或审批' }}
              columns={[
                { title: '单号', dataIndex: 'code', width: 130 },
                {
                  title: '类型', dataIndex: 'kind', width: 95,
                  render: (v: string) => (
                    <Tag color={v === 'approval' ? 'blue' : 'purple'}>
                      {v === 'approval' ? '审批单' : '系统工单'}
                    </Tag>
                  ),
                },
                { title: '事项', dataIndex: 'title', ellipsis: true },
                {
                  title: '状态', dataIndex: 'status', width: 95,
                  render: (v: string) => {
                    const m = STATUS_LABEL[v] || { label: v, color: 'default' }
                    return <Tag color={m.color}>{m.label}</Tag>
                  },
                },
                { title: '时间', dataIndex: 'createdAt', width: 170 },
                {
                  title: '操作', key: 'op', width: 80,
                  render: () => (
                    <Button size="small" type="link" onClick={() => navigate('/approvals')}>去处理</Button>
                  ),
                },
              ]}
            />
          </Card>
        )

      case 'adminTools':
        return (
          <Card key="adminTools" size="small" style={SECTION_STYLE} title="管理员工具">
            <Space wrap size={8}>
              <Button size="small" onClick={() => navigate('/projects/members')}>成员管理</Button>
              <Button size="small" onClick={() => navigate('/approvals')}>工单与审批</Button>
              <Button size="small" onClick={() => navigate('/resources/db-sync')}>数据库同步</Button>
              <Button size="small" onClick={() => navigate('/resources/vm-apps')}>虚拟机应用</Button>
              <Button size="small" onClick={() => navigate('/code-security')}>代码与安全</Button>
              <Button size="small" onClick={() => navigate('/alerts/on-duty')}>项目排班</Button>
            </Space>
          </Card>
        )

      case 'requestHelp':
        return (
          <Card key="requestHelp" size="small" style={SECTION_STYLE} title="需要变更或处理？">
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              <Typography.Text type="secondary">
                只读成员仅可查看。如需变更资源、处理告警或申请权限，请提交工单，由项目管理员跟进。
              </Typography.Text>
              <Space wrap size={8}>
                <Button size="small" type="primary" onClick={() => navigate('/approvals')}>提交工单</Button>
                <Button size="small" onClick={() => navigate('/approvals')}>查看申请记录</Button>
              </Space>
            </Space>
          </Card>
        )

      default:
        return null
    }
  }

  return (
    <Spin spinning={loading}>
      {isPlatformAdmin && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '6px 12px',
            marginBottom: 12,
            fontSize: 12,
            background: token.colorInfoBg,
            border: `1px solid ${token.colorInfoBorder}`,
            borderRadius: token.borderRadius,
            color: token.colorTextSecondary,
          }}
        >
          <span>
            当前为项目视图，仅统计项目「{activeProject?.name || `#${activeProjectId}`}」内的授权资源、告警与诊断数据。
          </span>
          <Button
            size="small"
            type="link"
            style={{ padding: 0, height: 'auto', fontSize: 12 }}
            onClick={() => {
              setViewMode('platform')
              navigate('/dashboard')
            }}
          >
            返回平台总览
          </Button>
        </div>
      )}

      <PageHeader
        title={`项目：${activeProject?.name || `#${activeProjectId}`}`}
        roleTag={{ label: roleMeta.label, color: roleMeta.color }}
        subtitle={(
          <Space wrap size={8}>
            {activeAlertTotal > 0 ? (
              <Tag color="red" style={{ cursor: 'pointer' }} onClick={() => navigate('/alerts/handling')}>
                {activeAlertTotal} 条活跃告警
              </Tag>
            ) : (
              <Tag color="green">运行正常</Tag>
            )}
            <Typography.Text
              type="secondary"
              style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}
            >
              最后更新 {lastUpdated || '--:--:--'}
            </Typography.Text>
          </Space>
        )}
        extra={(
          <Space>
            <Button size="small" onClick={() => navigate('/diagnose/insights')}>查看诊断</Button>
            {role !== 'read' && (
              <Button type="primary" size="small" onClick={() => navigate('/approvals')}>
                工单与审批
              </Button>
            )}
          </Space>
        )}
      />

      {(modules.includes('alerts') || modules.includes('runs')) && (
        <Row gutter={[12, 12]} style={{ marginBottom: 0 }}>
          {modules.includes('alerts') && (
            <Col xs={24} lg={12}>{renderModule('alerts')}</Col>
          )}
          {modules.includes('runs') && (
            <Col xs={24} lg={12}>{renderModule('runs')}</Col>
          )}
        </Row>
      )}

      {modules.filter((m) => m !== 'alerts' && m !== 'runs').map((module) => renderModule(module))}

      <div style={{ marginTop: 12, fontSize: 12, color: token.colorTextSecondary }}>
        角色可见范围：read=查看资源/诊断/报告；operate=可诊断/操作；manager=可管理成员/审批。
      </div>
    </Spin>
  )
}
