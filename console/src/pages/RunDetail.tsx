// 故障处理 Run（R4）：详情页
// 基本信息 + 进度 + 处理过程时间线 + 结论区；pending/running 时 5 秒轮询
import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  Alert, Button, Card, Descriptions, Empty, Modal, Popconfirm, Progress, Select, Space, Spin, Steps, Tag, Timeline, Typography, message,
} from 'antd'
import { ArrowLeftOutlined, MessageOutlined, ReloadOutlined, SyncOutlined, ToolOutlined } from '@ant-design/icons'
import type { AgentStep, Run, RunOutcome, RunResourceType, RunSource, RunStatus, StepStatus } from '../services/runApi'
import { getRun, getRunReport, getRunTrace, rebuildRun, rerunRun } from '../services/runApi'
import type { RunReport, RunTrace, TraceNode } from '../services/runApi'
import Markdown from '../components/Markdown'
import RunChatDrawer from '../components/RunChatDrawer'

const { Paragraph } = Typography

const STATUS_META: Record<RunStatus, { label: string; color: string }> = {
  pending: { label: '待处理', color: 'default' },
  running: { label: '处理中', color: 'processing' },
  resolved: { label: '已解决', color: 'success' },
  failed: { label: '失败', color: 'error' },
}

const SOURCE_META: Record<RunSource, { label: string; color: string }> = {
  alert: { label: '告警', color: 'volcano' },
  manual: { label: '手动', color: 'blue' },
  proactive: { label: '巡检', color: 'green' },
  inspection: { label: '巡检报告', color: 'cyan' },
}

const OUTCOME_META: Record<RunOutcome, { label: string; color: string }> = {
  in_progress: { label: '诊断中', color: 'processing' },
  healed: { label: '已治愈', color: 'success' },
  recovered: { label: '已恢复', color: 'cyan' },
  awaiting_approval: { label: '待审批', color: 'orange' },
  ticketed: { label: '已转工单', color: 'volcano' },
  manual_required: { label: '需人工处理', color: 'gold' },
  diagnosis_failed: { label: '诊断失败', color: 'error' },
}

const RESOURCE_META: Record<RunResourceType, { label: string; color: string }> = {
  auto: { label: '自动识别', color: 'default' },
  k8s: { label: 'K8s', color: 'blue' },
  docker: { label: 'Docker', color: 'geekblue' },
  jar: { label: 'JAR', color: 'cyan' },
  db: { label: '数据库', color: 'purple' },
  node: { label: '主机', color: 'gold' },
}

const STEP_META: Record<StepStatus, { label: string; color: string; dot: string }> = {
  running: { label: '执行中', color: 'blue', dot: 'blue' },
  done: { label: '完成', color: 'green', dot: 'green' },
  failed: { label: '失败', color: 'red', dot: 'red' },
  blocked: { label: '阻塞', color: 'gray', dot: 'gray' },
}

