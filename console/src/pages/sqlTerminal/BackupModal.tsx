import { Modal, Space, Radio, Select } from 'antd'

interface BackupModalProps {
  open: boolean
  onOk: () => void
  onCancel: () => void
  confirmLoading: boolean
  backupDbs: string[]
  onDbsChange: (v: string[]) => void
  backupSchemaOnly: boolean
  onSchemaChange: (v: boolean) => void
  dbList: string[]
}

export default function BackupModal({ open, onOk, onCancel, confirmLoading, backupDbs, onDbsChange, backupSchemaOnly, onSchemaChange, dbList }: BackupModalProps) {
  return (
    <Modal
      title="备份数据库"
      open={open}
      onOk={onOk}
      onCancel={onCancel}
      okText="备份下载"
      confirmLoading={confirmLoading}
      destroyOnClose
    >
      <Space direction="vertical" style={{ width: '100%' }} size={12}>
        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>选择库（多选）</div>
          <Select
            mode="multiple"
            style={{ width: '100%' }}
            placeholder="选择要备份的库"
            value={backupDbs}
            onChange={(v) => onDbsChange(v)}
            options={dbList.map((d) => ({ label: d, value: d }))}
          />
        </div>
        <Radio.Group value={backupSchemaOnly ? 'schema' : 'full'} onChange={(e) => onSchemaChange(e.target.value === 'schema')}>
          <Radio value="full">完整备份（结构 + 数据）</Radio>
          <Radio value="schema">仅结构</Radio>
        </Radio.Group>
      </Space>
    </Modal>
  )
}
