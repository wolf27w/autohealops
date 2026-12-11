import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Card, Descriptions, Drawer, Empty, Select, Space, Table, Tag, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { ReloadOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { listAgentEndpoints } from '../services/api'
import type { AgentEndpoint, AgentEndpointStatus, AgentRuntimeType } from '../types'

const runtimeNames: Record<AgentRuntimeType, string> = {
  k8s: 'Kubernetes', host: '主机 / 虚拟机', docker: 'Docker', swarm: 'Docker Swarm',
}
const statuses: Record<AgentEndpointStatus, { label: string; color: string }> = {
  pending: { label: '待连接', color: 'default' },
  connected: { label: '已连接', color: 'green' },
  disconnected: { label: '已断开', color: 'orange' },
  revoked: { label: '已吊销', color: 'red' },
  expired: { label: '已过期', color: 'red' },
}
const textTime = (value?: string | null) => value || '尚未上报'

export default function AgentEndpoints() {
  const navigate = useNavigate()
  const [runtime, setRuntime] = useState<AgentRuntimeType>()
  const [status, setStatus] = useState<AgentEndpointStatus>()
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [rows, setRows] = useState<AgentEndpoint[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [selectedId, setSelectedId] = useState<number>()
  const sequence = useRef(0)
  const selected = rows.find(row => row.id === selectedId)

  useEffect(() => {
    let alive = true
    const load = async (silent: boolean) => {
      const request = ++sequence.current
      if (!silent) setLoading(true)
      try {
        const result = await listAgentEndpoints({ runtime_type: runtime, status, page, page_size: pageSize })
        if (!alive || request !== sequence.current) return
        setRows(result.items || [])
        setTotal(result.total || 0)
        setError('')
      } catch (reason) {
        if (alive && request === sequence.current) {
          setError(reason instanceof Error ? reason.message : '接入列表加载失败，请重试')
        }
      } finally {
        if (alive && request === sequence.current) setLoading(false)
      }
    }
    void load(false)
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true)
    }, 30000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [runtime, status, page, pageSize, refresh])

  const columns: ColumnsType<AgentEndpoint> = [
    { title: '接入名称', dataIndex: 'name', render: (name: string, row) => <Button type="link" onClick={() => setSelectedId(row.id)}>{name}</Button> },
    { title: '资源类型', dataIndex: 'runtime_type', render: (value: AgentRuntimeType) => <Tag>{runtimeNames[value] || value}</Tag> },
    { title: '所属项目', render: (_, row) => row.project_name || (row.project_id ? `项目 #${row.project_id}` : '未绑定项目') },
    { title: '连接状态', dataIndex: 'status', render: (value: AgentEndpointStatus) => <Tag color={statuses[value]?.color}>{statuses[value]?.label || value}</Tag> },
    { title: '管理能力', render: (_, row) => <Tag color={row.resource_management_available ? 'blue' : 'default'}>{row.resource_management_available ? '已接通' : '仅登记'}</Tag> },
    { title: '版本', dataIndex: 'version', render: (value: string) => value || '未上报' },
    { title: '最近心跳', dataIndex: 'last_seen_at', render: textTime },
    { title: '操作', render: (_, row) => <Space>
      <Button type="link" onClick={() => setSelectedId(row.id)}>详情</Button>
      {row.runtime_type === 'k8s' && row.cluster_id && <Button type="link" onClick={() => navigate(`/clusters/${row.cluster_id}`)}>查看集群</Button>}
    </Space> },
  ]

  return <Space direction="vertical" size="middle" style={{ width: '100%' }}>
    <div>
      <Typography.Title level={4} style={{ margin: 0 }}>Agent 接入</Typography.Title>
      <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
        查看采集与执行客户端的连接情况。K8s、主机、Docker、Swarm 按资源类型区分；AI 诊断任务的处理过程请进入诊断分析。
      </Typography.Paragraph>
    </div>
    <Alert type="info" showIcon message="接入状态与资源管理能力分开显示" description="Kubernetes Agent 已接入现有集群通道。主机当前可通过已有 Agent 代采；独立 Host、Docker、Swarm 端点仍需接通客户端和资源适配，登记记录不代表节点或容器已纳管。" />
    {error && <Alert type="error" showIcon message="接入数据刷新失败" description={error} action={<Button onClick={() => setRefresh(v => v + 1)}>重试</Button>} />}
    <Card>
      <Space wrap style={{ marginBottom: 16 }}>
        <Select aria-label="资源类型" placeholder="全部资源类型" allowClear style={{ width: 180 }} value={runtime}
          options={Object.entries(runtimeNames).map(([value, label]) => ({ value, label }))}
          onChange={value => { setRuntime(value); setPage(1); setSelectedId(undefined) }} />
        <Select aria-label="连接状态" placeholder="全部连接状态" allowClear style={{ width: 160 }} value={status}
          options={Object.entries(statuses).map(([value, item]) => ({ value, label: item.label }))}
          onChange={value => { setStatus(value); setPage(1); setSelectedId(undefined) }} />
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => setRefresh(v => v + 1)}>刷新</Button>
        <Button onClick={() => navigate('/clusters')}>K8s 接入管理</Button>
        <Button onClick={() => navigate('/diagnose/insights')}>查看诊断过程</Button>
      </Space>
      <Table rowKey="id" columns={columns} dataSource={rows} loading={loading} scroll={{ x: 1100 }}
        locale={{ emptyText: <Empty description={error ? '数据不可用，请重试' : '当前权限或筛选范围内暂无 Agent 接入记录'} /> }}
        pagination={{ current: page, pageSize, total, showSizeChanger: true, showTotal: value => `共 ${value} 个接入端点（不是节点或容器数量）`,
          onChange: (next, size) => { setPage(size !== pageSize ? 1 : next); setPageSize(size); setSelectedId(undefined) } }} />
    </Card>
    <Drawer title={selected?.name || '接入详情'} open={!!selected} onClose={() => setSelectedId(undefined)} width={540}>
      {selected && <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Descriptions column={1} bordered size="small" items={[
          { key: 'runtime', label: '资源类型', children: runtimeNames[selected.runtime_type] || selected.runtime_type },
          { key: 'project', label: '所属项目', children: selected.project_name || (selected.project_id ? `项目 #${selected.project_id}` : '未绑定项目') },
          { key: 'env', label: '环境', children: selected.environment || '未设置' },
          { key: 'status', label: '连接状态', children: statuses[selected.status]?.label || selected.status },
          { key: 'version', label: '版本', children: selected.version || '未上报' },
          { key: 'seen', label: '最近心跳', children: textTime(selected.last_seen_at) },
          { key: 'updated', label: '记录更新时间', children: textTime(selected.updated_at) },
        ]} />
        <Alert type={selected.resource_management_available ? 'info' : 'warning'} showIcon
          message={selected.resource_management_available ? '资源管理已接通' : '当前仅有端点登记'}
          description={selected.integration_note || '请核对客户端支持的能力后再执行管理操作。'} />
      </Space>}
    </Drawer>
  </Space>
}
