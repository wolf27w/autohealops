// R5：Run 报告内追问抽屉（复用诊断助手会话，多轮对话）
import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Drawer, Empty, Grid, Input, Space, Spin, Tag, message } from 'antd'
import { SendOutlined } from '@ant-design/icons'
import type { Run, RunMessage } from '../services/runApi'
import { listSessionMessages, openRunSession, sendSessionMessage } from '../services/runApi'
import { usePolling } from '../hooks/usePolling'

interface Props {
  open: boolean
  run: Run | null
  onClose: () => void
}

function fmtTime(s?: string): string {
  if (!s) return ''
  const d = new Date(s.replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return s
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export default function RunChatDrawer({ open, run, onClose }: Props) {
  const screens = Grid.useBreakpoint()
  const isMobile = screens.md === false
  const [sessionId, setSessionId] = useState<number | null>(null)
  const [messages, setMessages] = useState<RunMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const bottomRef = useRef<HTMLDivElement | null>(null)
  const messagesRef = useRef<RunMessage[]>([])

  const loadMessages = useCallback((sid: number, silent = false) => {
    if (!silent) setLoading(true)
    listSessionMessages(sid)
      .then((list) => setMessages(list || []))
      .catch((err) => setError(err instanceof Error ? err.message : '加载消息失败'))
      .finally(() => { if (!silent) setLoading(false) })
  }, [])

  // 打开时：复用/创建绑定会话
  useEffect(() => {
    if (!open || !run) return
    setError('')
    setMessages([])
    setInput('')
    const sid = run.session_id || null
    if (sid) {
      setSessionId(sid)
      loadMessages(sid)
      return
    }
    let alive = true
    openRunSession(run.id)
      .then((d) => {
        if (!alive) return
        setSessionId(d.session_id)
        loadMessages(d.session_id)
      })
      .catch((err) => { if (alive) setError(err instanceof Error ? err.message : '创建会话失败') })
    return () => { alive = false }
  }, [open, run, loadMessages])

  useEffect(() => { messagesRef.current = messages }, [messages])

  // 发送后轮询：直到出现新的 assistant 回复（90s 兜底）
  const pollStartedRef = useRef(0)
  useEffect(() => {
    if (sending && sessionId) pollStartedRef.current = Date.now()
  }, [sending, sessionId])
  usePolling(() => {
    if (!sending || !sessionId) return
    loadMessages(sessionId, true)
    const last = messagesRef.current[messagesRef.current.length - 1]
    if (last?.role === 'assistant' || Date.now() - pollStartedRef.current > 90000) {
      setSending(false)
    }
  }, 2000, { enabled: sending && !!sessionId, immediate: false })

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const send = async () => {
    const text = input.trim()
    if (!text || !sessionId) return
    setInput('')
    setSending(true)
    setError('')
    // 本地先插入一条 user 消息，避免等待
    setMessages((prev) => [...prev, { id: -Date.now(), role: 'user', content: text }])
    try {
      await sendSessionMessage(sessionId, text)
      loadMessages(sessionId, true)
    } catch (err) {
      setSending(false)
      message.error(err instanceof Error ? err.message : '发送失败')
    }
  }

  const prefill = () => {
    if (!run) return ''
    const cause = typeof run.cause === 'string' ? run.cause : run.cause ? JSON.stringify(run.cause) : ''
    const tail = cause ? `（当前结论：${run.conclusion || ''}；原因：${cause.slice(0, 120)}）` : ''
    return `关于「${run.title}」${tail}我想追问：`
  }

  return (
    <Drawer
      title={run ? `追问 · Run #${run.id}` : '追问'}
      open={open}
      onClose={onClose}
      width={isMobile ? '100vw' : 560}
      destroyOnClose
      styles={{ body: { display: 'flex', flexDirection: 'column', padding: 12 } }}
    >
      {error ? <Alert type="error" showIcon message={error} style={{ marginBottom: 8 }} /> : null}
      <div style={{ flex: 1, overflow: 'auto', paddingRight: 4 }}>
        {loading && !messages.length ? (
          <div style={{ textAlign: 'center', padding: 32 }}><Spin /></div>
        ) : !messages.length ? (
          <Empty description="还没有追问记录，直接在下方输入" />
        ) : (
          messages.map((m) => {
            if (m.role === 'tool') {
              return (
                <div key={m.id} style={{ margin: '6px 0', textAlign: 'center' }}>
                  <Tag color="default">工具 {m.tool_name || ''}</Tag>
                </div>
              )
            }
            const mine = m.role === 'user'
            return (
              <div key={m.id} style={{ display: 'flex', justifyContent: mine ? 'flex-end' : 'flex-start', margin: '8px 0' }}>
                <div
                  style={{
                    maxWidth: '86%', padding: '8px 12px', borderRadius: 8,
                    background: mine ? '#e6f4ff' : 'var(--bg-soft)',
                    border: '1px solid ' + (mine ? '#91caff' : 'var(--line)'),
                    whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                  }}
                >
                  {m.content || ''}
                  <div style={{ fontSize: 11, color: 'rgba(0,0,0,0.35)', marginTop: 4, textAlign: 'right' }}>
                    {fmtTime(m.created_at)}
                  </div>
                </div>
              </div>
            )
          })
        )}
        {sending ? <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>AI 正在分析…</div> : null}
        <div ref={bottomRef} />
      </div>
      <Space.Compact style={{ width: '100%', marginTop: 8 }}>
        <Input.TextArea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={prefill() || '继续追问…'}
          autoSize={{ minRows: 2, maxRows: 5 }}
          onPressEnter={(e) => {
            if (!e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
        />
        <Button type="primary" icon={<SendOutlined />} loading={sending} onClick={send} disabled={!sessionId}>
          发送
        </Button>
      </Space.Compact>
    </Drawer>
  )
}
