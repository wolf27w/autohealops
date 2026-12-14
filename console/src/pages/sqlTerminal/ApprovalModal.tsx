import { Modal, Space, Tag, Radio, Input, DatePicker } from 'antd'
import type { DbApprovalKind } from '../../services/api'
import type { Dayjs } from 'dayjs'

const approvalKindMeta: Record<string, { label: string; color: string }> = {
  query: { label: '查询', color: 'blue' },
  write: { label: '写入', color: 'orange' },
  ddl: { label: 'DDL', color: 'purple' },
  export: { label: '导出', color: 'green' },
}

interface ApprovalModalProps {
  open: boolean
  onOk: () => void
  onCancel: () => void
  confirmLoading: boolean
  approvalKind: DbApprovalKind | null
  approvalPreview: string
  approvalMode: 'immediate' | 'scheduled'
  onModeChange: (v: 'immediate' | 'scheduled') => void
  approvalTime: Dayjs | null
  onTimeChange: (v: Dayjs | null) => void
}

export default function ApprovalModal({ open, onOk, onCancel, confirmLoading, approvalKind, approvalPreview, approvalMode, onModeChange, approvalTime, onTimeChange }: ApprovalModalProps) {
  return (
    <Modal
      title="提交审核"
      open={open}
      onOk={onOk}
      onCancel={onCancel}
      okText="提交审核"
      confirmLoading={confirmLoading}
      width={640}
      destroyOnClose
    >
      <Space direction="vertical" style={{ width: '100%' }} size={12}>
        <div>
          <span style={{ marginRight: 8, fontSize: 13 }}>操作类别：</span>
          {approvalKind && (
            <Tag color={(approvalKindMeta[approvalKind] || {}).color}>
              {(approvalKindMeta[approvalKind] || {}).label || approvalKind}
            </Tag>
          )}
        </div>
        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>{approvalKind === 'export' ? '导出范围' : 'SQL 预览'}</div>
          <Input.TextArea
            value={approvalPreview}
            readOnly
            autoSize={{ minRows: 4, maxRows: 10 }}
            style={{ fontFamily: 'Menlo, Consolas, monospace', fontSize: 12 }}
          />
        </div>
        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>执行方式</div>
          <Radio.Group value={approvalMode} onChange={(e) => onModeChange(e.target.value)}>
            <Radio.Button value="immediate">立即执行（审批通过后）</Radio.Button>
            <Radio.Button value="scheduled">定时执行</Radio.Button>
          </Radio.Group>
          {approvalMode === 'scheduled' && (
            <DatePicker
              showTime
              format="YYYY-MM-DD HH:mm"
              style={{ width: 200, marginLeft: 8 }}
              value={approvalTime}
              onChange={onTimeChange}
              placeholder="选择执行时间"
            />
          )}
        </div>
      </Space>
    </Modal>
  )
}
