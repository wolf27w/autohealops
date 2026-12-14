import { Alert, Form, Input, Modal, Select } from 'antd'
import type { FormInstance } from 'antd'
import { FORBIDDEN_BRANCHES } from './utils'
import type { CodeRepository, TaskFormValues } from './types'

interface TaskModalProps {
  open: boolean
  submitting: boolean
  form: FormInstance<TaskFormValues>
  repos: CodeRepository[]
  onCancel: () => void
  onOk: () => void
}

export default function TaskModal({ open, submitting, form, repos, onCancel, onOk }: TaskModalProps) {
  const watchedTaskType = Form.useWatch('task_type', form) ?? 'sast'

  return (
    <Modal
      title="发起扫描 / 插件升级"
      open={open}
      onCancel={onCancel}
      onOk={() => void onOk()}
      confirmLoading={submitting}
      okText="提交任务"
      cancelText="取消"
      destroyOnClose
    >
      <Form<TaskFormValues> form={form} layout="vertical">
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
  )
}
