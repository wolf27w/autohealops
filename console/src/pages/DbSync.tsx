// 数据库同步（R17）：MySQL 系 → MySQL 系单向同步任务
// 列表 + 新建/编辑 + 立即运行 + 删除；三态（加载/空/错误）齐全
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Card, Table, Button, Modal, Form, Input, Select, Space, Tag, Tooltip,
  Popconfirm, Empty, Alert, message,
} from 'antd'
import { PlusOutlined, ReloadOutlined, PlayCircleOutlined } from '@ant-design/icons'
import {
  listDBSyncTasks, createDBSyncTask, updateDBSyncTask, deleteDBSyncTask, runDBSyncTask,
  getDBConnections, type DBSyncTaskItem,
} from '../services/api'

interface ConnRow {
  id: number
  name?: string
  db_type?: string
}

// 只列 MySQL 系（与后端 MYSQL_TYPES 口径一致）
const MYSQL_FAMILY = ['mysql', 'mariadb', 'tidb', 'oceanbase', 'polardb', 'dm', 'dameng']

const STATUS: Record<string, { color: string; label: string }> = {
  idle: { color: 'default', label: '待运行' },
  running: { color: 'processing', label: '运行中' },
  success: { color: 'success', label: '成功' },
  failed: { color: 'error', label: '失败' },
}

