// 诊断质量看板：评价分布 / 失败原因 / 待复盘（低置信度、被标无用）
import { useEffect, useState } from 'react'
import { Button, Card, Col, Empty, Progress, Row, Select, Space, Statistic, Table, Tabs, Tag, message, theme } from 'antd'
import { useNavigate } from 'react-router-dom'
import { autoAnnotateFromOutcomes, autoEnrollLowQuality, getDiagnosisFailureStats, getDiagnosisQuality, getEvalHistory } from '../services/api'

interface LowConfidence {
  diagnosis_id: number
  alert_id: number
  confidence: number
  fault_type: string
  resource_name: string
  namespace: string
  created_at: string
}

interface NegativeFeedback {
  id: number
  alert_id: number | null
  comment: string
  username: string
  created_at: string
}

interface QualityData {
  days: number
  diagnoses: number
  judged: number
  useful: number
  useless: number
  useful_rate: number | null
  scoped: boolean
  low_confidence: LowConfidence[]
  negative_feedback: NegativeFeedback[]
  by_fault_type: { fault_type: string; diagnoses: number; judged: number; useful: number; useless: number; useful_rate: number | null }[]
  by_model: { model: string; diagnoses: number; judged: number; useful: number; useless: number; useful_rate: number | null }[]
}

interface EvalRun {
  at: string
  set_name: string
  total: number
  scored: number
  accuracy_pct: number
  by: string
}

interface FailureStats {
  total: number
  by_reason: { reason: string; count: number }[]
  by_fault_type: { fault_type: string; count: number }[]
  by_stage: { stage: string; count: number }[]
}

const REASON_LABEL: Record<string, string> = {
  ai_error: '模型/网络异常',
  empty_result: '模型无结论',
  plan_error: '方案生成失败',
}

