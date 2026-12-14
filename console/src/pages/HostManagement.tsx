// 主机/虚拟机纳管（N11 + R25）：SSH 采集进程监控；分组 + 分组权限
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Alert, Button, Card, Drawer, Dropdown, Form, Input, InputNumber, List, Modal, Popconfirm,
  Select, Space, Switch, Table, Tabs, Tag, Tooltip, Upload, message,
} from 'antd'
import { CodeOutlined, DownOutlined, DownloadOutlined, ImportOutlined, MoreOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, SyncOutlined, TeamOutlined, UploadOutlined } from '@ant-design/icons'
import {
  getHosts, createHost, updateHost, deleteHost, checkHost, clearUngroupedHosts,
  getHostGroups, createHostGroup, updateHostGroup, deleteHostGroup,
  getHostGroupMembers, addHostGroupMember, removeHostGroupMember, getUsers,
  importHosts, getHostImportTemplate,
  listHostCredentials, createHostCredential, deleteHostCredential,
  getProjectHosts,
} from '../services/api'
import type { HostItem, HostCheckResult, HostGroup, HostGroupMember, HostImportResult, HostCredentialItem } from '../services/api'
import type { User } from '../types'
import HostSessionListPanel from '../components/host/HostSessionListPanel'
import { DataTable, EmptyState, FilterBar, PageHeader } from '../components/ui'
import { useProject } from '../components/ProjectContext'

const STATUS: Record<string, { color: string; label: string }> = {
  online: { color: 'green', label: '在线' }, offline: { color: 'red', label: '离线' }, unknown: { color: 'default', label: '未知' },
}
const KIND: Record<string, { color: string; label: string }> = {
  host: { color: 'blue', label: '主机' }, vm: { color: 'purple', label: '虚拟机' },
}
const ROLE_LABEL: Record<string, string> = { admin: '组管理', operator: '操作', viewer: '只读' }
const IMPORT_STATUS: Record<string, { color: string; label: string }> = {
  created: { color: 'green', label: '新建' }, updated: { color: 'blue', label: '更新' },
  skipped: { color: 'orange', label: '跳过' }, failed: { color: 'red', label: '失败' },
}

