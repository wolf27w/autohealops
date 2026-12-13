// A3-2 项目资源绑定：左侧项目列表，右侧概览 / 主机 / 应用
// 只读展示集群 namespace、数据库；主机与应用可绑定/解绑
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ColumnsType } from 'antd/es/table'
import {
  Button, Card, Empty, Form, Input, List, Modal, Popconfirm, Select, Space, Spin, Statistic,
  Table, Tabs, Tag, Typography, message,
} from 'antd'
import { LinkOutlined, ReloadOutlined, ArrowRightOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { useProject } from '../components/ProjectContext'
import type {
  Application, ProjectAppBinding, ProjectBindPermission, ProjectBrief, ProjectHostBinding,
  ProjectResources,
} from '../types'
import {
  bindProjectApps, bindProjectHosts, getHosts, getProjectApps, getProjectHosts, getProjectResources,
  listApplications, listProjectsBrief, unbindProjectApp, unbindProjectHost,
} from '../services/api'
import type { HostItem } from '../services/api'
import { ENV_OPTIONS, envColor, envLabel } from '../utils/env'

const PERMISSION_OPTIONS: { value: ProjectBindPermission; label: string }[] = [
  { value: 'read', label: '只读' },
  { value: 'operate', label: '操作' },
  { value: 'manage', label: '管理' },
]

function permissionLabel(v?: string | null): string {
  return PERMISSION_OPTIONS.find((p) => p.value === v)?.label ?? (v || '-')
}

function permissionColor(v?: string | null): string {
  if (v === 'manage') return 'red'
  if (v === 'operate') return 'orange'
  if (v === 'read') return 'blue'
  return 'default'
}

interface HostBindForm {
  host_ids: number[]
  permission: ProjectBindPermission
}

interface AppBindForm {
  application_ids: number[]
  environment: string
  permission: ProjectBindPermission
}

export default function ProjectResources() {
  const navigate = useNavigate()
  const { setActiveProjectId } = useProject()
  const [projects, setProjects] = useState<ProjectBrief[]>([])
  const [projectsLoading, setProjectsLoading] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [tab, setTab] = useState('overview')

  const [resources, setResources] = useState<ProjectResources | null>(null)
  const [resourcesLoading, setResourcesLoading] = useState(false)

  const [hosts, setHosts] = useState<ProjectHostBinding[]>([])
  const [hostsLoading, setHostsLoading] = useState(false)
  const [hostModalOpen, setHostModalOpen] = useState(false)
  const [hostCandidates, setHostCandidates] = useState<HostItem[]>([])
  const [hostCandidatesLoading, setHostCandidatesLoading] = useState(false)
  const [hostSubmitting, setHostSubmitting] = useState(false)
  const [hostForm] = Form.useForm<HostBindForm>()

  const [apps, setApps] = useState<ProjectAppBinding[]>([])
  const [appsLoading, setAppsLoading] = useState(false)
  const [appModalOpen, setAppModalOpen] = useState(false)
  const [appCandidates, setAppCandidates] = useState<Application[]>([])
  const [appCandidatesLoading, setAppCandidatesLoading] = useState(false)
  const [appSubmitting, setAppSubmitting] = useState(false)
  const [appForm] = Form.useForm<AppBindForm>()

  const selected = useMemo(() => projects.find((p) => p.id === selectedId) ?? null, [projects, selectedId])

  /** 钻取：进入项目工作台（URL 带项目 ID，刷新/分享不丢上下文） */
  const enterProject = (id: number) => {
    setActiveProjectId(id)
    navigate(`/p/${id}/dashboard`)
  }

  const filteredProjects = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    if (!kw) return projects
    return projects.filter((p) =>
      p.name.toLowerCase().includes(kw) || (p.description || '').toLowerCase().includes(kw))
  }, [projects, keyword])

  const loadProjects = useCallback(() => {
    setProjectsLoading(true)
    listProjectsBrief()
      .then((d) => {
        const list = d || []
        setProjects(list)
        setSelectedId((cur) => (cur && list.some((p) => p.id === cur) ? cur : null))
      })
      .catch(() => setProjects([]))
      .finally(() => setProjectsLoading(false))
  }, [])

  const loadResources = useCallback((id: number) => {
    setResourcesLoading(true)
    getProjectResources(id)
      .then((d) => setResources(d))
      .catch(() => setResources(null))
      .finally(() => setResourcesLoading(false))
  }, [])

  const loadHosts = useCallback((id: number) => {
    setHostsLoading(true)
    getProjectHosts(id)
      .then((d) => setHosts(d || []))
      .catch(() => setHosts([]))
      .finally(() => setHostsLoading(false))
  }, [])

  const loadApps = useCallback((id: number) => {
    setAppsLoading(true)
    getProjectApps(id)
      .then((d) => setApps(d || []))
      .catch(() => setApps([]))
      .finally(() => setAppsLoading(false))
  }, [])

  useEffect(() => { loadProjects() }, [loadProjects])

  useEffect(() => {
    if (selectedId == null) {
      setResources(null)
      setHosts([])
      setApps([])
      return
    }
    loadResources(selectedId)
    loadHosts(selectedId)
    loadApps(selectedId)
  }, [selectedId, loadResources, loadHosts, loadApps])

  const refreshCurrent = () => {
    if (selectedId == null) return
    loadResources(selectedId)
    loadHosts(selectedId)
    loadApps(selectedId)
  }

  const openHostModal = async () => {
    if (selectedId == null) return
    hostForm.setFieldsValue({ host_ids: [], permission: 'read' })
    setHostModalOpen(true)
    setHostCandidatesLoading(true)
    try {
      const list = await getHosts()
      setHostCandidates(list || [])
    } catch {
      setHostCandidates([])
    } finally {
      setHostCandidatesLoading(false)
    }
  }

  const submitHostBind = async () => {
    if (selectedId == null) return
    const values = await hostForm.validateFields()
    if (!values.host_ids || values.host_ids.length === 0) {
      message.warning('请选择要绑定的主机')
      return
    }
    setHostSubmitting(true)
    try {
      await bindProjectHosts(selectedId, { host_ids: values.host_ids, permission: values.permission })
      message.success('绑定成功')
      setHostModalOpen(false)
      loadHosts(selectedId)
      loadResources(selectedId)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '绑定失败')
    } finally {
      setHostSubmitting(false)
    }
  }

  const removeHost = async (row: ProjectHostBinding) => {
    if (selectedId == null) return
    try {
      await unbindProjectHost(selectedId, row.host_id)
      message.success('已解绑')
      loadHosts(selectedId)
      loadResources(selectedId)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '解绑失败')
    }
  }

  const openAppModal = async () => {
    if (selectedId == null) return
    appForm.setFieldsValue({ application_ids: [], environment: 'prod', permission: 'read' })
    setAppModalOpen(true)
    setAppCandidatesLoading(true)
    try {
      const res = await listApplications({ page_size: 200 })
      setAppCandidates(res?.items || [])
    } catch {
      setAppCandidates([])
    } finally {
      setAppCandidatesLoading(false)
    }
  }

  const submitAppBind = async () => {
    if (selectedId == null) return
    const values = await appForm.validateFields()
    if (!values.application_ids || values.application_ids.length === 0) {
      message.warning('请选择要绑定的应用')
      return
    }
    setAppSubmitting(true)
    try {
      await bindProjectApps(selectedId, {
        application_ids: values.application_ids,
        environment: values.environment,
        permission: values.permission,
      })
      message.success('绑定成功')
      setAppModalOpen(false)
      loadApps(selectedId)
      loadResources(selectedId)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '绑定失败')
    } finally {
      setAppSubmitting(false)
    }
  }

  const removeApp = async (row: ProjectAppBinding) => {
    if (selectedId == null) return
    try {
      await unbindProjectApp(selectedId, row.application_id, row.environment || '')
      message.success('已解绑')
      loadApps(selectedId)
      loadResources(selectedId)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '解绑失败')
    }
  }

  const hostColumns: ColumnsType<ProjectHostBinding> = [
    { title: '主机名', dataIndex: 'host_name', ellipsis: true, render: (v: string | null | undefined) => v || '-' },
    { title: '地址', dataIndex: 'address', ellipsis: true, render: (v: string | null | undefined) => v || '-' },
    {
      title: '绑定权限', dataIndex: 'permission', width: 120,
      render: (v: string | null | undefined) => <Tag color={permissionColor(v)}>{permissionLabel(v)}</Tag>,
    },
    {
      title: '操作', key: 'actions', width: 90,
      render: (_: unknown, row) => (
        <Popconfirm
          title="解绑主机"
          description={`确认解绑「${row.host_name || row.host_id}」？`}
          okText="解绑"
          okButtonProps={{ danger: true }}
          cancelText="取消"
          onConfirm={() => removeHost(row)}
        >
          <Button type="link" size="small" danger>解绑</Button>
        </Popconfirm>
      ),
    },
  ]

  const appColumns: ColumnsType<ProjectAppBinding> = [
    { title: '应用名', dataIndex: 'app_name', ellipsis: true, render: (v: string | null | undefined) => v || '-' },
    {
      title: '运行时', dataIndex: 'runtime_type', width: 110,
      render: (v: string | null | undefined) => (v ? <Tag>{v}</Tag> : '-'),
    },
    {
      title: '环境', dataIndex: 'environment', width: 100,
      render: (v: string | null | undefined) => (v ? <Tag color={envColor(v)}>{envLabel(v)}</Tag> : '-'),
    },
    {
      title: '绑定权限', dataIndex: 'permission', width: 120,
      render: (v: string | null | undefined) => <Tag color={permissionColor(v)}>{permissionLabel(v)}</Tag>,
    },
    {
      title: '操作', key: 'actions', width: 90,
      render: (_: unknown, row) => (
        <Popconfirm
          title="解绑应用"
          description={`确认解绑「${row.app_name || row.application_id}」？`}
          okText="解绑"
          okButtonProps={{ danger: true }}
          cancelText="取消"
          onConfirm={() => removeApp(row)}
        >
          <Button type="link" size="small" danger>解绑</Button>
        </Popconfirm>
      ),
    },
  ]

  const counts = resources?.counts
  const boundHostIds = new Set(hosts.map((h) => h.host_id))
  const boundAppIds = new Set(apps.map((a) => a.application_id))

  const overview = (
    <Spin spinning={resourcesLoading}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Space size="large" wrap>
          <Card size="small" style={{ minWidth: 160 }}>
            <Statistic title="集群 Namespace" value={counts?.cluster_ns ?? resources?.cluster_ns?.length ?? 0} />
          </Card>
          <Card size="small" style={{ minWidth: 160 }}>
            <Statistic title="数据库" value={counts?.db ?? resources?.db?.length ?? 0} />
          </Card>
          <Card size="small" style={{ minWidth: 160 }}>
            <Statistic title="主机" value={counts?.hosts ?? hosts.length} />
          </Card>
          <Card size="small" style={{ minWidth: 160 }}>
            <Statistic title="应用" value={counts?.apps ?? apps.length} />
          </Card>
        </Space>

        <Card size="small" title="集群 Namespace">
          {(resources?.cluster_ns?.length ?? 0) === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未绑定集群 Namespace" />
          ) : (
            <List
              size="small"
              dataSource={resources?.cluster_ns || []}
              renderItem={(item) => (
                <List.Item>
                  <Space>
                    <Tag color="blue">{item.cluster_name || `集群 #${item.cluster_id}`}</Tag>
                    <Typography.Text>{item.namespace}</Typography.Text>
                  </Space>
                </List.Item>
              )}
            />
          )}
        </Card>

        <Card size="small" title="数据库">
          {(resources?.db?.length ?? 0) === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未绑定数据库" />
          ) : (
            <List
              size="small"
              dataSource={resources?.db || []}
              renderItem={(item) => (
                <List.Item>
                  <Typography.Text>{item.db_name || `数据库 #${item.db_connection_id ?? item.id}`}</Typography.Text>
                </List.Item>
              )}
            />
          )}
        </Card>
      </Space>
    </Spin>
  )

  return (
    <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
      <Card
        title="项目列表"
        style={{ width: 280, flex: '0 0 280px' }}
        extra={<Button size="small" icon={<ReloadOutlined />} onClick={loadProjects}>刷新</Button>}
        styles={{ body: { padding: 8 } }}
      >
        <Input.Search
          allowClear
          placeholder="搜索项目"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ marginBottom: 8 }}
        />
        <Spin spinning={projectsLoading}>
          {filteredProjects.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无项目" />
          ) : (
            <List
              size="small"
              dataSource={filteredProjects}
              renderItem={(p) => {
                const active = p.id === selectedId
                return (
                  <List.Item
                    onClick={() => setSelectedId(p.id)}
                    style={{
                      cursor: 'pointer',
                      padding: '8px 10px',
                      borderRadius: 6,
                      background: active ? 'rgba(22,119,255,0.1)' : undefined,
                    }}
                  >
                    <div style={{ width: '100%' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ fontWeight: active ? 600 : 400 }}>{p.name}</div>
                        <Button
                          type="link"
                          size="small"
                          icon={<ArrowRightOutlined />}
                          onClick={(e) => { e.stopPropagation(); enterProject(p.id) }}
                        >
                          进入项目
                        </Button>
                      </div>
                      {p.description ? (
                        <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
                          {p.description}
                        </Typography.Text>
                      ) : null}
                      <div style={{ marginTop: 4 }}>
                        <Space size={4} wrap>
                          <Tag>NS {p.cluster_ns_count ?? 0}</Tag>
                          <Tag>DB {p.db_count ?? 0}</Tag>
                          <Tag>用户 {p.user_count ?? 0}</Tag>
                        </Space>
                      </div>
                    </div>
                  </List.Item>
                )
              }}
            />
          )}
        </Spin>
      </Card>

      <Card
        style={{ flex: 1, minWidth: 0 }}
        title={selected ? `项目管理 · ${selected.name}` : '项目管理'}
        extra={
          selected ? (
            <Space>
              <Button type="primary" icon={<ArrowRightOutlined />} onClick={() => enterProject(selected.id)}>进入项目</Button>
              <Button icon={<ReloadOutlined />} onClick={refreshCurrent}>刷新</Button>
            </Space>
          ) : null
        }
      >
        {selectedId == null ? (
          <Empty description="请选择左侧项目查看资源" />
        ) : (
          <Tabs
            activeKey={tab}
            onChange={setTab}
            items={[
              { key: 'overview', label: '概览', children: overview },
              {
                key: 'hosts',
                label: `主机 (${hosts.length})`,
                children: (
                  <div>
                    <div style={{ marginBottom: 12 }}>
                      <Button type="primary" icon={<LinkOutlined />} onClick={openHostModal}>绑定主机</Button>
                    </div>
                    <Table
                      rowKey="id"
                      size="small"
                      loading={hostsLoading}
                      columns={hostColumns}
                      dataSource={hosts}
                      pagination={false}
                      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未绑定主机" /> }}
                    />
                  </div>
                ),
              },
              {
                key: 'apps',
                label: `应用 (${apps.length})`,
                children: (
                  <div>
                    <div style={{ marginBottom: 12 }}>
                      <Button type="primary" icon={<LinkOutlined />} onClick={openAppModal}>绑定应用</Button>
                    </div>
                    <Table
                      rowKey="id"
                      size="small"
                      loading={appsLoading}
                      columns={appColumns}
                      dataSource={apps}
                      pagination={false}
                      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未绑定应用" /> }}
                    />
                  </div>
                ),
              },
            ]}
          />
        )}
      </Card>

      <Modal
        title={`绑定主机${selected ? ` · ${selected.name}` : ''}`}
        open={hostModalOpen}
        onOk={submitHostBind}
        confirmLoading={hostSubmitting}
        onCancel={() => setHostModalOpen(false)}
        okText="绑定"
        cancelText="取消"
        destroyOnClose
      >
        <Form form={hostForm} layout="vertical" preserve={false}>
          <Form.Item
            name="host_ids"
            label="主机"
            rules={[{ required: true, message: '请选择主机' }]}
          >
            <Select
              mode="multiple"
              showSearch
              optionFilterProp="label"
              loading={hostCandidatesLoading}
              placeholder="选择要绑定的主机"
              options={hostCandidates.map((h) => ({
                value: h.id,
                label: `${h.name}${h.address ? ` (${h.address})` : ''}`,
                disabled: boundHostIds.has(h.id),
              }))}
            />
          </Form.Item>
          <Form.Item name="permission" label="绑定权限" rules={[{ required: true, message: '请选择权限' }]}>
            <Select options={PERMISSION_OPTIONS} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={`绑定应用${selected ? ` · ${selected.name}` : ''}`}
        open={appModalOpen}
        onOk={submitAppBind}
        confirmLoading={appSubmitting}
        onCancel={() => setAppModalOpen(false)}
        okText="绑定"
        cancelText="取消"
        destroyOnClose
      >
        <Form form={appForm} layout="vertical" preserve={false}>
          <Form.Item
            name="application_ids"
            label="应用"
            rules={[{ required: true, message: '请选择应用' }]}
          >
            <Select
              mode="multiple"
              showSearch
              optionFilterProp="label"
              loading={appCandidatesLoading}
              placeholder="选择要绑定的应用"
              options={appCandidates.map((a) => ({
                value: a.id,
                label: `${a.name}${a.environment ? ` [${envLabel(a.environment)}]` : ''}`,
                disabled: boundAppIds.has(a.id),
              }))}
            />
          </Form.Item>
          <Form.Item name="environment" label="环境" rules={[{ required: true, message: '请选择环境' }]}>
            <Select options={ENV_OPTIONS.map((e) => ({ value: e.value, label: e.label }))} />
          </Form.Item>
          <Form.Item name="permission" label="绑定权限" rules={[{ required: true, message: '请选择权限' }]}>
            <Select options={PERMISSION_OPTIONS} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
