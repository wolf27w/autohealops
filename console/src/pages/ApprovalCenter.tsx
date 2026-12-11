// 审批中心（A2-4）：统一审批引擎（alert_repair / db_change / k8s_change / vm_change / ticket / app_release）
// 列表 + 筛选 + 批量批准/拒绝 + 详情抽屉 + 批准/拒绝/取消/执行
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Button, Card, Descriptions, Drawer, Input, Modal, Segmented, Select, Space, Table, Tag, message,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  listApprovalCenter, getApprovalDetail, decideApproval, batchDecideApprovals,
  cancelApproval, executeApproval, listApprovalProjects,
} from '../services/api'
import type { ApprovalDetailData, ApprovalListItem, ApprovalProjectBrief } from '../types'
import UnifiedApplyModal, { loadApprovalDrafts, saveApprovalDrafts, type ApprovalDraft } from '../components/UnifiedApplyModal'
import { isAdmin } from '../utils/auth'

const BIZ_META: Record<string, { label: string; color: string }> = {
  alert_repair: { label: '告警修复', color: 'red' },
  db_change: { label: '数据库', color: 'geekblue' },
  k8s_change: { label: 'K8s', color: 'blue' },
  vm_change: { label: 'VM', color: 'cyan' },
  ticket: { label: '工单', color: 'purple' },
  app_release: { label: '发布', color: 'green' },
  general: { label: '其他', color: 'default' },
}

