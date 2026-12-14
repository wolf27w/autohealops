import { Button, Popconfirm, Space, Table, Tag, Typography } from 'antd'
import { BranchesOutlined, DeleteOutlined, ScanOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { AUTH_TYPE_META, formatTime, renderStatusTag } from './utils'
import type { CodeRepository } from './types'

const { Text } = Typography

interface RepoTableProps {
  loading: boolean
  repos: CodeRepository[]
  canManageRepo: boolean
  onScan: (repoId: number) => void
  onDelete: (repoId: number) => void
}

export default function RepoTable({ loading, repos, canManageRepo, onScan, onDelete }: RepoTableProps) {
  const repoColumns: ColumnsType<CodeRepository> = [
    {
      title: '仓库名称',
      dataIndex: 'name',
      key: 'name',
      render: (val: string) => <Text strong>{val}</Text>,
    },
    {
      title: '仓库 URL',
      dataIndex: 'repo_url',
      key: 'repo_url',
      ellipsis: true,
      render: (val: string) => (
        <Text code copyable={{ text: val }}>
          {val}
        </Text>
      ),
    },
    {
      title: '默认分支',
      dataIndex: 'default_branch',
      key: 'default_branch',
      width: 130,
      render: (val: string) => (
        <Tag icon={<BranchesOutlined />}>{val || 'main'}</Tag>
      ),
    },
    {
      title: '认证方式',
      dataIndex: 'auth_type',
      key: 'auth_type',
      width: 150,
      render: (val: string, record) => {
        const meta = AUTH_TYPE_META[val]
        return (
          <Space size={4}>
            <Tag color={meta?.color ?? 'default'}>{meta?.label ?? val}</Tag>
            {record.has_credential ? (
              <Tag color="green">已配置凭证</Tag>
            ) : (
              <Tag>无凭证</Tag>
            )}
          </Space>
        )
      },
    },
    {
      title: '最近扫描状态',
      dataIndex: 'last_scan_status',
      key: 'last_scan_status',
      width: 190,
      render: (val: string | null, record) => (
        <Space direction="vertical" size={0}>
          {renderStatusTag(val)}
          {record.last_scan_at && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {formatTime(record.last_scan_at)}
            </Text>
          )}
        </Space>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 170,
      render: (_, record) => (
        <Space size="small">
          <Button
            type="link"
            size="small"
            icon={<ScanOutlined />}
            onClick={() => onScan(record.id)}
          >
            发起任务
          </Button>
          {canManageRepo && (<Popconfirm
            title="确认删除该代码仓库？"
            description="删除后无法恢复，请确认。"
            okText="删除"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => void onDelete(record.id)}
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>)}
        </Space>
      ),
    },
  ]

  return (
    <Table<CodeRepository>
      rowKey="id"
      loading={loading}
      columns={repoColumns}
      dataSource={repos}
      pagination={{ pageSize: 10, showSizeChanger: false }}
    />
  )
}
