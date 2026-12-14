// 应用中心（C1）：K8s / Docker / Swarm / JAR 四种运行时的应用登记、筛选、编辑、健康刷新
// 权限由后端按项目角色判定，前端不做额外门槛
import { useCallback, useEffect, useState } from 'react'
import type { ColumnsType } from 'antd/es/table'
import {
  Button, Card, Drawer, Dropdown, Form, Input, InputNumber, Modal, Select, Space, Tag, message,
} from 'antd'
import { MoreOutlined, PlusOutlined, ReloadOutlined, SyncOutlined } from '@ant-design/icons'
import type { Application, ApplicationPayload, ApplicationRuntimeType, ApplicationStatus, ApplicationTarget } from '../types'
import {
  listApplications, createApplication, updateApplication, deleteApplication,
  refreshApplication, getProjects,
} from '../services/api'
import { ENV_OPTIONS, envColor, envLabel } from '../utils/env'
import { useNavigate } from 'react-router-dom'
import { getProjectResources } from '../services/api'
import type { ProjectResources } from '../types'
import { useProject } from '../components/ProjectContext'
import Timeline from '../components/Timeline'
import { DataTable, FilterBar, PageHeader } from '../components/ui'

const RUNTIME_META: Record<ApplicationRuntimeType, { label: string; color: string }> = {
  k8s: { label: 'K8s', color: 'blue' },
  docker: { label: 'Docker', color: 'geekblue' },
  swarm: { label: 'Swarm', color: 'purple' },
  jar: { label: 'JAR', color: 'cyan' },
}

const STATUS_META: Record<ApplicationStatus, { label: string; color: string }> = {
  unknown: { label: '未知', color: 'default' },
  ok: { label: '正常', color: 'green' },
  unreachable: { label: '不可达', color: 'red' },
}

const RUNTIME_OPTIONS = (Object.keys(RUNTIME_META) as ApplicationRuntimeType[])
  .map((v) => ({ value: v, label: RUNTIME_META[v].label }))

/** 时间字符串转本地可读；非法值原样返回 */
function fmtTime(s?: string): string {
  if (!s) return '-'
  const d = new Date(s.replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return s
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** target 兼容对象 / JSON 字符串，统一收窄为对象 */
function targetOf(app: Application): ApplicationTarget {
  const raw: unknown = app.target
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? (parsed as ApplicationTarget) : {}
    } catch {
      return {}
    }
  }
  return raw && typeof raw === 'object' ? (raw as ApplicationTarget) : {}
}

/** target 摘要展示（列表「目标」列） */
function targetSummary(app: Application): string {
  const t = targetOf(app)
  switch (app.runtime_type) {
    case 'k8s':
      return [t.cluster_id ? `集群 #${t.cluster_id}` : '', t.namespace, t.kind, t.name].filter(Boolean).join(' / ') || '-'
    case 'docker':
      return [t.endpoint_id ? `端点 #${t.endpoint_id}` : '', t.container_name].filter(Boolean).join(' / ') || '-'
    case 'swarm':
      return [t.endpoint_id ? `端点 #${t.endpoint_id}` : '', t.service_name].filter(Boolean).join(' / ') || '-'
    case 'jar':
      return [t.host_id ? `主机 #${t.host_id}` : '', t.unit_name || t.jar_path].filter(Boolean).join(' / ') || '-'
    default:
      return '-'
  }
}

interface ProjectOption { id: number; name: string }
interface TargetFormValues {
  cluster_id?: number | null
  namespace?: string
  kind?: string
  name?: string
  endpoint_id?: number | null
  container_name?: string
  service_name?: string
  host_id?: number | null
  unit_name?: string
  jar_path?: string
}
interface AppFormValues {
  project_id: number
  name: string
  environment: string
  runtime_type: ApplicationRuntimeType
  log_path?: string
  target: TargetFormValues
}

