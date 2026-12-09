// 诊断过程 Run（R4）：列表页
// 所有诊断任务（告警自动/巡检/手动）+ 手动发起诊断；存在 pending/running 时 5 秒静默轮询（页面隐藏时跳过）
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { ColumnsType } from 'antd/es/table'
import {
  Button, Card, Checkbox, Form, Input, Modal, Progress, Select, Space, Table, Tag, message,
} from 'antd'
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import type { CreateRunPayload, Run, RunOutcome, RunResourceType, RunSource, RunStatus } from '../services/runApi'
import { createRun, listRuns } from '../services/runApi'

const STATUS_META: Record<RunStatus, { label: string; color: string }> = {
  pending: { label: '待处理', color: 'default' },
  running: { label: '处理中', color: 'processing' },
  resolved: { label: '已解决', color: 'success' },
  failed: { label: '失败', color: 'error' },
}

const STATUS_OPTIONS = (Object.keys(STATUS_META) as RunStatus[]).map((v) => ({ value: v, label: STATUS_META[v].label }))

const OUTCOME_META: Record<RunOutcome, { label: string; color: string }> = {
  in_progress: { label: '诊断中', color: 'processing' },
  healed: { label: '已治愈', color: 'success' },
  recovered: { label: '已恢复', color: 'cyan' },
  awaiting_approval: { label: '待审批', color: 'orange' },
  ticketed: { label: '已转工单', color: 'volcano' },
  manual_required: { label: '需人工处理', color: 'gold' },
  diagnosis_failed: { label: '诊断失败', color: 'error' },
}

const SOURCE_META: Record<RunSource, { label: string; color: string }> = {
  alert: { label: '告警', color: 'volcano' },
  manual: { label: '手动', color: 'blue' },
  proactive: { label: '巡检', color: 'green' },
  inspection: { label: '巡检报告', color: 'cyan' },
}

const SOURCE_OPTIONS = (Object.keys(SOURCE_META) as RunSource[]).map((v) => ({ value: v, label: SOURCE_META[v].label }))

const RESOURCE_META: Record<RunResourceType, { label: string; color: string }> = {
  auto: { label: '自动识别', color: 'default' },
  k8s: { label: 'K8s', color: 'blue' },
  docker: { label: 'Docker', color: 'geekblue' },
  jar: { label: 'JAR', color: 'cyan' },
  db: { label: '数据库', color: 'purple' },
  node: { label: '主机', color: 'gold' },
}

const RESOURCE_TYPE_OPTIONS = (Object.keys(RESOURCE_META) as RunResourceType[]).map((v) => ({ value: v, label: RESOURCE_META[v].label }))