const STATUS_META: Record<string, { label: string; color: string }> = {
  pending: { label: '待审批', color: 'gold' },
  approved: { label: '已通过', color: 'blue' },
  rejected: { label: '已拒绝', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
  executed: { label: '已执行', color: 'green' },
  failed: { label: '执行失败', color: 'volcano' },
}

const RISK_META: Record<string, { label: string; color: string }> = {
  low: { label: '低', color: 'green' },
  medium: { label: '中', color: 'gold' },
  high: { label: '高', color: 'orange' },
  critical: { label: '极高', color: 'red' },
}

const DEFAULT_COMMENTS = ['同意，风险可控', '已确认影响范围，批准', '信息不足，暂不批准', '风险过高，拒绝']

const TERMINAL = new Set(['rejected', 'cancelled', 'executed', 'failed'])

const bizMeta = (v?: string | null) => (v && BIZ_META[v]) || { label: v || '-', color: 'default' }
const statusMeta = (v?: string | null) => (v && STATUS_META[v]) || { label: v || '-', color: 'default' }
const riskMeta = (v?: string | null) => (v && RISK_META[v]) || { label: v || '-', color: 'default' }

/** 详情里的 target 可能是对象/数组/字符串：统一美化展示 */
function prettyJson(v: unknown): string {
  if (v === null || v === undefined || v === '') return '-'
  if (typeof v === 'string') {
    try {
      return JSON.stringify(JSON.parse(v), null, 2)
    } catch {
      return v
    }
  }
  try {
    return JSON.stringify(v, null, 2)
  } catch {
    return String(v)
  }
}

interface DecideState {
  ids: number[]
  action: 'approve' | 'reject'
}

export default function ApprovalCenter() {
  const [bizType, setBizType] = useState<string>('')
  const [status, setStatus] = useState<string>('')
  const [projectId, setProjectId] = useState<number | undefined>(undefined)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  const [items, setItems] = useState<ApprovalListItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [projects, setProjects] = useState<ApprovalProjectBrief[]>([])

  const [selectedKeys, setSelectedKeys] = useState<number[]>([])

  // 详情
  const [detailId, setDetailId] = useState<number | null>(null)
  const [detail, setDetail] = useState<ApprovalDetailData | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  // 批准/拒绝弹窗
  const [decide, setDecide] = useState<DecideState | null>(null)
  const [comment, setComment] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // 取消弹窗
  const [cancelId, setCancelId] = useState<number | null>(null)
  const [applyOpen, setApplyOpen] = useState(false)
  const [viewMode, setViewMode] = useState<'all' | 'pending' | 'done' | 'draft'>('all')
  const [drafts, setDrafts] = useState<ApprovalDraft[]>(() => loadApprovalDrafts())
  const [editingDraft, setEditingDraft] = useState<ApprovalDraft | null>(null)
  const [cancelReason, setCancelReason] = useState('')

  const fetchList = useCallback(async () => {
    setLoading(true)
    try {
      const r = await listApprovalCenter({
        status: status || undefined,
        biz_type: bizType || undefined,
        project_id: projectId,
        page,
        page_size: pageSize,
      })
      setItems(r?.items ?? [])
      setTotal(r?.total ?? 0)
    } catch (err) {
      message.error((err as Error).message || '加载审批列表失败')
    } finally {
      setLoading(false)
    }
  }, [status, bizType, projectId, page, pageSize])

  useEffect(() => { fetchList() }, [fetchList])

  useEffect(() => {
    listApprovalProjects()
      .then((d) => setProjects(Array.isArray(d) ? d : []))
      .catch(() => setProjects([]))
  }, [])

  const projectName = useMemo(() => {
    const m = new Map<number, string>()
    projects.forEach((p) => m.set(p.id, p.name))
    return m
  }, [projects])

  // 切换筛选/Tab 时回到第一页并清空选择

  const openDetail = (id: number) => {
    setDetailId(id)
    setDetail(null)
    setDetailLoading(true)
    getApprovalDetail(id)
      .then((d) => setDetail(d))
      .catch((err) => message.error((err as Error).message || '加载详情失败'))
      .finally(() => setDetailLoading(false))
  }

  const openDecide = (ids: number[], action: 'approve' | 'reject') => {
    if (!ids.length) { message.warning('请先勾选待审批项'); return }
    setComment('')
    setDecide({ ids, action })
  }

  const submitDecide = async () => {
    if (!decide) return
    const text = comment.trim()
    if (!text) { message.warning('请填写审批意见'); return }
    setSubmitting(true)
    try {
      if (decide.ids.length === 1) {
        await decideApproval(decide.ids[0], { action: decide.action, comment: text })
        message.success(decide.action === 'approve' ? '已批准' : '已拒绝')
      } else {
        const r = await batchDecideApprovals(decide.ids, decide.action, text)
        message.success(`批量${decide.action === 'approve' ? '批准' : '拒绝'}完成：成功 ${r?.ok ?? 0}，跳过 ${r?.skipped ?? 0}`)
      }
      setDecide(null)
      setComment('')
      setSelectedKeys([])
      fetchList()
    } catch (err) {
      message.error((err as Error).message || '操作失败')
    } finally {
      setSubmitting(false)
    }
  }

  const submitCancel = async () => {
    if (cancelId === null) return
    const reason = cancelReason.trim()
    if (!reason) { message.warning('请填写取消原因'); return }
    setSubmitting(true)
    try {
      await cancelApproval(cancelId, reason)
      message.success('已取消')
      setCancelId(null)
      setCancelReason('')
      fetchList()
    } catch (err) {
      message.error((err as Error).message || '取消失败')
    } finally {
      setSubmitting(false)
    }
  }

  const handleExecute = (row: ApprovalListItem) => {
    Modal.confirm({
      title: `执行审批 #${row.id}`,
      content: '确认立即触发执行？执行器幂等，重复触发不会二次执行。',
      okText: '执行',
      cancelText: '取消',
      onOk: async () => {
        try {
          await executeApproval(row.id)
          message.success('已触发执行')
          fetchList()
        } catch (err) {
          message.error((err as Error).message || '执行失败')
        }
      },
    })
  }

  const columns: ColumnsType<ApprovalListItem> = [
    { title: 'ID', dataIndex: 'id', width: 80 },
    {
      title: '类型', dataIndex: 'biz_type', width: 100,
      render: (v: string | null | undefined) => {
        const m = bizMeta(v)
        return <Tag color={m.color}>{m.label}</Tag>
      },
    },
    { title: '申请说明', dataIndex: 'comments', ellipsis: true, render: (v: string | null | undefined) => v || '-' },
    {
      title: '动作', dataIndex: 'action', ellipsis: true,
      render: (v: string | null | undefined) => v || '-',
    },
    {
      title: '风险', dataIndex: 'risk', width: 80,
      render: (v: string | null | undefined) => {
        const m = riskMeta(v)
        return <Tag color={m.color}>{m.label}</Tag>
      },
    },
    { title: '申请人', dataIndex: 'requested_by', width: 110, render: (v: string | null | undefined) => v || '-' },
    {
      title: '状态', dataIndex: 'status', width: 100,
      render: (v: string) => {
        const m = statusMeta(v)
        return <Tag color={m.color}>{m.label}</Tag>
      },
    },
    {
      title: '创建时间', dataIndex: 'created_at', width: 170,
      render: (v: string | null | undefined) => v || '-',
    },
    {
      title: '操作', key: 'op', width: 230, fixed: 'right',
      render: (_: unknown, row: ApprovalListItem) => {
        const pending = row.status === 'pending'
        const approvedNotExecuted = row.status === 'approved'
        const terminal = TERMINAL.has(row.status)
        return (
          <Space size={4} wrap>
            <Button size="small" type="link" onClick={() => openDetail(row.id)}>详情</Button>
            {pending && (
              <>
                <Button size="small" type="primary" onClick={() => openDecide([row.id], 'approve')}>批准</Button>
                <Button size="small" danger onClick={() => openDecide([row.id], 'reject')}>拒绝</Button>
              </>
            )}
            {approvedNotExecuted && (
              <Button size="small" type="primary" onClick={() => handleExecute(row)}>执行</Button>
            )}
            {(pending || approvedNotExecuted) && (
              <Button size="small" onClick={() => { setCancelReason(''); setCancelId(row.id) }}>取消</Button>
            )}
            {terminal && <span style={{ color: '#bbb', fontSize: 12 }}>已结束</span>}
          </Space>
        )
      },
    },
  ]

  const visibleItems = useMemo(() => {
    if (viewMode === 'pending') return items.filter((i) => i.status === 'pending' || i.status === 'approved')
    if (viewMode === 'done') return items.filter((i) => TERMINAL.has(i.status))
    return items
  }, [items, viewMode])

  const selectedPending = visibleItems.filter((i) => selectedKeys.includes(i.id) && i.status === 'pending')

  return (
    <div>
      <Card size="small" style={{ marginBottom: 12 }}>
        <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
          <Segmented
            value={viewMode}
            onChange={(v) => {
              const next = v as 'all' | 'pending' | 'done' | 'draft'
              setViewMode(next)
              setSelectedKeys([])
              if (next === 'pending') setStatus('pending')
              else if (next === 'all' || next === 'done') setStatus('')
            }}
            options={[
              { label: '全部', value: 'all' },
              { label: '未完成', value: 'pending' },
              { label: '已完成', value: 'done' },
              { label: `未提交 (${drafts.length})`, value: 'draft' },
            ]}
          />
          <Space wrap>
          <Select
            placeholder="全部项目" allowClear style={{ width: 200 }}
            value={projectId}
            onChange={(v) => { setProjectId(v); setPage(1); setSelectedKeys([]) }}
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
          />
          <Select
            placeholder="全部类型" allowClear style={{ width: 140 }}
            value={bizType || undefined}
            onChange={(v) => { setBizType(v ?? ''); setPage(1); setSelectedKeys([]) }}
            options={Object.entries(BIZ_META).map(([k, m]) => ({ value: k, label: m.label }))}
          />
          <Select
            placeholder="全部状态" allowClear style={{ width: 160 }}
            value={status || undefined}
            onChange={(v) => { setStatus(v ?? ''); setPage(1); setSelectedKeys([]) }}
            options={Object.entries(STATUS_META).map(([k, m]) => ({ value: k, label: m.label }))}
          />
          <Button onClick={() => fetchList()}>刷新</Button>
          <Button type="primary" onClick={() => { setEditingDraft(null); setApplyOpen(true) }}>{isAdmin() ? '新建工单' : '发起申请'}</Button>
          </Space>
        </Space>
      </Card>

      <Card size="small">
        {viewMode === 'draft' ? (
          <Table<ApprovalDraft>
            rowKey="id"
            size="small"
            dataSource={drafts}
            pagination={false}
            locale={{ emptyText: '暂无未提交的草稿，点击右上角「发起申请」可暂存草稿' }}
            columns={[
              { title: '所属项目', dataIndex: 'project_name', width: 160, render: (v) => v || '-' },
              {
                title: '目标资源', dataIndex: 'kind', width: 120,
                render: (v: string) => ({ db: '数据库', vm: '虚拟机', k8s: 'K8s', other: '其他' }[v] || v),
              },
              {
                title: '申请说明', key: 'comment', ellipsis: true,
                render: (_: unknown, r: ApprovalDraft) => String(r.values?.comment || r.values?.other_title || r.values?.sql || r.values?.command || '-'),
              },
              { title: '暂存时间', dataIndex: 'updated_at', width: 180 },
              {
                title: '操作', key: 'op', width: 180,
                render: (_: unknown, r: ApprovalDraft) => (
                  <Space size={4}>
                    <Button size="small" type="primary" onClick={() => { setEditingDraft(r); setApplyOpen(true) }}>继续编辑</Button>
                    <Button
                      size="small" danger
                      onClick={() => {
                        const next = drafts.filter((d) => d.id !== r.id)
                        saveApprovalDrafts(next)
                        setDrafts(next)
                        message.success('草稿已删除')
                      }}
                    >删除</Button>
                  </Space>
                ),
              },
            ]}
          />
        ) : (
        <>
        <Space style={{ marginBottom: 8 }}>
          <Button
            type="primary" size="small"
            disabled={!selectedPending.length}
            onClick={() => openDecide(selectedPending.map((i) => i.id), 'approve')}
          >
            批量批准 ({selectedPending.length})
          </Button>
          <Button
            danger size="small"
            disabled={!selectedPending.length}
            onClick={() => openDecide(selectedPending.map((i) => i.id), 'reject')}
          >
            批量拒绝 ({selectedPending.length})
          </Button>
          <span style={{ color: '#999', fontSize: 12 }}>仅待审批项可勾选</span>
        </Space>

        <Table<ApprovalListItem>
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={visibleItems}
          scroll={{ x: 1100 }}
          rowSelection={{
            selectedRowKeys: selectedKeys,
            onChange: (keys) => setSelectedKeys(keys as number[]),
            getCheckboxProps: (row) => ({ disabled: row.status !== 'pending' }),
          }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (t) => `共 ${t} 条`,
            onChange: (p, ps) => { setPage(p); setPageSize(ps); setSelectedKeys([]) },
          }}
        />
        </>
        )}
      </Card>

      {/* 详情抽屉 */}
      <Drawer
        title={detailId ? `审批详情 #${detailId}` : '审批详情'}
        open={detailId !== null}
        width={640}
        onClose={() => { setDetailId(null); setDetail(null) }}
        loading={detailLoading}
      >
        {detail && (
          <Space direction="vertical" style={{ width: '100%' }} size={12}>
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label="ID">{detail.approval.id}</Descriptions.Item>
              <Descriptions.Item label="类型">
                <Tag color={bizMeta(detail.approval.biz_type).color}>{bizMeta(detail.approval.biz_type).label}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="业务ID">{detail.approval.biz_id ?? '-'}</Descriptions.Item>
              <Descriptions.Item label="项目">{detail.approval.project_id ? (projectName.get(detail.approval.project_id) ?? detail.approval.project_id) : '-'}</Descriptions.Item>
              <Descriptions.Item label="动作" span={2}>{detail.approval.action || '-'}</Descriptions.Item>
              <Descriptions.Item label="风险">
                <Tag color={riskMeta(detail.approval.risk).color}>{riskMeta(detail.approval.risk).label}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="状态">
                <Tag color={statusMeta(detail.approval.status).color}>{statusMeta(detail.approval.status).label}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="申请人">{detail.approval.requested_by || '-'}</Descriptions.Item>
              <Descriptions.Item label="审批人">{detail.approval.approved_by || '-'}</Descriptions.Item>
              <Descriptions.Item label="执行时间">{detail.approval.executed_at || '-'}</Descriptions.Item>
              <Descriptions.Item label="创建时间">{detail.approval.created_at || '-'}</Descriptions.Item>
              <Descriptions.Item label="审批意见" span={2}>{detail.approval.comments || '-'}</Descriptions.Item>
              {detail.plan_summary && (
                <Descriptions.Item label="方案摘要" span={2}>{detail.plan_summary}</Descriptions.Item>
              )}
            </Descriptions>

            <div>
              <b>目标 / 参数</b>
              <pre style={{ background: '#fafafa', padding: 8, borderRadius: 4, maxHeight: 260, overflow: 'auto', fontSize: 12 }}>
                {prettyJson(detail.approval.target)}
              </pre>
            </div>

            <div>
              <b>执行结果</b>
              <pre style={{ background: '#fafafa', padding: 8, borderRadius: 4, maxHeight: 200, overflow: 'auto', fontSize: 12 }}>
                {detail.approval.result || '-'}
              </pre>
            </div>

            <div>
              <b>关联告警</b>
              {detail.alert ? (
                <Descriptions size="small" column={2} bordered style={{ marginTop: 8 }}>
                  <Descriptions.Item label="故障类型">{detail.alert.fault_type || '-'}</Descriptions.Item>
                  <Descriptions.Item label="严重度">{detail.alert.severity || '-'}</Descriptions.Item>
                  <Descriptions.Item label="资源">{detail.alert.resource_name || '-'}</Descriptions.Item>
                  <Descriptions.Item label="命名空间">{detail.alert.namespace || '-'}</Descriptions.Item>
                  <Descriptions.Item label="告警详情" span={2}>{detail.alert.message || '-'}</Descriptions.Item>
                </Descriptions>
              ) : (
                <div style={{ color: '#999', marginTop: 4 }}>无关联告警</div>
              )}
            </div>
          </Space>
        )}
      </Drawer>

      {/* 批准/拒绝 */}
      <Modal
        title={decide ? `${decide.action === 'approve' ? '批准' : '拒绝'}审批${decide.ids.length > 1 ? `（${decide.ids.length} 条）` : ` #${decide.ids[0]}`}` : ''}
        open={!!decide}
        onCancel={() => setDecide(null)}
        onOk={submitDecide}
        okText={decide?.action === 'approve' ? '确认批准' : '确认拒绝'}
        okButtonProps={{ danger: decide?.action === 'reject', loading: submitting }}
        destroyOnClose
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          <Select
            placeholder="选择意见模板（可选）"
            allowClear
            style={{ width: '100%' }}
            onChange={(v: string | undefined) => { if (v) setComment(v) }}
            options={DEFAULT_COMMENTS.map((t) => ({ value: t, label: t }))}
          />
          <Input.TextArea
            rows={3}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="审批意见（必填）"
          />
        </Space>
      </Modal>

      {/* 取消 */}
      <Modal
        title={cancelId ? `取消审批 #${cancelId}` : '取消审批'}
        open={cancelId !== null}
        onCancel={() => setCancelId(null)}
        onOk={submitCancel}
        okText="确认取消"
        okButtonProps={{ danger: true, loading: submitting }}
        destroyOnClose
      >
        <Input.TextArea
          rows={3}
          value={cancelReason}
          onChange={(e) => setCancelReason(e.target.value)}
          placeholder="取消原因（必填）"
        />
      </Modal>
      <UnifiedApplyModal
        open={applyOpen}
        projects={projects}
        defaultProjectId={projectId}
        editingDraft={editingDraft}
        onClose={() => { setApplyOpen(false); setEditingDraft(null) }}
        onSuccess={() => { setPage(1); fetchList() }}
        onDraftSaved={() => setDrafts(loadApprovalDrafts())}
      />
    </div>
  )
}