/** 只保留当前 runtime 的字段，去掉空值；数字字段转 number */
function buildTarget(runtime: ApplicationRuntimeType, raw?: TargetFormValues): ApplicationTarget {
  const v = raw || {}
  const trimmed = (s?: string) => {
    const t = (s || '').trim()
    return t || undefined
  }
  const int = (n?: number | null) => (n === undefined || n === null || Number.isNaN(n) ? undefined : Number(n))
  const pick = (obj: ApplicationTarget): ApplicationTarget => {
    const out: ApplicationTarget = {}
    for (const [k, val] of Object.entries(obj)) {
      if (val !== undefined && val !== '') out[k] = val
    }
    return out
  }
  switch (runtime) {
    case 'k8s':
      return pick({ cluster_id: int(v.cluster_id), namespace: trimmed(v.namespace), kind: trimmed(v.kind), name: trimmed(v.name) })
    case 'docker':
      return pick({ endpoint_id: int(v.endpoint_id), container_name: trimmed(v.container_name) })
    case 'swarm':
      return pick({ endpoint_id: int(v.endpoint_id), service_name: trimmed(v.service_name) })
    case 'jar':
      return pick({ host_id: int(v.host_id), unit_name: trimmed(v.unit_name), jar_path: trimmed(v.jar_path) })
    default:
      return {}
  }
}

/** 编辑时把已有 target 拆成表单值 */
function toFormTarget(app: Application): TargetFormValues {
  const t = targetOf(app)
  return {
    cluster_id: t.cluster_id ?? undefined,
    namespace: t.namespace ?? undefined,
    kind: t.kind ?? undefined,
    name: t.name ?? undefined,
    endpoint_id: t.endpoint_id ?? undefined,
    container_name: t.container_name ?? undefined,
    service_name: t.service_name ?? undefined,
    host_id: t.host_id ?? undefined,
    unit_name: t.unit_name ?? undefined,
    jar_path: t.jar_path ?? undefined,
  }
}

