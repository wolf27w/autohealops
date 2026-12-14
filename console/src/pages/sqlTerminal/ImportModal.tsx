import { useRef } from 'react'
import { Modal, Space, Button, Radio, Input, Tag, Collapse } from 'antd'
import type { SqlImportResult } from '../../services/api'

interface ImportModalProps {
  open: boolean
  onOk: () => void
  onCancel: () => void
  confirmLoading: boolean
  importFormat: 'sql' | 'csv'
  onFormatChange: (v: 'sql' | 'csv') => void
  importMode: 'stop' | 'skip'
  onModeChange: (v: 'stop' | 'skip') => void
  importTable: string
  onTableChange: (v: string) => void
  importText: string
  onTextChange: (v: string) => void
  importResult: SqlImportResult | null
  importProgress: { done: number; total: number } | null
}

export default function ImportModal(props: ImportModalProps) {
  const {
    open, onOk, onCancel, confirmLoading,
    importFormat, onFormatChange, importMode, onModeChange,
    importTable, onTableChange, importText, onTextChange,
    importResult, importProgress,
  } = props
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const onImportFile = (f: File | undefined) => {
    if (!f) return
    const reader = new FileReader()
    reader.onload = () => onTextChange(String(reader.result || ''))
    reader.readAsText(f)
  }

  return (
    <Modal
      title="导入 SQL / CSV"
      open={open}
      onOk={onOk}
      onCancel={onCancel}
      okText="开始导入"
      confirmLoading={confirmLoading}
      width={720}
      destroyOnClose
    >
      <Space direction="vertical" style={{ width: '100%' }} size={12}>
        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>格式</div>
          <Radio.Group value={importFormat} onChange={(e) => onFormatChange(e.target.value)}>
            <Radio.Button value="sql">SQL 脚本</Radio.Button>
            <Radio.Button value="csv">CSV</Radio.Button>
          </Radio.Group>
        </div>
        {importFormat === 'csv' && (
          <div>
            <div style={{ marginBottom: 6, fontSize: 13 }}>目标表名（CSV 导入必填）</div>
            <Input value={importTable} placeholder="table_name（列名取 CSV 表头）"
              onChange={(e) => onTableChange(e.target.value)} />
          </div>
        )}
        {importFormat === 'sql' && (
          <div>
            <div style={{ marginBottom: 6, fontSize: 13 }}>执行模式</div>
            <Radio.Group value={importMode} onChange={(e) => onModeChange(e.target.value)}>
              <Radio.Button value="stop">遇错即停</Radio.Button>
              <Radio.Button value="skip">跳过继续</Radio.Button>
            </Radio.Group>
          </div>
        )}
        <div>
          <div style={{ marginBottom: 6, fontSize: 13 }}>{importFormat === 'csv' ? 'CSV 内容' : 'SQL 内容'}（选择文件或直接粘贴）</div>
          <Space style={{ marginBottom: 6 }}>
            <Button onClick={() => fileInputRef.current?.click()}>选择文件</Button>
            {importText && <Button size="small" onClick={() => onTextChange('')}>清空</Button>}
            <span style={{ fontSize: 12, color: 'var(--faint)' }}>{importText ? `已载入 ${importText.length} 字符${importText.length > 5 * 1024 * 1024 ? '（超过 5MB，将自动分片上传）' : ''}` : '不限大小'}</span>
          </Space>
          <input
            ref={fileInputRef}
            type="file"
            accept={importFormat === 'csv' ? '.csv,text/plain' : '.sql,text/plain'}
            style={{ display: 'none' }}
            onChange={(e) => { onImportFile(e.target.files?.[0]); e.currentTarget.value = '' }}
          />
          <Input.TextArea
            rows={8}
            value={importText}
            onChange={(e) => onTextChange(e.target.value)}
            placeholder={importFormat === 'csv' ? '粘贴 CSV（首行表头 + 数据行）' : '粘贴 SQL 脚本（多条用分号分隔）'}
            style={{ fontFamily: 'Menlo, Consolas, monospace', fontSize: 12 }}
          />
        </div>
        {importProgress && (
          <div style={{ fontSize: 12, color: '#1677ff' }}>
            分片导入中：{importProgress.done} / {importProgress.total} 片
          </div>
        )}
        {importResult && (
          <div style={{ border: '1px solid var(--line)', borderRadius: 6, padding: 10 }}>
            <Space wrap>
              <Tag color="green">执行 {importResult.executed} 条</Tag>
              {importResult.failed != null && <Tag color="red">失败 {importResult.failed} 条</Tag>}
              {importResult.skipped != null && <Tag color="orange">跳过 {importResult.skipped} 条</Tag>}
              {importResult.stopped && <Tag color="red">已中止（遇错即停）</Tag>}
            </Space>
            {importResult.errors?.length > 0 && (
              <Collapse
                size="small"
                style={{ marginTop: 8 }}
                items={importResult.errors.map((e, i) => ({
                  key: String(i),
                  label: <span style={{ fontFamily: 'monospace' }}>#{e.index} {e.statement_head || '（无语句头）'}</span>,
                  children: <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 12 }}>{e.error}</pre>,
                }))}
              />
            )}
          </div>
        )}
      </Space>
    </Modal>
  )
}
