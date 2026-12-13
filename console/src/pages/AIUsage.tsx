// AI 用量：概览（配额/模型/天/项目）+ 调用明细（ai_call_logs）+ 诊断归集（ai_usage_logs）
import { useEffect, useState } from 'react'
import { Card, Col, Progress, Row, Select, Space, Statistic, Table, Tabs, Tag, theme } from 'antd'
import AICallLogs from './AICallLogs'
import apiClient from '../services/http'
import { getAIUsageLogs, type AIUsageSummary } from '../services/api'
import { useProject } from '../components/ProjectContext'

interface UsageBucket { calls: number; tokens: number; cost: number }
interface ProjectMemberUsage { user_id: number | null; username: string; calls: number; tokens: number; cost: number }
interface ProjectScope {
  project_id: number
  name: string
  total: UsageBucket
  today: UsageBucket
  by_member: ProjectMemberUsage[]
}
type UsageSummaryWithProject = AIUsageSummary & { project_scope?: ProjectScope | null }

interface UsageLog {
  id: number
  kind: string
  scene: string
  model: string
  tokens_in: number
  tokens_out: number
  cost: number
  created_at: string
}

function Overview({ days }: { days: number }) {
  const { token } = theme.useToken()
  const { activeProjectId } = useProject()
  const [data, setData] = useState<UsageSummaryWithProject | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    setLoading(true)
    // 项目内查看时带 project_id：后端仅对 manager/operate 返回 project_scope
    apiClient
      .get('/ai-usage/summary', { params: { days, ...(activeProjectId ? { project_id: activeProjectId } : {}) } })
      .then((d) => setData(d as unknown as UsageSummaryWithProject))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [days, activeProjectId])

  const q = data?.quota
  const ps = data?.project_scope
  const userPct = q?.user_daily_limit ? Math.min(100, Math.round((q.user_used_today / q.user_daily_limit) * 100)) : 0

  return (
    <>
      <Row gutter={12} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}><Card size="small" loading={loading}><Statistic title="今日调用" value={data?.today.calls ?? 0} /></Card></Col>
        <Col xs={12} md={6}><Card size="small" loading={loading}><Statistic title="今日 Tokens" value={data?.today.tokens ?? 0} /></Card></Col>
        <Col xs={12} md={6}><Card size="small" loading={loading}><Statistic title="今日成本" value={data?.today.cost ?? 0} precision={4} prefix="¥" /></Card></Col>
        <Col xs={12} md={6}>
          <Card size="small" loading={loading}>
            <Statistic title="今日我的诊断额度" value={q?.user_used_today ?? 0}
              suffix={q?.user_daily_limit ? ` / ${q.user_daily_limit}` : ' / 不限'} />
            {q?.user_daily_limit ? (
              <Progress percent={userPct} showInfo={false}
                strokeColor={userPct >= 90 ? token.colorError : token.colorPrimary} />
            ) : null}
          </Card>
        </Col>
      </Row>

      {ps && (
        <Card
          size="small"
          style={{ marginBottom: 12 }}
          loading={loading}
          title={`本项目用量（${ps.name || `#${ps.project_id}`}，近 ${days} 天）`}
        >
          <Row gutter={12} style={{ marginBottom: 12 }}>
            <Col xs={8}><Statistic title="总调用" value={ps.total.calls} /></Col>
            <Col xs={8}><Statistic title="总 Tokens" value={ps.total.tokens} /></Col>
            <Col xs={8}><Statistic title="总成本" value={ps.total.cost} precision={4} prefix="¥" /></Col>
          </Row>
          <Table size="small" pagination={false} rowKey={(r) => String(r.user_id ?? 'unknown')}
            dataSource={ps.by_member.slice(0, 5)} locale={{ emptyText: '窗口内没有用量' }}
            columns={[
              { title: '成员', dataIndex: 'username', render: (v: string) => v || '未知用户' },
              { title: '调用', dataIndex: 'calls', width: 90 },
              { title: 'Tokens', dataIndex: 'tokens', width: 120 },
              { title: '成本', dataIndex: 'cost', width: 110, render: (v: number) => `¥${v}` },
            ]} />
        </Card>
      )}

      <Row gutter={12} style={{ marginBottom: 12 }}>
        <Col xs={24} md={12}>
          <Card size="small" title={`按模型（近 ${days} 天）`} loading={loading}>
            <Table size="small" pagination={false} rowKey="model"
              dataSource={data?.by_model ?? []} locale={{ emptyText: '窗口内没有用量' }}
              columns={[
                { title: '模型', dataIndex: 'model', ellipsis: true },
                { title: '调用', dataIndex: 'calls', width: 80 },
                { title: 'Tokens', dataIndex: 'tokens', width: 110 },
              ]} />
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card size="small" title={`按天（近 ${days} 天）`} loading={loading}>
            <Table size="small" pagination={false} rowKey="date"
              dataSource={data?.by_day ?? []} locale={{ emptyText: '窗口内没有用量' }}
              columns={[
                { title: '日期', dataIndex: 'date', width: 120 },
                { title: '调用', dataIndex: 'calls', width: 80 },
                { title: 'Tokens', dataIndex: 'tokens', width: 110 },
              ]} />
          </Card>
        </Col>
      </Row>

      {data?.scope === 'all' && (
        <Card size="small" title="按项目" loading={loading}>
          <Table size="small" pagination={false} rowKey={(r) => String(r.project_id)}
            dataSource={data?.by_project ?? []} locale={{ emptyText: '窗口内没有用量' }}
            columns={[
              { title: '项目', dataIndex: 'project_id', render: (v: number | null) => v ?? '（未归属）' },
              { title: '调用', dataIndex: 'calls', width: 90 },
              { title: 'Tokens', dataIndex: 'tokens', width: 120 },
            ]} />
        </Card>
      )}
    </>
  )
}