export default function ApplicationCenter() {
  const [rows, setRows] = useState<Application[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [loading, setLoading] = useState(false)
  const [projects, setProjects] = useState<ProjectOption[]>([])

  // 筛选
  const { viewMode, activeProjectId } = useProject()
  const [projectFilter, setProjectFilter] = useState<number | undefined>(undefined)
  const navigate = useNavigate()
  const effectiveProjectId = viewMode === 'project' ? (activeProjectId ?? undefined) : projectFilter
  const [projRes, setProjRes] = useState<ProjectResources | null>(null)

  useEffect(() => {
    if (viewMode !== 'project' || !activeProjectId) {
      setProjRes(null)
      return
    }
    getProjectResources(activeProjectId).then((r) => setProjRes(r || null)).catch(() => setProjRes(null))
  }, [viewMode, activeProjectId])
  const [envFilter, setEnvFilter] = useState<string | undefined>(undefined)
  const [runtimeFilter, setRuntimeFilter] = useState<string | undefined>(undefined)
  const [statusFilter, setStatusFilter] = useState<string | undefined>(undefined)

  // 弹窗
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<Application | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [timelineApp, setTimelineApp] = useState<Application | null>(null)
  const [form] = Form.useForm<AppFormValues>()
  const runtimeType: ApplicationRuntimeType = Form.useWatch('runtime_type', form) || 'k8s'

  const load = useCallback(() => {
    setLoading(true)
    listApplications({
      project_id: effectiveProjectId,
      environment: envFilter,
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
  }, [effectiveProjectId, envFilter, runtimeFilter, statusFilter, page, pageSize])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    getProjects()
      .then((d) => setProjects(((d || []) as ProjectOption[]).map((p) => ({ id: p.id, name: p.name }))))
      .catch(() => setProjects([]))
  }, [])

  const openCreate = () => {
    setEditing(null)
    form.resetFields()
    form.setFieldsValue({ runtime_type: 'k8s', environment: 'prod', target: {} })
    setModalOpen(true)
  }

  const openEdit = (app: Application) => {
    setEditing(app)
    form.resetFields()
    form.setFieldsValue({
      project_id: app.project_id,
      name: app.name,
      environment: app.environment || undefined,
      runtime_type: app.runtime_type,
      log_path: app.log_path || '',
      target: toFormTarget(app),
    })
    setModalOpen(true)
  }

  const submit = async () => {
    let values: AppFormValues
    try {
      values = await form.validateFields()
    } catch {
      return // 校验失败，antd 已在字段下提示
    }
    const payload: ApplicationPayload = {
      project_id: Number(values.project_id),
      name: (values.name || '').trim(),
      environment: values.environment,
      runtime_type: values.runtime_type,
      target: buildTarget(values.runtime_type, values.target),
      log_path: (values.log_path || '').trim(),
    }
    setSubmitting(true)
    try {
      if (editing) {
        await updateApplication(editing.id, payload)
        message.success('已保存')
      } else {
        await createApplication(payload)
        message.success('已创建')
      }
      setModalOpen(false)
      setEditing(null)
      load()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '提交失败')
    } finally {
      setSubmitting(false)
    }
  }

  const onDelete = async (app: Application) => {
    try {
      await deleteApplication(app.id)
      message.success('已删除')
      // 当前页删空则回退一页
      if (rows.length === 1 && page > 1) setPage(page - 1)
      else load()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '删除失败')
    }
  }

  const onRefreshHealth = async (app: Application) => {
    try {
      const h = await refreshApplication(app.id)
      const label = STATUS_META[h?.status]?.label ?? h?.status
      const text = `健康刷新：${label}${h?.reason ? `（${h.reason}）` : ''}`
      if (h?.status === 'ok') message.success(text)
      else if (h?.status === 'unreachable') message.error(text)
      else message.info(text)
      load()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '刷新失败')
    }
  }

  const resetFilters = () => {
    setProjectFilter(undefined)
    setEnvFilter(undefined)
    setRuntimeFilter(undefined)
    setStatusFilter(undefined)
    setPage(1)
  }

  const columns: ColumnsType<Application> = [
    { title: '名称', dataIndex: 'name', ellipsis: true },
    {
      title: '项目', dataIndex: 'project_name', width: 140, ellipsis: true,
      render: (v: string | undefined, r) => v || projects.find((p) => p.id === r.project_id)?.name || `#${r.project_id}`,
    },
    {
      title: '环境', dataIndex: 'environment', width: 90,
      render: (v: string) => (v ? <Tag color={envColor(v)}>{envLabel(v)}</Tag> : '-'),
    },
    {
      title: '运行时', dataIndex: 'runtime_type', width: 100,
      render: (v: ApplicationRuntimeType) => {
        const meta = RUNTIME_META[v]
        return meta ? <Tag color={meta.color}>{meta.label}</Tag> : <Tag>{v}</Tag>
      },
    },
    {
      title: '目标', key: 'target', ellipsis: true,
      render: (_: unknown, r) => <span title={targetSummary(r)}>{targetSummary(r)}</span>,
    },
    {
      title: '状态', dataIndex: 'status', width: 90,
      render: (v: ApplicationStatus) => {
        const meta = STATUS_META[v]
        return meta ? <Tag color={meta.color}>{meta.label}</Tag> : <Tag color="default">{v}</Tag>
      },
    },
    {
      title: '创建时间', dataIndex: 'created_at', width: 150,
      render: (v: string) => fmtTime(v),
    },
    {
      title: '操作', key: 'actions', width: 70,
      render: (_: unknown, r) => (
        <Dropdown
          trigger={['click']}
          menu={{
            items: [
              { key: 'edit', label: '编辑' },
              { key: 'refresh', label: '刷新健康', icon: <SyncOutlined /> },
              { key: 'timeline', label: '时间线' },
              { key: 'delete', label: '删除', danger: true },
            ],
            onClick: ({ key }) => {
              if (key === 'edit') openEdit(r)
              else if (key === 'refresh') onRefreshHealth(r)
              else if (key === 'timeline') setTimelineApp(r)
              else if (key === 'delete') {
                Modal.confirm({
                  title: '删除应用',
                  content: `确认删除「${r.name}」？`,
                  okText: '删除',
                  cancelText: '取消',
                  okButtonProps: { danger: true },
                  onOk: () => onDelete(r),
                })
              }
            },
          }}
        >
          <Button size="small" type="link" icon={<MoreOutlined />} />
        </Dropdown>
      ),
    },
  ]

  const runtime = runtimeType

  return (
    <div>
      <PageHeader
        title="应用中心"
        subtitle="登记 K8s / Docker / Swarm / JAR 四种运行时的应用，支持筛选、编辑与健康刷新"
        extra={(
          <>
            <Button icon={<ReloadOutlined />} onClick={load}>刷新</Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>新建应用</Button>
          </>
        )}
      />

      {viewMode === 'project' && projRes && (
        <Card size="small" title="本项目已划分资源" style={{ marginBottom: 12 }}>
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            <div>
              <span style={{ color: 'var(--faint)', marginRight: 8 }}>K8s 命名空间 ({projRes.cluster_ns?.length || 0})：</span>
              {(projRes.cluster_ns || []).length ? (projRes.cluster_ns || []).map((c) => (
                <Tag
                  key={c.id}
                  color="blue"
                  style={{ cursor: 'pointer', marginBottom: 4 }}
                  onClick={() => {
                    const sameClusterNs = (projRes.cluster_ns || [])
                      .filter((x) => x.cluster_id === c.cluster_id)
                      .map((x) => x.namespace)
                    navigate(`/clusters/${c.cluster_id}/workloads/deployments?ns=${encodeURIComponent(c.namespace)}&allowed_ns=${encodeURIComponent(sameClusterNs.join(','))}`)
                  }}
                >
                  {c.cluster_name || `Cluster#${c.cluster_id}`} / {c.namespace}
                </Tag>
              )) : <span style={{ color: '#bbb' }}>暂未绑定</span>}
            </div>
            <div>
              <span style={{ color: 'var(--faint)', marginRight: 8 }}>虚拟机 / 主机 ({projRes.hosts?.length || 0})：</span>
              {(projRes.hosts || []).length ? (projRes.hosts || []).map((h) => (
                <Tag
                  key={h.id}
                  color="cyan"
                  style={{ cursor: 'pointer', marginBottom: 4 }}
                  onClick={() => navigate('/resources/hosts')}
                >
                  {h.host_name || `Host#${h.host_id}`} ({h.permission || 'read'})
                </Tag>
              )) : <span style={{ color: '#bbb' }}>暂未绑定</span>}
            </div>
            <div>
              <span style={{ color: 'var(--faint)', marginRight: 8 }}>数据库 ({projRes.db?.length || 0})：</span>
              {(projRes.db || []).length ? (projRes.db || []).map((d) => (
                <Tag
                  key={d.id}
                  color="geekblue"
                  style={{ cursor: 'pointer', marginBottom: 4 }}
                  onClick={() => d.db_connection_id && navigate(`/resources/databases/${d.db_connection_id}`)}
                >
                  {d.db_name || `DB#${d.db_connection_id}`}
                </Tag>
              )) : <span style={{ color: '#bbb' }}>暂未绑定</span>}
            </div>
          </Space>
        </Card>
      )}
      <>
        <FilterBar>
          {viewMode !== 'project' && (
            <Select
              allowClear
              placeholder="全部项目"
              style={{ width: 180 }}
              value={projectFilter}
              onChange={(v) => { setProjectFilter(v); setPage(1) }}
              options={projects.map((p) => ({ value: p.id, label: p.name }))}
            />
          )}
          <Select
            allowClear
            placeholder="全部环境"
            style={{ width: 130 }}
            value={envFilter}
            onChange={(v) => { setEnvFilter(v); setPage(1) }}
            options={ENV_OPTIONS.map((e) => ({ value: e.value, label: e.label }))}
          />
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
            options={(Object.keys(STATUS_META) as ApplicationStatus[]).map((s) => ({ value: s, label: STATUS_META[s].label }))}
          />
          <Button onClick={resetFilters}>重置</Button>
        </FilterBar>

        <DataTable<Application>
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={rows}
          emptyTitle="暂无应用"
          emptyDescription="点击右上角「新建应用」登记第一个应用"
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (t) => `共 ${t} 条`,
            onChange: (p, ps) => { setPage(p); setPageSize(ps) },
          }}
        />
      </>

      <Modal
        title={editing ? '编辑应用' : '新建应用'}
        open={modalOpen}
        onOk={submit}
        confirmLoading={submitting}
        onCancel={() => { setModalOpen(false); setEditing(null) }}
        okText="保存"
        cancelText="取消"
        destroyOnClose
        width={620}
      >
        <Form<AppFormValues> form={form} layout="vertical" preserve={false}>
          <Form.Item name="project_id" label="项目" rules={[{ required: true, message: '请选择项目' }]}>
            <Select
              placeholder="选择项目"
              options={projects.map((p) => ({ value: p.id, label: p.name }))}
              showSearch
              optionFilterProp="label"
            />
          </Form.Item>
          <Form.Item
            name="name"
            label="应用名称"
            rules={[{ required: true, whitespace: true, message: '请输入应用名称' }]}
          >
            <Input placeholder="如 order-service" maxLength={128} />
          </Form.Item>
          <Form.Item name="environment" label="环境" rules={[{ required: true, message: '请选择环境' }]}>
            <Select placeholder="选择环境" options={ENV_OPTIONS.map((e) => ({ value: e.value, label: e.label }))} />
          </Form.Item>
          <Form.Item name="runtime_type" label="运行时" rules={[{ required: true, message: '请选择运行时' }]}>
            <Select
              placeholder="选择运行时"
              options={RUNTIME_OPTIONS}
              onChange={() => form.setFieldsValue({ target: {} })}
            />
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
                <Input placeholder="default" />
              </Form.Item>
              <Form.Item
                name={['target', 'kind']}
                label="工作负载类型"
                rules={[{ required: true, message: '请选择工作负载类型' }]}
              >
                <Select
                  placeholder="Deployment / StatefulSet / DaemonSet"
                  options={['Deployment', 'StatefulSet', 'DaemonSet'].map((k) => ({ value: k, label: k }))}
                />
              </Form.Item>
              <Form.Item
                name={['target', 'name']}
                label="工作负载名称"
                rules={[{ required: true, whitespace: true, message: '请输入工作负载名称' }]}
              >
                <Input placeholder="如 order-service" />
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

          {runtime === 'jar' && (
            <>
              <Form.Item
                name={['target', 'host_id']}
                label="主机 ID"
                rules={[{ required: true, message: '请输入主机 ID' }]}
              >
                <InputNumber min={1} style={{ width: '100%' }} placeholder="平台纳管主机 ID" />
              </Form.Item>
              <Form.Item
                name={['target', 'unit_name']}
                label="systemd 单元名"
                dependencies={[['target', 'jar_path']]}
                rules={[{
                  validator: async (_rule, value: string | undefined) => {
                    const jarPath = form.getFieldValue(['target', 'jar_path'])
                    if ((value || '').trim() || (typeof jarPath === 'string' && jarPath.trim())) return
                    throw new Error('单元名与 Jar 路径至少填一个')
                  },
                }]}
              >
                <Input placeholder="如 order-service.service（与 Jar 路径二选一）" />
              </Form.Item>
              <Form.Item
                name={['target', 'jar_path']}
                label="Jar 路径"
                dependencies={[['target', 'unit_name']]}
                rules={[{
                  validator: async (_rule, value: string | undefined) => {
                    const unit = form.getFieldValue(['target', 'unit_name'])
                    if ((value || '').trim() || (typeof unit === 'string' && unit.trim())) return
                    throw new Error('单元名与 Jar 路径至少填一个')
                  },
                }]}
              >
                <Input placeholder="如 /opt/app/order-service.jar（与单元名二选一）" />
              </Form.Item>
            </>
          )}

          <Form.Item name="log_path" label="日志路径">
            <Input placeholder="如 /var/log/order-service/app.log（可选）" maxLength={500} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={timelineApp ? `时间线 · ${timelineApp.name}` : '时间线'}
        width={520}
        open={!!timelineApp}
        onClose={() => setTimelineApp(null)}
        destroyOnClose
      >
        {timelineApp ? (
          <Timeline objectType="application" objectId={timelineApp.id} />
        ) : null}
      </Drawer>
    </div>
  )
}
