import { Modal, Space, Radio, Select } from 'antd'

interface ExportModalProps {
  open: boolean
  onOk: () => void
  onCancel: () => void
  confirmLoading: boolean
  exportMode: 'structure' | 'data' | 'both'
  onModeChange: (v: 'structure' | 'data' | 'both') => void
  exportDbs: string[]
  onDbsChange: (v: string[]) => void
  dbList: string[]
}

export default function ExportModal({ open, onOk, onCancel, confirmLoading, exportMode, onModeChange, exportDbs, onDbsChange, dbList }: ExportModalProps) {
  return (
    <Modal
      title="导出数据库"
      open={open}
      onOk={onOk}
      onCancel={onCancel}
      okText="导出"
      confirmLoading={confirmLoading}
      destroyOnClose
    >
      <Space direction="vertical" style={{ width: '100%' }} size={12}>
        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>导出内容</div>
          <Radio.Group value={exportMode} onChange={(e) => onModeChange(e.target.value)}>
            <Radio.Button value="structure">仅结构</Radio.Button>
            <Radio.Button value="data">仅数据</Radio.Button>
            <Radio.Button value="both">结构 + 数据</Radio.Button>
          </Radio.Group>
        </div>
        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>选择库（多选）</div>
          <Select
            mode="multiple"
            style={{ width: '100%' }}
            placeholder="选择要导出的库"
            value={exportDbs}
            onChange={(v) => onDbsChange(v)}
            options={dbList.map((d) => ({ label: d, value: d }))}
          />
        </div>
      </Space>
    </Modal>
  )
}