export default function DiagnosisQuality() {
  const navigate = useNavigate()
  const { token } = theme.useToken()
  const [days, setDays] = useState(7)
  const [q, setQ] = useState<QualityData | null>(null)
  const [f, setF] = useState<FailureStats | null>(null)
  const [history, setHistory] = useState<EvalRun[]>([])
  const [loading, setLoading] = useState(false)
  const [enrolling, setEnrolling] = useState(false)
  const [annotating, setAnnotating] = useState(false)

  useEffect(() => {
    setLoading(true)
    Promise.all([
      getDiagnosisQuality(days).catch(() => null),
      getDiagnosisFailureStats(days).catch(() => null),
      getEvalHistory(30).catch(() => []),
    ]).then(([qq, ff, hh]) => {
      setQ(qq as QualityData | null)
      setF(ff as FailureStats | null)
      setHistory((hh as EvalRun[]) || [])
    }).finally(() => setLoading(false))
  }, [days])

  const maxFail = Math.max(1, ...(f?.by_reason || []).map((x) => x.count))

  return (
    <div>
      <Space style={{ marginBottom: 12 }}>
        <span style={{ color: token.colorTextSecondary }}>统计窗口</span>
        <Select
          value={days} style={{ width: 110 }}
          onChange={setDays}
          options={[{ value: 7, label: '近 7 天' }, { value: 30, label: '近 30 天' }]}
        />
        {q?.scoped ? <Tag color="blue">已按你的可见范围收敛</Tag> : null}
        <Button
          loading={enrolling}
          onClick={async () => {
            setEnrolling(true)
            try {
              const d = await autoEnrollLowQuality(days)
              if (d.added > 0) message.success(`已加入评测集：新增 ${d.added} 条，当前共 ${d.total} 条`)
              else message.info(d.reason || '没有可加入的低质量诊断')
            } catch {
              /* 拦截器提示 */
            } finally {
              setEnrolling(false)
            }
          }}
        >
          低质量诊断加入评测集
        </Button>
        <Button
          loading={annotating}
          onClick={async () => {
            setAnnotating(true)
            try {
              const d = await autoAnnotateFromOutcomes(days)
              message.success(`自动标注完成：新增 ${d.added} 条，跳过已有 ${d.skipped} 条（候选 ${d.candidates}）`)
            } catch {
              /* 拦截器提示 */
            } finally {
              setAnnotating(false)
            }
          }}
        >
          按修复结果自动标注
        </Button>
      </Space>

      <Row gutter={12} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}><Card size="small" loading={loading}><Statistic title="诊断总数" value={q?.diagnoses ?? 0} /></Card></Col>
        <Col xs={12} md={6}><Card size="small" loading={loading}><Statistic title="已评价" value={q?.judged ?? 0} /></Card></Col>
        <Col xs={12} md={6}>
          <Card size="small" loading={loading}>
            <Statistic
              title="有用率" suffix="%"
              value={q?.useful_rate ?? 0}
              valueStyle={{ color: (q?.useful_rate ?? 0) >= 70 ? token.colorSuccess : token.colorError }}
            />
          </Card>
        </Col>
        <Col xs={12} md={6}><Card size="small" loading={loading}><Statistic title="诊断失败" value={f?.total ?? 0} valueStyle={{ color: token.colorError }} /></Card></Col>
      </Row>

      <Row gutter={12} style={{ marginBottom: 12 }}>
        <Col xs={24} md={12}>
          <Card size="small" title="失败原因分布" loading={loading}>
            {(f?.by_reason?.length ?? 0) === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="窗口内无失败" /> : (
              <Space direction="vertical" style={{ width: '100%' }}>
                {f!.by_reason.map((x) => (
                  <div key={x.reason}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                      <span>{REASON_LABEL[x.reason] || x.reason}</span>
                      <span style={{ color: token.colorTextSecondary }}>{x.count}</span>
                    </div>
                    <Progress percent={Math.round((x.count / maxFail) * 100)} showInfo={false} strokeColor={token.colorError} />
                  </div>
                ))}
              </Space>
            )}
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card size="small" title="失败 Top 故障类型" loading={loading}>
            {(f?.by_fault_type?.length ?? 0) === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="窗口内无失败" /> : (
              <Table
                size="small" pagination={false} rowKey="fault_type"
                dataSource={f!.by_fault_type.slice(0, 8)}
                columns={[
                  { title: '故障类型', dataIndex: 'fault_type', render: (v: string) => v || '-' },
                  { title: '次数', dataIndex: 'count', width: 80 },
                ]}
              />
            )}
          </Card>
        </Col>
      </Row>

      <Row gutter={12} style={{ marginBottom: 12 }}>
        <Col xs={24} md={12}>
          <Card size="small" title="按故障类型（Top 10）" loading={loading}>
            <Table
              size="small" pagination={false} rowKey="fault_type"
              dataSource={q?.by_fault_type ?? []}
              locale={{ emptyText: '窗口内没有诊断' }}
              columns={[
                { title: '故障类型', dataIndex: 'fault_type', ellipsis: true },
                { title: '诊断', dataIndex: 'diagnoses', width: 70 },
                { title: '已评价', dataIndex: 'judged', width: 80 },
                {
                  title: '有用率', dataIndex: 'useful_rate', width: 90,
                  render: (v: number | null) => v === null ? '-' : <Tag color={v >= 70 ? 'green' : v >= 40 ? 'orange' : 'red'}>{v}%</Tag>,
                },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card size="small" title="按模型" loading={loading}>
            <Table
              size="small" pagination={false} rowKey="model"
              dataSource={q?.by_model ?? []}
              locale={{ emptyText: '窗口内没有诊断' }}
              columns={[
                { title: '模型', dataIndex: 'model', ellipsis: true },
                { title: '诊断', dataIndex: 'diagnoses', width: 70 },
                { title: '已评价', dataIndex: 'judged', width: 80 },
                {
                  title: '有用率', dataIndex: 'useful_rate', width: 90,
                  render: (v: number | null) => v === null ? '-' : <Tag color={v >= 70 ? 'green' : v >= 40 ? 'orange' : 'red'}>{v}%</Tag>,
                },
              ]}
            />
          </Card>
        </Col>
      </Row>

      <Card size="small" title="评测趋势（最近 30 次）" loading={loading} style={{ marginBottom: 12 }}>
        <Table<EvalRun>
          size="small" rowKey="at" pagination={false}
          dataSource={[...history].reverse()}
          locale={{ emptyText: '还没有跑过评测（诊断中心 → 质量与复盘 → 评测）' }}
          columns={[
            { title: '时间', dataIndex: 'at', width: 170, render: (v: string) => v ? v.slice(0, 19) : '-' },
            { title: '评测集', dataIndex: 'set_name', ellipsis: true, render: (v: string) => v || '全部已标注' },
            { title: '样本', dataIndex: 'scored', width: 80 },
            {
              title: '准确率', dataIndex: 'accuracy_pct', width: 100,
              render: (v: number) => <Tag color={v >= 70 ? 'green' : v >= 40 ? 'orange' : 'red'}>{v}%</Tag>,
            },
            { title: '操作人', dataIndex: 'by', width: 110, render: (v: string) => v || '-' },
          ]}
        />
      </Card>

      <Card size="small" title="待复盘" loading={loading}>
        <Tabs
          items={[
            {
              key: 'low', label: `低置信度（${q?.low_confidence?.length ?? 0}）`,
              children: (
                <Table<LowConfidence>
                  size="small" rowKey="diagnosis_id" pagination={false}
                  dataSource={q?.low_confidence ?? []}
                  locale={{ emptyText: '窗口内没有低置信度诊断' }}
                  columns={[
                    { title: '诊断', dataIndex: 'diagnosis_id', width: 80 },
                    { title: '故障类型', dataIndex: 'fault_type', width: 160, render: (v: string) => v || '-' },
                    { title: '资源', dataIndex: 'resource_name', ellipsis: true },
                    { title: '命名空间', dataIndex: 'namespace', width: 130, render: (v: string) => v || '-' },
                    { title: '置信度', dataIndex: 'confidence', width: 90, render: (v: number) => <Tag color="orange">{v}</Tag> },
                    { title: '时间', dataIndex: 'created_at', width: 160, render: (v: string) => v ? v.slice(0, 19) : '-' },
                    {
                      title: '操作', width: 80,
                      render: (_: unknown, r) => <a onClick={() => navigate(`/alerts/handling?alert=${r.alert_id}`)}>看告警</a>,
                    },
                  ]}
                />
              ),
            },
            {
              key: 'negative', label: `被标无用（${q?.negative_feedback?.length ?? 0}）`,
              children: (
                <Table<NegativeFeedback>
                  size="small" rowKey="id" pagination={false}
                  dataSource={q?.negative_feedback ?? []}
                  locale={{ emptyText: '窗口内没有被标无用的诊断' }}
                  columns={[
                    { title: '告警', dataIndex: 'alert_id', width: 90, render: (v: number | null) => v ?? '-' },
                    { title: '备注', dataIndex: 'comment', ellipsis: true, render: (v: string) => v || '-' },
                    { title: '评价人', dataIndex: 'username', width: 120, render: (v: string) => v || '-' },
                    { title: '时间', dataIndex: 'created_at', width: 160, render: (v: string) => v ? v.slice(0, 19) : '-' },
                    {
                      title: '操作', width: 80,
                      render: (_: unknown, r) => r.alert_id
                        ? <a onClick={() => navigate(`/alerts/handling?alert=${r.alert_id}`)}>看告警</a>
                        : '-',
                    },
                  ]}
                />
              ),
            },
          ]}
        />
      </Card>
    </div>
  )
}