export default function HostManagement() {
  const navigate = useNavigate()
  const { viewMode, activeProjectId } = useProject()
  const [hosts, setHosts] = useState<HostItem[]>([])
  const [groups, setGroups] = useState<HostGroup[]>([])
  const [ungroupedCount, setUngroupedCount] = useState(0)
  const [isAdmin, setIsAdmin] = useState(false)
  const [loading, setLoading] = useState(false)
  const [groupFilter, setGroupFilter] = useState<string>('all')
  const [sourceFilter, setSourceFilter] = useState<string>('')
  const [keyword, setKeyword] = useState('')
  const [kwInput, setKwInput] = useState('')  // 输入框即时值；300ms 防抖后写 keyword 触发查询
  // 页面两个 Tab：主机列表 / 命令审计（R36 §八）
  const [tab, setTab] = useState<'list' | 'audit' | 'sessions'>('list')

  const [modal, setModal] = useState(false)
  const [editing, setEditing] = useState<HostItem | null>(null)
  const [checking, setChecking] = useState<number | null>(null)
  const [checkResult, setCheckResult] = useState<HostCheckResult | null>(null)
  const [form] = Form.useForm()

  // R43 H2：凭据库（私钥集中托管）
  const [credentials, setCredentials] = useState<HostCredentialItem[]>([])
  const [credOpen, setCredOpen] = useState(false)
  const [credForm] = Form.useForm()
  const loadCredentials = () => {
    listHostCredentials().then((d) => setCredentials((d as unknown as HostCredentialItem[]) || [])).catch(() => setCredentials([]))
  }

  const [groupDrawer, setGroupDrawer] = useState(false)
  const [groupModalOpen, setGroupModalOpen] = useState(false)
  const [groupEdit, setGroupEdit] = useState<HostGroup | null>(null)
  const [groupForm] = Form.useForm()
  const [memberModal, setMemberModal] = useState<HostGroup | null>(null)

  // 批量导入
  const [importOpen, setImportOpen] = useState(false)
  const [importTab, setImportTab] = useState<'paste' | 'file'>('paste')
  const [pasteContent, setPasteContent] = useState('')
  const [fileContent, setFileContent] = useState('')
  const [fileName, setFileName] = useState('')
  const [onDup, setOnDup] = useState<'skip' | 'update'>('skip')
  const [defaultGroupId, setDefaultGroupId] = useState<number | null>(null)
  const [importPreview, setImportPreview] = useState<HostImportResult | null>(null)
  const [importing, setImporting] = useState(false)

  const authType = Form.useWatch('auth_type', form) as 'password' | 'key' | undefined

  // 当前用户可创建主机/虚拟机的组（operator|admin）
  const createableGroups = useMemo(
    () => groups.filter((g) => g.my_role === 'operator' || g.my_role === 'admin'),
    [groups],
  )

  // 2026-11-23 R62：主机/分组/凭据管理统一入口权限 = 平台 admin 或任一分组的组 admin
  const canManageHosts = viewMode !== 'project' && (isAdmin || groups.some((g) => g.my_role === 'admin'))

  const loadGroups = () => {
    getHostGroups().then((d) => { setGroups(d?.groups || []); setIsAdmin(!!d?.is_admin); setUngroupedCount(Number((d as unknown as { ungrouped_count?: number })?.ungrouped_count || 0)) }).catch(() => {})
  }

  const load = async () => {
    setLoading(true)
    const params: Record<string, unknown> = {}
    if (groupFilter === 'ungrouped') params.group_id = 0
    else if (groupFilter !== 'all') params.group_id = Number(groupFilter)
    if (sourceFilter) params.source = sourceFilter
    if (keyword.trim()) params.keyword = keyword.trim()
    try {
      if (viewMode === 'project') {
        if (!activeProjectId) {
          setHosts([])
          return
        }
        const [allHosts, bindings] = await Promise.all([
          getHosts(params),
          getProjectHosts(activeProjectId),
        ])
        const allowedIds = new Set((bindings || []).map((b) => b.host_id))
        setHosts((allHosts || []).filter((h) => allowedIds.has(h.id)))
      } else {
        const d = await getHosts(params)
        setHosts(d || [])
      }
    } catch {
      // ignore
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { loadGroups() }, [])
  // 未分组清空后自动退出该视图（分类已不再显示）
  useEffect(() => {
    if (groupFilter === 'ungrouped' && ungroupedCount === 0) setGroupFilter('all')
  }, [groupFilter, ungroupedCount])
  // 搜索防抖：停止输入 300ms 才查询
  useEffect(() => {
    const t = setTimeout(() => setKeyword(kwInput.trim()), 300)
    return () => clearTimeout(t)
  }, [kwInput])

  useEffect(() => { load() }, [groupFilter, sourceFilter, keyword, viewMode, activeProjectId])
  useEffect(() => { loadCredentials() }, [])

  const openCreate = () => {
    setEditing(null)
    form.resetFields()
    form.setFieldsValue({ ssh_port: 22, ssh_user: 'root', enabled: true, auth_type: 'password', process_paths: [] })
    setModal(true)
  }
  const openEdit = (h: HostItem) => {
    setEditing(h)
    form.resetFields()
    form.setFieldsValue({ ...h, auth_type: h.auth_type || 'password', process_paths: h.process_paths || [], group_id: h.group_id ?? undefined, credential_id: (h as unknown as { credential_id?: number }).credential_id ?? undefined })
    setModal(true)
  }

  const save = async () => {
    const v = await form.validateFields()
    const payload: Record<string, unknown> = {
      ...v,
      process_paths: (v.process_paths || []).map((p: { name?: string; path?: string }) => ({ name: (p.name || p.path || '').trim(), path: (p.path || '').trim() })).filter((p: { path: string }) => p.path),
    }
    if (editing) { await updateHost(editing.id, payload); message.success('已更新') }
    else { await createHost(payload); message.success('已添加') }
    setModal(false); load(); loadGroups()
  }

  const doCheck = async (id: number) => {
    setChecking(id)
    try { const r = await checkHost(id); setCheckResult(r.check) } catch { /* */ } finally { setChecking(null) }
  }

  const del = async (id: number) => { await deleteHost(id); message.success('已删除'); load(); loadGroups() }

  // ===== 分组管理 =====
  const saveGroup = async () => {
    const v = await groupForm.validateFields()
    if (groupEdit) { await updateHostGroup(groupEdit.id, v); message.success('已更新分组') }
    else { await createHostGroup(v); message.success('已新建分组') }
    setGroupEdit(null); setGroupModalOpen(false); loadGroups()
  }

  const delGroup = async (id: number) => { await deleteHostGroup(id); message.success('已删除分组'); loadGroups() }

  // ===== 批量导入 =====
  const importContent = importTab === 'paste' ? pasteContent : fileContent
  const openImport = () => {
    setImportTab('paste'); setPasteContent(''); setFileContent(''); setFileName(''); setOnDup('skip')
    setDefaultGroupId(null); setImportPreview(null); setImportOpen(true)
  }
  const downloadTemplate = async () => {
    try { await getHostImportTemplate() } catch { message.error('模板下载失败') }
  }
  const doPreview = async () => {
    if (!importContent.trim()) { message.warning('请先粘贴内容或上传文件'); return }
    setImporting(true)
    try {
      const r = await importHosts({ content: importContent, format: importTab === 'paste' ? 'table' : 'csv', on_duplicate: onDup, default_group_id: defaultGroupId, dry_run: true })
      setImportPreview(r)
    } catch { /* */ } finally { setImporting(false) }
  }
  const doImport = async () => {
    if (!importContent.trim()) { message.warning('请先粘贴内容或上传文件'); return }
    setImporting(true)
    try {
      const r = await importHosts({ content: importContent, format: importTab === 'paste' ? 'table' : 'csv', on_duplicate: onDup, default_group_id: defaultGroupId, dry_run: false })
      setImportPreview(r)
      message.success(`导入完成：成功 ${r.success}（含新建/更新），跳过 ${r.skipped}，失败 ${r.failed}${r.groups_created.length ? `，新建分组 ${r.groups_created.length} 个` : ''}`)
      load(); loadGroups()
    } catch { /* */ } finally { setImporting(false) }
  }
  const exportFailedCsv = () => {
    const failed = (importPreview?.rows || []).filter((r) => r.status === 'failed')
    if (!failed.length) return
    const esc = (c: unknown) => `"${String(c ?? '').replace(/"/g, '""')}"`
    const lines = [['行号', '名称', '地址', '状态', '原因'].join(',')]
      .concat(failed.map((r) => [r.line, r.name, r.address, r.status, r.reason].map(esc).join(',')))
    const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = 'hosts-import-failed.csv'
    document.body.appendChild(a); a.click(); a.remove()
    URL.revokeObjectURL(url)
  }

  // 2026-11-26（老板）：没有未分组主机时，这个虚拟分类直接不出现（不让它占位/碍眼）
  const menuItems = [
    ...(viewMode === 'project'
      ? [{ key: 'all', label: `本项目主机（${hosts.length}）` }]
      : [
          { key: 'all', label: '全部主机' },
          ...(ungroupedCount > 0 ? [{ key: 'ungrouped', label: `未分组（${ungroupedCount}）` }] : []),
          ...groups.map((g) => ({ key: String(g.id), label: `${g.name}（${g.host_count}）` })),
        ]),
  ]

  const groupOptions = createableGroups.map((g) => ({ value: g.id, label: g.name }))

  // H3：编辑态是否可改组（平台管理员或具备该主机 manage 权限）
  const canManage = isAdmin || (editing?.can.manage ?? false)

  const columns = [
    { title: '名称', render: (_: unknown, r: HostItem) => r.description ? <Tooltip title={r.description}>{r.name}</Tooltip> : <>{r.name}</> },
    { title: '分组', width: 110, render: (_: unknown, r: HostItem) => r.group_name
      ? <Tag>{r.group_name}</Tag> : <Tag color="warning">未分组</Tag> },
    { title: '类型', width: 90, render: (_: unknown, r: HostItem) => {
      const k = KIND[r.kind]
      return k ? <Tag color={k.color}>{k.label}</Tag> : <Tag color="default">-</Tag>
    } },
    { title: '来源', width: 90, render: (_: unknown, r: HostItem) => r.source === 'agent' ? <Tag color="cyan">agent</Tag> : <Tag>直连</Tag> },
    { title: '地址', render: (_: unknown, r: HostItem) => `${r.address}:${r.ssh_port}` },
    { title: '凭据', width: 100, render: (_: unknown, r: HostItem) => (
      <Space size={4}>
        <Tag color={r.has_password ? 'green' : 'default'}>密码</Tag>
        <Tag color={r.has_key ? 'cyan' : 'default'}>密钥</Tag>
      </Space>
    ) },
    { title: '状态', dataIndex: 'status', width: 80, render: (s: string, r: HostItem) => {
      const tag = <Tag color={STATUS[s]?.color}>{STATUS[s]?.label || s}</Tag>
      return s === 'offline' && r.last_error ? <Tooltip title={r.last_error}>{tag}</Tooltip> : tag
    } },
    { title: '监控进程', width: 220, render: (_: unknown, r: HostItem) => (r.process_paths || []).map((p) => p.name || p.path).join('、') || '-' },
    { title: '启用', dataIndex: 'enabled', width: 70, render: (v: boolean) => v ? <Tag color="green">是</Tag> : <Tag>否</Tag> },
    { title: '操作', width: 80, render: (_: unknown, r: HostItem) => {
      const items: { key: string; label: string; icon?: React.ReactNode; danger?: boolean; }[] = [
        ...(r.can.operate && r.source === 'agent'
          ? [{ key: 'metrics', label: '指标' }]
          : []),
        ...(r.can.operate && r.source !== 'agent'
          ? [{ key: 'check', label: checking === r.id ? '检测中…' : '检测', icon: <SyncOutlined /> }]
          : []),
        ...(r.can.operate ? [{ key: 'edit', label: '编辑' }] : []),
        ...(r.can.delete ? [{ key: 'delete', label: '删除', danger: true }] : []),
      ]
      if (!items.length) return <span style={{ color: '#bbb' }}>-</span>
      return (
        <Dropdown
          trigger={['click']}
          menu={{
            items,
            onClick: ({ key }) => {
              if (key === 'metrics') setCheckResult({ online: r.last_metrics?.online ?? false, error: '', paths: r.last_metrics?.paths || [] })
              else if (key === 'check') doCheck(r.id)
              else if (key === 'edit') openEdit(r)
              else if (key === 'delete') {
                Modal.confirm({
                  title: '删除该主机？', okText: '删除', cancelText: '取消',
                  okButtonProps: { danger: true },
                  onOk: () => del(r.id),
                })
              }
            },
          }}
        >
          <Button size="small" type="link" icon={<MoreOutlined />} />
        </Dropdown>
      )
    } },
  ]

  const noPerm = !isAdmin && groups.length === 0

  return (
    <div>
      <PageHeader
        title="主机与虚拟机"
        subtitle="SSH 采集与进程监控；按分组隔离权限"
        extra={<>
          <Button icon={<ReloadOutlined />} onClick={() => { load(); loadGroups() }}>刷新</Button>
          {(!noPerm || canManageHosts) && (
            <Dropdown
              trigger={['click']}
              menu={{
                items: [
                  ...(!noPerm ? [{ key: 'terminal', label: 'Web 终端', icon: <CodeOutlined /> }] : []),
                  ...(canManageHosts ? [
                    { key: 'cred', label: '凭据管理' },
                    { key: 'groups', label: '分组管理', icon: <TeamOutlined /> },
                    { key: 'import', label: '批量导入', icon: <ImportOutlined /> },
                  ] : []),
                ],
                onClick: ({ key }) => {
                  if (key === 'terminal') window.open('/terminal', '_blank', 'noopener')
                  else if (key === 'cred') { setCredOpen(true); credForm.resetFields() }
                  else if (key === 'groups') setGroupDrawer(true)
                  else if (key === 'import') openImport()
                },
              }}
            >
              <Button icon={<DownOutlined />}>更多操作</Button>
            </Dropdown>
          )}
          {canManageHosts && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>添加主机</Button>}
        </>}
      />
      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as 'list' | 'audit' | 'sessions')}
        items={[
          {
            key: 'list',
            label: '主机列表',
            children: (
              <>
      <FilterBar
        extra={canManageHosts ? (
          <Button size="small" icon={<PlusOutlined />}
            onClick={() => { setGroupEdit(null); groupForm.resetFields(); setGroupModalOpen(true) }}>新建分组</Button>
        ) : undefined}
      >
        <Input
          placeholder="搜索名称 / 地址 / 分组" allowClear prefix={<SearchOutlined />}
          value={kwInput}
          onChange={(e) => setKwInput(e.target.value)}
          style={{ width: 240 }}
        />
        <Select
          style={{ width: 200 }}
          value={groupFilter}
          onChange={(v) => setGroupFilter(v)}
          options={menuItems.map((m) => ({ value: m.key, label: m.label }))}
        />
        <Select placeholder="来源" allowClear style={{ width: 140 }} value={sourceFilter || undefined}
          onChange={(v) => setSourceFilter(v || '')}
          options={[{ value: 'direct', label: '直连' }, { value: 'agent', label: 'agent 代采' }]} />
      </FilterBar>

      {noPerm ? (
        <EmptyState
          title="暂无可用主机"
          description="请联系管理员为你分配主机组权限（组角色：只读 / 操作 / 组管理）。"
        />
      ) : (
        <DataTable<HostItem>
          rowKey="id"
          loading={loading}
          dataSource={hosts}
          pagination={false}
          columns={columns}
          emptyTitle="暂无主机"
          emptyDescription="点击右上角「添加主机」或「批量导入」接入。"
        />
      )}

      {checkResult && (
        <Card size="small" style={{ marginTop: 12 }} title={`检测结果${checkResult.online ? '' : '（SSH 失败）'}`}>
          {checkResult.error && <div style={{ color: '#cf1322' }}>{checkResult.error}</div>}
          <Table rowKey="path" size="small" pagination={false} dataSource={checkResult.paths}
            columns={[
              { title: '进程', dataIndex: 'name' },
              { title: '路径', dataIndex: 'path' },
              { title: '状态', dataIndex: 'running', render: (v: boolean) => <Tag color={v ? 'green' : 'red'}>{v ? '运行中' : '已停止'}</Tag> },
              { title: 'PID 数', dataIndex: 'pid_count', width: 80 },
              { title: 'CPU%', dataIndex: 'cpu_pct', width: 80 },
              { title: '内存(MB)', dataIndex: 'mem_mb', width: 100 },
            ]} />
        </Card>
      )}

      </>
            ),
          },

        ]}
      />

      {/* 新建 / 编辑 */}
      <Modal title={editing ? '编辑主机' : '添加主机'} open={modal} onCancel={() => setModal(false)} width={640} destroyOnClose
        footer={[
          <Button key="c" onClick={() => setModal(false)}>取消</Button>,
          <Button key="s" type="primary" onClick={save}>保存</Button>,
        ]}>
          <Form form={form} layout="vertical">
            <Space.Compact block style={{ width: '100%' }}>
              <Form.Item name="name" label="名称" style={{ width: '34%' }} rules={[{ required: true }]}><Input placeholder="如 db-192.168.6.99" /></Form.Item>
              <Form.Item name="address" label="IP / 主机名" style={{ width: '34%' }} rules={[{ required: true }]}><Input placeholder="192.168.6.99" /></Form.Item>
              <Form.Item name="ssh_port" label="端口" style={{ width: '12%' }}><InputNumber min={1} max={65535} style={{ width: '100%' }} /></Form.Item>
              <Form.Item name="group_id" label="分组" style={{ width: '20%' }}>
                <Select allowClear placeholder="选择分组" options={groupOptions} disabled={editing ? !canManage : false} />
              </Form.Item>
            </Space.Compact>
            <Space.Compact block style={{ width: '100%' }}>
              <Form.Item name="ssh_user" label="SSH 用户" style={{ width: '34%' }}><Input /></Form.Item>
              <Form.Item name="auth_type" label="认证方式" style={{ width: '34%' }} rules={[{ required: true }]}>
                <Select options={[{ value: 'password', label: '密码' }, { value: 'key', label: '私钥' }]} />
              </Form.Item>
              <Form.Item name="env_tag" label="环境标签" style={{ width: '32%' }}><Input placeholder="如 prod" /></Form.Item>
            </Space.Compact>
            <Form.Item name="credential_id" label="凭据（可选）"
              extra="从「凭据管理」里选一个已托管私钥后，下方密码/私钥可留空；不选则按内联方式填写">
              <Select allowClear placeholder="选择已托管凭据" optionFilterProp="label"
                options={credentials.map((c) => ({
                  value: c.id,
                  label: `${c.name}（${c.cred_type === 'key' ? '私钥' : '密码'}${c.username ? ' / ' + c.username : ''}）`,
                }))} />
            </Form.Item>
            {authType === 'password' && (
              <Form.Item name="ssh_password" label="SSH 密码" preserve={false}>
                <Input.Password placeholder={editing ? '留空则不修改' : '留空则使用私钥认证'} autoComplete="new-password" />
              </Form.Item>
            )}
            {authType === 'key' && (
              <>
                <Form.Item name="ssh_private_key" label="私钥内容" preserve={false} extra="支持 OpenSSH / PEM 格式，留空则不修改">
                  <Input.TextArea rows={5} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" style={{ fontFamily: 'monospace' }} />
                </Form.Item>
                <Form.Item name="ssh_key_passphrase" label="私钥口令（可选）" preserve={false}>
                  <Input.Password placeholder="私钥加密时填写，留空则不修改" autoComplete="new-password" />
                </Form.Item>
              </>
            )}
            <Form.Item name="description" label="说明"><Input placeholder="可选，最多 300 字" maxLength={300} /></Form.Item>
            <Form.Item name="ssh_key_path" label="本地私钥路径（兼容旧配置，本地文件方式，留空=默认 ~/.ssh/id_rsa）"><Input /></Form.Item>
            <Form.Item name="enabled" label="启用监控" valuePropName="checked"><Switch /></Form.Item>
            <Form.Item label="监控进程路径（一行一个服务：名称 + 命令行匹配路径）">
              <Form.List name="process_paths">
                {(fields, { add, remove }) => (
                  <>
                    {fields.map(({ key, name: idx }) => (
                      <Space key={key} style={{ display: 'flex', marginBottom: 4 }} align="baseline">
                        <Form.Item name={[idx, 'name']} style={{ marginBottom: 0 }}><Input placeholder="服务名" style={{ width: 140 }} /></Form.Item>
                        <Form.Item name={[idx, 'path']} rules={[{ required: true, message: '填路径' }]} style={{ marginBottom: 0 }}><Input placeholder="/usr/local/app/app.jar 或 mysqld" style={{ width: 300 }} /></Form.Item>
                        <a onClick={() => remove(idx)} style={{ color: '#cf1322' }}>删除</a>
                      </Space>
                    ))}
                    <Button size="small" type="dashed" onClick={() => add()} style={{ marginTop: 4 }}>+ 加一个进程</Button>
                  </>
                )}
              </Form.List>
            </Form.Item>
          </Form>
      </Modal>

      {/* R43 H2：凭据管理（私钥集中托管，仅管理员） */}
      <Modal title="凭据管理" open={credOpen} onCancel={() => setCredOpen(false)} width={760} footer={null} destroyOnClose>
        <Form form={credForm} layout="inline" style={{ marginBottom: 12, rowGap: 8, flexWrap: 'wrap' }}
          onFinish={async (v) => {
            try {
              await createHostCredential({ ...v })
              message.success('已新增凭据')
              credForm.resetFields(); loadCredentials()
            } catch (e) { message.error(String((e as Error)?.message || '新增失败')) }
          }}>
          <Form.Item name="name" rules={[{ required: true, message: '名称必填' }]}><Input placeholder="凭据名称" style={{ width: 150 }} /></Form.Item>
          <Form.Item name="cred_type" initialValue="key">
            <Select style={{ width: 100 }} options={[{ value: 'key', label: '私钥' }, { value: 'password', label: '密码' }]} />
          </Form.Item>
          <Form.Item name="username"><Input placeholder="用户名(可选)" style={{ width: 130 }} /></Form.Item>
          <Form.Item name="secret" rules={[{ required: true, message: '内容必填' }]}>
            <Input.TextArea rows={3} placeholder="私钥内容或密码" style={{ width: 300, fontFamily: 'monospace' }} />
          </Form.Item>
          <Form.Item name="passphrase"><Input.Password placeholder="私钥口令(可选)" style={{ width: 150 }} autoComplete="new-password" /></Form.Item>
          <Form.Item name="description"><Input placeholder="说明(可选)" style={{ width: 150 }} /></Form.Item>
          <Form.Item><Button type="primary" htmlType="submit">新增</Button></Form.Item>
        </Form>
        <Table rowKey="id" size="small" dataSource={credentials}
          columns={[
            { title: '名称', dataIndex: 'name' },
            { title: '类型', dataIndex: 'cred_type', width: 80, render: (v: string) => <Tag color={v === 'key' ? 'cyan' : 'default'}>{v === 'key' ? '私钥' : '密码'}</Tag> },
            { title: '用户名', dataIndex: 'username', width: 120, render: (v: string) => v || '-' },
            { title: '说明', dataIndex: 'description', render: (v: string) => v || '-' },
            { title: '创建时间', dataIndex: 'created_at', width: 170, render: (v: string) => v || '-' },
            { title: '操作', width: 80, render: (_: unknown, r: HostCredentialItem) => (
              <Popconfirm title="删除该凭据？被主机引用时会拒绝" onConfirm={async () => {
                try { await deleteHostCredential(r.id); message.success('已删除'); loadCredentials() }
                catch (e) { message.error(String((e as Error)?.message || '删除失败')) }
              }}><a style={{ color: '#cf1322' }}>删除</a></Popconfirm>
            ) },
          ]} pagination={false} />
      </Modal>

      {/* 批量导入 */}
      <Modal title="批量导入主机" open={importOpen} onCancel={() => setImportOpen(false)} width={760} destroyOnClose
        footer={[
          <Button key="tpl" icon={<DownloadOutlined />} onClick={downloadTemplate}>下载模板</Button>,
          <Button key="c" onClick={() => setImportOpen(false)}>关闭</Button>,
          <Button key="p" loading={importing} onClick={doPreview}>校验预览</Button>,
          <Button key="s" type="primary" loading={importing} onClick={doImport}>确认导入</Button>,
        ]}>
        <Tabs activeKey={importTab} onChange={(k) => { setImportTab(k as 'paste' | 'file'); setImportPreview(null) }}
          items={[
            {
              key: 'paste', label: '粘贴表格',
              children: <Input.TextArea rows={8} value={pasteContent} onChange={(e) => { setPasteContent(e.target.value); setImportPreview(null) }}
                placeholder={'支持逗号 / 制表符分隔，带表头（中文列名）。示例：\n名称,地址,端口,用户名,认证方式,密码,私钥,分组,进程路径,说明\nbiz-app-01,192.168.6.41,22,root,password,******,,生产,/opt/app/app.jar,业务应用 A'} />,
            },
            {
              key: 'file', label: '上传 CSV',
              children: (
                <>
                  <Upload.Dragger accept=".csv,.txt" maxCount={1} showUploadList={false}
                    beforeUpload={(file) => {
                      const reader = new FileReader()
                      reader.onload = () => { setFileContent(String(reader.result || '')); setFileName(file.name); setImportPreview(null) }
                      reader.readAsText(file)
                      return false
                    }}>
                    <p className="ant-upload-drag-icon"><UploadOutlined /></p>
                    <p className="ant-upload-text">点击或拖拽 CSV 文件到此处</p>
                    <p className="ant-upload-hint">文件在本机读取，不会真正上传；支持中文/英文表头</p>
                  </Upload.Dragger>
                  {fileName && <div style={{ marginTop: 8, color: '#888' }}>已读取：{fileName}</div>}
                </>
              ),
            },
          ]}
        />
        <Space style={{ marginTop: 12, width: '100%' }} wrap>
          <span>重复处理：</span>
          <Select style={{ width: 120 }} value={onDup} onChange={setOnDup} options={[{ value: 'skip', label: '跳过' }, { value: 'update', label: '覆盖' }]} />
          <span style={{ marginLeft: 12 }}>默认分组（可选）：</span>
          <Select style={{ width: 200 }} allowClear placeholder="不指定（按表内分组列）" value={defaultGroupId ?? undefined}
            onChange={(v) => setDefaultGroupId(v ?? null)} options={groups.map((g) => ({ value: g.id, label: g.name }))} />
        </Space>

        {importPreview && (
          <>
            <Alert style={{ marginTop: 12 }} type={importPreview.failed > 0 ? 'warning' : 'success'} showIcon
              message={importPreview.dry_run
                ? `校验预览（未导入）：共 ${importPreview.total} 行，可成功 ${importPreview.success}，跳过 ${importPreview.skipped}，失败 ${importPreview.failed}`
                : `导入完成：共 ${importPreview.total} 行，成功 ${importPreview.success}，跳过 ${importPreview.skipped}，失败 ${importPreview.failed}`}
              description={importPreview.groups_created.length ? `自动新建分组：${importPreview.groups_created.join('、')}` : undefined} />
            <Table rowKey={(r: HostImportResult['rows'][number], i?: number) => `${r.line}-${i ?? 0}`} size="small" style={{ marginTop: 12 }} pagination={false}
              dataSource={importPreview.rows}
              columns={[
                { title: '行', dataIndex: 'line', width: 60 },
                { title: '名称', dataIndex: 'name', ellipsis: true },
                { title: '地址', dataIndex: 'address', ellipsis: true },
                { title: '状态', dataIndex: 'status', width: 90, render: (s: string) => <Tag color={IMPORT_STATUS[s]?.color}>{IMPORT_STATUS[s]?.label || s}</Tag> },
                { title: '原因', dataIndex: 'reason', ellipsis: true },
              ]} />
            {importPreview.failed > 0 && (
              <Button size="small" style={{ marginTop: 8 }} icon={<DownloadOutlined />} onClick={exportFailedCsv}>导出失败明细 CSV</Button>
            )}
          </>
        )}
      </Modal>

      {/* 分组管理 */}
      <Drawer title="主机分组管理" open={groupDrawer} onClose={() => setGroupDrawer(false)} width={480}>
        {canManageHosts && <Button type="primary" icon={<PlusOutlined />} block style={{ marginBottom: 12 }} onClick={() => { setGroupEdit(null); groupForm.resetFields(); setGroupModalOpen(true) }}>新建分组</Button>}
        {/* 2026-11-26（老板）：「未分组」是虚拟分类，没有实体记录可删；只在真有未分组主机时出现，
            提供「查看主机 / 删除（清空该分类下主机）」 */}
        {ungroupedCount > 0 && (
          <List.Item
            style={{ paddingLeft: 0, paddingRight: 0, borderBottom: '1px solid var(--line)' }}
            actions={[
              <a key="v" onClick={() => { setGroupDrawer(false); setGroupFilter('ungrouped') }}>查看主机</a>,
              isAdmin && (
                <Popconfirm key="c" title={`删除未分组主机？将删除全部 ${ungroupedCount} 台未分组主机（分组内主机不受影响）`}
                  okText="确认删除" okButtonProps={{ danger: true }}
                  onConfirm={async () => {
                    const r = await clearUngroupedHosts() as { deleted?: number }
                    message.success(`已删除 ${r?.deleted ?? 0} 台未分组主机`)
                    load(); loadGroups()
                  }}>
                  <a style={{ color: '#cf1322' }}>删除</a>
                </Popconfirm>
              ),
            ].filter(Boolean) as React.ReactNode[]}
          >
            <List.Item.Meta
              title={<span>未分组<Tag style={{ marginLeft: 6 }} color="warning">虚拟</Tag></span>}
              description={<span>不属于任何分组的主机 · 主机 {ungroupedCount}</span>}
            />
          </List.Item>
        )}
        <List
          dataSource={groups}
          renderItem={(g) => (
            <List.Item
              actions={[
                (g.my_role === 'admin' || isAdmin) && <a key="m" onClick={() => setMemberModal(g)}>成员</a>,
                // 2026-11-23 R62：分组编辑入口与后端 require_host_admin 对齐（平台 admin 或任一组 admin）
                canManageHosts && <a key="e" onClick={() => { setGroupEdit(g); groupForm.setFieldsValue({ name: g.name, description: g.description, sort: g.sort }); setGroupModalOpen(true) }}>编辑</a>,
                // 2026-11-23 R61：默认分组也可删除；二次确认写明转未分组的主机数
                canManageHosts && <Popconfirm key="d" title={`删除分组？组内 ${g.host_count} 台主机将转为未分组`} onConfirm={() => delGroup(g.id)}><a style={{ color: '#cf1322' }}>删除</a></Popconfirm>,
              ].filter(Boolean)}
            >
              <List.Item.Meta
                title={<span>{g.name}{g.is_default && <Tag style={{ marginLeft: 6 }}>默认</Tag>}</span>}
                description={<span>{g.description || '—'} · 主机 {g.host_count} · 成员 {g.member_count}{g.my_role ? ` · 我的角色 ${ROLE_LABEL[g.my_role] || g.my_role}` : ''}</span>}
              />
            </List.Item>
          )}
        />
      </Drawer>

      {/* 新建/编辑分组（左侧与分组管理抽屉共用） */}
      <Modal title={groupEdit ? '编辑分组' : '新建分组'} open={groupModalOpen} onCancel={() => setGroupModalOpen(false)} onOk={saveGroup} destroyOnClose>
        <Form form={groupForm} layout="vertical">
          <Form.Item name="name" label="分组名" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="description" label="描述"><Input /></Form.Item>
          <Form.Item name="sort" label="排序"><InputNumber style={{ width: '100%' }} /></Form.Item>
        </Form>
      </Modal>

      {/* 成员管理 */}
      <MemberModal group={memberModal} onClose={() => { setMemberModal(null); loadGroups() }} />
    </div>
  )
}

