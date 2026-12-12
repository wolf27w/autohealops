// 统一待办中心（A2 第一步）：工单 / 审批单 / 数据库审核单 只读聚合
import { useEffect, useState } from 'react'
import { Card, Col, Input, Row, Segmented, Select, Space, Statistic, Table, Tag, theme } from 'antd'
import { useNavigate } from 'react-router-dom'
import { getRequests, type UnifiedRequest } from '../services/api'

const KIND_COLOR: Record<string, string> = {
  ticket: 'purple',
  approval: 'blue',
  db_approval: 'cyan',
}

export default function Workbench() {
  const navigate = useNavigate()
  const { token } = theme.useToken()
  const [kind, setKind] = useState('')
  const [status, setStatus] = useState<string | undefined>()
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize] = useState(20)
  const [items, setItems] = useState<UnifiedRequest[]>([])
  const [total, setTotal] = useState(0)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(false)

  const load = () => {
    setLoading(true)
    getRequests({ kind: kind || undefined, status, keyword: keyword || undefined, page, page_size: pageSize })
      .then((d) => {
        setItems(d?.items ?? [])
        setTotal(d?.total ?? 0)
        setCounts(d?.counts ?? {})
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }
  useEffect(() => { load() }, [kind, status, keyword, page]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <Row gutter={12} style={{ marginBottom: 12 }}>
        {[
          ['全部', 'all'],
          ['待处理', 'pending'],
          ['系统工单', 'ticket'],
          ['审批单', 'approval'],
          ['数据库审核', 'db_approval'],
        ].map(([label, key]) => (
          <Col xs={12} sm={8} md={4} key={key}>
            <Card size="small">
              <Statistic title={label} value={counts[key] ?? 0} />
            </Card>
          </Col>
        ))}
      </Row>

      <Card size="small" style={{ marginBottom: 12 }}>
        <Space wrap>
          <Segmented
            value={kind}
            onChange={(v) => { setKind(String(v)); setPage(1) }}
            options={[
              { label: '全部类型', value: '' },
              { label: '系统工单', value: 'ticket' },
              { label: '审批单', value: 'approval' },
              { label: '数据库审核', value: 'db_approval' },
            ]}
          />
          <Select
            allowClear placeholder="状态" style={{ width: 150 }} value={status}
            onChange={(v) => { setStatus(v); setPage(1) }}
            options={[
              { value: 'open', label: '待受理' },
              { value: 'pending', label: '待审批' },
              { value: 'processing', label: '处理中' },
              { value: 'resolved', label: '已解决' },
              { value: 'closed', label: '已关闭' },
              { value: 'rejected', label: '已拒绝' },
            ]}
          />
          <Input.Search
            allowClear placeholder="搜单号 / 标题" style={{ width: 240 }}
            onSearch={(v) => { setKeyword(v); setPage(1) }}
          />
        </Space>
      </Card>

      <Table<UnifiedRequest>
        rowKey={(r) => `${r.kind}-${r.id}`}
        size="small"
        loading={loading}
        dataSource={items}
        scroll={{ x: 960 }}
        pagination={{
          current: page, pageSize, total, showSizeChanger: false,
          showTotal: (t) => `共 ${t} 条`, onChange: setPage,
        }}
        columns={[
          {
            title: '类型', dataIndex: 'kind_label', width: 110,
            render: (v: string, r) => <Tag color={KIND_COLOR[r.kind]}>{v}</Tag>,
          },
          { title: '单号', dataIndex: 'code', width: 140 },
          { title: '标题', dataIndex: 'title', ellipsis: true },
          { title: '状态', dataIndex: 'status_label', width: 100 },
          { title: '发起人', dataIndex: 'actor', width: 110 },
          { title: '处理人', dataIndex: 'assignee', width: 110, render: (v: string) => v || '-' },
          { title: '创建时间', dataIndex: 'created_at', width: 170, render: (v: string) => v ? String(v).slice(0, 19) : '-' },
          {
            title: '操作', width: 90,
            render: (_: unknown, r) => (
              <a style={{ color: token.colorLink }} onClick={() => navigate(r.link)}>查看</a>
            ),
          },
        ]}
      />
    </div>
  )
}
