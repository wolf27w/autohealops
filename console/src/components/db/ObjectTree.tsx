// DbWorkbench 中栏：对象树（表/视图/函数/存储过程/事件）。
import { useMemo, useState } from 'react'
import { Empty, Tooltip } from 'antd'
import { EyeOutlined, ExportOutlined, FieldTimeOutlined, FunctionOutlined, TableOutlined } from '@ant-design/icons'
import type { ConsoleConn, SchemaData } from './workbenchTypes'

interface ObjectTreeProps {
  cur: ConsoleConn | null
  connState: Record<number, 'off' | 'connecting' | 'on' | 'failed'>
  schema: SchemaData
  onOpenObject: (kind: string, name: string, db?: string) => void
  onExportTable: (table: string) => void
}

export default function ObjectTree({ cur, connState, schema, onOpenObject, onExportTable }: ObjectTreeProps) {
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ table: true, view: true })

  const groups = useMemo(() => ([
    { key: 'table', label: '表', kind: 'table', items: schema.tables.map((t) => ({ name: t.name })) },
    { key: 'view', label: '视图', kind: 'view', items: schema.views.map((t) => ({ name: t.name })) },
    { key: 'function', label: '函数', kind: 'function', items: schema.routines.filter((r) => (r.type || '').toUpperCase() === 'FUNCTION').map((r) => ({ name: r.name })) },
    { key: 'procedure', label: '存储过程', kind: 'procedure', items: schema.routines.filter((r) => (r.type || '').toUpperCase() === 'PROCEDURE').map((r) => ({ name: r.name })) },
    { key: 'event', label: '事件', kind: 'event', items: schema.events.map((e) => ({ name: e.name })) },
  ]), [schema])

  return (
    <div style={{ width: 210, flex: '0 0 210px', borderRight: '1px solid var(--line)', paddingRight: 8, overflow: 'auto' }}>
      {!cur ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选择实例" />
        : connState[cur.id] !== 'on' ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未连接" />
        : (
        <>
          <div style={{ fontSize: 11, color: 'var(--faint)', marginBottom: 4 }}>
            {cur.database || '-'} · {schema.tables.length} 表 / {schema.views.length} 视图
          </div>
          {groups.map((g) => (
            <div key={g.key} style={{ marginBottom: 4 }}>
              <div
                onClick={() => setOpenGroups((m) => ({ ...m, [g.key]: !m[g.key] }))}
                style={{ cursor: 'pointer', fontSize: 12, fontWeight: 600, padding: '3px 2px', color: 'var(--muted)' }}
              >
                {openGroups[g.key] ? '▾' : '▸'} {g.label}（{g.items.length}）
              </div>
              {openGroups[g.key] && g.items.map((it) => (
                <div
                  key={`${g.key}-${it.name}`}
                  onClick={() => onOpenObject(g.kind, it.name, (it as { db?: string }).db)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer',
                    fontSize: 12, padding: '2px 4px 2px 12px', borderRadius: 4, color: 'var(--ink)',
                  }}
                  onMouseEnter={(e) => { (e.currentTarget as HTMLDivElement).style.background = 'var(--bg-soft)' }}
                  onMouseLeave={(e) => { (e.currentTarget as HTMLDivElement).style.background = 'transparent' }}
                >
                  {g.kind === 'table' ? <TableOutlined style={{ fontSize: 11, color: 'var(--faint)' }} />
                    : g.kind === 'view' ? <EyeOutlined style={{ fontSize: 11, color: 'var(--faint)' }} />
                    : g.kind === 'event' ? <FieldTimeOutlined style={{ fontSize: 11, color: 'var(--faint)' }} />
                    : <FunctionOutlined style={{ fontSize: 11, color: 'var(--faint)' }} />}
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={it.name}>{it.name}</span>
                  {g.kind === 'table' && (
                    <Tooltip title="导出该表">
                      <ExportOutlined style={{ fontSize: 11, color: 'var(--faint)' }}
                        onClick={(e) => { e.stopPropagation(); onExportTable(it.name) }} />
                    </Tooltip>
                  )}
                </div>
              ))}
            </div>
          ))}
          {schema.tables.length + schema.views.length === 0 && (
            <div style={{ fontSize: 11, color: 'var(--faint)' }}>无对象（或直连库不支持）</div>
          )}
        </>
      )}
    </div>
  )
}