/** 时间字符串转本地可读；非法值原样返回 */
function fmtTime(s?: string): string {
  if (!s) return '-'
  const d = new Date(s.replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return s
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 步骤耗时：finished - started，秒级 */
function fmtDuration(step: AgentStep): string {
  if (!step.started_at || !step.finished_at) return step.status === 'running' ? '进行中' : '-'
  const start = new Date(step.started_at.replace(' ', 'T')).getTime()
  const end = new Date(step.finished_at.replace(' ', 'T')).getTime()
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return '-'
  const sec = (end - start) / 1000
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}m${s}s`
}

/** 结果字段：对象/JSON 字符串用 pre 展示，纯文本直接渲染 */
function renderMaybeJson(value: unknown) {
  if (value === null || value === undefined || value === '') return <span>-</span>
  if (typeof value === 'object') {
    return (
      <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 320, overflow: 'auto' }}>
        {JSON.stringify(value, null, 2)}
      </pre>
    )
  }
  if (typeof value === 'string') {
    const t = value.trim()
    if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
      try {
        return (
          <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 320, overflow: 'auto' }}>
            {JSON.stringify(JSON.parse(t), null, 2)}
          </pre>
        )
      } catch {
        // 不是合法 JSON，按普通文本展示
      }
    }
    return <span style={{ whiteSpace: 'pre-wrap' }}>{value}</span>
  }
  return <span>{String(value)}</span>
}

export default function RunDetail() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [run, setRun] = useState<Run | null>(null)
  const [loading, setLoading] = useState(true)
  const [chatOpen, setChatOpen] = useState(false)
  const [rebuildOpen, setRebuildOpen] = useState(false)
  const [rebuildAction, setRebuildAction] = useState<'rolling_restart' | 'delete_pod'>('rolling_restart')
  const [rebuilding, setRebuilding] = useState(false)
  const [trace, setTrace] = useState<RunTrace | null>(null)
  const [report, setReport] = useState<RunReport | null>(null)

  const load = useCallback((silent = false) => {
    if (!id) return
    if (!silent) setLoading(true)
    getRun(id)
      .then((d) => setRun(d || null))
      .catch((err) => {
        if (!silent) message.error(err instanceof Error ? err.message : '加载失败')
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })
  }, [id])

  useEffect(() => { load() }, [load])

  const active = !!run &&
    (run.outcome ? run.outcome === 'in_progress' : (run.status === 'pending' || run.status === 'running'))
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => {
      if (document.hidden) return
      load(true)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [active, load])

  // P5/D4：进入详情时并行拉取调用树与报告（失败不打断页面）
  useEffect(() => {
    if (!id) return
    let alive = true
    Promise.all([getRunTrace(id), getRunReport(id)])
      .then(([t, r]) => { if (alive) { setTrace(t); setReport(r) } })
      .catch(() => {})
    return () => { alive = false }
  }, [id, run?.updated_at, run?.status, run?.outcome, run?.steps?.length, run?.agent_steps?.length])

  const steps = (run?.steps || run?.agent_steps || []).slice().sort((a, b) => a.seq - b.seq)

  const tools = Array.from(new Set(steps.map((s) => s.tool).filter(Boolean))).slice(0, 8)
  const resultLabel = run?.status === 'resolved' ? '已解决' : run?.status === 'failed' ? '诊断失败' : '处理中'
  const mainSteps = run ? [
    {
      title: '异常',
      description: (
        <span>
          {run.title}<br />
          <span style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>
            {run.object_name || '-'} · {fmtTime(run.created_at)}
          </span>
        </span>
      ),
    },
    {
      title: '分析',
      description: (
        <span>
          已执行 {steps.length} 步<br />
          <span style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>
            {tools.length ? `工具：${tools.join(' / ')}` : '等待取证'}
          </span>
        </span>
      ),
    },
    {
      title: '结果',
      description: (
        <span>
          {resultLabel}{typeof run.confidence === 'number' ? ` · 把握度 ${Math.round(run.confidence * 100)}%` : ''}<br />
          <span style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>
            {(run.conclusion || '诊断进行中').slice(0, 100)}
          </span>
        </span>
      ),
    },
  ] : []

  const timelineItems = steps.map((s) => {
    const meta = STEP_META[s.status] || STEP_META.blocked
    const title = [s.agent ? `[${s.agent}]` : '', s.action || s.tool || '步骤'].filter(Boolean).join(' ')
    return {
      color: meta.dot,
      children: (
        <div>
          <Space size="small" wrap>
            <span style={{ fontWeight: 500 }}>#{s.seq} {title}</span>
            <Tag color={meta.color}>{meta.label}</Tag>
            <span style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>耗时 {fmtDuration(s)}</span>
            {typeof s.depth === 'number' && s.depth > 0 ? (
              <span style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>深度 {s.depth}</span>
            ) : null}
          </Space>
          {s.tool ? <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12, marginTop: 2 }}>工具：{s.tool}</div> : null}
          {s.result_summary ? (
            <Paragraph style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{s.result_summary}</Paragraph>
          ) : null}
          {s.params ? (
            <details style={{ marginTop: 4 }}>
              <summary style={{ cursor: 'pointer', color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>调用参数</summary>
              <pre style={{ margin: '4px 0 0', maxHeight: 220, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12 }}>
                {JSON.stringify(s.params, null, 2)}
              </pre>
            </details>
          ) : null}
          {s.result ? (
            <details style={{ marginTop: 4 }}>
              <summary style={{ cursor: 'pointer', color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>详细结果</summary>
              <pre style={{ margin: '4px 0 0', maxHeight: 260, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12 }}>
                {JSON.stringify(s.result, null, 2)}
              </pre>
            </details>
          ) : null}
          <div style={{ color: 'rgba(0,0,0,0.35)', fontSize: 12, marginTop: 2 }}>
            {fmtTime(s.started_at)}{s.finished_at ? ` → ${fmtTime(s.finished_at)}` : ''}
          </div>
        </div>
      ),
    }
  })

  const degraded = !!run && /降级|所有模型调用失败|402 Payment Required|decide_error|模型返回内容为空/.test(
    `${run.conclusion || ''} ${report?.markdown || ''}`,
  )

  const statusMeta = run ? STATUS_META[run.status] : undefined
  const sourceMeta = run ? SOURCE_META[run.source] : undefined
  const outcomeMeta = run?.outcome ? OUTCOME_META[run.outcome] : undefined
  const resourceMeta = run ? RESOURCE_META[run.resource_type as RunResourceType] : undefined

  return (
    <div>
      <Card
        title={`诊断分析 #${id ?? ''}`}
        extra={
          <Space>
            <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/diagnose/insights?tab=runs')}>返回列表</Button>
            {run ? <Button icon={<MessageOutlined />} onClick={() => setChatOpen(true)}>追问</Button> : null}
            {run ? (
              <Popconfirm
                title="重跑取证"
                description="将基于原目标克隆一条新的待处理 Run，是否继续？"
                onConfirm={async () => {
                  try {
                    const nr = await rerunRun(run.id)
                    message.success('已创建重跑任务')
                    navigate(`/runs/${nr.id}`)
                  } catch (err) {
                    message.error(err instanceof Error ? err.message : '重跑失败')
                  }
                }}
              >
                <Button icon={<SyncOutlined />}>重跑取证</Button>
              </Popconfirm>
            ) : null}
            {run && run.resource_type === 'k8s' ? (
              <Button icon={<ToolOutlined />} onClick={() => setRebuildOpen(true)}>发起重建</Button>
            ) : null}
            <Button icon={<ReloadOutlined />} onClick={() => load()}>刷新</Button>
          </Space>
        }
      >
        {loading && !run ? (
          <div style={{ textAlign: 'center', padding: 48 }}><Spin /></div>
        ) : !run ? (
          <Empty description="未找到该诊断记录" />
        ) : (
          <>
            <Descriptions
              bordered
              size="small"
              column={{ xs: 1, sm: 2, md: 3 }}
              items={[
                { key: 'status', label: '状态', children: statusMeta ? <Tag color={statusMeta.color}>{statusMeta.label}</Tag> : (run.status || '-') },
                { key: 'outcome', label: '业务结果', children: outcomeMeta ? <Tag color={outcomeMeta.color}>{outcomeMeta.label}</Tag> : (run.outcome || '-') },
                { key: 'outcome_reason', label: '结果说明', children: run.outcome_reason || '-' },
                { key: 'resource', label: '资源类型', children: resourceMeta ? <Tag color={resourceMeta.color}>{resourceMeta.label}</Tag> : (run.resource_type || '-') },
                { key: 'object', label: '对象', children: run.object_name || '-' },
                { key: 'source', label: '来源', children: sourceMeta ? <Tag color={sourceMeta.color}>{sourceMeta.label}</Tag> : (run.source || '-') },
                { key: 'confidence', label: '置信度', children: typeof run.confidence === 'number' ? `${Math.round(run.confidence * 100)}%` : '-' },
                { key: 'creator', label: '发起人', children: run.created_by || '-' },
                { key: 'started', label: '开始时间', children: fmtTime(run.started_at) },
                { key: 'resolved', label: '结束时间', children: fmtTime(run.resolved_at) },
                { key: 'created', label: '创建时间', children: fmtTime(run.created_at) },
                { key: 'title', label: '标题', span: 3, children: run.title || '-' },
              ]}
            />

            <div style={{ margin: '16px 0 4px' }}>诊断进度</div>
            <Progress percent={Math.max(0, Math.min(100, run.progress ?? 0))} status={run.status === 'failed' ? 'exception' : undefined} />
          </>
        )}
      </Card>

      {run ? (
        <>
          {degraded ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginTop: 16 }}
              message="本次诊断未完成（模型调用失败/降级），以下结论不可作为根因"
              description="请先检查平台 AI 模型余额与配置，然后点击「重跑取证」重新诊断。"
            />
          ) : null}

          <Card title="诊断主流程" style={{ marginTop: 16 }}>
            <Steps size="small" items={mainSteps} />
          </Card>

          <Card title="分析步骤与结果（详细）" style={{ marginTop: 16 }}>
            {timelineItems.length ? (
              <Timeline items={timelineItems} />
            ) : (
              <Empty description="暂无诊断步骤" />
            )}
          </Card>

          <Card title="诊断报告" style={{ marginTop: 16 }}>
            {report?.markdown ? (
              <>
                <Markdown text={report.markdown} />
                {report.rollback?.length ? (
                  <div style={{ marginTop: 8 }}>
                    <b>回滚建议：</b>
                    <ul style={{ margin: '4px 0 0 18px' }}>
                      {report.rollback.map((t, i) => <li key={i}>{t}</li>)}
                    </ul>
                  </div>
                ) : null}
              </>
            ) : <Empty description="暂无诊断报告" />}
          </Card>

          <Card title="结构化结论" style={{ marginTop: 16 }}>
            <Descriptions
              bordered
              size="small"
              column={1}
              items={[
                {
                  key: 'conclusion',
                  label: '结论',
                  children: run.conclusion ? <span style={{ whiteSpace: 'pre-wrap' }}>{run.conclusion}</span> : '-',
                },
                { key: 'cause', label: '根因', children: renderMaybeJson(run.cause) },
                { key: 'action', label: '处置动作', children: renderMaybeJson(run.action) },
                { key: 'result', label: '验证结果', children: renderMaybeJson(run.result) },
              ]}
            />
          </Card>

          <Card title="调用链" style={{ marginTop: 16 }}>
            {trace?.tree?.length ? <TraceTree nodes={trace.tree} /> : <Empty description="暂无调用链" />}
          </Card>
        </>
      ) : null}

      <RunChatDrawer open={chatOpen} run={run} onClose={() => setChatOpen(false)} />

      <Modal
        title="发起重建（写操作需审批）"
        open={rebuildOpen}
        okText="提交审批"
        cancelText="取消"
        confirmLoading={rebuilding}
        onCancel={() => setRebuildOpen(false)}
        onOk={async () => {
          if (!run) return
          setRebuilding(true)
          try {
            const r = await rebuildRun(run.id, rebuildAction)
            message.success(r.existed ? '已有在途审批单，请到审批中心处理' : '已提交审批')
            setRebuildOpen(false)
          } catch (err) {
            message.error(err instanceof Error ? err.message : '提交失败')
          } finally {
            setRebuilding(false)
          }
        }}
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          <span>重建动作：</span>
          <Select
            style={{ width: '100%' }}
            value={rebuildAction}
            onChange={(v) => setRebuildAction(v)}
            options={[
              { value: 'rolling_restart', label: '滚动重启工作负载（推荐，不中断）' },
              { value: 'delete_pod', label: '重建单个 Pod（删除后由控制器拉起）' },
            ]}
          />
          <span style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>
            提交后进入审批中心，通过后由平台执行并回写审批结果。
          </span>
        </Space>
      </Modal>
    </div>
  )
}


function TraceTree({ nodes, depth = 0 }: { nodes: TraceNode[]; depth?: number }) {
  return (
    <ul style={{ margin: depth ? '4px 0 0 18px' : 0, padding: 0, listStyle: 'none' }}>
      {nodes.map((n) => (
        <li key={n.id} style={{ margin: '4px 0' }}>
          <span style={{ fontWeight: 500 }}>#{n.seq} [{n.agent}] {n.action}</span>
          <Tag color={n.status === 'done' ? 'green' : n.status === 'failed' ? 'red' : 'blue'} style={{ marginLeft: 6 }}>
            {n.status}
          </Tag>
          {typeof n.duration_ms === 'number' ? <span style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}> {n.duration_ms}ms</span> : null}
          {n.children?.length ? <TraceTree nodes={n.children} depth={depth + 1} /> : null}
        </li>
      ))}
    </ul>
  )
}
