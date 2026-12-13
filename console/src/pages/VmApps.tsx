// R41 虚拟机应用：VM 上的服务/进程纳管 + 四类只读探测（进程/systemd/日志/磁盘）
import { useEffect, useState, type CSSProperties } from 'react'
import {
  Alert, Button, Card, Drawer, Dropdown, Form, Input, Modal, Popconfirm, Select, Space,
  Switch, Table, Tag, Typography, message, theme,
} from 'antd'
import { DownOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import { createVmApp, deleteVmApp, getHosts, listVmApps, probeVmApp, updateVmApp } from '../services/api'
import type { HostItem, VmAppItem, VmAppProbeResult } from '../services/api'

type ProbeTool = 'proc_top' | 'service_status' | 'read_log' | 'disk_usage'

const PROBE_LABEL: Record<ProbeTool, string> = {
  proc_top: '进程 TOP',
  service_status: 'systemd 状态',
  read_log: '日志尾部',
  disk_usage: '磁盘占用',
}
const PROBE_ITEMS = (Object.keys(PROBE_LABEL) as ProbeTool[]).map((tool) => ({ key: tool, label: PROBE_LABEL[tool] }))

const parseLogPaths = (text: string) => text.split('\n').map((s) => s.trim()).filter(Boolean)
const parsePorts = (text: string) => text.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean).map(Number)

