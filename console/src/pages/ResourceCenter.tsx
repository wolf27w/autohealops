// C2 资源总览：按项目聚合集群 Namespace / 数据库 / 主机 / 应用四类资源
// 左侧项目列表，右侧统计卡 + 明细 Tab。只读视图，权限由后端按项目角色判定。
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ColumnsType } from 'antd/es/table'
import {
  Card, Col, Empty, Input, List, Row, Spin, Statistic, Table, Tabs, Tag, Typography, message,
} from 'antd'
import {
  AppstoreOutlined, CloudServerOutlined, DatabaseOutlined, DesktopOutlined, ReloadOutlined,
} from '@ant-design/icons'
import type {
  ProjectBrief, ProjectResourceApp, ProjectResourceClusterNs, ProjectResourceDb,
  ProjectResourceHost, ProjectResources,
} from '../types'
import { getProjectResources, listProjectsBrief } from '../services/api'

/** 通用空表格占位 */
const emptyText = <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />

function countOf(n?: number): number {
  return typeof n === 'number' && Number.isFinite(n) ? n : 0
}

export default function ResourceCenter() {
  const [projects, setProjects] = useState<ProjectBrief[]>([])
  const [projectsLoading, setProjectsLoading] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [selectedId, setSelectedId] = useState<number | null>(null)

  const [resources, setResources] = useState<ProjectResources | null>(null)
  const [resLoading, setResLoading] = useState(false)

  // 项目列表
  useEffect(() => {
    setProjectsLoading(true)
    listProjectsBrief()
      .then((list) => {
        const arr = Array.isArray(list) ? list : []
        setProjects(arr)
        setSelectedId((prev) => prev ?? arr[0]?.id ?? null)
      })
      .catch((e: unknown) => {
        setProjects([])
        message.error(e instanceof Error ? e.message : '项目列表加载失败')
      })
      .finally(() => setProjectsLoading(false))
  }, [])

  // 选中项目 → 拉资源明细
  const loadResources = useCallback((id: number) => {
    setResLoading(true)
    getProjectResources(id)
      .then((d) => setResources(d))
      .catch((e: unknown) => {
        setResources(null)
        message.error(e instanceof Error ? e.message : '资源明细加载失败')
      })
      .finally(() => setResLoading(false))
  }, [])

  useEffect(() => {
    if (selectedId === null) {
      setResources(null)
      return
    }
    loadResources(selectedId)
  }, [selectedId, loadResources])

  const filteredProjects = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    if (!kw) return projects
    return projects.filter((p) => p.name.toLowerCase().includes(kw) || (p.description || '').toLowerCase().includes(kw))
  }, [projects, keyword])

  const clusterNs = resources?.cluster_ns ?? []
  const dbs = resources?.db ?? []
  const hosts = resources?.hosts ?? []
  const apps = resources?.apps ?? []

  const counts = {
    cluster_ns: countOf(resources?.counts?.cluster_ns ?? clusterNs.length),
    db: countOf(resources?.counts?.db ?? dbs.length),
    hosts: countOf(resources?.counts?.hosts ?? hosts.length),
    apps: countOf(resources?.counts?.apps ?? apps.length),
  }

  const nsColumns: ColumnsType<ProjectResourceClusterNs> = [
    { title: '集群', dataIndex: 'cluster_name', key: 'cluster_name', render: (v: string | null | undefined, r) => v || `#${r.cluster_id}` },
    { title: 'Namespace', dataIndex: 'namespace', key: 'namespace', render: (v: string) => <Tag color="blue">{v || '-'}</Tag> },
  ]

  const dbColumns: ColumnsType<ProjectResourceDb> = [
    { title: '数据库名', dataIndex: 'db_name', key: 'db_name', render: (v: string | null | undefined) => v || '-' },
    { title: '连接 ID', dataIndex: 'db_connection_id', key: 'db_connection_id', render: (v: number | null | undefined) => (v == null ? '-' : `#${v}`) },
  ]

  const hostColumns: ColumnsType<ProjectResourceHost> = [
    { title: '主机名', dataIndex: 'host_name', key: 'host_name', render: (v: string | null | undefined, r) => v || `#${r.host_id}` },
    {
      title: '权限', dataIndex: 'permission', key: 'permission',
      render: (v: string | null | undefined) => (v ? <Tag color={v === 'rw' || v === 'write' ? 'red' : 'green'}>{v}</Tag> : '-'),
    },
  ]

  const appColumns: ColumnsType<ProjectResourceApp> = [
    { title: '应用名', dataIndex: 'app_name', key: 'app_name', render: (v: string | null | undefined, r) => v || `#${r.application_id}` },
    { title: '环境', dataIndex: 'environment', key: 'environment', render: (v: string | null | undefined) => (v ? <Tag key={v} color="geekblue">{v}</Tag> : '-') },
    {
      title: '权限', dataIndex: 'permission', key: 'permission',
      render: (v: string | null | undefined) => (v ? <Tag color={v === 'rw' || v === 'write' ? 'red' : 'green'}>{v}</Tag> : '-'),
    },
  ]

  return (
    <Row gutter={16}>
      <Col xs={24} md={7} lg={6}>
        <Card
          title="项目"
          size="small"
          extra={<Typography.Text type="secondary">{filteredProjects.length}</Typography.Text>}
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
            {filteredProjects.length ? (
              <List
                size="small"
                dataSource={filteredProjects}
                style={{ maxHeight: 'calc(100vh - 260px)', overflowY: 'auto' }}
                renderItem={(p) => (
                  <List.Item
                    onClick={() => setSelectedId(p.id)}
                    style={{
                      cursor: 'pointer',
                      padding: '8px 10px',
                      borderRadius: 6,
                      background: p.id === selectedId ? 'rgba(22,119,255,0.08)' : undefined,
                    }}
                  >
                    <List.Item.Meta
                      title={<Typography.Text strong={p.id === selectedId}>{p.name}</Typography.Text>}
                      description={
                        <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
                          {p.description || `集群 NS ${countOf(p.cluster_ns_count)} · 库 ${countOf(p.db_count)}`}
                        </Typography.Text>
                      }
                    />
                  </List.Item>
                )}
              />
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={projectsLoading ? '加载中' : '暂无项目'} />
            )}
          </Spin>
        </Card>
      </Col>

      <Col xs={24} md={17} lg={18}>
        {selectedId === null && !projectsLoading ? (
          <Card><Empty description="请选择左侧项目查看资源" /></Card>
        ) : (
          <Spin spinning={resLoading}>
            <Row gutter={[16, 16]}>
              <Col xs={12} md={6}>
                <Card size="small">
                  <Statistic title="集群 Namespace" value={counts.cluster_ns} prefix={<CloudServerOutlined />} />
                </Card>
              </Col>
              <Col xs={12} md={6}>
                <Card size="small">
                  <Statistic title="数据库" value={counts.db} prefix={<DatabaseOutlined />} />
                </Card>
              </Col>
              <Col xs={12} md={6}>
                <Card size="small">
                  <Statistic title="主机" value={counts.hosts} prefix={<DesktopOutlined />} />
                </Card>
              </Col>
              <Col xs={12} md={6}>
                <Card size="small">
                  <Statistic title="应用" value={counts.apps} prefix={<AppstoreOutlined />} />
                </Card>
              </Col>
            </Row>

            <Card size="small" style={{ marginTop: 16 }} extra={
              <Typography.Link onClick={() => selectedId !== null && loadResources(selectedId)}>
                <ReloadOutlined /> 刷新
              </Typography.Link>
            }>
              <Tabs
                items={[
                  {
                    key: 'cluster_ns',
                    label: `集群 Namespace (${counts.cluster_ns})`,
                    children: (
                      <Table<ProjectResourceClusterNs>
                        size="small"
                        rowKey="id"
                        columns={nsColumns}
                        dataSource={clusterNs}
                        pagination={{ pageSize: 10, hideOnSinglePage: true }}
                        locale={{ emptyText }}
                      />
                    ),
                  },
                  {
                    key: 'db',
                    label: `数据库 (${counts.db})`,
                    children: (
                      <Table<ProjectResourceDb>
                        size="small"
                        rowKey="id"
                        columns={dbColumns}
                        dataSource={dbs}
                        pagination={{ pageSize: 10, hideOnSinglePage: true }}
                        locale={{ emptyText }}
                      />
                    ),
                  },
                  {
                    key: 'hosts',
                    label: `主机 (${counts.hosts})`,
                    children: (
                      <Table<ProjectResourceHost>
                        size="small"
                        rowKey="id"
                        columns={hostColumns}
                        dataSource={hosts}
                        pagination={{ pageSize: 10, hideOnSinglePage: true }}
                        locale={{ emptyText }}
                      />
                    ),
                  },
                  {
                    key: 'apps',
                    label: `应用 (${counts.apps})`,
                    children: (
                      <Table<ProjectResourceApp>
                        size="small"
                        rowKey="id"
                        columns={appColumns}
                        dataSource={apps}
                        pagination={{ pageSize: 10, hideOnSinglePage: true }}
                        locale={{ emptyText }}
                      />
                    ),
                  },
                ]}
              />
            </Card>
          </Spin>
        )}
      </Col>
    </Row>
  )
}
