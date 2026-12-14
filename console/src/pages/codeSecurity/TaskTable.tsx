import { Space, Table, Tag, Typography } from 'antd'
import { BranchesOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { TASK_TYPE_META, formatTime, renderStatusTag } from './utils'
import type { SecurityScanTask } from './types'

const { Text } = Typography

interface TaskTableProps {
  loading: boolean
  tasks: SecurityScanTask[]
  repoNameMap: Map<number, string>
}

export default function TaskTable({ loading, tasks, repoNameMap }: TaskTableProps) {
  const taskColumns: ColumnsType<SecurityScanTask> = [
    {
      title: '任务 ID',
      dataIndex: 'id',
      key: 'id',
      width: 90,
      render: (id: number) => <Text type="secondary">#{id}</Text>,
    },
    {
      title: '关联仓库',
      dataIndex: 'repo_id',
      key: 'repo_id',
      width: 180,
      render: (repoId: number) => repoNameMap.get(repoId) ?? `仓库 #${repoId}`,
    },
    {
      title: '任务类型',
      dataIndex: 'task_type',
      key: 'task_type',
      width: 120,
      render: (val: string) => {
        const meta = TASK_TYPE_META[val]
        return <Tag color={meta?.color ?? 'default'}>{meta?.label ?? val}</Tag>
      },
    },
    {
      title: '目标插件 / 版本',
      key: 'target',
      render: (_, record) => {
        if (record.task_type !== 'plugin_upgrade' && !record.target_plugin && !record.target_version) {
          return <Text type="secondary">-</Text>
        }
        return (
          <Space size={4}>
            <Text>{record.target_plugin || '-'}</Text>
            {record.target_version && <Tag color="blue">{record.target_version}</Tag>}
          </Space>
        )
      },
    },
    {
      title: '工作分支',
      dataIndex: 'work_branch',
      key: 'work_branch',
      width: 180,
      render: (val: string) =>
        val ? <Tag icon={<BranchesOutlined />}>{val}</Tag> : <Text type="secondary">-</Text>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (val: string) => renderStatusTag(val),
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 170,
      render: (val: string | null) => formatTime(val),
    },
    {
      title: 'PR / MR',
      dataIndex: 'pr_url',
      key: 'pr_url',
      width: 120,
      render: (url?: string | null) =>
        url ? (
          <a href={url} target="_blank" rel="noreferrer">
            查看 PR
          </a>
        ) : (
          <Text type="secondary">-</Text>
        ),
    },
  ]

  return (
    <Table<SecurityScanTask>
      rowKey="id"
      loading={loading}
      columns={taskColumns}
      dataSource={tasks}
      pagination={{ pageSize: 10, showSizeChanger: false }}
    />
  )
}