/** 时间字符串转本地可读；非法值原样返回 */
function fmtTime(s?: string): string {
  if (!s) return '-'
  const d = new Date(s.replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return s
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

interface CreateFormValues {
  description: string
  resource_type: RunResourceType
  title?: string
}

export default function Runs() {
  const navigate = useNavigate()
  const [rows, setRows] = useState<Run[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [loading, setLoading] = useState(false)

  const [statusFilter, setStatusFilter] = useState<string | undefined>(undefined)
  const [sourceFilter, setSourceFilter] = useState<string | undefined>(undefined)
  const [resourceFilter, setResourceFilter] = useState<string | undefined>(undefined)
  const [showArchived, setShowArchived] = useState(false)

  const [modalOpen, setModalOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [form] = Form.useForm<CreateFormValues>()

  const load = useCallback((silent = false) => {
    if (!silent) setLoading(true)
    listRuns({
      status: statusFilter,
      source: sourceFilter,
      resource_type: resourceFilter,
      include_archived: showArchived,
      page,
      page_size: pageSize,
    })
      .then((d) => {
        setRows(d?.items || [])
        setTotal(d?.total || 0)
      })
      .catch(() => {})
      .finally(() => {
        if (!silent) setLoading(false)
      })
  }, [statusFilter, sourceFilter, resourceFilter, showArchived, page, pageSize])

  useEffect(() => { load() }, [load])

  // 有活跃 Run 时轮询；页面隐藏跳过，卸载/条件消失时清理
  const hasActive = rows.some((r) =>
    (r.outcome ? r.outcome === 'in_progress' : (r.status === 'pending' || r.status === 'running')),
  )
  useEffect(() => {
    if (!hasActive) return
    const timer = window.setInterval(() => {
      if (document.hidden) return
      load(true)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [hasActive, load])

  const openCreate = () => {
    form.resetFields()
    form.setFieldsValue({ resource_type: 'auto' })
    setModalOpen(true)
  }

  const submit = async () => {
    let values: CreateFormValues
    try {
      values = await form.validateFields()
    } catch {
      return // 校验失败，antd 已提示
    }
    const payload: CreateRunPayload = {
      description: (values.description || '').trim(),
      resource_type: values.resource_type || 'auto',
      title: (values.title || '').trim() || undefined,
    }
    setSubmitting(true)
    try {
      await createRun(payload)
      message.success('已发起诊断')
      setModalOpen(false)
      setPage(1)
      load()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '发起失败')
    } finally {
      setSubmitting(false)
    }
  }

  const columns: ColumnsType<Run> = [
    { title: 'ID', dataIndex: 'id', width: 80 },
    {
      title: '标题', dataIndex: 'title', ellipsis: true,
      render: (v: string | undefined, r) => (
        <Button type="link" size="small" style={{ padding: 0 }} onClick={() => navigate(`/runs/${r.id}`)}>
          {v || `Run #${r.id}`}
        </Button>
      ),
    },
    {
      title: '来源', dataIndex: 'source', width: 90,
      render: (v: RunSource) => {
        const meta = SOURCE_META[v]
        return meta ? <Tag color={meta.color}>{meta.label}</Tag> : <Tag>{v || '-'}</Tag>
      },
    },
    {
      title: '资源类型', dataIndex: 'resource_type', width: 110,
      render: (v: string) => {
        const meta = RESOURCE_META[v as RunResourceType]
        return meta ? <Tag color={meta.color}>{meta.label}</Tag> : <Tag>{v || '-'}</Tag>
      },
    },
    { title: '对象', dataIndex: 'object_name', ellipsis: true, render: (v?: string) => v || '-' },
    {
      title: '结果', dataIndex: 'outcome', width: 120,
      render: (v: RunOutcome | undefined, r: Run) => {
        const meta = OUTCOME_META[v as RunOutcome]
        if (meta) return <Tag color={meta.color}>{meta.label}</Tag>
        const sm = STATUS_META[r.status]
        return sm ? <Tag color={sm.color}>{sm.label}</Tag> : <Tag>{r.status || '-'}</Tag>
      },
    },
    {
      title: '进度', dataIndex: 'progress', width: 130,
      render: (v?: number) => <Progress percent={Math.max(0, Math.min(100, v ?? 0))} size="small" />,
    },
    {
      title: '置信度', dataIndex: 'confidence', width: 90,
      render: (v?: number) => (typeof v === 'number' ? `${Math.round(v * 100)}%` : '-'),
    },
    {
      title: '创建时间', dataIndex: 'created_at', width: 170,
      render: (v?: string) => fmtTime(v),
    },
    {
      title: '操作', key: 'actions', width: 90,
      render: (_: unknown, r) => (
        <Button type="link" size="small" onClick={() => navigate(`/runs/${r.id}`)}>查看</Button>
      ),
    },
  ]

  const resetFilters = () => {
    setStatusFilter(undefined)
    setSourceFilter(undefined)
    setResourceFilter(undefined)
    setPage(1)
  }

  return (
    <div>
      <Card
        title="诊断过程"
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={() => load()}>刷新</Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>发起诊断</Button>
          </Space>
        }
      >
        <Space wrap style={{ marginBottom: 16 }}>
          <Select
            placeholder="状态"
            allowClear
            style={{ width: 130 }}
            value={statusFilter}
            options={STATUS_OPTIONS}
            onChange={(v) => { setStatusFilter(v); setPage(1) }}
          />
          <Select
            placeholder="来源"
            allowClear
            style={{ width: 120 }}
            value={sourceFilter}
            options={SOURCE_OPTIONS}
            onChange={(v) => { setSourceFilter(v); setPage(1) }}
          />
          <Select
            placeholder="资源类型"
            allowClear
            style={{ width: 140 }}
            value={resourceFilter}
            options={RESOURCE_TYPE_OPTIONS}
            onChange={(v) => { setResourceFilter(v); setPage(1) }}
          />
          <Checkbox checked={showArchived} onChange={(e) => { setShowArchived(e.target.checked); setPage(1) }}>
            显示历史归档
          </Checkbox>
          <Button onClick={resetFilters}>重置</Button>
        </Space>

        <Table<Run>
          rowKey="id"
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={rows}
          scroll={{ x: 1100 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (t) => `共 ${t} 条`,
            onChange: (p, ps) => { setPage(p); setPageSize(ps) },
          }}
        />
      </Card>

      <Modal
        title="发起诊断"
        open={modalOpen}
        onOk={submit}
        okText="提交"
        cancelText="取消"
        confirmLoading={submitting}
        onCancel={() => setModalOpen(false)}
        destroyOnClose
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item
            name="description"
            label="故障描述"
            rules={[{ required: true, message: '请填写故障描述' }]}
          >
            <Input.TextArea rows={4} placeholder="描述现象、影响范围、已做尝试等" maxLength={2000} showCount />
          </Form.Item>
          <Form.Item name="resource_type" label="资源类型" initialValue="auto">
            <Select options={RESOURCE_TYPE_OPTIONS} />
          </Form.Item>
          <Form.Item name="title" label="标题（可选）">
            <Input placeholder="不填则由系统根据描述生成" maxLength={200} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
