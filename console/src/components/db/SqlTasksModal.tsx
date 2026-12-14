// DbWorkbench 弹窗：SQL 定时任务（编辑/新建表单 + 任务列表）。
import { Button, Form, Input, Modal, Popconfirm, Space, Switch, Table, Tag } from 'antd'
import type { FormInstance } from 'antd'
import type { SqlTaskRow } from '../../services/api'
import type { ConsoleConn } from './workbenchTypes'

interface SqlTasksModalProps {
  cur: ConsoleConn | null
  open: boolean
  onClose: () => void
  taskForm: FormInstance
  editTaskId: number | null
  tasks: SqlTaskRow[]
  onSaveTask: () => void
  onStartEditTask: (t: SqlTaskRow) => void
  onCancelEdit: () => void
  onRunTaskNow: (t: SqlTaskRow, dryRun: boolean) => void
  onRemoveTask: (t: SqlTaskRow) => void
}

export default function SqlTasksModal({
  cur, open, onClose, taskForm, editTaskId, tasks,
  onSaveTask, onStartEditTask, onCancelEdit, onRunTaskNow, onRemoveTask,
}: SqlTasksModalProps) {
  return (
    <Modal
      title={`SQL 定时任务：${cur?.name || ''}`}
      open={open}
      onCancel={onClose}
      footer={null}
      width={860}
    >
      <Form form={taskForm} layout="inline" style={{ marginBottom: 10, rowGap: 8 }}>
        <Form.Item name="name" label="名称" rules={[{ required: true, message: '必填' }]}>
          <Input placeholder="如 月度订单报表" style={{ width: 170 }} />
        </Form.Item>
        <Form.Item name="cron_expression" label="Cron" rules={[{ required: true, message: '必填' }]}
          tooltip="5 段：分 时 日 月 周。每月 1 号 9:00 = 0 9 1 * *">
          <Input placeholder="0 9 1 * *" style={{ width: 120 }} />
        </Form.Item>
        <Form.Item name="recipients" label="收件邮箱" rules={[{ required: true, message: '必填' }]}
          tooltip="多个用逗号分隔；也可填平台用户名（取其邮箱）">
          <Input placeholder="a@x.com,b@y.com" style={{ width: 240 }} />
        </Form.Item>
        <Form.Item name="is_enabled" label="启用" valuePropName="checked"><Switch /></Form.Item>
        <Form.Item>
          <Space>
            <Button type="primary" onClick={onSaveTask}>{editTaskId ? '保存修改' : '新建（用当前 SQL）'}</Button>
            {editTaskId && <Button onClick={onCancelEdit}>取消编辑</Button>}
          </Space>
        </Form.Item>
      </Form>

      <Table
        size="small"
        rowKey="id"
        dataSource={tasks}
        pagination={false}
        columns={[
          { title: '名称', dataIndex: 'name' },
          { title: 'Cron', dataIndex: 'cron_expression', width: 110 },
          { title: '收件人', dataIndex: 'recipients', ellipsis: true },
          { title: '上次执行', dataIndex: 'last_run_at', width: 150 },
          {
            title: '状态', dataIndex: 'last_status', width: 90,
            render: (v: string) => <Tag color={v === 'success' ? 'green' : v === 'failed' ? 'red' : 'default'}>{v || '-'}</Tag>,
          },
          {
            title: '操作', width: 230, render: (_: unknown, t: SqlTaskRow) => (
              <Space size={4}>
                <Button size="small" onClick={() => onStartEditTask(t)}>编辑</Button>
                <Button size="small" type="primary" onClick={() => onRunTaskNow(t, false)}>立即执行</Button>
                <Button size="small" onClick={() => onRunTaskNow(t, true)}>测试</Button>
                <Popconfirm title="删除该任务？" onConfirm={() => onRemoveTask(t)}>
                  <Button size="small" danger>删除</Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <div style={{ marginTop: 8, fontSize: 12, color: 'var(--faint)' }}>
        任务执行的是<b>当前编辑器里的全部 SQL</b>（保存时取当前内容，按分号拆分逐条执行）；
        只允许只读语句；每条结果各一份 CSV 附件 + 邮件正文摘要。
        平台需先配置 SMTP（系统设置 → 通知/邮件）。
      </div>
    </Modal>
  )
}
