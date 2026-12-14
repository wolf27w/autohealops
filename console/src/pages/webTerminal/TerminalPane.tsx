import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Modal, Tag, message } from 'antd'
import { CloseOutlined, ReloadOutlined } from '@ant-design/icons'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { fetchWsTicket } from '../../services/auth'
import type { HostItem } from '../../services/api'
import { buildHostTerminalWsUrl } from '../../services/hostConsoleApi'

function TerminalPane({ host, fontSize, onStatus, onSessionId }: {
  host: HostItem
  fontSize: number
  onStatus: (connected: boolean) => void
  onSessionId: (id: number | null) => void
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const [error, setError] = useState('')
  const [connected, setConnected] = useState(false)
  // 连接代次：重连/卸载时让旧 ws 的回调失效（dev StrictMode 会挂载两次，避免误报连接失败）
  const seqRef = useRef(0)
  const everConnectedRef = useRef(false)
  // 左下角状态条默认隐藏，鼠标靠近才显示（避免挡住终端内容）
  const [showStatus, setShowStatus] = useState(false)

  const connect = useCallback(() => {
    const term = termRef.current
    if (!term) return
    // 防重复连接：已有一条在建立/使用中就不再新建，避免服务端产生两条会话
    const prev = wsRef.current
    if (prev && (prev.readyState === WebSocket.CONNECTING || prev.readyState === WebSocket.OPEN)) {
      const sameHost = (prev as WebSocket & { __hostId?: number }).__hostId === host.id
      if (sameHost) return
      try { prev.close() } catch { /* ignore */ }
    }
    setError('')
    term.reset()
    term.writeln(`\x1b[90m正在连接 ${host.name}（${host.address}）...\x1b[0m`)
    const fit = fitRef.current
    if (fit) fit.fit()
    const cols = term.cols || 120
    const rows = term.rows || 32
    const seq = ++seqRef.current
    everConnectedRef.current = false
    const attachHandlers = (ws: WebSocket) => {
      ws.onmessage = (ev) => {
        if (seq !== seqRef.current) return
        if (typeof ev.data === 'string') {
          try {
            const msg = JSON.parse(ev.data)
            if (msg.type === 'ready') {
              everConnectedRef.current = true
              setError('')
              setConnected(true)
              onStatus(true)
              onSessionId(msg.session_id)
              term.writeln(`\x1b[32m已连接（会话 #${msg.session_id}，空闲 ${Math.round((msg.idle_timeout || 600) / 60)} 分钟超时）\x1b[0m`)
            } else if (msg.type === 'error') {
              setError(msg.message || '连接异常')
              setConnected(false)
              onStatus(false)
            } else if (msg.type === 'command_blocked') {
              // 危险命令被后端拦截：不当终端输出打印，弹窗 + toast 提示
              message.warning(`命令已被拦截：${msg.command || ''}`)
              Modal.warning({
                title: '命令已被拦截',
                content: (
                  <div style={{ lineHeight: 1.8 }}>
                    <div style={{ background: 'var(--bg-soft)', padding: '6px 10px', borderRadius: 4, fontFamily: 'Menlo, Monaco, "Courier New", monospace', fontSize: 13, wordBreak: 'break-all' }}>
                      {msg.command || '-'}
                    </div>
                    {msg.reason && <div style={{ marginTop: 8 }}><span style={{ color: 'var(--muted)' }}>原因：</span>{msg.reason}</div>}
                    <div style={{ marginTop: 8, color: 'var(--muted)' }}>如确需执行，请联系管理员或改用受控流程。</div>
                  </div>
                ),
              })
            }
          } catch { /* 非 JSON 文本当输出 */ }
          return
        }
        const buf = new Uint8Array(ev.data as ArrayBuffer)
        term.write(buf)
      }
      ws.onclose = (e) => {
        if (seq !== seqRef.current) return
        setConnected(false)
        onStatus(false)
        onSessionId(null)
        if (e.code !== 1000) term.writeln(`\r\n\x1b[33m连接已关闭（code=${e.code}${e.reason ? ' ' + e.reason : ''}）\x1b[0m`)
      }
      // 只有「从未连上」的异常才提示失败；已连上后断开由 onclose 的行内提示表达，
      // 避免出现「明明已连接却提示 WebSocket 连接失败」的误导。
      ws.onerror = () => {
        if (seq !== seqRef.current) return
        if (!everConnectedRef.current) setError('WebSocket 连接失败')
      }
    }

    // JWT 不进 URL：先换一次性 ticket，再建 WS（seq 防重，换票期间已重连/卸载则丢弃）
    fetchWsTicket()
      .then((ticket) => {
        if (seq !== seqRef.current) return
        const ws = new WebSocket(buildHostTerminalWsUrl(host.id, ticket, { cols, rows }))
        ws.binaryType = 'arraybuffer'
        ;(ws as WebSocket & { __hostId?: number }).__hostId = host.id
        wsRef.current = ws
        attachHandlers(ws)
      })
      .catch((e) => {
        if (seq !== seqRef.current) return
        setError(e instanceof Error ? e.message : '换取终端 ticket 失败')
        setConnected(false)
        onStatus(false)
      })
  }, [host, onSessionId, onStatus])

  useEffect(() => {
    const term = new Terminal({
      cursorBlink: true,
      fontSize,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      scrollback: 5000,
      theme: { background: '#1e1e1e', foreground: '#d4d4d4' },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(boxRef.current!)
    fit.fit()
    termRef.current = term
    fitRef.current = fit
    term.onData((data) => {
      const ws = wsRef.current
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(data)
    })
    term.onResize(({ cols, rows }) => {
      const ws = wsRef.current
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows }))
    })
    connect()
    const onWinResize = () => fit.fit()
    window.addEventListener('resize', onWinResize)
    return () => {
      window.removeEventListener('resize', onWinResize)
      seqRef.current++  // 让即将触发的 onerror/onclose 全部失效
      wsRef.current?.close()
      term.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (termRef.current) termRef.current.options.fontSize = fontSize
    fitRef.current?.fit()
  }, [fontSize])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {error && <Alert type="warning" showIcon message={error} style={{ margin: '8px 8px 0' }} closable onClose={() => setError('')} />}
      <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
        <div ref={boxRef} style={{ height: '100%', padding: '4px 8px', background: '#1e1e1e' }} />
        {/* 左下角隐形热区：鼠标移到这里才显示连接状态与操作，避免常驻遮挡输入 */}
        <div
          onMouseEnter={() => setShowStatus(true)}
          style={{ position: 'absolute', left: 0, bottom: 0, width: 180, height: 30, cursor: 'default' }}
        />
        <div
          onMouseLeave={() => setShowStatus(false)}
          style={{
            position: 'absolute', left: 8, bottom: 32, display: 'flex', alignItems: 'center', gap: 8,
            padding: '4px 8px', borderRadius: 6, background: 'rgba(30,30,30,.92)',
            border: '1px solid #3a3a3a', boxShadow: '0 2px 8px rgba(0,0,0,.35)',
            opacity: showStatus ? 1 : 0, pointerEvents: showStatus ? 'auto' : 'none',
            transition: 'opacity .15s ease',
          }}
        >
          <Tag color={connected ? 'green' : 'default'} style={{ marginInlineEnd: 0 }}>
            {connected ? '已连接' : '未连接'}
          </Tag>
          <Button size="small" ghost icon={<ReloadOutlined />}
            onClick={() => { wsRef.current?.close(); setTimeout(connect, 300) }}>重连</Button>
          <Button size="small" ghost icon={<CloseOutlined />} onClick={() => wsRef.current?.close()}>断开</Button>
        </div>
      </div>
    </div>
  )
}

export default TerminalPane
