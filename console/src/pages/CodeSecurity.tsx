import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Button,
  Card,
  Form,
  Space,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd'
import {
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ScanOutlined,
} from '@ant-design/icons'
import { useProject } from '../components/ProjectContext'
import { isAdmin } from '../utils/auth'
import { http } from './codeSecurity/utils'
import type {
  CodeRepository,
  RepoFormValues,
  SecurityScanTask,
  TaskFormValues,
} from './codeSecurity/types'
import RepoTable from './codeSecurity/RepoTable'
import TaskTable from './codeSecurity/TaskTable'
import RepoModal from './codeSecurity/RepoModal'
import TaskModal from './codeSecurity/TaskModal'

const { Title } = Typography

export default function CodeSecurity() {
  const { viewMode, activeProjectId, activeProject, projects } = useProject()
  // 仓库增删（只写）：平台管理员，或当前项目的项目管理员（manager）；其余只读
  const canManageRepo = isAdmin() || activeProject?.my_role === 'manager'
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
              canManageRepo ? (
                <Button type="primary" icon={<PlusOutlined />} onClick={openAddRepoModal}>
                  添加仓库
                </Button>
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
                <RepoTable
                  loading={reposLoading}
                  repos={repos}
                  canManageRepo={canManageRepo}
                  onScan={(repoId) => openCreateTaskModal(repoId)}
                  onDelete={(repoId) => void handleDeleteRepo(repoId)}
                />
              ),
            },
            {
              key: 'tasks',
              label: `安全扫描与插件升级 (${tasks.length})`,
              children: (
                <TaskTable
                  loading={tasksLoading}
                  tasks={tasks}
                  repoNameMap={repoNameMap}
                />
              ),
            },
          ]}
        />
      </Card>

      {/* 添加仓库弹窗 */}
      <RepoModal
        open={repoModalOpen}
        submitting={repoSubmitting}
        form={repoForm}
        viewMode={viewMode}
        activeProject={activeProject}
        projects={projects}
        onCancel={() => setRepoModalOpen(false)}
        onOk={() => void handleCreateRepo()}
      />

      {/* 发起扫描 / 插件升级弹窗 */}
      <TaskModal
        open={taskModalOpen}
        submitting={taskSubmitting}
        form={taskForm}
        repos={repos}
        onCancel={() => setTaskModalOpen(false)}
        onOk={() => void handleCreateTask()}
      />
    </div>
  )
}
