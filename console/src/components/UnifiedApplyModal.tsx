// 统一「发起申请」弹窗：选项目 → 下拉选目标资源（数据库 / 虚拟机 / K8s / 其他）→ 填申请内容
// 支持「暂存草稿」（未提交）与「提交审批」（自动路由至该项目管理员）
import { useEffect, useState } from 'react'
import { Button, Form, Input, Modal, Select, Spin, message } from 'antd'
import { createApproval, createTicket, getProjectHosts, getProjectResources } from '../services/api'
import { isAdmin } from '../utils/auth'
import type { ApprovalProjectBrief, ProjectHostBinding, ProjectResources } from '../types'

export type ResourceKind = 'db' | 'vm' | 'k8s' | 'other'

export interface ApprovalDraft {
  id: string
  project_id?: number
  project_name?: string
  kind: ResourceKind
  values: Record<string, unknown>
  updated_at: string
}

const DRAFT_KEY = 'autohealops_approval_drafts'

export function loadApprovalDrafts(): ApprovalDraft[] {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function saveApprovalDrafts(drafts: ApprovalDraft[]): void {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts))
  } catch {
    // ignore storage quota errors
  }
}

interface Props {
  open: boolean
  projects: ApprovalProjectBrief[]
  defaultProjectId?: number
  editingDraft?: ApprovalDraft | null
  onClose: () => void
  onSuccess: () => void
  onDraftSaved?: () => void
}

