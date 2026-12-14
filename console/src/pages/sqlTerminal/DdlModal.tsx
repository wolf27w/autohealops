import { Modal, Button } from 'antd'

interface DdlModalProps {
  open: boolean
  onClose: () => void
  ddlTitle: string
  ddlText: string
}

export default function DdlModal({ open, onClose, ddlTitle, ddlText }: DdlModalProps) {
  return (
    <Modal
      title={`结构 DDL：${ddlTitle}`}
      open={open}
      onCancel={onClose}
      footer={<Button onClick={onClose}>关闭</Button>}
      width={760}
    >
      <pre style={{
        margin: 0, maxHeight: '60vh', overflow: 'auto', background: 'var(--bg-soft)',
        padding: 12, borderRadius: 6, fontFamily: 'Menlo, Consolas, monospace', fontSize: 12, whiteSpace: 'pre-wrap',
      }}>{ddlText}</pre>
    </Modal>
  )
}
