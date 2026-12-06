// Agent 接入向导（B2）
// 列表管理已有 endpoint（安装命令 / 轮换 token / 吊销）+ 五步新建向导：
// 选运行时 → 填接入信息 → 一次性 token → 安装命令 → 轮询心跳直到 connected
import { useCallback, useEffect, useState } from 'react'
import type { ColumnsType } from 'antd/es/table'
import {
  Alert, Button, Card, Form, Input, InputNumber, Modal, Popconfirm, Radio, Select, Space, Steps, Table, Tag, Typography, message,
} from 'antd'
import { CheckCircleOutlined, CopyOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import type {
  AgentEndpoint, AgentEndpointDetail, AgentEndpointPayload, AgentEndpointStatus, AgentInstallInfo, AgentRuntimeType, AgentTarget,
} from '../types'
import {
  createAgentEndpoint, getAgentEndpoint, getAgentEndpointInstall, getProjects,
  listAgentEndpoints, revokeAgentEndpoint, rotateAgentEndpointToken,
} from '../services/api'
import { ENV_OPTIONS, envColor, envLabel } from '../utils/env'

const RUNTIME_META: Record<AgentRuntimeType, { label: string; color: string }> = {
  k8s: { label: 'K8s', color: 'blue' },
  docker: { label: 'Docker', color: 'geekblue' },
  swarm: { label: 'Swarm', color: 'purple' },
  host: { label: '主机', color: 'cyan' },
}

const STATUS_META: Record<AgentEndpointStatus, { label: string; color: string }> = {
  pending: { label: '待接入', color: 'gold' },
  connected: { label: '已连接', color: 'green' },
  disconnected: { label: '已断开', color: 'default' },
  revoked: { label: '已吊销', color: 'red' },
  expired: { label: '已过期', color: 'red' },
}

const RUNTIME_OPTIONS = (Object.keys(RUNTIME_META) as AgentRuntimeType[])
  .map((v) => ({ value: v, label: RUNTIME_META[v].label }))

const STATUS_OPTIONS = (Object.keys(STATUS_META) as AgentEndpointStatus[])
  .map((v) => ({ value: v, label: STATUS_META[v].label }))

const STEPS = [
  { title: '选择运行时' },
  { title: '接入信息' },
  { title: '保存 Token' },
  { title: '安装命令' },
  { title: '等待上线' },
]

interface ProjectOption { id: number; name: string }

interface TargetFormValues {
  cluster_id?: number | null
  namespace?: string
  endpoint_id?: number | null
  container_name?: string
  service_name?: string
  host_id?: number | null
  unit_name?: string
  jar_path?: string
}

interface WizardFormValues {
  name: string
  project_id?: number
  environment?: string
  target?: TargetFormValues
}

/** 时间字符串转本地可读；非法值原样返回 */
function fmtTime(s?: string | null): string {
  if (!s) return '-'
  const d = new Date(s.replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return s
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** target 兼容对象 / JSON 字符串 */
function targetOf(ep: AgentEndpoint): AgentTarget {
  const raw: unknown = ep.target
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? (parsed as AgentTarget) : {}
    } catch {
      return {}
    }
  }
  return raw && typeof raw === 'object' ? (raw as AgentTarget) : {}
}

/** 列表「目标」列摘要 */
function targetSummary(ep: AgentEndpoint): string {
  const t = targetOf(ep)
  switch (ep.runtime_type) {
    case 'k8s':
      return [t.cluster_id ? `集群 #${t.cluster_id}` : '', t.namespace].filter(Boolean).join(' / ') || '-'
    case 'docker':
      return [t.endpoint_id ? `端点 #${t.endpoint_id}` : '', t.container_name].filter(Boolean).join(' / ') || '-'
    case 'swarm':
      return [t.endpoint_id ? `端点 #${t.endpoint_id}` : '', t.service_name].filter(Boolean).join(' / ') || '-'
    case 'host':
      return [t.host_id ? `主机 #${t.host_id}` : '', t.unit_name || t.jar_path].filter(Boolean).join(' / ') || '-'
    default:
      return '-'
  }
}

/** 只保留当前 runtime 的字段，去掉空值 */
function buildTarget(runtime: AgentRuntimeType, raw?: TargetFormValues): AgentTarget {
  const v = raw || {}
  const trimmed = (s?: string) => {
    const t = (s || '').trim()
    return t || undefined
  }
  const int = (n?: number | null) => (n === undefined || n === null || Number.isNaN(n) ? undefined : Number(n))
  const pick = (obj: AgentTarget): AgentTarget => {
    const out: AgentTarget = {}
    if (obj.cluster_id !== undefined) out.cluster_id = obj.cluster_id
    if (obj.namespace !== undefined) out.namespace = obj.namespace
    if (obj.endpoint_id !== undefined) out.endpoint_id = obj.endpoint_id
    if (obj.container_name !== undefined) out.container_name = obj.container_name
    if (obj.service_name !== undefined) out.service_name = obj.service_name
    if (obj.host_id !== undefined) out.host_id = obj.host_id
    if (obj.unit_name !== undefined) out.unit_name = obj.unit_name
    if (obj.jar_path !== undefined) out.jar_path = obj.jar_path
    return out
  }
  switch (runtime) {
    case 'k8s':
      return pick({ cluster_id: int(v.cluster_id), namespace: trimmed(v.namespace) })
    case 'docker':
      return pick({ endpoint_id: int(v.endpoint_id), container_name: trimmed(v.container_name) })
    case 'swarm':
      return pick({ endpoint_id: int(v.endpoint_id), service_name: trimmed(v.service_name) })
    case 'host':
      return pick({ host_id: int(v.host_id), unit_name: trimmed(v.unit_name), jar_path: trimmed(v.jar_path) })
    default:
      return {}
  }
}

/** install 返回的 command 里 token 是 `***`，用真实 token 替换 */
function fillToken(command: string, token: string): string {
  if (!token) return command
  return command.split('***').join(token)
}

/** GET /agent-endpoints/{id} 可能直接返回 endpoint，也可能包一层 */
function unwrapEndpoint(d: AgentEndpointDetail | null | undefined): AgentEndpoint | null {
  if (!d) return null
  if ('endpoint' in d) return d.endpoint || null
  return d
}

async function copyText(text: string, tip = '已复制到剪贴板') {
  try {
    if (!navigator.clipboard) throw new Error('clipboard unavailable')
    await navigator.clipboard.writeText(text)
    message.success(tip)
  } catch {
    message.warning('自动复制失败，请手动选中文本复制')
  }
}

interface TokenView {
  id: number
  name: string
  token: string
  command?: string
  notes?: string[]
}

interface InstallView {
  name: string
  command: string
  notes: string[]
}

export default function AgentOnboarding() {
  // ---------- 列表 ----------
  const [rows, setRows] = useState<AgentEndpoint[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [loading, setLoading] = useState(false)
  const [projects, setProjects] = useState<ProjectOption[]>([])
  const [runtimeFilter, setRuntimeFilter] = useState<AgentRuntimeType | undefined>(undefined)
  const [statusFilter, setStatusFilter] = useState<AgentEndpointStatus | undefined>(undefined)

  // ---------- 向导 ----------
  const [wizardOpen, setWizardOpen] = useState(false)
  const [step, setStep] = useState(0)
  const [runtime, setRuntime] = useState<AgentRuntimeType>('k8s')
  const [submitting, setSubmitting] = useState(false)
  const [created, setCreated] = useState<AgentEndpoint | null>(null)
  const [tokenOnce, setTokenOnce] = useState('')
  const [install, setInstall] = useState<AgentInstallInfo | null>(null)
  const [installLoading, setInstallLoading] = useState(false)
  const [pollStatus, setPollStatus] = useState<AgentEndpointStatus | null>(null)
  const [pollStopped, setPollStopped] = useState(false)
  const [form] = Form.useForm<WizardFormValues>()

  // ---------- 弹窗 ----------
  const [tokenView, setTokenView] = useState<TokenView | null>(null)
  const [installView, setInstallView] = useState<InstallView | null>(null)

  const load = useCallback(() => {
    setLoading(true)
    listAgentEndpoints({
      runtime_type: runtimeFilter,
      status: statusFilter,
      page,
      page_size: pageSize,
    })
      .then((d) => {
        setRows(d?.items || [])
        setTotal(d?.total || 0)
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [runtimeFilter, statusFilter, page, pageSize])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    getProjects()
      .then((d) => setProjects(((d || []) as ProjectOption[]).map((p) => ({ id: p.id, name: p.name }))))
      .catch(() => setProjects([]))
  }, [])

  // ---------- 向导：打开 / 关闭 / 重置 ----------
  const resetWizard = () => {
    setStep(0)
    setRuntime('k8s')
    setCreated(null)
    setTokenOnce('')
    setInstall(null)
    setPollStatus(null)
    setPollStopped(false)
    setSubmitting(false)
    setInstallLoading(false)
    form.resetFields()
  }

  const openWizard = () => {
    resetWizard()
    form.setFieldsValue({ environment: 'prod', target: {} })
    setWizardOpen(true)
  }

  const closeWizard = () => {
    // Token 只显示一次：已生成后关闭需二次确认
    if (tokenOnce && step >= 2 && step < 4) {
      Modal.confirm({
        title: 'Token 只显示一次',
        content: '关闭向导后将无法再次查看该 Token（可在列表中轮换 token 重新生成）。确定关闭？',
        okText: '仍要关闭',
        okButtonProps: { danger: true },
        cancelText: '继续配置',
        onOk: () => setWizardOpen(false),
      })
      return
    }
    setWizardOpen(false)
  }

  // ---------- 向导：创建 ----------
  const submitCreate = async () => {
    let values: WizardFormValues
    try {
      values = await form.validateFields()
    } catch {
      return // 校验失败，antd 已在字段下提示
    }
    const payload: AgentEndpointPayload = {
      name: (values.name || '').trim(),
      runtime_type: runtime,
      project_id: values.project_id,
      environment: values.environment,
      target: buildTarget(runtime, values.target),
    }
    setSubmitting(true)
    try {
      const d = await createAgentEndpoint(payload)
      if (!d?.endpoint || !d?.token_once) throw new Error('接口未返回 endpoint / token_once')
      setCreated(d.endpoint)
      setTokenOnce(d.token_once)
      setPollStatus(d.endpoint.status || 'pending')
      setStep(2)
      load()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '创建失败')
    } finally {
      setSubmitting(false)
    }
  }

  // ---------- 向导：拉安装命令（*** 替换成真实 token） ----------
  const loadInstall = async () => {
    if (!created) return
    setInstallLoading(true)
    try {
      const info = await getAgentEndpointInstall(created.id, false)
      setInstall({ ...info, notes: info.notes || [], command: fillToken(info.command || '', tokenOnce) })
      setStep(3)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '获取安装命令失败')
    } finally {
      setInstallLoading(false)
    }
  }

  // ---------- 向导：轮询状态（每 5s） ----------
  useEffect(() => {
    if (!wizardOpen || step !== 4 || !created || pollStopped) return
    if (pollStatus === 'connected' || pollStatus === 'revoked' || pollStatus === 'expired') return
    let cancelled = false
    const tick = () => {
      getAgentEndpoint(created.id)
        .then((d) => {
          if (cancelled) return
          const ep = unwrapEndpoint(d)
          if (!ep) return
          setPollStatus(ep.status)
          if (ep.status === 'connected') {
            message.success('Agent 已上线')
            load()
          }
        })
        .catch(() => {})
    }
    tick()
    const timer = window.setInterval(tick, 5000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [wizardOpen, step, created, pollStopped, pollStatus, load])

  // ---------- 列表操作 ----------
  const showInstall = async (ep: AgentEndpoint) => {
    try {
      const info = await getAgentEndpointInstall(ep.id, false)
      setInstallView({ name: ep.name, command: info.command || '', notes: info.notes || [] })
    } catch (err) {
      message.error(err instanceof Error ? err.message : '获取安装命令失败')
    }
  }

  const onRotate = async (ep: AgentEndpoint) => {
    try {
      const d = await rotateAgentEndpointToken(ep.id)
      if (!d?.token_once) throw new Error('接口未返回 token')
      let command = ''
      let notes: string[] = []
      try {
        const info = await getAgentEndpointInstall(ep.id, false)
        command = fillToken(info.command || '', d.token_once)
        notes = info.notes || []
      } catch {
        // 安装命令拿不到不影响 token 展示
      }
      setTokenView({ id: ep.id, name: ep.name, token: d.token_once, command, notes })
      load()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '轮换 token 失败')
    }
  }

  const onRevoke = async (ep: AgentEndpoint) => {
    try {
      await revokeAgentEndpoint(ep.id)
      message.success(`已吊销「${ep.name}」`)
      if (rows.length === 1 && page > 1) setPage(page - 1)
      else load()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '吊销失败')
    }
  }

  // ---------- 表格 ----------
  const columns: ColumnsType<AgentEndpoint> = [
    { title: '名称', dataIndex: 'name', ellipsis: true },
    {
      title: '类型', dataIndex: 'runtime_type', width: 90,
      render: (v: AgentRuntimeType) => {
        const meta = RUNTIME_META[v]
        return meta ? <Tag color={meta.color}>{meta.label}</Tag> : <Tag>{v}</Tag>
      },
    },
    {
      title: '项目', dataIndex: 'project_name', width: 140, ellipsis: true,
      render: (v: string | undefined, r) => v || (r.project_id ? projects.find((p) => p.id === r.project_id)?.name || `#${r.project_id}` : '-'),
    },
    {
      title: '环境', dataIndex: 'environment', width: 80,
      render: (v: string | null | undefined) => (v ? <Tag color={envColor(v)}>{envLabel(v)}</Tag> : '-'),
    },
    {
      title: '目标', key: 'target', ellipsis: true,
      render: (_: unknown, r) => <span title={targetSummary(r)}>{targetSummary(r)}</span>,
    },
    {
      title: '状态', dataIndex: 'status', width: 90,
      render: (v: AgentEndpointStatus) => {
        const meta = STATUS_META[v]
        return meta ? <Tag color={meta.color}>{meta.label}</Tag> : <Tag color="default">{v}</Tag>
      },
    },
    {
      title: '版本', dataIndex: 'version', width: 90,
      render: (v: string | null | undefined) => v || '-',
    },
    {
      title: '最近心跳', dataIndex: 'last_seen_at', width: 160,
      render: (v: string | null | undefined) => fmtTime(v),
    },
    {
      title: '操作', key: 'actions', width: 220,
      render: (_: unknown, r) => (
        <Space size="small">
          <Button type="link" size="small" onClick={() => showInstall(r)}>安装命令</Button>
          <Popconfirm
            title="轮换 Token"
            description={`确认轮换「${r.name}」的 Token？旧 Token 将立即失效。`}
            okText="轮换"
            cancelText="取消"
            onConfirm={() => onRotate(r)}
          >
            <Button type="link" size="small">轮换 Token</Button>
          </Popconfirm>
          <Popconfirm
            title="吊销接入"
            description={`确认吊销「${r.name}」？该 Agent 将无法再上报心跳。`}
            okText="吊销"
            okButtonProps={{ danger: true }}
            cancelText="取消"
            onConfirm={() => onRevoke(r)}
            disabled={r.status === 'revoked'}
          >
            <Button type="link" size="small" danger disabled={r.status === 'revoked'}>吊销</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  // ---------- 向导分步内容 ----------
  const renderStep1 = () => (
    <div>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="选择 Agent 将要监控的运行时"
        description="K8s / Docker / Swarm 走平台纳管的集群或端点；主机模式需要在目标主机上部署 systemd 服务或 JAR 进程。"
      />
      <Radio.Group
        value={runtime}
        optionType="button"
        buttonStyle="solid"
        size="large"
        onChange={(e) => {
          setRuntime(e.target.value as AgentRuntimeType)
          form.setFieldsValue({ target: {} })
        }}
        options={RUNTIME_OPTIONS}
      />
    </div>
  )

  const renderStep2 = () => (
    <Form<WizardFormValues> form={form} layout="vertical" preserve={false}>
      <Form.Item
        name="name"
        label="接入名称"
        rules={[{ required: true, whitespace: true, message: '请输入接入名称' }]}
      >
        <Input placeholder="如 prod-k8s-order-agent" maxLength={128} />
      </Form.Item>
      <Form.Item name="project_id" label="所属项目">
        <Select
          allowClear
          placeholder="可选，不选则为平台级"
          options={projects.map((p) => ({ value: p.id, label: p.name }))}
          showSearch
          optionFilterProp="label"
        />
      </Form.Item>
      <Form.Item name="environment" label="环境">
        <Select allowClear placeholder="可选" options={ENV_OPTIONS.map((e) => ({ value: e.value, label: e.label }))} />
      </Form.Item>

      {runtime === 'k8s' && (
        <>
          <Form.Item
            name={['target', 'cluster_id']}
            label="集群 ID"
            rules={[{ required: true, message: '请输入集群 ID' }]}
          >
            <InputNumber min={1} style={{ width: '100%' }} placeholder="平台纳管的 K8s 集群 ID" />
          </Form.Item>
          <Form.Item
            name={['target', 'namespace']}
            label="Namespace"
            rules={[{ required: true, whitespace: true, message: '请输入 Namespace' }]}
          >
            <Input placeholder="如 default" />
          </Form.Item>
        </>
      )}

      {runtime === 'docker' && (
        <>
          <Form.Item
            name={['target', 'endpoint_id']}
            label="Docker 端点 ID"
            rules={[{ required: true, message: '请输入端点 ID' }]}
          >
            <InputNumber min={1} style={{ width: '100%' }} placeholder="Docker 端点 ID" />
          </Form.Item>
          <Form.Item
            name={['target', 'container_name']}
            label="容器名"
            rules={[{ required: true, whitespace: true, message: '请输入容器名' }]}
          >
            <Input placeholder="如 order-service-1" />
          </Form.Item>
        </>
      )}

      {runtime === 'swarm' && (
        <>
          <Form.Item
            name={['target', 'endpoint_id']}
            label="Swarm 端点 ID"
            rules={[{ required: true, message: '请输入端点 ID' }]}
          >
            <InputNumber min={1} style={{ width: '100%' }} placeholder="Swarm 端点 ID" />
          </Form.Item>
          <Form.Item
            name={['target', 'service_name']}
            label="服务名"
            rules={[{ required: true, whitespace: true, message: '请输入服务名' }]}
          >
            <Input placeholder="如 order-service" />
          </Form.Item>
        </>
      )}

      {runtime === 'host' && (
        <>
          <Form.Item
            name={['target', 'host_id']}
            label="主机 ID"
            rules={[{ required: true, message: '请输入主机 ID' }]}
          >
            <InputNumber min={1} style={{ width: '100%' }} placeholder="平台纳管主机 ID" />
          </Form.Item>
          <Form.Item name={['target', 'unit_name']} label="systemd 单元名">
            <Input placeholder="如 order-service.service（与 JAR 路径二选一）" />
          </Form.Item>
          <Form.Item
            name={['target', 'jar_path']}
            label="JAR 路径"
            dependencies={[['target', 'unit_name']]}
            rules={[
              ({ getFieldValue }) => ({
                validator(_, value: string | undefined) {
                  const unit = (getFieldValue(['target', 'unit_name']) || '').trim()
                  if (unit || (value || '').trim()) return Promise.resolve()
                  return Promise.reject(new Error('systemd 单元名与 JAR 路径至少填一项'))
                },
              }),
            ]}
          >
            <Input placeholder="如 /opt/apps/order-service.jar" />
          </Form.Item>
        </>
      )}
    </Form>
  )

  const renderStep3 = () => (
    <div>
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 16 }}
        message="该 Token 只显示一次"
        description="关闭向导后不可再查看。请立刻复制并妥善保存；如丢失，请在列表中轮换 Token（旧 Token 会立即失效）。"
      />
      <div
        style={{
          display: 'flex', alignItems: 'center', gap: 12,
          background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 8, padding: 16,
        }}
      >
        <Typography.Text code style={{ fontSize: 16, wordBreak: 'break-all', flex: 1 }}>
          {tokenOnce}
        </Typography.Text>
        <Button type="primary" icon={<CopyOutlined />} onClick={() => copyText(tokenOnce, 'Token 已复制')}>
          复制 Token
        </Button>
      </div>
      {created && (
        <div style={{ marginTop: 12, color: '#8c8c8c', fontSize: 12 }}>
          接入 ID：{created.id} · 名称：{created.name} · 状态：
          {STATUS_META[pollStatus || created.status]?.label || created.status}
        </div>
      )}
    </div>
  )

  const renderStep4 = () => (
    <div>
      {installLoading && <div style={{ marginBottom: 12, color: '#8c8c8c' }}>正在获取安装命令…</div>}
      {install ? (
        <>
          <Space style={{ marginBottom: 12 }}>
            <Tag color="blue">{RUNTIME_META[install.runtime_type]?.label || install.runtime_type}</Tag>
            {install.platform && <Tag>{install.platform}</Tag>}
          </Space>
          <pre
            style={{
              background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 8, padding: 12,
              whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 12, maxHeight: 260, overflow: 'auto',
            }}
          >
            {install.command}
          </pre>
          <Space>
            <Button type="primary" icon={<CopyOutlined />} onClick={() => copyText(install.command, '安装命令已复制')}>
              复制安装命令
            </Button>
          </Space>
          {install.notes && install.notes.length > 0 && (
            <Alert
              type="info"
              style={{ marginTop: 16 }}
              message="安装说明"
              description={
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {install.notes.map((n, i) => <li key={i}>{n}</li>)}
                </ul>
              }
            />
          )}
        </>
      ) : (
        !installLoading && <Alert type="warning" showIcon message="未获取到安装命令，请点击下方「重试」" />
      )}
    </div>
  )

  const renderStep5 = () => {
    const status = pollStatus || created?.status || 'pending'
    const meta = STATUS_META[status] || STATUS_META.pending
    return (
      <div>
        {status === 'connected' ? (
          <Alert
            type="success"
            showIcon
            icon={<CheckCircleOutlined />}
            message="Agent 已上线"
            description="已收到该 Agent 的心跳，可以关闭向导。"
            style={{ marginBottom: 16 }}
          />
        ) : (
          <Alert
            type="info"
            showIcon
            message={pollStopped ? '已停止轮询' : '正在等待 Agent 上报心跳（每 5 秒检查一次）'}
            description="在目标环境执行上一步的安装命令后，Agent 会自动连接平台。"
            style={{ marginBottom: 16 }}
          />
        )}
        <div style={{ marginBottom: 16 }}>
          当前状态：<Tag color={meta.color}>{meta.label}</Tag>
          {created && <span style={{ marginLeft: 12, color: '#8c8c8c' }}>接入 ID：{created.id}</span>}
        </div>
        <Space>
          <Button
            onClick={async () => {
              if (!created) return
              try {
                const d = await getAgentEndpoint(created.id)
                const ep = unwrapEndpoint(d)
                if (ep) {
                  setPollStatus(ep.status)
                  if (ep.status === 'connected') message.success('Agent 已上线')
                  else message.info(`当前状态：${STATUS_META[ep.status]?.label || ep.status}`)
                  load()
                }
              } catch {
                // 拦截器已提示
              }
            }}
          >
            立即检查
          </Button>
          <Button onClick={() => setPollStopped(true)} disabled={pollStopped || status === 'connected'}>
            我已安装完成（停止轮询）
          </Button>
        </Space>
      </div>
    )
  }

  const stepBody = () => {
    switch (step) {
      case 0: return renderStep1()
      case 1: return renderStep2()
      case 2: return renderStep3()
      case 3: return renderStep4()
      default: return renderStep5()
    }
  }

  const footer = () => {
    if (step === 0) {
      return (
        <Space>
          <Button onClick={closeWizard}>取消</Button>
          <Button type="primary" onClick={() => setStep(1)}>下一步</Button>
        </Space>
      )
    }
    if (step === 1) {
      return (
        <Space>
          <Button onClick={() => setStep(0)}>上一步</Button>
          <Button type="primary" loading={submitting} onClick={submitCreate}>创建并生成 Token</Button>
        </Space>
      )
    }
    if (step === 2) {
      return (
        <Space>
          <Button onClick={() => copyText(tokenOnce, 'Token 已复制')} icon={<CopyOutlined />}>复制 Token</Button>
          <Button type="primary" loading={installLoading} onClick={loadInstall}>下一步：安装命令</Button>
        </Space>
      )
    }
    if (step === 3) {
      return (
        <Space>
          <Button onClick={() => setStep(2)}>上一步</Button>
          {!install && <Button onClick={loadInstall} loading={installLoading}>重试</Button>}
          <Button type="primary" disabled={!install} onClick={() => { setPollStopped(false); setStep(4) }}>
            下一步：等待上线
          </Button>
        </Space>
      )
    }
    return (
      <Space>
        {pollStatus !== 'connected' && <Button onClick={() => setPollStopped(true)} disabled={pollStopped}>停止轮询</Button>}
        <Button type="primary" onClick={() => setWizardOpen(false)}>完成</Button>
      </Space>
    )
  }

  return (
    <div>
      <Card
        title="Agent 接入"
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={load}>刷新</Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openWizard}>新建接入</Button>
          </Space>
        }
      >
        <Space wrap style={{ marginBottom: 16 }}>
          <Select
            allowClear
            placeholder="全部运行时"
            style={{ width: 140 }}
            value={runtimeFilter}
            onChange={(v) => { setRuntimeFilter(v); setPage(1) }}
            options={RUNTIME_OPTIONS}
          />
          <Select
            allowClear
            placeholder="全部状态"
            style={{ width: 130 }}
            value={statusFilter}
            onChange={(v) => { setStatusFilter(v); setPage(1) }}
            options={STATUS_OPTIONS}
          />
          <Button onClick={() => { setRuntimeFilter(undefined); setStatusFilter(undefined); setPage(1) }}>重置</Button>
        </Space>

        <Table<AgentEndpoint>
          rowKey="id"
          size="small"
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

      {/* 新建向导 */}
      <Modal
        title="新建 Agent 接入"
        open={wizardOpen}
        width={760}
        onCancel={closeWizard}
        footer={footer()}
        maskClosable={false}
        destroyOnClose
        afterClose={resetWizard}
      >
        <Steps
          current={step}
          size="small"
          style={{ marginBottom: 24 }}
          items={STEPS.map((s) => ({ title: s.title }))}
        />
        {stepBody()}
      </Modal>

      {/* 轮换后的 token 展示 */}
      <Modal
        title={`Token 已轮换 · ${tokenView?.name || ''}`}
        open={!!tokenView}
        onCancel={() => setTokenView(null)}
        footer={<Button type="primary" onClick={() => setTokenView(null)}>我已保存</Button>}
        width={680}
        destroyOnClose
      >
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="该 Token 只显示一次"
          description="关闭后不可再查看，请立即复制保存；旧 Token 已失效。"
        />
        <div
          style={{
            display: 'flex', alignItems: 'center', gap: 12,
            background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 8, padding: 16,
          }}
        >
          <Typography.Text code style={{ fontSize: 16, wordBreak: 'break-all', flex: 1 }}>
            {tokenView?.token}
          </Typography.Text>
          <Button
            type="primary"
            icon={<CopyOutlined />}
            onClick={() => tokenView && copyText(tokenView.token, 'Token 已复制')}
          >
            复制 Token
          </Button>
        </div>
        {tokenView?.command ? (
          <>
            <div style={{ margin: '16px 0 8px', fontWeight: 500 }}>安装命令</div>
            <pre
              style={{
                background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 8, padding: 12,
                whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 12, maxHeight: 240, overflow: 'auto',
              }}
            >
              {tokenView.command}
            </pre>
            <Button icon={<CopyOutlined />} onClick={() => tokenView?.command && copyText(tokenView.command, '安装命令已复制')}>
              复制安装命令
            </Button>
          </>
        ) : (
          <Alert
            style={{ marginTop: 16 }}
            type="info"
            showIcon
            message="未取到安装命令"
            description="可在列表中点「安装命令」查看，并把命令中的 *** 替换为上面的 Token。"
          />
        )}
        {tokenView?.notes && tokenView.notes.length > 0 && (
          <Alert
            type="info"
            style={{ marginTop: 16 }}
            message="安装说明"
            description={
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {tokenView.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            }
          />
        )}
      </Modal>

      {/* 已有 endpoint 的安装命令（token 已掩码） */}
      <Modal
        title={`安装命令 · ${installView?.name || ''}`}
        open={!!installView}
        onCancel={() => setInstallView(null)}
        width={680}
        footer={
          <Space>
            <Button onClick={() => setInstallView(null)}>关闭</Button>
            <Button
              type="primary"
              icon={<CopyOutlined />}
              onClick={() => installView && copyText(installView.command, '安装命令已复制')}
            >
              复制安装命令
            </Button>
          </Space>
        }
        destroyOnClose
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="命令中的 Token 已掩码为 ***"
          description="首次创建时 Token 只显示一次。如需重新获取真实 Token，请在列表中执行「轮换 Token」。"
        />
        <pre
          style={{
            background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 8, padding: 12,
            whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 12, maxHeight: 260, overflow: 'auto',
          }}
        >
          {installView?.command}
        </pre>
        {installView?.notes && installView.notes.length > 0 && (
          <Alert
            type="info"
            style={{ marginTop: 16 }}
            message="安装说明"
            description={
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {installView.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            }
          />
        )}
      </Modal>
    </div>
  )
}