function MemberModal({ group, onClose }: { group: HostGroup | null; onClose: () => void }) {
  const [members, setMembers] = useState<HostGroupMember[]>([])
  const [users, setUsers] = useState<User[]>([])
  const [userId, setUserId] = useState<number | null>(null)
  const [role, setRole] = useState('viewer')

  useEffect(() => {
    if (!group) return
    getHostGroupMembers(group.id).then(setMembers).catch(() => {})
    getUsers().then(setUsers).catch(() => {})
  }, [group])

  const add = async () => {
    if (!group || !userId) return
    await addHostGroupMember(group.id, { user_id: userId, role })
    message.success('已添加'); setUserId(null); setRole('viewer')
    getHostGroupMembers(group.id).then(setMembers).catch(() => {})
  }

  const remove = async (uid: number) => {
    if (!group) return
    await removeHostGroupMember(group.id, uid); message.success('已移除')
    getHostGroupMembers(group.id).then(setMembers).catch(() => {})
  }

  return (
    <Modal title={`「${group?.name}」成员`} open={!!group} onCancel={onClose} footer={null} destroyOnClose>
      <Space style={{ marginBottom: 12, width: '100%' }}>
        <Select style={{ width: 180 }} placeholder="选择用户" value={userId} onChange={setUserId}
          options={users.map((u) => ({ value: u.id, label: u.username }))} showSearch optionFilterProp="label" />
        <Select style={{ width: 110 }} value={role} onChange={setRole}
          options={[{ value: 'viewer', label: '只读' }, { value: 'operator', label: '操作' }, { value: 'admin', label: '组管理' }]} />
        <Button type="primary" disabled={!userId} onClick={add}>添加</Button>
      </Space>
      <List size="small" dataSource={members} renderItem={(m) => (
        <List.Item actions={[<a key="r" style={{ color: '#cf1322' }} onClick={() => remove(m.user_id)}>移除</a>]}>
          <span>{m.username}</span>
          <Tag style={{ marginLeft: 8 }} color={m.role === 'admin' ? 'blue' : m.role === 'operator' ? 'green' : 'default'}>{ROLE_LABEL[m.role] || m.role}</Tag>
        </List.Item>
      )} />
    </Modal>
  )
}