export default function UnifiedApplyModal({
  open, projects, defaultProjectId, editingDraft, onClose, onSuccess, onDraftSaved,
}: Props) {
  const admin = isAdmin()
  const [form] = Form.useForm()
  const [submitting, setSubmitting] = useState(false)
  const [loadingRes, setLoadingRes] = useState(false)
  const [projectId, setProjectId] = useState<number | undefined>(defaultProjectId)
  const [kind, setKind] = useState<ResourceKind>('db')
  const [resources, setResources] = useState<ProjectResources | null>(null)
  const [hosts, setHosts] = useState<ProjectHostBinding[]>([])

  useEffect(() => {
    if (!open) return
    form.resetFields()
    if (editingDraft) {
      const pid = editingDraft.project_id ?? defaultProjectId ?? projects[0]?.id
      setProjectId(pid)
      setKind(editingDraft.kind || 'db')
      form.setFieldsValue({
        project_id: pid,
        kind: editingDraft.kind || 'db',
        risk: 'medium',
        k8s_action: 'rollout_restart',
        ...editingDraft.values,
      })
    } else {
      const pid = defaultProjectId ?? projects[0]?.id
      setProjectId(pid)
      setKind('db')
      form.setFieldsValue({ project_id: pid, kind: 'db', risk: 'medium', k8s_action: 'rollout_restart' })
    }
  }, [open, defaultProjectId, projects, editingDraft, form])

  useEffect(() => {
    if (!open || !projectId) {
      setResources(null)
      setHosts([])
      return
    }
    let alive = true
    setLoadingRes(true)
    Promise.all([
      getProjectResources(projectId).catch(() => null),
      getProjectHosts(projectId).catch(() => []),
    ]).then(([res, hostList]) => {
      if (!alive) return
      setResources(res)
      setHosts(Array.isArray(hostList) ? hostList : [])
    }).finally(() => {
      if (alive) setLoadingRes(false)
    })
    return () => { alive = false }
  }, [open, projectId])

  const handleSaveDraft = () => {
    const values = form.getFieldsValue()
    const pid = values.project_id as number | undefined
    const pname = projects.find((p) => p.id === pid)?.name || ''
    const draft: ApprovalDraft = {
      id: editingDraft?.id || `draft_${Date.now()}`,
      project_id: pid,
      project_name: pname,
      kind,
      values,
      updated_at: new Date().toLocaleString(),
    }
    const list = loadApprovalDrafts().filter((d) => d.id !== draft.id)
    saveApprovalDrafts([draft, ...list])
    message.success('已暂存至「未提交」草稿')
    onDraftSaved?.()
    onClose()
  }

  const handleSubmit = async () => {
    const values = await form.validateFields()
    let biz_type = 'db_change'
    let action = ''
    let target: Record<string, unknown> = {}
    let params: Record<string, unknown> = {}

    if (kind === 'db') {
      biz_type = 'db_change'
      action = 'execute_sql'
      target = { db_conn_id: values.db_conn_id, database: (values.database || '').trim() || undefined }
      params = { sql: values.sql.trim(), database: (values.database || '').trim() || undefined }
    } else if (kind === 'vm') {
      biz_type = 'vm_change'
      action = 'exec_command'
      target = { host_id: values.host_id }
      params = { command: values.command.trim() }
    } else if (kind === 'k8s') {
      biz_type = 'k8s_change'
      action = values.k8s_action
      const [cidStr, ns] = String(values.cluster_ns || '').split('::')
      target = {
        cluster_id: Number(cidStr),
        namespace: ns || 'default',
        workload_kind: values.workload_kind || 'deployment',
        workload_name: values.workload_name.trim(),
      }
      params = values.k8s_replicas ? { replicas: Number(values.k8s_replicas) } : {}
    } else {
      biz_type = 'general'
      action = (values.other_title || '通用申请').trim()
      target = { title: action }
      params = { content: (values.other_content || '').trim() }
    }

    setSubmitting(true)
    try {
      if (admin) {
        const projName = projects.find((p) => p.id === values.project_id)?.name || ''
        const kindLabel = { db: '数据库', vm: '虚拟机', k8s: 'K8s', other: '其他' }[kind]
        const detailBody =
          kind === 'db' ? `SQL：\n${values.sql}` :
          kind === 'vm' ? `命令：\n${values.command}` :
          kind === 'k8s' ? `工作负载：${values.workload_name}（${values.k8s_action}）` :
          String(values.other_content || '')
        const ticketTitle = `[${projName || '平台'}][${kindLabel}] ${kind === 'other' ? (values.other_title || '通用工单') : action}`
        const ticketDesc = `${(values.comment || '').trim()}\n\n${detailBody}`.trim()
        await createTicket({
          title: ticketTitle,
          description: ticketDesc,
          priority: values.risk === 'high' ? 'high' : values.risk === 'low' ? 'low' : 'medium',
          cluster_id: typeof target.cluster_id === 'number' ? target.cluster_id : undefined,
          namespace: typeof target.namespace === 'string' ? target.namespace : undefined,
        })
      } else {
        await createApproval({
          biz_type,
          project_id: values.project_id,
          action,
          target,
          params,
          risk: values.risk || 'medium',
          comment: (values.comment || '').trim(),
        })
      }
      if (editingDraft) {
        saveApprovalDrafts(loadApprovalDrafts().filter((d) => d.id !== editingDraft.id))
        onDraftSaved?.()
      }
      message.success(admin ? '工单已创建' : '申请已提交，已自动路由至该项目管理员审批')
      onSuccess()
      onClose()
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : (admin ? '创建工单失败' : '提交申请失败'))
    } finally {
      setSubmitting(false)
    }
  }

  const dbOptions = (resources?.db || [])
    .filter((d) => d.db_connection_id != null)
    .map((d) => ({
      value: d.db_connection_id as number,
      label: d.db_name || `DB#${d.db_connection_id}`,
    }))

  const hostOptions = hosts.map((h) => ({
    value: h.host_id,
    label: `${h.host_name || `Host#${h.host_id}`}${h.address ? ` (${h.address})` : ''}`,
  }))

  const clusterNsOptions = (resources?.cluster_ns || []).map((c) => ({
    value: `${c.cluster_id}::${c.namespace}`,
    label: `${c.cluster_name || `Cluster#${c.cluster_id}`} / ${c.namespace}`,
  }))

  return (
    <Modal
      title={editingDraft ? '编辑草稿并提交' : (admin ? '新建工单' : '发起申请')}
      open={open}
      onCancel={onClose}
      width={580}
      destroyOnClose
      footer={[
        <Button key="cancel" onClick={onClose}>取消</Button>,
        <Button key="draft" onClick={handleSaveDraft}>暂存草稿</Button>,
        <Button key="submit" type="primary" loading={submitting} onClick={handleSubmit}>{admin ? '创建工单' : '提交审批'}</Button>,
      ]}
    >
      <Form form={form} layout="vertical">
        <Form.Item name="project_id" label="所属项目" rules={[{ required: true, message: '请选择项目' }]}>
          <Select
            placeholder="选择项目（提交后自动路由至该项目管理员）"
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(v) => {
              setProjectId(v)
              form.setFieldsValue({ db_conn_id: undefined, host_id: undefined, cluster_ns: undefined })
            }}
          />
        </Form.Item>

        <Form.Item name="kind" label="目标资源" rules={[{ required: true }]}>
          <Select
            value={kind}
            onChange={(v: ResourceKind) => setKind(v)}
            options={[
              { value: 'db', label: '数据库（执行 SQL）' },
              { value: 'vm', label: '虚拟机（执行命令）' },
              { value: 'k8s', label: 'K8s（工作负载变更）' },
              { value: 'other', label: '其他（通用申请）' },
            ]}
          />
        </Form.Item>

        <Spin spinning={loadingRes}>
          {kind === 'db' && (
            <>
              <Form.Item name="db_conn_id" label="项目下数据库" rules={[{ required: true, message: '请选择数据库' }]}>
                <Select placeholder={dbOptions.length ? '选择该项目绑定的数据库' : '该项目暂未绑定数据库'} options={dbOptions} />
              </Form.Item>
              <Form.Item name="database" label="目标库名（可选）">
                <Input placeholder="不填则使用实例默认库" />
              </Form.Item>
              <Form.Item name="sql" label="执行 SQL" rules={[{ required: true, message: '请输入 SQL 语句' }]}>
                <Input.TextArea rows={4} placeholder="输入需要审批执行的 SQL 语句" style={{ fontFamily: 'monospace' }} />
              </Form.Item>
            </>
          )}

          {kind === 'vm' && (
            <>
              <Form.Item name="host_id" label="项目下虚拟机" rules={[{ required: true, message: '请选择虚拟机' }]}>
                <Select placeholder={hostOptions.length ? '选择该项目绑定的虚拟机' : '该项目暂未绑定虚拟机'} options={hostOptions} />
              </Form.Item>
              <Form.Item name="command" label="执行命令" rules={[{ required: true, message: '请输入执行命令' }]}>
                <Input.TextArea rows={3} placeholder="如：systemctl restart nginx" style={{ fontFamily: 'monospace' }} />
              </Form.Item>
            </>
          )}

          {kind === 'k8s' && (
            <>
              <Form.Item name="cluster_ns" label="项目下集群 / 命名空间" rules={[{ required: true, message: '请选择集群和命名空间' }]}>
                <Select placeholder={clusterNsOptions.length ? '选择项目下集群/命名空间' : '该项目暂未绑定 K8s 命名空间'} options={clusterNsOptions} />
              </Form.Item>
              <Form.Item name="k8s_action" label="变更动作" rules={[{ required: true }]}>
                <Select
                  options={[
                    { value: 'rollout_restart', label: '滚动重启 (rollout restart)' },
                    { value: 'scale', label: '扩缩容 (scale)' },
                  ]}
                />
              </Form.Item>
              <Form.Item name="workload_name" label="工作负载名称" rules={[{ required: true, message: '请输入 Deployment 名称' }]}>
                <Input placeholder="如：order-service" />
              </Form.Item>
              <Form.Item noStyle shouldUpdate={(p, c) => p.k8s_action !== c.k8s_action}>
                {({ getFieldValue }) => getFieldValue('k8s_action') === 'scale' && (
                  <Form.Item name="k8s_replicas" label="目标副本数" rules={[{ required: true, message: '请输入目标副本数' }]}>
                    <Input type="number" min={0} placeholder="如：3" />
                  </Form.Item>
                )}
              </Form.Item>
            </>
          )}

          {kind === 'other' && (
            <>
              <Form.Item name="other_title" label="申请事项" rules={[{ required: true, message: '请输入申请事项' }]}>
                <Input placeholder="如：临时权限开通 / 配置变更确认" />
              </Form.Item>
              <Form.Item name="other_content" label="详细内容" rules={[{ required: true, message: '请输入详细内容' }]}>
                <Input.TextArea rows={3} placeholder="填写具体需要审批的内容" />
              </Form.Item>
            </>
          )}
        </Spin>

        <Form.Item name="comment" label="申请说明" rules={[{ required: true, message: '请简要说明原因' }]}>
          <Input.TextArea rows={2} placeholder="说明背景与影响范围，方便项目管理员快速审批" />
        </Form.Item>
      </Form>
    </Modal>
  )
}