export default function VmApps() {
  const { token } = theme.useToken()
  const [apps, setApps] = useState<VmAppItem[]>([])
  const [hosts, setHosts] = useState<HostItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [hostFilter, setHostFilter] = useState<number | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<VmAppItem | null>(null)
  const [saving, setSaving] = useState(false)
  const [probing, setProbing] = useState<string | null>(null)
  const [probeResult, setProbeResult] = useState<(VmAppProbeResult & { appName: string; tool: ProbeTool }) | null>(null)
  const [logPicker, setLogPicker] = useState<{ app: VmAppItem; path?: string } | null>(null)
  const [form] = Form.useForm()

  const hostName = (id: number) => {
    const h = hosts.find((x) => x.id === id)
    return h ? h.name : `#${id}`
  }

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const rows = await listVmApps(hostFilter)
      setApps(rows || [])
    } catch (e) {
      setError((e as Error).message || '加载失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    getHosts().then((d) => setHosts(d || [])).catch(() => {})
  }, [])

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostFilter])

  const openCreate = () => {
    setEditing(null)
    form.resetFields()
    form.setFieldsValue({ host_id: hostFilter, service_unit: '', deploy_dir: '', logText: '', portsText: '', description: '', enabled: true })
    setOpen(true)
  }

  const openEdit = (r: VmAppItem) => {
    setEditing(r)
    form.setFieldsValue({
      name: r.name,
      host_id: r.host_id,
      service_unit: r.service_unit,
      deploy_dir: r.deploy_dir,
      logText: (r.log_paths || []).join('\n'),
      portsText: (r.ports || []).join(', '),
      description: r.description,
      enabled: r.enabled,
    })
    setOpen(true)
  }

  const save = async () => {
    const v = await form.validateFields()
    setSaving(true)
    try {
      const payload = {
        name: String(v.name).trim(),
        host_id: v.host_id,
        service_unit: String(v.service_unit || '').trim(),
        deploy_dir: String(v.deploy_dir || '').trim(),
        log_paths: parseLogPaths(String(v.logText || '')),
        ports: parsePorts(String(v.portsText || '')),
        description: String(v.description || '').trim(),
        enabled: Boolean(v.enabled),
      }
      if (editing) await updateVmApp(editing.id, payload)
      else await createVmApp(payload)
      message.success('已保存')
      setOpen(false)
      load()
    } catch {
      // 校验失败或拦截器已提示
    } finally {
      setSaving(false)
    }
  }

  const runProbe = async (app: VmAppItem, tool: ProbeTool, params?: Record<string, unknown>) => {
    setProbing(`${app.id}:${tool}`)
    try {
      const r = await probeVmApp(app.id, tool, params)
      setProbeResult({ ...r, appName: app.name, tool })
    } catch {
      // 业务错误码 400 已由拦截器提示
    } finally {
      setProbing(null)
    }
  }

  const onProbe = (app: VmAppItem, tool: ProbeTool) => {
    if (tool !== 'read_log') {
      runProbe(app, tool)
      return
    }
    const paths = app.log_paths || []
    if (!paths.length) {
      message.warning('该应用未配置日志路径，先编辑补上再探测')
      return
    }
    if (paths.length === 1) {
      runProbe(app, tool, { path: paths[0] })
      return
    }
    setLogPicker({ app, path: paths[0] })
  }

  const preStyle: CSSProperties = {
    margin: 0,
    padding: 12,
    maxHeight: '52vh',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
    fontSize: 12,
    lineHeight: 1.6,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    color: token.colorText,
    background: token.colorFillQuaternary,
    border: `1px solid ${token.colorBorderSecondary}`,
    borderRadius: 6,
  }

  const renderBlock = (title: string, text: string) => (
    <div style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
        <span style={{ color: token.colorTextSecondary, fontSize: 13 }}>{title}</span>
        <Typography.Text copyable={{ text: text || '' }} style={{ fontSize: 12, color: token.colorTextTertiary }}>
          {text ? '复制' : ''}
        </Typography.Text>
      </div>
      <pre style={preStyle}>{text || '（无输出）'}</pre>
    </div>
  )

  return (
    <Card title="虚拟机应用">
      <div style={{ marginBottom: 12, color: token.colorTextSecondary, fontSize: 13 }}>
        纳管虚拟机上运行的服务：列表只读展示 + 四类只读探测（进程 / systemd / 日志 / 磁盘）。重启、清理等处置动作走审批，不在此页直接执行。
      </div>

      <Space wrap style={{ marginBottom: 16 }}>
        <Select
          style={{ width: 220 }}
          allowClear
          showSearch
          optionFilterProp="label"
          placeholder="全部主机"
          value={hostFilter}
          onChange={(v) => setHostFilter(v)}
          options={hosts.map((h) => ({ value: h.id, label: `${h.name}（${h.address}）` }))}
        />
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>新增应用</Button>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={load}>刷新</Button>
      </Space>

      {error ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message="加载失败"
          description={error}
          action={<Button size="small" onClick={load}>重试</Button>}
        />
      ) : null}

      <Table<VmAppItem>
        rowKey="id"
        loading={loading}
        dataSource={apps}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        locale={{ emptyText: error ? '加载失败，请重试' : '还没有纳管虚拟机应用' }}
        columns={[
          { title: '名称', dataIndex: 'name', width: 160, ellipsis: true },
          { title: '主机', dataIndex: 'host_id', width: 160, render: (v: number) => hostName(v) },
          { title: '服务单元', dataIndex: 'service_unit', width: 150, render: (v: string) => v || '-' },
          { title: '部署目录', dataIndex: 'deploy_dir', ellipsis: true, render: (v: string) => v || '-' },
          {
            title: '端口', dataIndex: 'ports', width: 130, align: 'right',
            render: (v: number[]) => (v && v.length ? <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v.join(' / ')}</span> : '-'),
          },
          {
            title: '状态', dataIndex: 'enabled', width: 80,
            render: (v: boolean) => (v ? <Tag color="green">启用</Tag> : <Tag>停用</Tag>),
          },
          {
            title: '操作', width: 250, render: (_: unknown, r: VmAppItem) => (
              <Space size={8}>
                <Button size="small" onClick={() => openEdit(r)}>编辑</Button>
                <Dropdown
                  trigger={['click']}
                  disabled={!r.enabled || probing !== null}
                  menu={{
                    items: PROBE_ITEMS.map((it) => ({ ...it, disabled: probing !== null })),
                    onClick: ({ key }) => onProbe(r, key as ProbeTool),
                  }}
                >
                  <Button size="small">
                    {probing && probing.startsWith(`${r.id}:`) ? '探测中…' : '探测'} <DownOutlined />
                  </Button>
                </Dropdown>
                <Popconfirm
                  title="确认删除该应用？"
                  description="仅删除纳管记录，不会动主机上的服务。"
                  onConfirm={async () => {
                    try {
                      await deleteVmApp(r.id)
                      message.success('已删除')
                      load()
                    } catch {
                      // 拦截器已提示
                    }
                  }}
                >
                  <Button size="small" danger>删除</Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title={editing ? '编辑虚拟机应用' : '新增虚拟机应用'}
        open={open}
        width={640}
        okText="保存"
        cancelText="取消"
        confirmLoading={saving}
        styles={{ content: { boxShadow: 'none' } }}
        onOk={save}
        onCancel={() => setOpen(false)}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '请填写名称' }, { max: 100, message: '最长 100 字' }]}>
            <Input placeholder="如 订单服务 / nginx" />
          </Form.Item>
          <Form.Item name="host_id" label="主机" rules={[{ required: true, message: '请选择主机' }]}>
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="选择已纳管的主机 / 虚拟机"
              options={hosts.map((h) => ({ value: h.id, label: `${h.name}（${h.address}）` }))}
            />
          </Form.Item>
          <Form.Item name="service_unit" label="systemd 服务名" tooltip="如 nginx 或 myapp.service；留空表示非 systemd 托管的进程">
            <Input placeholder="myapp.service（可空）" />
          </Form.Item>
          <Form.Item
            name="deploy_dir"
            label="部署目录"
            rules={[{
              validator: (_: unknown, v: string) => (v && !String(v).trim().startsWith('/')
                ? Promise.reject(new Error('部署目录必须是绝对路径'))
                : Promise.resolve()),
            }]}
          >
            <Input placeholder="/opt/myapp" />
          </Form.Item>
          <Form.Item
            name="logText"
            label="日志路径"
            extra="每行一个绝对路径；探测只允许读这里的文件"
            rules={[{
              validator: (_: unknown, v: string) => {
                const bad = parseLogPaths(String(v || '')).find((p) => !p.startsWith('/'))
                return bad ? Promise.reject(new Error(`日志路径必须是绝对路径：${bad}`)) : Promise.resolve()
              },
            }]}
          >
            <Input.TextArea rows={3} placeholder={'/var/log/myapp/app.log\n/var/log/myapp/error.log'} />
          </Form.Item>
          <Form.Item
            name="portsText"
            label="端口"
            extra="逗号分隔，如 8080, 8443"
            rules={[{
              validator: (_: unknown, v: string) => {
                const bad = parsePorts(String(v || '')).find((p) => !Number.isInteger(p) || p < 1 || p > 65535)
                return bad !== undefined ? Promise.reject(new Error('端口必须是 1-65535 的整数')) : Promise.resolve()
              },
            }]}
          >
            <Input placeholder="8080, 8443" />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input.TextArea rows={2} placeholder="用途、负责人等（可选）" />
          </Form.Item>
          <Form.Item name="enabled" label="启用" valuePropName="checked">
            <Switch checkedChildren="启用" unCheckedChildren="停用" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="选择要查看的日志"
        open={Boolean(logPicker)}
        okText="查看"
        cancelText="取消"
        styles={{ content: { boxShadow: 'none' } }}
        onOk={() => {
          if (logPicker?.path) runProbe(logPicker.app, 'read_log', { path: logPicker.path })
          setLogPicker(null)
        }}
        onCancel={() => setLogPicker(null)}
      >
        <Select
          style={{ width: '100%' }}
          value={logPicker?.path}
          onChange={(v) => setLogPicker((prev) => (prev ? { ...prev, path: v } : prev))}
          options={(logPicker?.app.log_paths || []).map((p) => ({ value: p, label: p }))}
        />
      </Modal>

      <Drawer
        title={probeResult ? `${probeResult.appName} · ${PROBE_LABEL[probeResult.tool]}` : '探测结果'}
        open={Boolean(probeResult)}
        width={720}
        onClose={() => setProbeResult(null)}
        styles={{ content: { boxShadow: 'none' } }}
      >
        {probeResult ? (
          <>
            <Space style={{ marginBottom: 12 }}>
              <Tag color={probeResult.exit_code === 0 ? 'green' : 'red'}>退出码 {probeResult.exit_code}</Tag>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>只读探测，不会修改主机</Typography.Text>
            </Space>
            {renderBlock('stdout', probeResult.stdout)}
            {renderBlock('stderr', probeResult.stderr)}
          </>
        ) : null}
      </Drawer>
    </Card>
  )
}
