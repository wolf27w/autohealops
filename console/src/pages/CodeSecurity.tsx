import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  BranchesOutlined,
  DeleteOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ScanOutlined,
} from '@ant-design/icons'
import type { AxiosRequestConfig } from 'axios'
import api from '../services/api'
import { useProject } from '../components/ProjectContext'
import Can from '../components/Can'

const { Title, Text } = Typography

// 复用 api.ts 的 axios 实例（拦截器已将 AxiosResponse 解包为 body.data）
const http = {
  get: <T = unknown>(url: string, config?: AxiosRequestConfig) =>
    api.get(url, config) as unknown as Promise<T>,
  post: <T = unknown>(url: string, data?: unknown, config?: AxiosRequestConfig) =>
    api.post(url, data, config) as unknown as Promise<T>,
  delete: <T = unknown>(url: string, config?: AxiosRequestConfig) =>
    api.delete(url, config) as unknown as Promise<T>,
}

type AuthType = 'token' | 'ssh' | 'basic'
type TaskType = 'sast' | 'sca' | 'plugin_upgrade'
type TargetEnv = 'test' | 'staging' | 'sandbox'

interface CodeRepository {
  id: number
  project_id: number
  name: string
  repo_url: string
  default_branch: string
  auth_type: AuthType | string
  has_credential: boolean
  last_scan_status: string | null
  last_scan_at: string | null
  created_at: string | null
}

interface SecurityScanTask {
  id: number
  repo_id: number
  project_id: number
  task_type: TaskType | string
  target_plugin: string
  target_version: string
  work_branch: string
  status: string
  sbom_json?: string | null
  report_json?: string | null
  pr_url?: string | null
  created_by: number
  created_at: string | null
  finished_at: string | null
}

interface RepoFormValues {
  project_id?: number
  name: string
  repo_url: string
  default_branch: string
  auth_type: AuthType
  credential?: string
}

interface TaskFormValues {
  repo_id: number
  task_type: TaskType
  target_plugin?: string
  target_version?: string
  work_branch?: string
  target_env?: TargetEnv
}

const AUTH_TYPE_META: Record<string, { label: string; color: string }> = {
  token: { label: 'Token', color: 'blue' },
  ssh: { label: 'SSH Key', color: 'purple' },
  basic: { label: 'Basic', color: 'cyan' },
}

const TASK_TYPE_META: Record<string, { label: string; color: string }> = {
  sast: { label: 'SAST', color: 'geekblue' },
  sca: { label: 'SCA', color: 'purple' },
  plugin_upgrade: { label: '插件升级', color: 'orange' },
}

const STATUS_META: Record<string, { label: string; color: string }> = {
  pending: { label: '待执行', color: 'default' },
  running: { label: '执行中', color: 'processing' },
  success: { label: '已完成', color: 'success' },
  completed: { label: '已完成', color: 'success' },
  passed: { label: '通过', color: 'success' },
  failed: { label: '失败', color: 'error' },
  blocked: { label: '已拦截', color: 'warning' },
}

const FORBIDDEN_BRANCHES = new Set(['main', 'master', 'prod', 'production', 'release'])

function formatTime(value?: string | null): string {
  if (!value) return '-'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString('zh-CN', { hour12: false })
}

function renderStatusTag(status?: string | null) {
  if (!status) return <Tag>未扫描</Tag>
  const key = status.toLowerCase()
  const meta = STATUS_META[key]
  return <Tag color={meta?.color ?? 'default'}>{meta?.label ?? status}</Tag>
}

