import { useCallback, useEffect, useState } from 'react'
import { Button, Input, Space, Table, Tag, Typography, Upload, message } from 'antd'
import type { UploadProps } from 'antd'
import { DownloadOutlined, FileOutlined, FolderOpenOutlined, FolderOutlined, UploadOutlined } from '@ant-design/icons'
import type { HostItem } from '../../services/api'
import type { SftpEntry } from '../../services/hostConsoleApi'
import { sftpDownload, sftpList, sftpUpload } from '../../services/hostConsoleApi'

function SftpPanel({ host }: { host: HostItem }) {
  const [path, setPath] = useState('/tmp')
  const [entries, setEntries] = useState<SftpEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [pct, setPct] = useState<number | null>(null)

  const load = useCallback(async (p: string) => {
    setLoading(true)
    try {
      const d = await sftpList(host.id, p)
      setEntries(d.entries || [])
      setPath(d.path)
    } catch (e) {
      message.error((e as Error).message || '目录读取失败')
    } finally {
      setLoading(false)
    }
  }, [host.id])

  useEffect(() => { load('/tmp') }, [load])

  const uploadProps: UploadProps = {
    multiple: true,
    showUploadList: false,
    beforeUpload: async (file) => {
      setPct(0)
      try {
        await sftpUpload(host.id, path, file as File, (p) => setPct(p))
        message.success(`已上传 ${file.name}`)
        load(path)
      } catch (e) {
        message.error((e as Error).message || '上传失败')
      } finally {
        setPct(null)
      }
      return false
    },
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Space style={{ padding: 8, flexWrap: 'wrap' }}>
        <Input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onPressEnter={() => load(path)}
          prefix={<FolderOpenOutlined />}
          style={{ width: 260 }}
        />
        <Button size="small" onClick={() => {
          const parent = path.replace(/\/[^/]+\/?$/, '') || '/'
          load(parent.startsWith('/tmp') || parent.startsWith('/home') || parent === '/' ? parent : '/tmp')
        }}>上级</Button>
        <Upload {...uploadProps}>
          <Button size="small" icon={<UploadOutlined />}>上传到 {path}</Button>
        </Upload>
        {pct !== null && <Tag color="blue">上传中 {pct}%</Tag>}
      </Space>
      <div style={{ flex: 1, overflow: 'auto' }}>
        <Table<SftpEntry>
          size="small"
          rowKey="path"
          loading={loading}
          dataSource={entries}
          pagination={false}
          columns={[
            {
              title: '名称', dataIndex: 'name',
              render: (v: string, r) => (
                <Space>
                  {r.is_dir ? <FolderOutlined /> : <FileOutlined />}
                  {r.is_dir
                    ? <a onClick={() => load(r.path)}>{v}</a>
                    : <span>{v}</span>}
                </Space>
              ),
            },
            { title: '大小', dataIndex: 'size', width: 100, render: (v: number) => (v > 1024 * 1024 ? `${(v / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(v / 1024))} KB`) },
            { title: '权限', dataIndex: 'perm', width: 80 },
            {
              title: '操作', width: 90,
              render: (_: unknown, r) => (!r.is_dir
                ? <Button size="small" type="link" icon={<DownloadOutlined />} onClick={() => sftpDownload(host.id, r.path).catch((e) => message.error(e.message))}>下载</Button>
                : null),
            },
          ]}
        />
      </div>
      <Typography.Text type="secondary" style={{ padding: 8, fontSize: 12 }}>
        允许范围：/tmp、/var/tmp、/home（系统设置 HOST_SFTP_ALLOW 可调）；单文件默认上限 200MB
      </Typography.Text>
    </div>
  )
}

export default SftpPanel
