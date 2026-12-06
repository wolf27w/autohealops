// C3 对象时间线页：选择对象类型 + 对象 ID（可选 trace_id）查询统一时间线
// 展示逻辑下沉到 components/Timeline，本页只做查询条件与结果容器
import { useState } from 'react'
import { Button, Card, Empty, Input, Select, Space, Typography, message } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import type { TimelineObjectType } from '../types'
import Timeline from '../components/Timeline'

const TYPE_OPTIONS: Array<{ value: TimelineObjectType; label: string }> = [
  { value: 'alert', label: '告警 alert' },
  { value: 'ticket', label: '工单 ticket' },
  { value: 'approval', label: '审批 approval' },
  { value: 'application', label: '应用 application' },
  { value: 'host', label: '主机 host' },
  { value: 'db', label: '数据库 db' },
  { value: 'cluster', label: '集群 cluster' },
]

interface QueryState {
  objectType: TimelineObjectType
  objectId: string
  traceId: string
}

export default function TimelinePage() {
  const [objectType, setObjectType] = useState<TimelineObjectType>('alert')
  const [objectId, setObjectId] = useState('')
  const [traceId, setTraceId] = useState('')
  const [query, setQuery] = useState<QueryState | null>(null)

  const submit = () => {
    if (!objectId.trim()) {
      message.warning('请输入对象 ID')
      return
    }
    setQuery({ objectType, objectId: objectId.trim(), traceId: traceId.trim() })
  }

  return (
    <Card
      title="对象时间线"
      extra={
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          按对象类型 + ID 查询统一事件时间线
        </Typography.Text>
      }
    >
      <Space wrap style={{ marginBottom: 20 }}>
        <Select<TimelineObjectType>
          value={objectType}
          onChange={(v) => setObjectType(v)}
          options={TYPE_OPTIONS}
          style={{ width: 190 }}
        />
        <Input
          placeholder="对象 ID，如 123"
          value={objectId}
          onChange={(e) => setObjectId(e.target.value)}
          onPressEnter={submit}
          style={{ width: 200 }}
          allowClear
        />
        <Input
          placeholder="trace_id（可选）"
          value={traceId}
          onChange={(e) => setTraceId(e.target.value)}
          onPressEnter={submit}
          style={{ width: 260 }}
          allowClear
        />
        <Button type="primary" icon={<SearchOutlined />} onClick={submit}>查询</Button>
      </Space>

      {query ? (
        <Timeline
          key={`${query.objectType}-${query.objectId}-${query.traceId}`}
          objectType={query.objectType}
          objectId={query.objectId}
          traceId={query.traceId || undefined}
        />
      ) : (
        <Empty description="输入查询条件后展示时间线" />
      )}
    </Card>
  )
}
