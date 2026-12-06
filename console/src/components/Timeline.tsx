// C3 对象时间线组件：按对象类型 + 对象 ID 拉取 /timeline 并按时间升序渲染
// 纯只读展示；空态 / 加载 / 错误自处理，不向上抛 any
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Empty, Spin, Tag, Timeline as AntTimeline, Tooltip, Typography, message } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import type { TimelineEvent, TimelineObjectType, TimelineResponse } from '../types'
import { getTimeline } from '../services/api'

export interface TimelineProps {
  objectType: TimelineObjectType
  objectId: string | number
  /** 可选：只取某条 trace 的事件 */
  traceId?: string
  /** 默认 50 */
  limit?: number
}

/** 事件类型 → 颜色（未收录的类型走默认灰） */
const TYPE_COLOR: Record<string, string> = {
  alert: 'red',
  ticket: 'orange',
  approval: 'magenta',
  application: 'blue',
  host: 'cyan',
  db: 'geekblue',
  cluster: 'purple',
  diagnose: 'volcano',
  execution: 'green',
  comment: 'default',
  status: 'gray',
}

function tsValue(s?: string | null): number {
  if (!s) return 0
  const v = new Date(String(s).replace(' ', 'T')).getTime()
  return Number.isNaN(v) ? 0 : v
}

/** 时间展示：尽量本地化，非法值原样返回 */
function fmtTs(s?: string | null): string {
  if (!s) return '-'
  const d = new Date(String(s).replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return String(s)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export default function Timeline({ objectType, objectId, traceId, limit = 50 }: TimelineProps) {
  const [events, setEvents] = useState<TimelineEvent[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>('')

  const load = useCallback(() => {
    if (objectId === '' || objectId === undefined || objectId === null) {
      setEvents([])
      setError('')
      return
    }
    setLoading(true)
    setError('')
    getTimeline({ object_type: objectType, object_id: objectId, trace_id: traceId || undefined, limit })
      .then((res: TimelineResponse) => {
        setEvents(Array.isArray(res?.events) ? res.events : [])
      })
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : '时间线加载失败'
        setError(msg)
        setEvents([])
        message.error(msg)
      })
      .finally(() => setLoading(false))
  }, [objectType, objectId, traceId, limit])

  useEffect(() => { load() }, [load])

  // 后端顺序不保证，前端按 ts 升序兜底
  const sorted = useMemo(
    () => [...events].sort((a, b) => tsValue(a.ts) - tsValue(b.ts)),
    [events],
  )

  if (loading) {
    return <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}><Spin /></div>
  }

  if (error) {
    return (
      <Empty description={`加载失败：${error}`}>
        <Button icon={<ReloadOutlined />} onClick={load}>重试</Button>
      </Empty>
    )
  }

  if (!sorted.length) {
    return <Empty description="暂无时间线事件" />
  }

  return (
    <AntTimeline
      items={sorted.map((ev, idx) => {
        const color = TYPE_COLOR[ev.type] ?? 'gray'
        return {
          key: `${ev.ts}-${idx}`,
          color,
          children: (
            <div>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <Tag color={color}>{ev.type || 'event'}</Tag>
                <Typography.Text strong>{ev.title || '-'}</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>{fmtTs(ev.ts)}</Typography.Text>
              </div>
              <div style={{ marginTop: 4, fontSize: 13, color: 'rgba(0,0,0,0.65)' }}>
                <span>操作人：{ev.actor || '-'}</span>
                {ev.result ? (
                  <Tooltip title={ev.result}>
                    <span style={{ marginLeft: 12 }}>
                      结果：{ev.result.length > 80 ? `${ev.result.slice(0, 80)}…` : ev.result}
                    </span>
                  </Tooltip>
                ) : null}
              </div>
              <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                {ev.link ? (
                  <a href={ev.link} target="_blank" rel="noreferrer">查看详情</a>
                ) : null}
                {ev.trace_id ? (
                  <Typography.Text copyable={{ text: ev.trace_id }} style={{ fontSize: 12 }} type="secondary">
                    trace: {ev.trace_id}
                  </Typography.Text>
                ) : null}
              </div>
            </div>
          ),
        }
      })}
    />
  )
}
