import { Modal, Space, Input } from 'antd'

interface EditDbModalProps {
  open: boolean
  onOk: () => void
  onCancel: () => void
  confirmLoading: boolean
  dbEditName: string
  dbEditCharset: string
  onCharsetChange: (v: string) => void
  dbEditCollation: string
  onCollationChange: (v: string) => void
  dbEditLoading: boolean
}

export default function EditDbModal({ open, onOk, onCancel, confirmLoading, dbEditName, dbEditCharset, onCharsetChange, dbEditCollation, onCollationChange, dbEditLoading }: EditDbModalProps) {
  return (
    <Modal
      title={`编辑库：${dbEditName || '-'}`}
      open={open}
      onOk={onOk}
      onCancel={onCancel}
      okText="保存"
      confirmLoading={confirmLoading}
      destroyOnClose
    >
      <Space direction="vertical" style={{ width: '100%' }} size={12}>
        <div style={{ fontSize: 12, color: 'var(--faint)' }}>
          只改库默认字符集/排序规则，不改已有表和字段（已建对象需单独处理）。
        </div>
        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>字符集</div>
          <Input value={dbEditCharset} disabled={dbEditLoading}
            onChange={(e) => onCharsetChange(e.target.value)} placeholder="utf8mb4" style={{ width: 240 }} />
        </div>
        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>排序规则</div>
          <Input value={dbEditCollation} disabled={dbEditLoading}
            onChange={(e) => onCollationChange(e.target.value)} placeholder="utf8mb4_unicode_ci" style={{ width: 280 }} />
        </div>
      </Space>
    </Modal>
  )
}
