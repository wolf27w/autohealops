// 实时日志跟随弹窗（P1-R5）：浏览器 ↔ api-server(WS) ↔ executor 日志流 HTTP（apiserver follow）
import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal, Space, Input, Button, Select, Switch, message, Divider } from 'antd'
import { ClearOutlined, VerticalAlignBottomOutlined, DownloadOutlined } from '@ant-design/icons'
import { getPodContainers, downloadPodLogs, listPodFiles, readPodFile } from '../services/api'

interface LogPod { clusterId: number; namespace: string; name: string }
interface Props { pod: LogPod | null; onClose: () => void }
interface LogRow { container: string; line: string }

// 默认（暂停态）取最近 200 行、不限时间；点「实时日志」才切到 2 分钟增量跟随。
// 2026-11-23 修复：原默认 since_seconds=120 对「2 分钟内无输出」的服务返回 0 字节，
// 弹窗会一直卡在「等待日志…」，看起来像日志功能坏了。
const DEFAULT_TAIL = 200
const LIVE_WINDOW_SECONDS = 120

async function fetchWsTicket(): Promise<string> {
  const token = localStorage.getItem('token') || ''
  const resp = await fetch('/api/v1/auth/ws-ticket', {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  const body = await resp.json().catch(() => null)
  if (!resp.ok || body?.code !== 200 || !body?.data?.ticket) {
    throw new Error(body?.message || '获取实时日志票据失败')
  }
  return body.data.ticket
}

function buildWsUrl(clusterId: number, ns: string, pod: string, container: string, follow: boolean,
  previous: boolean, sinceSeconds: number, tail: number, ticket: string) {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const p = new URLSearchParams({
    ticket, container, follow: String(follow), previous: String(previous), tail: String(tail),
  })
  if (sinceSeconds > 0) p.set('since_seconds', String(sinceSeconds))
  return `${proto}//${window.location.host}/api/v1/logs/ws/clusters/${clusterId}/namespaces/${ns}/pods/${pod}/logs?${p.toString()}`
}

const MAX_LINES = 5000

// 多容器 Pod（应用 + filebeat 等 sidecar）必须指定容器才能取日志；
// 默认选第一个非 sidecar，避免后端报 "a container name must be specified"。
const SIDECAR_NAMES = ['filebeat', 'fluent-bit', 'fluentd', 'logstash', 'istio-proxy', 'envoy',
  'linkerd-proxy', 'sidecar', 'logtail', 'vector']
function pickDefaultContainer(list: string[]): string {
  return list.find((c) => !SIDECAR_NAMES.includes(c.toLowerCase())) || list[0] || ''
}

// 容器前缀配色（与工作负载聚合日志 pod 配色同一思路：名字哈希 → 调色板）
const PALETTE = ['#4ec9b0', '#569cd6', '#dcdcaa', '#c586c0', '#ce9178', '#9cdcfe', '#b5cea8', '#e5c07b', '#f44747', '#7fdbca']
function containerColor(name: string): string {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0
  return PALETTE[h % PALETTE.length]
}

async function gzipBlob(text: string): Promise<Blob> {
  const input = new Blob([text]).stream()
  const compressed = input.pipeThrough(new CompressionStream('gzip'))
  return new Response(compressed).blob()
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
}

export default function PodLogStreamModal({ pod, onClose }: Props) {
  const [containers, setContainers] = useState<string[]>([])
  // 2026-11-26：容器列表是否已按当前 Pod 拉取完成——未完成前不建连，
  // 避免重开弹窗时先拿上一次的旧容器列表连一次、列表回填后又连一次（双连）。
  const [containersReady, setContainersReady] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  // 2026-11-23 老板反馈：改成单一开关——开=实时跟随，关=停止（显示最近 200 行）
  const [live, setLive] = useState(false)
  const [previous, setPrevious] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [rows, setRows] = useState<LogRow[]>([])
  const [connected, setConnected] = useState(false)
  const [autoScroll, setAutoScroll] = useState(true)
  const wsMapRef = useRef<Map<string, WebSocket>>(new Map())
  const boxRef = useRef<HTMLPreElement>(null)
  const bufRef = useRef<Map<string, string>>(new Map())       // 每容器未完成行的缓冲
  // 2026-11-23：实时续接用的去重集合（开实时时用屏幕已有行初始化，只追加"末位之后"的新行）
  const seenRef = useRef<Set<string>>(new Set())
  const livePrevRef = useRef(false)
  const openCountRef = useRef(0)

  // 容器内日志文件（只读下载）——2026-12-03 从被 R54 删除的 ServiceDetail 抽屉恢复
  const [dirPath, setDirPath] = useState('/var/log')
  const [filePath, setFilePath] = useState('')
  const [dirEntries, setDirEntries] = useState<Array<{ name: string; size: string | number; is_dir: boolean; raw: string }>>([])
  const [listing, setListing] = useState(false)
  const [downloading, setDownloading] = useState(false)

  // 留空 = 全部容器
  const effectiveContainers = useMemo(
    () => (selected.length ? selected : containers),
    [selected, containers],
  )

  const closeAllWs = () => {
    wsMapRef.current.forEach((w) => { w.onclose = null; w.onerror = null; try { w.close() } catch { /* ignore */ } })
    wsMapRef.current.clear()
    openCountRef.current = 0
    setConnected(false)
  }

  const appendContainerText = (c: string, text: string, dedupe = false) => {
    const prev = bufRef.current.get(c) || ''
    const arr = (prev + text).split('\n')
    bufRef.current.set(c, arr.pop() || '')
    let lines = arr
    if (dedupe) {
      const fresh: string[] = []
      for (const ln of lines) {
        const key = c + '|' + ln
        if (seenRef.current.has(key)) continue
        seenRef.current.add(key)
        fresh.push(ln)
      }
      if (seenRef.current.size > 20000) seenRef.current = new Set()  // 兜底防无限增长
      lines = fresh
    }
    if (!lines.length) return
    const newRows: LogRow[] = lines.map((line) => ({ container: c, line }))
    setRows((r) => { const n = [...r, ...newRows]; return n.length > MAX_LINES ? n.slice(n.length - MAX_LINES) : n })
  }

  const connect = async (preserve = false) => {
    if (!pod) return
    let ticket = ''
    try {
      ticket = await fetchWsTicket()
    } catch (e) {
      message.error(e instanceof Error ? e.message : '获取实时日志票据失败')
      return
    }
    closeAllWs()
    if (preserve) {
      // 实时续接：保留现有内容，把它记为"已见过"，后续只追加末位之后的新行
      seenRef.current = new Set(rows.map((r) => r.container + '|' + r.line))
      bufRef.current.clear()
    } else {
      setRows([])
      bufRef.current.clear()
      seenRef.current = new Set()
    }
    const targets = effectiveContainers
    for (const c of targets) {
      const ws = new WebSocket(buildWsUrl(
        pod.clusterId, pod.namespace, pod.name, c, live, previous,
        live ? LIVE_WINDOW_SECONDS : 0, DEFAULT_TAIL, ticket,
      ))
      wsMapRef.current.set(c, ws)
      ws.onopen = () => { openCountRef.current++; setConnected(true) }
      ws.onclose = () => {
        wsMapRef.current.delete(c)
        openCountRef.current = Math.max(0, openCountRef.current - 1)
        if (openCountRef.current === 0) setConnected(false)
      }
      ws.onerror = () => { /* 断连由 onclose 兜底 */ }
      ws.onmessage = (ev) => {
        const text = typeof ev.data === 'string' ? ev.data : ''
        if (!text) return
        if (text.startsWith('{"type"')) {
          try {
            const j = JSON.parse(text)
            if (j.message) {
              // info = 服务端提示（如「该范围无日志」），error = 真实错误
              const errText = j.type === 'info' ? `— ${j.message}\n` : `[错误] ${j.message}\n`
              appendContainerText(c, errText)
            }
          } catch { /* ignore */ }
          return
        }
        appendContainerText(c, text, live)
      }
    }
  }

  useEffect(() => {
    if (!pod) return
    setContainers([]); setSelected([]); setRows([]); setKeyword(''); bufRef.current.clear()
    setContainersReady(false)
    getPodContainers(pod.clusterId, pod.namespace, pod.name)
      .then((d) => {
        const list = (d as unknown as { containers?: string[] }).containers || []
        setContainers(list)
        const def = pickDefaultContainer(list)
        setSelected(def ? [def] : [])
        setContainersReady(true)
      }).catch(() => { setContainersReady(true) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pod])

  // 2026-11-23 老板口径：开关与「看一段/实时」一一对应——
  // 打开=实时跟随；关闭=重新拉一段（最近 200 行快照）。
  // A: Pod / 容器 / 重启前 变化 → 按当前状态重建（快照或实时）
  useEffect(() => {
    if (!pod || !containersReady || !effectiveContainers.length) return
    connect(false)
    return () => closeAllWs()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pod, containersReady, effectiveContainers, previous])

  // B: 实时开关 → 开=从末位续接；关=**直接停住**（不清空、不重连、不闪）
  useEffect(() => {
    const was = livePrevRef.current
    livePrevRef.current = live
    if (was === live) return   // 首次挂载由 A 负责
    if (live) connect(true)
    else closeAllWs()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live])

  // C: 2026-11-26 老板口径：关窗 = 停实时。组件是常驻挂载的（父级只把 pod 置 null），
  // 不在这里复位的话 live 会留到下次打开，重开直接又进实时跟随（与「聚合日志」不一致）。
  // 复位后重开统一回到「最近 200 行快照、实时关闭」。
  useEffect(() => {
    if (pod) return
    closeAllWs()
    setLive(false)
    livePrevRef.current = false
    seenRef.current = new Set()
    bufRef.current.clear()
    setRows([])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pod])

  // 卸载兜底：组件被父级真正卸载时也要断流
  useEffect(() => () => closeAllWs(), [])

  useEffect(() => { if (autoScroll && boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight }, [rows, autoScroll])

  if (!pod) return null
  const multi = effectiveContainers.length > 1
  const shown = keyword ? rows.filter((r) => r.line.includes(keyword)) : rows
  const colorize = (l: string) => {
    if (/\bERROR\b/i.test(l)) return { color: '#ff7875' }
    if (/\bWARN(ING)?\b/i.test(l)) return { color: '#ffc069' }
    if (/\bINFO\b/i.test(l)) return { color: '#95de64' }
    return undefined
  }
  const download = async () => {
    if (!pod) return
    try {
      const targets = effectiveContainers
      if (targets.length === 1) {
        // 单容器：沿用原有整包 gzip 下载
        const blob = await downloadPodLogs(pod.clusterId, pod.namespace, pod.name, { container: targets[0], previous, all: true })
        saveBlob(blob, `${pod.namespace}_${pod.name}.log.gz`)
      } else {
        // 多容器：逐容器取纯文本，按 [容器名] 分段拼接后再客户端 gzip
        const parts: string[] = []
        for (const c of targets) {
          const blob = await downloadPodLogs(pod.clusterId, pod.namespace, pod.name, { container: c, gzip: 0 })
          const text = await blob.text()
          parts.push(`========== [${c}] ==========\n${text.replace(/\n+$/, '')}`)
        }
        const gz = await gzipBlob(parts.join('\n') + '\n')
        saveBlob(gz, `${pod.namespace}_${pod.name}.log.gz`)
      }
    } catch (e) { message.error(String((e as Error)?.message || e)) }
  }

  // 文件下载目标容器：多选时取第一个；未选时取默认非 sidecar 容器
  const fileContainer = selected.length ? selected[0] : pickDefaultContainer(containers)
  const fmtSize = (b: number) => b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(2)} MB` : b >= 1024 ? `${(b / 1024).toFixed(1)} KB` : `${b} B`
  const saveText = (name: string, text: string) => {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url)
  }
  const doListDir = async () => {
    if (!pod) return
    if (!fileContainer) { message.warning('请先选择容器'); return }
    setListing(true)
    try {
      const d = await listPodFiles(pod.clusterId, pod.namespace, pod.name, dirPath, fileContainer) as unknown as {
        dir?: string; entries?: Array<{ name: string; size: string | number; is_dir: boolean; raw: string }>
      }
      setDirEntries(d?.entries || [])
      if (!(d?.entries || []).length) message.info('该目录下没有可列出的文件（或容器内无 ls 命令）')
    } catch { /* 拦截器已提示 */ } finally { setListing(false) }
  }
  const doDownloadFile = async () => {
    if (!pod) return
    if (!fileContainer) { message.warning('请先选择容器'); return }
    if (!filePath.trim()) { message.warning('请填写容器内文件路径'); return }
    setDownloading(true)
    try {
      const d = await readPodFile(pod.clusterId, pod.namespace, pod.name, filePath.trim(), fileContainer) as unknown as {
        content?: string; filename?: string; size?: number; truncated?: boolean
      }
      saveText(d?.filename || 'download.log', d?.content || '')
      message.success(`已下载 ${d?.filename || ''}${d?.truncated ? `（文件 ${fmtSize(Number(d?.size) || 0)}，仅取末尾 5MB）` : ''}`)
    } catch { /* 拦截器已提示 */ } finally { setDownloading(false) }
  }
  return (
    <Modal open maskClosable={false} title={<Space>实时日志：{pod.name}
      <span style={{ color: connected ? '#52c41a' : '#bfbfbf', fontSize: 12 }}>
        ● {live ? (connected ? '实时' : '连接中…') : '已暂停'}
      </span>
    </Space>} footer={null} onCancel={onClose} width={1000} destroyOnHidden>
      <Space wrap style={{ marginBottom: 8 }}>
        <Select mode="multiple" style={{ width: 240 }} allowClear placeholder="容器(留空=全部)"
          value={selected.length ? selected : undefined}
          onChange={(v) => setSelected(v as string[])}
          options={containers.map((c) => ({ value: c, label: c }))} maxTagCount="responsive" />
        <Space size={4}><span>重启前</span><Switch checked={previous} onChange={setPrevious} /></Space>
        <Input placeholder="关键字过滤" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 150 }} allowClear />
        <Button icon={<ClearOutlined />} onClick={() => { setRows([]); bufRef.current.clear() }}>清空</Button>
        {/* 2026-11-23：实时从「实时/暂停/恢复」三按钮改为一个开关 */}
        <Space size={4}><span>实时</span><Switch checked={live} onChange={setLive} /></Space>
        <Button icon={<VerticalAlignBottomOutlined />} onClick={() => setAutoScroll((v) => !v)}>{autoScroll ? '取消贴底' : '自动贴底'}</Button>
        <Button icon={<DownloadOutlined />} onClick={download}>下载</Button>
      </Space>
      <pre ref={boxRef} style={{ maxHeight: '46vh', overflow: 'auto', background: '#1e1e1e', color: '#d4d4d4', padding: 12, fontSize: 12, whiteSpace: 'pre-wrap', margin: 0, fontFamily: 'monospace' }}>
        {shown.length === 0
          ? <span style={{ color: '#888' }}>
            {live
              ? (connected ? '(实时跟随中，等待新日志…)' : '(连接中…)')
              : '(最近 200 行内没有日志，打开「实时」可持续跟随)'}
          </span>
          : shown.map((r, i) => (
            <div key={i} style={colorize(r.line)}>
              {multi && <span style={{ color: containerColor(r.container), marginRight: 4 }}>[{r.container}]</span>}
              {r.line}
            </div>
          ))}
      </pre>

      {/* ===== 容器内日志文件（只读下载）===== */}
      <Divider orientation="left" style={{ marginTop: 12, marginBottom: 8 }}>
        容器内日志文件（只读下载）{fileContainer ? ` · 目标容器 ${fileContainer}` : ''}
      </Divider>
      <Space wrap style={{ marginBottom: 8 }}>
        <Input value={dirPath} onChange={(e) => setDirPath(e.target.value)} placeholder="/var/log"
          style={{ width: 220 }} />
        <Button onClick={doListDir} loading={listing}>列目录</Button>
        {dirEntries.length > 0 && (
          <Select
            style={{ minWidth: 280 }} placeholder="选择目录下的文件"
            value={filePath || undefined}
            onChange={(v: string) => setFilePath(v)}
            options={dirEntries.filter((x) => !x.is_dir).map((x) => ({
              value: `${dirPath.replace(/\/$/, '')}/${x.name}`, label: `${x.name}（${fmtSize(Number(x.size) || 0)}）`,
            }))}
          />
        )}
      </Space>
      <Space wrap>
        <Input value={filePath} onChange={(e) => setFilePath(e.target.value)}
          placeholder="/var/log/app.log（容器内绝对路径）" style={{ width: 320 }} />
        <Button type="primary" icon={<DownloadOutlined />} onClick={doDownloadFile} loading={downloading}>下载文件</Button>
      </Space>
      <div style={{ marginTop: 6, fontSize: 12, color: 'var(--faint)' }}>
        只读下载（执行器白名单命令 ls/tail/wc，不会修改容器）；单次最多 5MB，超出时取文件<strong>末尾</strong> 5MB。容器内无 shell 工具（如 distroless 镜像）时无法读取。
      </div>
    </Modal>
  )
}
