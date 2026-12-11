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
import { getClusters, getClusterNamespaces, getDBConnections, getHosts, getNamespacePods, getPodContainers, getProjectResources, getProjectHosts } from '../services/api'
import { useProject } from '../components/ProjectContext'
import { isAdmin } from '../utils/auth'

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
  const [diagKind, setDiagKind] = useState<'k8s' | 'db' | 'host' | 'docker'>('k8s')
  const [clusters, setClusters] = useState<Array<{ id: number; name: string }>>([])
  const [nsList, setNsList] = useState<string[]>([])
  const [projectNsMap, setProjectNsMap] = useState<Record<number, string[]>>({})
  const [podList, setPodList] = useState<string[]>([])
  const [containerList, setContainerList] = useState<string[]>([])
  const [dbList, setDbList] = useState<Array<{ id: number; name: string; db_type?: string }>>([])
  const [hostList, setHostList] = useState<Array<{ id: number; name: string; host?: string }>>([])

  const { viewMode, activeProjectId, activeProject } = useProject()
  const admin = isAdmin()
  const myProjRole = (activeProject as unknown as { my_role?: string; permission?: string } | null)?.my_role
    || (activeProject as unknown as { my_role?: string; permission?: string } | null)?.permission
    || ''
  const canCreateRun = admin || myProjRole === 'manager'

  useEffect(() => {
    if (!modalOpen) return
    if (viewMode === 'project' && activeProjectId) {
      Promise.all([
        getClusters().catch(() => []),
        getDBConnections().catch(() => []),
        getHosts().catch(() => []),
        getProjectResources(activeProjectId).catch(() => null),
        getProjectHosts(activeProjectId).catch(() => []),
      ]).then(([cls, dbs, hs, res, phs]) => {
        const allowCls = new Set((res?.cluster_ns || []).map((c) => c.cluster_id))
        const nsMap: Record<number, string[]> = {}
        for (const c of res?.cluster_ns || []) {
          if (!c.namespace) continue
          if (!nsMap[c.cluster_id]) nsMap[c.cluster_id] = []
          if (!nsMap[c.cluster_id].includes(c.namespace)) nsMap[c.cluster_id].push(c.namespace)
        }
        setProjectNsMap(nsMap)
        const allowDbs = new Set((res?.db || []).map((d) => d.db_connection_id).filter((id): id is number => id != null))
        const allowHosts = new Set((phs || []).map((h) => h.host_id))
        setClusters(((cls as unknown as Array<{ id: number; name: string }>) || []).filter((c) => allowCls.has(c.id)))
        setDbList(((dbs as unknown as Array<{ id: number; name: string; db_type?: string }>) || []).filter((d) => allowDbs.has(d.id)))
        setHostList(((hs as unknown as Array<{ id: number; name: string; host?: string }>) || []).filter((h) => allowHosts.has(h.id)))
      })
      return
    }
    getClusters().then((d) => setClusters((d as unknown as Array<{ id: number; name: string }>) || [])).catch(() => {})
    getDBConnections().then((d) => setDbList((d as unknown as Array<{ id: number; name: string; db_type?: string }>) || [])).catch(() => {})
    getHosts().then((d) => setHostList((d as unknown as Array<{ id: number; name: string; host?: string }>) || [])).catch(() => {})
  }, [modalOpen, viewMode, activeProjectId])
  const [form] = Form.useForm<Record<string, unknown>>()

  const load = useCallback((silent = false) => {
    if (viewMode === 'project' && !activeProjectId) {
      setRows([])
      setTotal(0)
      return
    }
    if (!silent) setLoading(true)
    if (viewMode === 'project' && activeProjectId) {
      Promise.all([
        listRuns({
          status: statusFilter,
          source: sourceFilter,
          resource_type: resourceFilter,
          include_archived: showArchived,
          page: 1,
          page_size: 200,
        }),
        getProjectResources(activeProjectId).catch(() => null),
        getProjectHosts(activeProjectId).catch(() => []),
      ])
        .then(([d, res, phs]) => {
          const allowNs = new Set((res?.cluster_ns || []).map((c) => c.namespace).filter(Boolean))
          const allowNames = new Set<string>([
            ...Array.from(allowNs),
            ...(res?.db || []).map((x) => x.db_name || '').filter(Boolean),
            ...(phs || []).map((h) => h.host_name || '').filter(Boolean),
          ])
          const allItems = d?.items || []
          const filtered = allItems.filter((item) => {
            const raw = item as unknown as Record<string, unknown>
            if (raw.project_id != null && Number(raw.project_id) === activeProjectId) return true
            const ns = String(raw.namespace || '')
            if (ns && allowNs.has(ns)) return true
            const hay = `${String(raw.title || '')} ${String(raw.target || '')} ${String(raw.resource_name || '')} ${String(raw.description || '')}`
            for (const kw of allowNames) {
              if (kw && hay.includes(kw)) return true
            }
            return false
          })
          setTotal(filtered.length)
          const start = (page - 1) * pageSize
          setRows(filtered.slice(start, start + pageSize))
        })
        .catch(() => {})
        .finally(() => {
          if (!silent) setLoading(false)
        })
      return
    }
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
  }, [statusFilter, sourceFilter, resourceFilter, showArchived, page, pageSize, viewMode, activeProjectId])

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
    let values: Record<string, unknown>
    try {
      values = await form.validateFields()
    } catch {
      return // 校验失败，antd 已提示
    }
    let resourceType = 'pod'
    let targetSummary = ''
    if (diagKind === 'db') {
      resourceType = 'db'
      const db = dbList.find((x) => x.id === values.db_conn_id)
      targetSummary = `数据库实例: ${db?.name || String(values.db_conn_id || '')}`
    } else if (diagKind === 'k8s') {
      resourceType = 'pod'
      const cl = clusters.find((x) => x.id === values.cluster_id)
      const pod = String(values.pod_name || '').trim()
      const container = String(values.container_name || '').trim()
      targetSummary = `K8s ${cl?.name || String(values.cluster_id || '')}/${String(values.namespace || '')}/${pod}${container ? ` (${container})` : ''}`
    } else if (diagKind === 'host') {
      resourceType = 'host'
      const h = hostList.find((x) => x.id === values.host_id)
      targetSummary = `虚拟机节点: ${h?.name || String(values.host_id || '')}`
    } else {
      resourceType = 'docker'
      const h = hostList.find((x) => x.id === values.docker_host_id)
      targetSummary = `Docker 容器: ${h?.name || String(values.docker_host_id || '')}/${String(values.docker_container || '').trim()}`
    }
    const payload = {
      description: `[目标对象] ${targetSummary}\n${String(values.description || '').trim()}`,
      resource_type: resourceType as CreateRunPayload['resource_type'],
      title: String(values.title || '').trim() || `手动诊断 - ${targetSummary}`,
      ...(viewMode === 'project' && activeProjectId ? { project_id: activeProjectId } : {}),
    } as CreateRunPayload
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
            {canCreateRun && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>发起诊断</Button>}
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
          <Form.Item name="diag_kind" label="诊断对象类型" initialValue="k8s" rules={[{ required: true }]}>
            <Select
              value={diagKind}
              onChange={(v: 'k8s' | 'db' | 'host' | 'docker') => setDiagKind(v)}
              options={[
                { value: 'k8s', label: 'K8s（Pod / 容器）' },
                { value: 'db', label: '数据库（具体实例）' },
                { value: 'host', label: '虚拟机（具体节点）' },
                { value: 'docker', label: 'Docker（具体容器）' },
              ]}
            />
          </Form.Item>

          {diagKind === 'k8s' && (
            <>
              <Form.Item name="cluster_id" label="所属集群" rules={[{ required: true, message: '请选择集群' }]}>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder="选择 K8s 集群"
                  options={clusters.map((c) => ({ value: c.id, label: c.name }))}
                  onChange={(cid: number) => {
                    form.setFieldsValue({ namespace: undefined, pod_name: undefined, container_name: undefined })
                    setPodList([])
                    setContainerList([])
                    if (viewMode === 'project') {
                      setNsList(projectNsMap[cid] || [])
                    } else {
                      getClusterNamespaces(cid).then((d) => setNsList((d as string[]) || [])).catch(() => setNsList([]))
                    }
                  }}
                />
              </Form.Item>
              <Form.Item name="namespace" label="命名空间" rules={[{ required: true, message: '请选择命名空间' }]}>
                <Select
                  showSearch
                  placeholder="选择命名空间"
                  options={nsList.map((n) => ({ value: n, label: n }))}
                  onChange={(ns: string) => {
                    const cid = Number(form.getFieldValue('cluster_id'))
                    form.setFieldsValue({ pod_name: undefined, container_name: undefined })
                    setContainerList([])
                    if (!cid || !ns) { setPodList([]); return }
                    getNamespacePods(cid, ns)
                      .then((d) => {
                        const raw = (d as unknown as { items?: Array<{ name?: string }> } | Array<{ name?: string } | string>)
                        const arr = Array.isArray(raw) ? raw : (raw?.items || [])
                        const names = arr.map((x) => (typeof x === 'string' ? x : (x?.name || ''))).filter(Boolean)
                        setPodList(names)
                      })
                      .catch(() => setPodList([]))
                  }}
                />
              </Form.Item>
              <Form.Item name="pod_name" label="Pod 名称" rules={[{ required: true, message: '请选择 Pod' }]}>
                <Select
                  showSearch
                  placeholder={podList.length ? '选择要诊断的 Pod' : '请先选择集群和命名空间'}
                  options={podList.map((pName) => ({ value: pName, label: pName }))}
                  onChange={(podName: string) => {
                    const cid = Number(form.getFieldValue('cluster_id'))
                    const ns = String(form.getFieldValue('namespace') || '')
                    form.setFieldsValue({ container_name: undefined })
                    if (!cid || !ns || !podName) { setContainerList([]); return }
                    getPodContainers(cid, ns, podName)
                      .then((d) => setContainerList(d?.containers || []))
                      .catch(() => setContainerList([]))
                  }}
                />
              </Form.Item>
              <Form.Item name="container_name" label="容器名称（多容器 Pod 可选）">
                <Select
                  allowClear
                  showSearch
                  placeholder={containerList.length ? '选择容器（可选）' : '单容器 Pod 可不选'}
                  options={containerList.map((cName) => ({ value: cName, label: cName }))}
                />
              </Form.Item>
            </>
          )}

          {diagKind === 'db' && (
            <Form.Item name="db_conn_id" label="数据库实例" rules={[{ required: true, message: '请选择数据库实例' }]}>
              <Select
                showSearch
                optionFilterProp="label"
                placeholder="选择具体数据库实例"
                options={dbList.map((d) => ({ value: d.id, label: `${d.name}${d.db_type ? ` (${d.db_type})` : ''}` }))}
              />
            </Form.Item>
          )}

          {diagKind === 'host' && (
            <Form.Item name="host_id" label="虚拟机 / 节点" rules={[{ required: true, message: '请选择虚拟机节点' }]}>
              <Select
                showSearch
                optionFilterProp="label"
                placeholder="选择具体虚拟机节点"
                options={hostList.map((h) => ({ value: h.id, label: `${h.name}${h.host ? ` (${h.host})` : ''}` }))}
              />
            </Form.Item>
          )}

          {diagKind === 'docker' && (
            <>
              <Form.Item name="docker_host_id" label="所在宿主机" rules={[{ required: true, message: '请选择宿主机' }]}>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder="选择 Docker 所在宿主机"
                  options={hostList.map((h) => ({ value: h.id, label: `${h.name}${h.host ? ` (${h.host})` : ''}` }))}
                />
              </Form.Item>
              <Form.Item name="docker_container" label="容器名称 / 容器 ID" rules={[{ required: true, message: '请输入容器名称或 ID' }]}>
                <Input placeholder="如：nginx-prod 或容器 ID" />
              </Form.Item>
            </>
          )}

          <Form.Item
            name="description"
            label="故障描述"
            rules={[{ required: true, message: '请填写故障描述' }]}
          >
            <Input.TextArea rows={3} placeholder="描述异常现象、报错信息等" maxLength={2000} showCount />
          </Form.Item>
          <Form.Item name="title" label="标题（可选）">
            <Input placeholder="不填则自动按所选目标对象生成" maxLength={200} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
