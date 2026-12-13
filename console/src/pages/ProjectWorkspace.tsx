// 项目工作台概览：当前项目已授权资源数量 + 实时健康（活跃告警/最近诊断） + 个人待办工单与审批汇总
import { useEffect, useMemo, useState } from 'react'
import { Button, Card, Col, Empty, Row, Space, Spin, Statistic, Table, Tag, Typography, theme } from 'antd'
import { useNavigate } from 'react-router-dom'
import { useProject } from '../components/ProjectContext'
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

export default function ProjectWorkspace() {
  const navigate = useNavigate()
  const { token } = theme.useToken()
  const { activeProject, activeProjectId, setViewMode } = useProject()
  const me = getCurrentUser()
  const username = me?.username || ''
  const isPlatformAdmin = me?.role === 'admin'
  // 普通用户只读态：平台管理员以外、项目角色为 read 时，仅可读取项目内信息（2026-12-12）
  const projectRole = activeProject?.my_role
  const readOnly = !isPlatformAdmin && projectRole === 'read'

  const [loading, setLoading] = useState(false)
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
      if (alive) setLoading(false)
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
  const hasAnyResource = clusterCount > 0 || dbCount > 0 || hostCount > 0 || appCount > 0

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

  if (!activeProjectId) {
    return (
      <Card>
        <Empty description="请在顶部选择一个项目查看授权资源与个人待办" />
      </Card>
    )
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
      <Card size="small" style={{ marginBottom: 12 }}>
        <Space style={{ width: '100%', justifyContent: 'space-between' }}>
          <Space>
            <Typography.Title level={5} style={{ margin: 0 }}>
              项目：{activeProject?.name || `#${activeProjectId}`}
            </Typography.Title>
            {activeAlertTotal > 0 ? (
              <Tag color="red" style={{ cursor: 'pointer' }} onClick={() => navigate('/alerts/handling')}>
                {activeAlertTotal} 条活跃告警
              </Tag>
            ) : (
              <Tag color="green">运行正常</Tag>
            )}
            <Tag color={projectRole === 'manager' ? 'blue' : 'default'} bordered={false}>
              {projectRole === 'manager' ? '项目管理员' : projectRole === 'operate' ? '运维成员' : '只读成员'}
            </Tag>
          </Space>
          <Space>
            <Button size="small" onClick={() => navigate('/diagnose/insights')}>查看诊断</Button>
            {readOnly ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>只读成员仅可查看</Typography.Text>
            ) : (
              <Button type="primary" size="small" onClick={() => navigate('/approvals')}>
                进入工单与审批
              </Button>
            )}
          </Space>
        </Space>
      </Card>

      {hasAnyResource && (
        <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
          {clusterCount > 0 && (
            <Col xs={12} sm={6}>
              <Card size="small" hoverable onClick={() => navigate('/clusters')}>
                <Statistic title="授权集群" value={clusterCount} />
              </Card>
            </Col>
          )}
          {dbCount > 0 && (
            <Col xs={12} sm={6}>
              <Card size="small" hoverable onClick={() => navigate('/resources/databases')}>
                <Statistic title="授权数据库" value={dbCount} />
              </Card>
            </Col>
          )}
          {hostCount > 0 && (
            <Col xs={12} sm={6}>
              <Card size="small" hoverable onClick={() => navigate('/resources/hosts')}>
                <Statistic title="授权虚拟机" value={hostCount} />
              </Card>
            </Col>
          )}
          {appCount > 0 && (
            <Col xs={12} sm={6}>
              <Card size="small" hoverable onClick={() => navigate('/resources/applications')}>
                <Statistic title="授权应用" value={appCount} />
              </Card>
            </Col>
          )}
        </Row>
      )}

      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={24} lg={12}>
          <Card
            size="small"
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
                    <Button size="small" type="link" onClick={() => navigate('/alerts/handling')}>查看</Button>
                  ),
                },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card
            size="small"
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
        </Col>
      </Row>

      {!readOnly && (
        <Card
          size="small"
          title={(
            <Space size={6}>
              <span>项目管理员工作区</span>
              <Tag color="blue" bordered={false}>manager</Tag>
            </Space>
          )}
          style={{ marginBottom: 12 }}
        >
          <Space wrap size={8}>
            <Button size="small" onClick={() => navigate('/projects/members')}>成员管理</Button>
            <Button size="small" onClick={() => navigate('/approvals')}>工单与审批</Button>
            <Button size="small" onClick={() => navigate('/resources/db-sync')}>数据库同步</Button>
            <Button size="small" onClick={() => navigate('/resources/vm-apps')}>虚拟机应用</Button>
            <Button size="small" onClick={() => navigate('/code-security')}>代码与安全</Button>
            <Button size="small" onClick={() => navigate('/alerts/on-duty')}>项目排班</Button>
          </Space>
        </Card>
      )}

      {readOnly ? (
        <Card
          size="small"
          title={(
            <Space size={6}>
              <span>工单与审批</span>
              <Tag color="default" bordered={false}>只读成员</Tag>
            </Space>
          )}
        >
          <Typography.Text type="secondary">只读成员：工单处理与审批由项目管理员负责</Typography.Text>
        </Card>
      ) : (
        <Card
          size="small"
          title={(
            <Space size={6}>
              <span>{`我的待处理工单与审批（${(pendingTotal ?? 0) + claimTodos.length}）`}</span>
              {projectRole === 'manager' && <Tag color="blue" bordered={false}>项目管理员</Tag>}
            </Space>
          )}
          extra={<Button size="small" type="link" onClick={() => navigate('/approvals')}>全部处理</Button>}
        >
          <Table<TodoItem>
            rowKey="key"
            size="small"
            pagination={false}
            dataSource={[...claimTodos, ...myTodos].slice(0, 10)}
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
      )}

      <div style={{ marginTop: 12, fontSize: 12, color: token.colorTextSecondary }}>
        角色可见范围：read=查看资源/诊断/报告；operate=可诊断/操作；manager=可管理成员/审批。
      </div>
    </Spin>
  )
}
