// 项目成员管理：成员列表 / 添加（只读、运维）/ 移除；项目管理员仅展示
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ColumnsType } from 'antd/es/table'
import {
  Alert, Button, Card, Empty, Form, Modal, Popconfirm, Select, Space, Table, Tag, Typography,
  message, theme,
} from 'antd'
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import { useProject } from '../components/ProjectContext'
import { addProjectUser, deleteProjectUser, getProjectUsers, getUsers } from '../services/api'
import type { User } from '../types'

interface ProjectMember {
  id: number
  user_id: number
  username: string
  permission: string
}

interface MemberFormValues {
  user_id: number
  permission: 'read' | 'operate'
}

const ROLE_LABEL: Record<string, string> = {
  read: '只读',
  operate: '运维',
  manager: '项目管理员',
}

const ROLE_COLOR: Record<string, string> = {
  read: 'blue',
  operate: 'green',
  manager: 'gold',
}

const ASSIGNABLE_ROLE_OPTIONS: { value: MemberFormValues['permission']; label: string }[] = [
  { value: 'read', label: '只读' },
  { value: 'operate', label: '运维' },
]

function roleLabel(v: string): string {
  return ROLE_LABEL[v] || v || '-'
}

export default function ProjectMembers() {
  const { token } = theme.useToken()
  const { activeProjectId, activeProject } = useProject()

  const [members, setMembers] = useState<ProjectMember[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [modalOpen, setModalOpen] = useState(false)
  const [users, setUsers] = useState<User[]>([])
  const [usersLoading, setUsersLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [form] = Form.useForm<MemberFormValues>()

  const loadMembers = useCallback(() => {
    if (activeProjectId == null) {
      setMembers([])
      return
    }
    setLoading(true)
    setError(null)
    getProjectUsers(activeProjectId)
      .then((d) => setMembers((d || []) as ProjectMember[]))
      .catch((err: unknown) => {
        setMembers([])
        setError(err instanceof Error ? err.message : '加载成员失败')
      })
      .finally(() => setLoading(false))
  }, [activeProjectId])

  useEffect(() => { loadMembers() }, [loadMembers])

  const memberUserIds = useMemo(() => new Set(members.map((m) => m.user_id)), [members])

  const openModal = async () => {
    form.setFieldsValue({ user_id: undefined as unknown as number, permission: 'read' })
    setModalOpen(true)
    setUsersLoading(true)
    try {
      const list = await getUsers()
      setUsers(list || [])
    } catch {
      setUsers([])
    } finally {
      setUsersLoading(false)
    }
  }

  const submit = async () => {
    if (activeProjectId == null) return
    const values = await form.validateFields()
    setSubmitting(true)
    try {
      await addProjectUser(activeProjectId, {
        user_id: values.user_id,
        permission: values.permission,
      })
      message.success('已添加成员')
      setModalOpen(false)
      loadMembers()
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : '添加失败')
    } finally {
      setSubmitting(false)
    }
  }

  const remove = async (row: ProjectMember) => {
    if (activeProjectId == null) return
    try {
      await deleteProjectUser(activeProjectId, row.id)
      message.success('已移除成员')
      loadMembers()
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : '移除失败')
    }
  }

  const columns: ColumnsType<ProjectMember> = [
    {
      title: '用户名',
      dataIndex: 'username',
      ellipsis: true,
      render: (v: string | null | undefined) => v || '-',
    },
    {
      title: '角色',
      dataIndex: 'permission',
      width: 140,
      render: (v: string) => <Tag color={ROLE_COLOR[v] || 'default'}>{roleLabel(v)}</Tag>,
    },
    {
      title: '操作',
      key: 'actions',
      width: 100,
      render: (_: unknown, row) => {
        if (row.permission === 'manager') {
          return <Typography.Text type="secondary">-</Typography.Text>
        }
        return (
          <Popconfirm
            title="移除成员"
            description={`确认将「${row.username || row.user_id}」移出项目？`}
            okText="移除"
            okButtonProps={{ danger: true }}
            cancelText="取消"
            onConfirm={() => remove(row)}
          >
            <Button type="link" size="small" danger>移除</Button>
          </Popconfirm>
        )
      },
    },
  ]

  if (activeProjectId == null) {
    return (
      <Card>
        <Empty description="请先在顶部选择一个项目" />
      </Card>
    )
  }

  return (
    <div>
      <Card
        title={activeProject ? `项目成员 · ${activeProject.name}` : '项目成员'}
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={loadMembers}>刷新</Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openModal}>添加成员</Button>
          </Space>
        }
      >
        <div
          style={{
            marginBottom: 12,
            padding: '8px 12px',
            borderRadius: 6,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorFillAlter,
            color: token.colorTextSecondary,
            fontSize: 13,
            lineHeight: 1.7,
          }}
        >
          项目管理员可添加「只读 / 运维」成员；「项目管理员」角色由平台管理员授予。成员变更后云原生 RBAC 自动同步到项目关联集群。
        </div>

        {error ? (
          <Alert
            type="error"
            showIcon
            message="加载成员失败"
            description={error}
            style={{ marginBottom: 12 }}
            action={<Button size="small" onClick={loadMembers}>重试</Button>}
          />
        ) : null}

        <Table
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={members}
          pagination={false}
          locale={{
            emptyText: error ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" /> : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该项目还没有成员" />
            ),
          }}
        />
      </Card>

      <Modal
        title={activeProject ? `添加成员 · ${activeProject.name}` : '添加成员'}
        open={modalOpen}
        onOk={submit}
        confirmLoading={submitting}
        onCancel={() => setModalOpen(false)}
        okText="添加"
        cancelText="取消"
        destroyOnClose
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item
            name="user_id"
            label="用户"
            rules={[{ required: true, message: '请选择用户' }]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              loading={usersLoading}
              placeholder="选择要加入项目的用户"
              options={users.map((u) => ({
                value: u.id,
                label: u.username,
                disabled: memberUserIds.has(u.id),
              }))}
            />
          </Form.Item>
          <Form.Item
            name="permission"
            label="角色"
            rules={[{ required: true, message: '请选择角色' }]}
          >
            <Select options={ASSIGNABLE_ROLE_OPTIONS} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