function fmtTime(s?: string | null): string {
  if (!s) return '-'
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return s
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

interface FormValues {
  name: string
  source_conn_id: number
  target_conn_id: number
  tables_text: string
}

export default function DbSync() {
  const [tasks, setTasks] = useState<DBSyncTaskItem[]>([])
  const [conns, setConns] = useState<ConnRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [runningId, setRunningId] = useState<number | null>(null)

  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<DBSyncTaskItem | null>(null)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm<FormValues>()

  const loadConns = () => {
    getDBConnections()
      .then((d) => {
        const rows = (d || []) as ConnRow[]
        setConns(rows.filter((c) => MYSQL_FAMILY.includes((c.db_type || 'mysql').toLowerCase())))
      })
      .catch(() => setConns([]))
  }

  const loadTasks = useCallback(() => {
    setLoading(true)
    setError('')
    listDBSyncTasks()
      .then((d) => setTasks(d || []))
      .catch((e: unknown) => setError((e as Error)?.message || '加载失败'))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    loadTasks()
    loadConns()
  }, [loadTasks])

  const connName = useMemo(() => {
    const map = new Map<number, string>()
    conns.forEach((c) => map.set(c.id, c.name || `#${c.id}`))
    return (id: number) => map.get(id) || `#${id}`
  }, [conns])

  const connOptions = conns.map((c) => ({ value: c.id, label: `${c.name || `#${c.id}`}（${c.db_type || 'mysql'}）` }))

  const openCreate = () => {
    setEditing(null)
    form.resetFields()
    form.setFieldsValue({ tables_text: '' })
    setOpen(true)
  }

  const openEdit = (row: DBSyncTaskItem) => {
    setEditing(row)
    form.setFieldsValue({
      name: row.name,
      source_conn_id: row.source_conn_id,
      target_conn_id: row.target_conn_id,
      tables_text: (row.tables || []).join('\n'),
    })
    setOpen(true)
  }

  const save = async () => {
    const v = await form.validateFields()
    const tables = v.tables_text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    setSaving(true)
    try {
      if (editing) {
        await updateDBSyncTask(editing.id, {
          name: v.name.trim(),
          source_conn_id: v.source_conn_id,
          target_conn_id: v.target_conn_id,
          tables,
        })
      } else {
        await createDBSyncTask({
          name: v.name.trim(),
          source_conn_id: v.source_conn_id,
          target_conn_id: v.target_conn_id,
          tables,
        })
      }
      message.success('已保存')
      setOpen(false)
      loadTasks()
    } catch {
      // 失败时拦截器已提示
    } finally {
      setSaving(false)
    }
  }

  const run = async (row: DBSyncTaskItem) => {
    setRunningId(row.id)
    try {
      await runDBSyncTask(row.id)
      message.success(`任务「${row.name}」同步完成`)
      loadTasks()
    } catch (e: unknown) {
      message.error((e as Error)?.message || '同步失败')
    } finally {
      setRunningId(null)
    }
  }

  const remove = async (row: DBSyncTaskItem) => {
    try {
      await deleteDBSyncTask(row.id)
      message.success('已删除')
      loadTasks()
    } catch {
      // 失败时拦截器已提示
    }
  }

  const columns = [
    { title: '名称', dataIndex: 'name', width: 180, ellipsis: true },
    {
      title: '源库', dataIndex: 'source_conn_id', width: 170, ellipsis: true,
      render: (v: number) => connName(v),
    },
    {
      title: '目标库', dataIndex: 'target_conn_id', width: 170, ellipsis: true,
      render: (v: number) => connName(v),
    },
    {
      title: '表数', dataIndex: 'tables', width: 80, align: 'right' as const,
      render: (v: string[]) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{(v || []).length}</span>,
    },
    {
      title: '状态', dataIndex: 'status', width: 100,
      render: (v: string, row: DBSyncTaskItem) => {
        const s = STATUS[v] || { color: 'default', label: v || '-' }
        const tag = <Tag color={s.color}>{s.label}</Tag>
        return row.last_result
          ? (
            <Tooltip title={<pre style={{ margin: 0, whiteSpace: 'pre-wrap', maxWidth: 420, fontSize: 12 }}>{row.last_result}</pre>}>
              {tag}
            </Tooltip>
          )
          : tag
      },
    },
    {
      title: '最近运行', dataIndex: 'last_run_at', width: 160,
      render: (v?: string | null) => <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--muted)' }}>{fmtTime(v)}</span>,
    },
    {
      title: '操作', width: 230, fixed: 'right' as const,
      render: (_: unknown, row: DBSyncTaskItem) => (
        <Space size={4}>
          <Button
            size="small"
            type="primary"
            ghost
            icon={<PlayCircleOutlined />}
            loading={runningId === row.id}
            disabled={row.status === 'running'}
            onClick={() => run(row)}
          >
            运行
          </Button>
          <Button size="small" onClick={() => openEdit(row)}>编辑</Button>
          <Popconfirm title="确认删除该同步任务？" onConfirm={() => remove(row)}>
            <Button size="small" danger>删除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  return (
    <Card
      title="数据库同步"
      extra={(
        <Space>
          <Button icon={<ReloadOutlined />} onClick={loadTasks}>刷新</Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>新建同步任务</Button>
        </Space>
      )}
    >
      <div style={{ marginBottom: 12, color: 'var(--faint)', fontSize: 12 }}>
        MySQL 系 → MySQL 系单向同步，源库覆盖目标库同名主键；表清单按行填写 <b>db.table</b>，不自动同步整库。
      </div>

      {error
        ? <Alert type="error" showIcon message="加载失败" description={error} action={<Button size="small" onClick={loadTasks}>重试</Button>} />
        : (
          <Table
            rowKey="id"
            size="small"
            loading={loading}
            dataSource={tasks}
            columns={columns}
            scroll={{ x: 1080 }}
            locale={{ emptyText: <Empty description="暂无同步任务" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
            pagination={false}
          />
        )}

      <Modal
        title={editing ? '编辑同步任务' : '新建同步任务'}
        open={open}
        onOk={save}
        confirmLoading={saving}
        onCancel={() => setOpen(false)}
        width={600}
        destroyOnClose
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="如：订单库同步到报表库" maxLength={100} />
          </Form.Item>
          <Form.Item name="source_conn_id" label="源库" rules={[{ required: true, message: '请选择源库' }]}>
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="选择 MySQL 连接"
              options={connOptions}
            />
          </Form.Item>
          <Form.Item
            name="target_conn_id"
            label="目标库"
            dependencies={['source_conn_id']}
            rules={[
              { required: true, message: '请选择目标库' },
              ({ getFieldValue }) => ({
                validator: (_, value) => (
                  value && value === getFieldValue('source_conn_id')
                    ? Promise.reject(new Error('源库和目标库不能是同一个连接'))
                    : Promise.resolve()
                ),
              }),
            ]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="选择 MySQL 连接"
              options={connOptions}
            />
          </Form.Item>
          <Form.Item
            name="tables_text"
            label="表清单"
            tooltip="每行一个 db.table，例如：order_db.t_order"
            rules={[{ required: true, message: '请至少填写一张表' }]}
          >
            <Input.TextArea
              rows={8}
              placeholder={'order_db.t_order\norder_db.t_order_item'}
              style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
            />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  )
}
