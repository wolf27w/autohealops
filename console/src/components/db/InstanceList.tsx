// DbWorkbench 左栏：数据库连接实例列表（分组折叠 + 连接/断开 + 定时任务入口）。
import { Button, Empty, Input, Popconfirm, Space, Tag, Tooltip } from 'antd'
import { ClockCircleOutlined, DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons'
import type { DbGroupRow } from '../../services/api'
import type { ConsoleConn } from './workbenchTypes'

interface InstanceListProps {
  kw: string
  onKwChange: (v: string) => void
  onAdd: () => void
  onAddGroup: () => void
  filtered: ConsoleConn[]
  renderGroups: [string, ConsoleConn[]][]
  closedGroups: Record<string, boolean>
  onToggleGroup: (name: string) => void
  dbGroups: DbGroupRow[]
  onRenameGroup: (g: DbGroupRow) => void
  onRemoveGroup: (g: DbGroupRow) => void
  selectedId: number | null
  onSelectConn: (id: number) => void
  connState: Record<number, 'off' | 'connecting' | 'on' | 'failed'>
  counts: Record<number, number>
  onOpenTasks: (cid: number) => void
  onToggleConnect: (c: ConsoleConn) => void
}

export default function InstanceList({
  kw, onKwChange, onAdd, onAddGroup, filtered, renderGroups, closedGroups, onToggleGroup,
  dbGroups, onRenameGroup, onRemoveGroup, selectedId, onSelectConn, connState, counts, onOpenTasks, onToggleConnect,
}: InstanceListProps) {
  return (
    <div style={{ width: 280, flex: '0 0 280px', display: 'flex', flexDirection: 'column', borderRight: '1px solid var(--line)', paddingRight: 10 }}>
      <Button type="primary" icon={<PlusOutlined />} block style={{ marginBottom: 8 }} onClick={onAdd}>添加数据库连接</Button>
      <Space.Compact style={{ width: '100%', marginBottom: 8 }}>
        <Input.Search size="small" allowClear placeholder="搜索实例 / 库" value={kw}
          onChange={(e) => onKwChange(e.target.value)} style={{ flex: 1 }} />
        <Button size="small" onClick={onAddGroup}>＋分组</Button>
      </Space.Compact>
      <div style={{ flex: 1, overflow: 'auto' }}>
        {filtered.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据库" /> : (
          <>
          {renderGroups.map(([gname, items]) => {
            const collapsed = !!closedGroups[gname]
            return (
              <div key={gname} style={{ marginBottom: 6 }}>
                <div
                  onClick={() => onToggleGroup(gname)}
                  style={{ cursor: 'pointer', fontSize: 11, color: 'var(--faint)', padding: '2px 4px', userSelect: 'none' }}
                >
                  {collapsed ? '▸' : '▾'} {gname}（{items.length}）
                  {gname !== '未分组' && (() => {
                    const g = dbGroups.find((x) => x.name === gname)
                    return g ? (
                      <span style={{ marginLeft: 6 }}>
                        <EditOutlined style={{ fontSize: 11, marginRight: 6 }}
                          onClick={(e) => { e.stopPropagation(); onRenameGroup(g) }} />
                        <Popconfirm title={`删除分组「${g.name}」？组内实例移到未分组`} onConfirm={(e) => { e?.stopPropagation(); onRemoveGroup(g) }}>
                          <DeleteOutlined style={{ fontSize: 11 }} onClick={(e) => e.stopPropagation()} />
                        </Popconfirm>
                      </span>
                    ) : null
                  })()}
                </div>
                {!collapsed && items.map((c) => {
                  const active = c.id === selectedId
                  const agent = (c.source || 'direct') === 'agent'
                  return (
                    <div
                      key={c.id}
                      onClick={() => onSelectConn(c.id)}
                      style={{
                        padding: '5px 6px', borderRadius: 6, cursor: 'pointer', marginBottom: 2,
                        background: active ? 'rgba(22,119,255,0.1)' : 'transparent',
                        border: active ? '1px solid #91caff' : '1px solid transparent',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <span style={{
                          width: 7, height: 7, borderRadius: 4, flex: '0 0 7px',
                          background: connState[c.id] === 'on' ? '#52c41a'
                            : connState[c.id] === 'failed' ? '#ff4d4f'
                            : connState[c.id] === 'connecting' ? '#faad14' : 'var(--line-2)',
                        }} />
                        <span style={{ fontWeight: active ? 600 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={c.name}>
                          {c.name}
                        </span>
                        <span style={{ flex: 1 }} />
                        <Tooltip title="定时任务">
                          <ClockCircleOutlined
                            style={{ fontSize: 12, color: (counts[c.id] || 0) > 0 ? '#1677ff' : 'var(--faint)' }}
                            onClick={(e) => { e.stopPropagation(); onOpenTasks(c.id) }}
                          />
                        </Tooltip>
                        <Button
                          size="small"
                          type={connState[c.id] === 'on' ? 'default' : 'primary'}
                          loading={connState[c.id] === 'connecting'}
                          style={{ height: 20, padding: '0 6px', fontSize: 11 }}
                          onClick={(e) => {
                            e.stopPropagation()
                            onToggleConnect(c)
                          }}
                        >
                          {connState[c.id] === 'on' ? '断开' : '连接'}
                        </Button>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--faint)', marginLeft: 12, display: 'flex', gap: 4, alignItems: 'center' }}>
                        <Tag bordered={false} color={agent ? 'purple' : 'default'} style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}>
                          {agent ? `agent·${c.cluster_id ?? '-'}` : '直连'}
                        </Tag>
                        <span>{c.db_type}</span>
                        {(counts[c.id] || 0) > 0 && (
                          <Tag color="blue" style={{ fontSize: 10, lineHeight: '16px' }}>任务 {counts[c.id]}</Tag>
                        )}
                        {c.status === 'removed' && <Tag color="red" style={{ fontSize: 10, lineHeight: '16px' }}>已下线</Tag>}
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          })}
          </>
        )}
      </div>
    </div>
  )
}