function DiagnosisLogs() {
  const [logs, setLogs] = useState<UsageLog[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)

  useEffect(() => {
    getAIUsageLogs({ page, page_size: 20 })
      .then((d) => { setLogs((d?.items ?? []) as unknown as UsageLog[]); setTotal(d?.total ?? 0) })
      .catch(() => {})
  }, [page])

  return (
    <Card size="small" title="诊断归集（每次诊断一条：谁/哪个项目/哪条告警）">
      <Table<UsageLog> size="small" rowKey="id" dataSource={logs}
        pagination={{ current: page, pageSize: 20, total, onChange: setPage, showTotal: (t) => `共 ${t} 条` }}
        columns={[
          { title: '时间', dataIndex: 'created_at', width: 170, render: (v: string) => v ? v.slice(0, 19) : '-' },
          { title: '类型', dataIndex: 'kind', width: 90, render: (v: string) => v === 'auto' ? <Tag color="purple">自动</Tag> : <Tag color="blue">人工</Tag> },
          { title: '场景', dataIndex: 'scene', width: 150, render: (v: string) => v || '-' },
          { title: '模型', dataIndex: 'model', ellipsis: true, render: (v: string) => v || '-' },
          { title: 'In', dataIndex: 'tokens_in', width: 80 },
          { title: 'Out', dataIndex: 'tokens_out', width: 80 },
          { title: '成本', dataIndex: 'cost', width: 100, render: (v: number) => v ? `¥${v}` : '-' },
        ]} />
    </Card>
  )
}

export default function AIUsage() {
  const { token } = theme.useToken()
  const [days, setDays] = useState(7)
  return (
    <div>
      <Space style={{ marginBottom: 12 }}>
        <span style={{ color: token.colorTextSecondary }}>统计窗口</span>
        <Select value={days} style={{ width: 110 }} onChange={setDays}
          options={[{ value: 7, label: '近 7 天' }, { value: 30, label: '近 30 天' }]} />
      </Space>
      <Tabs
        destroyInactiveTabPane
        items={[
          { key: 'overview', label: '概览', children: <Overview days={days} /> },
          { key: 'calls', label: '调用明细', children: <AICallLogs /> },
          { key: 'logs', label: '诊断归集', children: <DiagnosisLogs /> },
        ]}
      />
    </div>
  )
}
