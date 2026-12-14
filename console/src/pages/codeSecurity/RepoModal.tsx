import { Form, Input, Modal, Select } from 'antd'
import type { FormInstance } from 'antd'
import type { ApprovalProjectBrief } from '../../types'
import type { ViewMode } from '../../components/ProjectContext'
import type { RepoFormValues } from './types'

interface RepoModalProps {
  open: boolean
  submitting: boolean
  form: FormInstance<RepoFormValues>
  viewMode: ViewMode
  activeProject: ApprovalProjectBrief | null
  projects: ApprovalProjectBrief[]
  onCancel: () => void
  onOk: () => void
}

export default function RepoModal({
  open, submitting, form, viewMode, activeProject, projects, onCancel, onOk,
}: RepoModalProps) {
  return (
    <Modal
      title="添加代码仓库"
      open={open}
      onCancel={onCancel}
      onOk={() => void onOk()}
      confirmLoading={submitting}
      okText="保存"
      cancelText="取消"
      destroyOnClose
    >
      <Form<RepoFormValues> form={form} layout="vertical">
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
  )
}