export default function CodeSecurity() {
  const { viewMode, activeProjectId, activeProject, projects } = useProject()
  const canManageRepoInView = viewMode !== 'project'
  const [activeTab, setActiveTab] = useState<'repos' | 'tasks'>('repos')

  const [repos, setRepos] = useState<CodeRepository[]>([])
  const [reposLoading, setReposLoading] = useState(false)

  const [tasks, setTasks] = useState<SecurityScanTask[]>([])
  const [tasksLoading, setTasksLoading] = useState(false)

  const [repoModalOpen, setRepoModalOpen] = useState(false)
  const [repoSubmitting, setRepoSubmitting] = useState(false)
  const [repoForm] = Form.useForm<RepoFormValues>()

  const [taskModalOpen, setTaskModalOpen] = useState(false)
  const [taskSubmitting, setTaskSubmitting] = useState(false)
  const [taskForm] = Form.useForm<TaskFormValues>()
  const watchedTaskType = Form.useWatch('task_type', taskForm) ?? 'sast'

  const effectiveProjectId = viewMode === 'project' ? activeProjectId : undefined

  const repoNameMap = useMemo(() => {
    const map = new Map<number, string>()
    repos.forEach((r) => map.set(r.id, r.name))
    return map
  }, [repos])

  const loadRepos = useCallback(async () => {
    setReposLoading(true)
    try {
      const params = effectiveProjectId ? { project_id: effectiveProjectId } : undefined
      const data = await http.get<CodeRepository[]>('/code-security/repos', { params })
      setRepos(Array.isArray(data) ? data : [])
    } catch {
      setRepos([])
    } finally {
      setReposLoading(false)
    }
  }, [effectiveProjectId])

  const loadTasks = useCallback(async () => {
    setTasksLoading(true)
    try {
      const params = effectiveProjectId ? { project_id: effectiveProjectId } : undefined
      const data = await http.get<SecurityScanTask[]>('/code-security/tasks', { params })
      setTasks(Array.isArray(data) ? data : [])
    } catch {
      setTasks([])
    } finally {
      setTasksLoading(false)
    }
  }, [effectiveProjectId])

  useEffect(() => {
    void loadRepos()
    void loadTasks()
  }, [loadRepos, loadTasks])

  const openAddRepoModal = () => {
    repoForm.resetFields()
    repoForm.setFieldsValue({
      project_id: activeProjectId ?? projects[0]?.id,
      default_branch: 'main',
      auth_type: 'token',
    })
    setRepoModalOpen(true)
  }

  const handleCreateRepo = async () => {
    try {
      const values = await repoForm.validateFields()
      const projectId = viewMode === 'project' ? activeProjectId : values.project_id
      if (!projectId) {
        message.warning('请先选择所属项目')
        return
      }
      setRepoSubmitting(true)
      await http.post<CodeRepository>('/code-security/repos', {
        project_id: projectId,
        name: values.name.trim(),
        repo_url: values.repo_url.trim(),
        default_branch: (values.default_branch || 'main').trim(),
        auth_type: values.auth_type,
        credential: values.credential ?? '',
      })
      message.success('代码仓库已添加')
      setRepoModalOpen(false)
      await loadRepos()
    } catch {
      // 表单校验或接口错误已由 antd / 拦截器提示
    } finally {
      setRepoSubmitting(false)
    }
  }

  const handleDeleteRepo = async (id: number) => {
    try {
      await http.delete<{ id: number }>(`/code-security/repos/${id}`)
      message.success('代码仓库已删除')
      await loadRepos()
      await loadTasks()
    } catch {
      // 错误已由全局拦截器提示
    }
  }

  const openCreateTaskModal = (presetRepoId?: number) => {
    taskForm.resetFields()
    taskForm.setFieldsValue({
      repo_id: presetRepoId ?? repos[0]?.id,
      task_type: 'sast',
      target_env: 'sandbox',
    })
    setTaskModalOpen(true)
  }

  const handleCreateTask = async () => {
    try {
      const values = await taskForm.validateFields()
      const targetRepo = repos.find((r) => r.id === values.repo_id)
      const isUpgrade = values.task_type === 'plugin_upgrade'

      setTaskSubmitting(true)
      await http.post<SecurityScanTask>('/code-security/tasks', {
        repo_id: values.repo_id,
        project_id: targetRepo?.project_id ?? effectiveProjectId ?? null,
        task_type: values.task_type,
        target_plugin: isUpgrade ? (values.target_plugin ?? '').trim() : '',
        target_version: isUpgrade ? (values.target_version ?? '').trim() : '',
        work_branch: isUpgrade ? (values.work_branch ?? '').trim() : '',
        target_env: isUpgrade ? (values.target_env ?? 'sandbox') : 'sandbox',
        has_prod_secrets: false,
        auto_merge: false,
      })
      message.success(isUpgrade ? '插件升级验证任务已创建' : '安全扫描任务已发起')
      setTaskModalOpen(false)
      setActiveTab('tasks')
      await loadTasks()
    } catch {
      // 表单校验或接口错误已由 antd / 拦截器提示
    } finally {
      setTaskSubmitting(false)
    }
  }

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
            onClick={() => openCreateTaskModal(record.id)}
          >
            发起任务
          </Button>
          {canManageRepoInView && (<Can action="platform:*"><Popconfirm
            title="确认删除该代码仓库？"
            description="删除后无法恢复，请确认。"
            okText="删除"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => void handleDeleteRepo(record.id)}
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm></Can>)}
        </Space>
      ),
    },
  ]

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
    <div style={{ padding: 24 }}>
      <Card
        title={
          <Space>
            <SafetyCertificateOutlined />
            <Title level={4} style={{ margin: 0 }}>
              代码与安全
            </Title>
            {viewMode === 'project' && activeProject && (
              <Tag color="blue">当前项目：{activeProject.name}</Tag>
            )}
          </Space>
        }
        extra={
          <Space>
            <Button
              icon={<ReloadOutlined />}
              onClick={() => {
                void loadRepos()
                void loadTasks()
              }}
            >
              刷新
            </Button>
            {activeTab === 'repos' ? (
              canManageRepoInView ? (
                <Can action="platform:*">
                  <Button type="primary" icon={<PlusOutlined />} onClick={openAddRepoModal}>
                    添加仓库
                  </Button>
                </Can>
              ) : null
            ) : (
              <Button
                type="primary"
                icon={<ScanOutlined />}
                disabled={repos.length === 0}
                onClick={() => openCreateTaskModal()}
              >
                发起扫描 / 插件升级
              </Button>
            )}
          </Space>
        }
      >
        <Tabs
          activeKey={activeTab}
          onChange={(key) => setActiveTab(key as 'repos' | 'tasks')}
          items={[
            {
              key: 'repos',
              label: `代码仓库 (${repos.length})`,
              children: (
                <Table<CodeRepository>
                  rowKey="id"
                  loading={reposLoading}
                  columns={repoColumns}
                  dataSource={repos}
                  pagination={{ pageSize: 10, showSizeChanger: false }}
                />
              ),
            },
            {
              key: 'tasks',
              label: `安全扫描与插件升级 (${tasks.length})`,
              children: (
                <Table<SecurityScanTask>
                  rowKey="id"
                  loading={tasksLoading}
                  columns={taskColumns}
                  dataSource={tasks}
                  pagination={{ pageSize: 10, showSizeChanger: false }}
                />
              ),
            },
          ]}
        />
      </Card>

      {/* 添加仓库弹窗 */}
      <Modal
        title="添加代码仓库"
        open={repoModalOpen}
        onCancel={() => setRepoModalOpen(false)}
        onOk={() => void handleCreateRepo()}
        confirmLoading={repoSubmitting}
        okText="保存"
        cancelText="取消"
        destroyOnClose
      >
        <Form<RepoFormValues> form={repoForm} layout="vertical">
          {viewMode === 'project' ? (
            <Form.Item label="所属项目">
              <Input
                value={activeProject ? `${activeProject.name} (#${activeProject.id})` : '未选择项目'}
                disabled
              />
            </Form.Item>
          ) : (
            <Form.Item
              name="project_id"
              label="所属项目"
              rules={[{ required: true, message: '请选择所属项目' }]}
            >
              <Select
                placeholder="请选择所属项目"
                options={projects.map((p) => ({ label: p.name, value: p.id }))}
              />
            </Form.Item>
          )}

          <Form.Item
            name="name"
            label="仓库名称"
            rules={[{ required: true, message: '请输入仓库名称' }]}
          >
            <Input placeholder="例如：autohealops-api" maxLength={128} />
          </Form.Item>

          <Form.Item
            name="repo_url"
            label="仓库 URL"
            rules={[{ required: true, message: '请输入仓库地址' }]}
          >
            <Input placeholder="例如：https://git.example.com/org/repo.git" maxLength={500} />
          </Form.Item>

          <Form.Item
            name="default_branch"
            label="默认分支"
            rules={[{ required: true, message: '请输入默认分支' }]}
          >
            <Input placeholder="main" maxLength={100} />
          </Form.Item>

          <Form.Item
            name="auth_type"
            label="认证类型"
            rules={[{ required: true, message: '请选择认证类型' }]}
          >
            <Select
              options={[
                { label: 'Access Token', value: 'token' },
                { label: 'SSH Key', value: 'ssh' },
                { label: 'Basic (用户名/密码)', value: 'basic' },
              ]}
            />
          </Form.Item>

          <Form.Item
            name="credential"
            label="认证凭证"
            extra="凭证将使用 AES-256-GCM 加密存储，列表接口不会返回明文。"
          >
            <Input.Password placeholder="可选：输入 Token / SSH 私钥 / Basic 凭证" />
          </Form.Item>
        </Form>
      </Modal>

      {/* 发起扫描 / 插件升级弹窗 */}
      <Modal
        title="发起扫描 / 插件升级"
        open={taskModalOpen}
        onCancel={() => setTaskModalOpen(false)}
        onOk={() => void handleCreateTask()}
        confirmLoading={taskSubmitting}
        okText="提交任务"
        cancelText="取消"
        destroyOnClose
      >
        <Form<TaskFormValues> form={taskForm} layout="vertical">
          <Form.Item
            name="repo_id"
            label="目标仓库"
            rules={[{ required: true, message: '请选择代码仓库' }]}
          >
            <Select
              placeholder="请选择代码仓库"
              options={repos.map((r) => ({
                label: `${r.name} (${r.default_branch})`,
                value: r.id,
              }))}
            />
          </Form.Item>

          <Form.Item
            name="task_type"
            label="任务类型"
            rules={[{ required: true, message: '请选择任务类型' }]}
          >
            <Select
              options={[
                { label: 'SAST（静态代码安全扫描）', value: 'sast' },
                { label: 'SCA（依赖组件漏洞扫描）', value: 'sca' },
                { label: '插件升级（安全验证流程）', value: 'plugin_upgrade' },
              ]}
            />
          </Form.Item>

          {watchedTaskType === 'plugin_upgrade' && (
            <>
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                message="安全护栏强制约束"
                description="插件升级严禁在主干分支（main/master）或生产环境执行，严禁注入生产密钥，且禁止自动合入（仅在独立工作分支验证后提交 PR/MR 供人工审核）。"
              />

              <Form.Item
                name="target_plugin"
                label="目标插件 / 依赖名称"
                rules={[{ required: true, message: '请输入目标插件名称' }]}
              >
                <Input placeholder="例如：axios / fastapi / lodash" maxLength={200} />
              </Form.Item>

              <Form.Item
                name="target_version"
                label="目标版本"
                rules={[{ required: true, message: '请输入目标版本' }]}
              >
                <Input placeholder="例如：1.7.9" maxLength={64} />
              </Form.Item>

              <Form.Item
                name="work_branch"
                label="独立工作分支（禁止主干）"
                rules={[
                  { required: true, message: '请输入独立工作分支名' },
                  {
                    validator: (_, value?: string) => {
                      const trimmed = (value ?? '').trim().toLowerCase()
                      if (!trimmed) return Promise.resolve()
                      if (FORBIDDEN_BRANCHES.has(trimmed)) {
                        return Promise.reject(
                          new Error('禁止使用主干/生产分支（main/master/prod/production/release）'),
                        )
                      }
                      return Promise.resolve()
                    },
                  },
                ]}
              >
                <Input placeholder="例如：chore/upgrade-axios-1.7.9" maxLength={128} />
              </Form.Item>

              <Form.Item
                name="target_env"
                label="验证环境（禁止生产环境）"
                rules={[{ required: true, message: '请选择验证环境' }]}
                extra="自动合入已强制关闭（auto_merge = false），生产密钥已强制禁用。"
              >
                <Select
                  options={[
                    { label: 'sandbox（沙箱环境）', value: 'sandbox' },
                    { label: 'test（测试环境）', value: 'test' },
                    { label: 'staging（预发环境）', value: 'staging' },
                  ]}
                />
              </Form.Item>
            </>
          )}
        </Form>
      </Modal>
    </div>
  )
}
