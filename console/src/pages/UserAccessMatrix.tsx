// 用户与权限矩阵：平台用户 × 项目角色 / 直接集群授权 / 直接库授权（聚合视图）
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { ColumnsType } from 'antd/es/table'
import {
  Alert, Button, Card, Empty, Input, Select, Space, Table, Tag, Typography, theme,
} from 'antd'
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import api from '../services/api'

interface ProjectRole {
  id: number
  name: string
  role: string
}

interface AccessMatrixUser {
  id: number
  username: string
  role: string
  email: string
  is_active: boolean
  projects: ProjectRole[]
  direct_cluster_count: number
  direct_db_count: number
}

interface AccessMatrixData {
  users: AccessMatrixUser[]
}

const PLATFORM_ROLE_LABEL: Record<string, string> = {
  admin: '管理员',
  operator: '运维',
  viewer: '只读',
  developer: '开发者',
}

const PLATFORM_ROLE_COLOR: Record<string, string> = {
  admin: 'red',
  operator: 'blue',
  viewer: 'default',
  developer: 'cyan',
}

const PROJECT_ROLE_LABEL: Record<string, string> = {
  read: '只读',
  operate: '运维',
  manager: '项目管理员',
}

const PROJECT_ROLE_COLOR: Record<string, string> = {
  read: 'blue',
  operate: 'green',
  manager: 'gold',
}

function isPlatformAdmin(): boolean {
  try {
    return (JSON.parse(localStorage.getItem('user') || '{}') as { role?: string }).role === 'admin'
  } catch {
    return false
  }
}

export default function UserAccessMatrix() {
  const { token } = theme.useToken()
  const navigate = useNavigate()

  const [users, setUsers] = useState<AccessMatrixUser[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [keyword, setKeyword] = useState('')
  const [roleFilter, setRoleFilter] = useState<string>('')

  const admin = useMemo(() => isPlatformAdmin(), [])

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    api.get('/access-matrix')
      .then((res) => {
        const data = res as unknown as AccessMatrixData
        setUsers(data?.users || [])
      })
      .catch((err: unknown) => {
        setUsers([])
        setError(err instanceof Error ? err.message : '加载失败')
      })
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => { load() }, [load])

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return users.filter((u) => {
      if (roleFilter && u.role !== roleFilter) return false
      if (kw && !u.username.toLowerCase().includes(kw)) return false
      return true
    })
  }, [users, keyword, roleFilter])

  const columns: ColumnsType<AccessMatrixUser> = [
    {
      title: '用户名',
      dataIndex: 'username',
      width: 180,
      ellipsis: true,
      render: (v: string, row) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{v}</Typography.Text>
          {row.email ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{row.email}</Typography.Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: '平台角色',
      dataIndex: 'role',
      width: 110,
      render: (v: string) => (
        <Tag color={PLATFORM_ROLE_COLOR[v] || 'default'}>{PLATFORM_ROLE_LABEL[v] || v || '-'}</Tag>
      ),
    },
    {
      title: '项目与角色',
      dataIndex: 'projects',
      render: (list: ProjectRole[], record: { role: string }) => {
        if (record.role === 'admin') {
          return <Tag color="green">全部项目（平台管理员）</Tag>
        }
        if (!list || list.length === 0) {
          return <Typography.Text type="secondary">-</Typography.Text>
        }
        return (
          <Space size={[4, 4]} wrap>
            {list.map((p) => (
              <Tag key={`${p.id}-${p.role}`} color={PROJECT_ROLE_COLOR[p.role] || 'default'}>
                {p.name} · {PROJECT_ROLE_LABEL[p.role] || p.role}
              </Tag>
            ))}
          </Space>
        )
      },
    },
    {
      title: '直接集群授权',
      dataIndex: 'direct_cluster_count',
      width: 120,
      align: 'right',
      render: (v: number) => (
        <span style={{ fontVariantNumeric: 'tabular-nums', color: v ? token.colorText : token.colorTextTertiary }}>{v}</span>
      ),
    },
    {
      title: '直接库授权',
      dataIndex: 'direct_db_count',
      width: 110,
      align: 'right',
      render: (v: number) => (
        <span style={{ fontVariantNumeric: 'tabular-nums', color: v ? token.colorText : token.colorTextTertiary }}>{v}</span>
      ),
    },
    {
      title: '状态',
      dataIndex: 'is_active',
      width: 90,
      render: (v: boolean) => (
        <Tag color={v ? 'green' : 'default'}>{v ? '启用' : '停用'}</Tag>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 210,
      render: () => (
        <Space size={12}>
          <Button type="link" size="small" style={{ padding: 0 }} onClick={() => navigate('/platform/users')}>
            管理用户
          </Button>
          {admin ? (
            <Button type="link" size="small" style={{ padding: 0 }} onClick={() => navigate('/projects/members')}>
              管理项目成员
            </Button>
          ) : null}
        </Space>
      ),
    },
  ]

  return (
    <div>
      <Card
        title="用户与权限矩阵"
        extra={<Button icon={<ReloadOutlined />} onClick={load}>刷新</Button>}
      >
        <Space size={12} wrap style={{ marginBottom: 16 }}>
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索用户名"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            style={{ width: 220 }}
          />
          <Select
            allowClear
            placeholder="平台角色"
            value={roleFilter || undefined}
            onChange={(v) => setRoleFilter(v || '')}
            style={{ width: 140 }}
            options={[
              { value: 'admin', label: '管理员' },
              { value: 'operator', label: '运维' },
              { value: 'viewer', label: '只读' },
            ]}
          />
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            共 {filtered.length} 人
          </Typography.Text>
        </Space>

        {error ? (
          <Alert
            type="error"
            showIcon
            message="加载用户权限矩阵失败"
            description={error}
            action={<Button size="small" onClick={load}>重试</Button>}
          />
        ) : (
          <Table
            rowKey="id"
            size="small"
            loading={loading}
            dataSource={filtered}
            columns={columns}
            locale={{ emptyText: <Empty description="没有匹配的用户" /> }}
            pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
            scroll={{ x: 900 }}
          />
        )}
      </Card>
    </div>
  )
}
