// R8：堡垒机 Web 终端（类 JumpServer 布局）——左栏分组树 + 主机，右侧多标签 SSH 会话
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  Button, Drawer, Empty, Input, Popconfirm, Space, Spin, Table, Tabs, Tag, Tooltip, Tree, Typography, message,
} from 'antd'
import type { TreeDataNode } from 'antd'
import {
  AuditOutlined, DeleteOutlined, FolderOpenOutlined, FolderViewOutlined, FullscreenOutlined, HistoryOutlined, ReloadOutlined, SearchOutlined,
} from '@ant-design/icons'
import { getHosts, getProjectHosts, getTerminalSecurity } from '../services/api'
import type { HostItem, TerminalSecurity } from '../services/api'
import { getHostSessions, kickHostSession } from '../services/hostConsoleApi'
import type { HostSessionItem } from '../services/hostConsoleApi'
import { isAdmin } from '../utils/auth'
import { useProject } from '../components/ProjectContext'
import HostCommandAuditDrawer from '../components/HostCommandAuditDrawer'
import TerminalWatermark from './webTerminal/TerminalWatermark'
import TerminalPane from './webTerminal/TerminalPane'
import SftpPanel from './webTerminal/SftpPanel'
import FileManagerSidebar from './webTerminal/FileManagerSidebar'

interface OpenTab { key: string; hostId: number; hostName: string; connected: boolean }

const FONT_SIZES = [12, 13, 14, 16, 18]

export default function WebTerminal({ standalone = false }: { standalone?: boolean }) {
  const { hostId } = useParams()
  const navigate = useNavigate()
  const [sp] = useSearchParams()
  const [hosts, setHosts] = useState<HostItem[]>([])
  const [keyword, setKeyword] = useState('')
  const [loading, setLoading] = useState(false)
  const [tabs, setTabs] = useState<OpenTab[]>([])
  const [activeKey, setActiveKey] = useState('')
  const [fontSize, setFontSize] = useState(13)
  const [sftpOpen, setSftpOpen] = useState(false)
  const [fmOpen, setFmOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const [sessions, setSessions] = useState<HostSessionItem[]>([])
  const [sessionBusy, setSessionBusy] = useState<number | null>(null)
  const [sessionIds, setSessionIds] = useState<Record<string, number | null>>({})
  const [termSec, setTermSec] = useState<TerminalSecurity>({ block_dangerous: true, allow_paste: true, watermark: true, no_copy: true })
  const termAreaRef = useRef<HTMLDivElement>(null)

  const admin = isAdmin()
  const { viewMode, activeProjectId } = useProject()

  const load = useCallback(async () => {
    if (viewMode === 'project' && !activeProjectId) {
      setHosts([])
      return
    }
    setLoading(true)
    try {
      if (viewMode === 'project' && activeProjectId) {
        const [hs, bindings] = await Promise.all([getHosts(), getProjectHosts(activeProjectId)])
        const allowed = new Set((bindings || []).map((b) => b.host_id))
        setHosts((hs || []).filter((h) => allowed.has(h.id)))
      } else {
        const hs = await getHosts()
        setHosts(hs || [])
      }
    } catch {
      /* 拦截器已提示 */
    } finally {
      setLoading(false)
    }
  }, [viewMode, activeProjectId])

  useEffect(() => { load() }, [load])

  // 终端安全开关：挂载时读一次（block_dangerous 由后端 WS 使用；前端只用 watermark/no_copy/allow_paste）
  useEffect(() => {
    getTerminalSecurity().then((d) => { if (d) setTermSec(d) }).catch(() => {})
  }, [])

  // 禁止复制 / 允许粘贴：在终端容器上拦截 copy/cut/contextmenu/paste（卸载时移除）
  useEffect(() => {
    const el = termAreaRef.current
    if (!el) return
    const clearClipboard = () => {
      try {
        const p = navigator.clipboard?.writeText('')
        if (p) p.catch(() => {})
      } catch { /* 静默 */ }
    }
    const onCopyCut = (e: ClipboardEvent) => {
      if (!termSec.no_copy) return
      e.preventDefault()
      e.stopPropagation()
      clearClipboard()
    }
    const onContextMenu = (e: MouseEvent) => {
      if (termSec.no_copy) e.preventDefault()
    }
    const onPaste = (e: ClipboardEvent) => {
      if (!termSec.allow_paste) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    el.addEventListener('copy', onCopyCut, true)
    el.addEventListener('cut', onCopyCut, true)
    el.addEventListener('contextmenu', onContextMenu)
    el.addEventListener('paste', onPaste, true)
    return () => {
      el.removeEventListener('copy', onCopyCut, true)
      el.removeEventListener('cut', onCopyCut, true)
      el.removeEventListener('contextmenu', onContextMenu)
      el.removeEventListener('paste', onPaste, true)
    }
  }, [termSec.no_copy, termSec.allow_paste])

  const openHost = useCallback((h: HostItem) => {
    const key = `h-${h.id}`
    setTabs((prev) => (prev.some((t) => t.key === key) ? prev : [...prev, { key, hostId: h.id, hostName: h.name, connected: false }]))
    setActiveKey(key)
    if (!standalone) navigate(`/terminal?host=${h.id}`, { replace: true })
  }, [navigate, standalone])

  // 独立整屏页支持 ?host=<id> 直达（节点管理行「终端」/旧地址重定向都走这里）
  const jumpedRef = useRef(false)
  useEffect(() => {
    if (jumpedRef.current) return
    if (!standalone) {
      if (!hostId || !hosts.length) return
      const h = hosts.find((x) => String(x.id) === String(hostId))
      if (h) { jumpedRef.current = true; openHost(h) }
      return
    }
    const hid = sp.get('host') || hostId
    if (!hid || !hosts.length) return
    const h = hosts.find((x) => String(x.id) === String(hid))
    if (!h) return
    const key = `h-${h.id}`
    jumpedRef.current = true
    setTabs((prev) => (prev.some((t) => t.key === key) ? prev : [...prev, { key, hostId: h.id, hostName: h.name, connected: false }]))
    setActiveKey(key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [standalone, hostId, hosts.length, sp])

  const closeTab = (key: string) => {
    setTabs((prev) => {
      const next = prev.filter((t) => t.key !== key)
      if (activeKey === key) setActiveKey(next.length ? next[next.length - 1].key : '')
      return next
    })
    setSessionIds((prev) => {
      const n = { ...prev }
      delete n[key]
      return n
    })
  }

  const activeTab = tabs.find((t) => t.key === activeKey)
  const activeHost = activeTab ? hosts.find((h) => h.id === activeTab.hostId) : undefined

  const visibleHosts = useMemo(() => {
    return hosts.filter((h) => {
      if (keyword) {
        const k = keyword.toLowerCase()
        if (!h.name.toLowerCase().includes(k) && !h.address.toLowerCase().includes(k)) return false
      }
      return true
    })
  }, [hosts, keyword])

  const groupedHosts = useMemo(() => {
    const map = new Map<string, HostItem[]>()
    visibleHosts.forEach((h) => {
      const gname = h.group_name || '未分组'
      if (!map.has(gname)) map.set(gname, [])
      map.get(gname)!.push(h)
    })
    return [...map.entries()]
  }, [visibleHosts])

  // 左侧「我的资产」树：我的资产 → 分组 → 资源(主机)，分组默认折叠
  const [expandedGroups, setExpandedGroups] = useState<string[]>(['assets'])
  const hostTreeData = useMemo<(TreeDataNode & { host?: HostItem })[]>(
    () => ([
      {
        key: 'assets',
        title: '我的资产',
        selectable: false,
        children: groupedHosts.map(([gname, list]) => ({
          key: `g:${gname}`,
          title: `${gname}（${list.length}）`,
          selectable: false,
          children: list.map((h) => ({ key: `h:${h.id}`, isLeaf: true, title: h.name, host: h })),
        })),
      },
    ]),
    [groupedHosts],
  )
  useEffect(() => {
    setExpandedGroups(keyword.trim() ? ['assets', ...groupedHosts.map(([g]) => `g:${g}`)] : ['assets'])
  }, [keyword, groupedHosts])

  const openHistory = async () => {
    if (!activeHost) return
    setHistoryOpen(true)
    try {
      setSessions(await getHostSessions(activeHost.id, 100))
    } catch {
      setSessions([])
    }
  }

  const refreshHistory = async () => {
    if (!activeHost) return
    try { setSessions(await getHostSessions(activeHost.id, 100)) } catch { /* ignore */ }
  }

  return (
    <div style={{ display: 'flex', height: standalone ? '100vh' : 'calc(100vh - 112px)', background: 'var(--surface)', borderRadius: 8, overflow: 'hidden' }}>
      {/* 左栏 */}
      <div style={{ width: 280, borderRight: '1px solid var(--line)', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: 8 }}>
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索主机名 / IP"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <div style={{ flex: 1, overflow: 'auto', padding: '0 8px 8px' }}>
          {loading ? <Spin style={{ margin: 20 }} /> : !groupedHosts.length ? <Empty description="无主机" style={{ marginTop: 40 }} /> : (
            <Tree
              blockNode
              treeData={hostTreeData}
              expandedKeys={expandedGroups}
              onExpand={(keys) => setExpandedGroups(keys as string[])}
              selectedKeys={activeHost ? [`h:${activeHost.id}`] : []}
              onSelect={(_k, info) => {
                const node = info.node as TreeDataNode & { host?: HostItem }
                if (node.host) openHost(node.host)
              }}
              titleRender={(node) => {
                const hn = node as TreeDataNode & { host?: HostItem }
                if (!hn.host) return <span style={{ color: 'var(--muted)' }}>{String(node.title)}</span>
                const h = hn.host
                return (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span>{h.name} - {h.address}</span>
                    <Tag color={h.status === 'online' ? 'green' : h.status === 'offline' ? 'red' : 'default'} style={{ marginInlineEnd: 0 }}>
                      {h.status === 'online' ? '在线' : h.status === 'offline' ? '离线' : '未知'}
                    </Tag>
                    {h.source === 'agent' && <Tag color="purple">agent</Tag>}
                  </span>
                )
              }}
            />
          )}
        </div>
        <div style={{ padding: 8, borderTop: '1px solid var(--line)' }}>
          <Button block icon={<ReloadOutlined />} onClick={load}>刷新主机</Button>
        </div>
      </div>

      {/* 右侧终端区 */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <Space style={{ padding: '8px 12px', borderBottom: '1px solid var(--line)', flexWrap: 'wrap' }}>
          <Typography.Text strong>Web 终端</Typography.Text>
          {activeHost && (
            <>
              <Tag>{activeHost.name}</Tag>
              <Typography.Text type="secondary">{activeHost.address}</Typography.Text>
            </>
          )}
          <span style={{ flex: 1 }} />
          <Space size={4}>
            <Button size="small" icon={<HistoryOutlined />} disabled={!activeHost} onClick={openHistory}>会话历史</Button>
            <Button size="small" icon={<FolderOpenOutlined />} disabled={!activeHost} onClick={() => setSftpOpen(true)}>文件传输</Button>
            <Button size="small" type={fmOpen ? 'primary' : 'default'} icon={<FolderViewOutlined />} disabled={!activeHost} onClick={() => setFmOpen((v) => !v)}>文件管理</Button>
            <Button size="small" icon={<AuditOutlined />} disabled={!activeHost} onClick={() => setAuditOpen(true)}>审计</Button>
            <Button
              size="small"
              icon={<FullscreenOutlined />}
              onClick={() => {
                const el = document.documentElement
                if (!document.fullscreenElement) el.requestFullscreen?.()
                else document.exitFullscreen?.()
              }}
            >全屏</Button>
            <Space.Compact>
              {FONT_SIZES.map((s) => (
                <Button key={s} size="small" type={fontSize === s ? 'primary' : 'default'} onClick={() => setFontSize(s)}>{s}</Button>
              ))}
            </Space.Compact>
          </Space>
        </Space>

        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'row' }}>
          <div ref={termAreaRef} style={{ flex: 1, minWidth: 0, position: 'relative', overflow: 'hidden' }}>
          {!tabs.length ? (
            <Empty style={{ marginTop: 80 }} description="从左侧选择主机开始会话（每个标签 = 一条独立 SSH 连接）" />
          ) : (
            <Tabs
              type="editable-card"
              hideAdd
              activeKey={activeKey}
              onChange={setActiveKey}
              onEdit={(key, action) => { if (action === 'remove') closeTab(String(key)) }}
              style={{ height: '100%' }}
              tabBarStyle={{ marginBottom: 0 }}
              items={tabs.map((t) => ({
                key: t.key,
                label: <span>{t.hostName}{t.connected ? ' ●' : ''}</span>,
                children: (() => {
                  const h = hosts.find((x) => x.id === t.hostId)
                  if (!h) return <Empty description="主机已删除" />
                  return (
                    <div style={{ display: activeKey === t.key ? 'block' : 'none', height: 'calc(100vh - 210px)' }}>
                      <TerminalPane
                        host={h}
                        fontSize={fontSize}
                        onStatus={(c) => setTabs((prev) => prev.map((x) => (x.key === t.key ? { ...x, connected: c } : x)))}
                        onSessionId={(sid) => setSessionIds((prev) => ({ ...prev, [t.key]: sid }))}
                      />
                    </div>
                  )
                })(),
              }))}
            />
          )}
          {termSec.watermark && <TerminalWatermark hostName={activeHost?.name || ''} />}
          </div>
          {fmOpen && activeHost && <FileManagerSidebar key={activeHost.id} host={activeHost} onClose={() => setFmOpen(false)} />}
        </div>
      </div>

      <Drawer title={`文件传输 · ${activeHost?.name || ''}`} width={620} open={sftpOpen} onClose={() => setSftpOpen(false)} destroyOnClose>
        {activeHost ? <SftpPanel host={activeHost} /> : <Empty />}
      </Drawer>

      <HostCommandAuditDrawer open={auditOpen} hostId={activeHost?.id ?? null} onClose={() => setAuditOpen(false)} />

      <Drawer
        title={`会话历史 · ${activeHost?.name || ''}`}
        width={760}
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        extra={<Button size="small" onClick={refreshHistory}>刷新</Button>}
      >
        <Table<HostSessionItem>
          size="small"
          rowKey="id"
          dataSource={sessions}
          pagination={{ pageSize: 10 }}
          columns={[
            { title: '#', dataIndex: 'id', width: 60 },
            { title: '用户', dataIndex: 'username', width: 100 },
            { title: '来源 IP', dataIndex: 'source_ip', width: 130 },
            { title: '开始时间', dataIndex: 'started_at', width: 170 },
            { title: '时长', dataIndex: 'duration_sec', width: 80, render: (v: number) => `${v}s` },
            {
              title: '状态', dataIndex: 'status', width: 110,
              render: (v: string, r) => (
                <Space size={4}>
                  <Tag color={r.active ? 'green' : v === 'closed' ? 'default' : v === 'error' ? 'red' : 'orange'}>
                    {r.active ? '进行中' : v}
                  </Tag>
                  {r.close_reason && <Tooltip title={r.close_reason}><Typography.Text type="secondary" style={{ fontSize: 12 }}>{r.close_reason}</Typography.Text></Tooltip>}
                </Space>
              ),
            },
            {
              title: '操作', width: 150,
              render: (_: unknown, r) => (
                <Space size={4}>
                  {r.recorded && !r.active && (
                    <Button size="small" type="link" onClick={() => navigate(`/host-sessions/${r.id}/replay`)}>回放</Button>
                  )}
                  {r.active && admin && (
                    <Popconfirm title="强制下线该会话？" onConfirm={async () => {
                      setSessionBusy(r.id)
                      try { await kickHostSession(r.id); message.success('已踢下线'); refreshHistory() } catch (e) { message.error((e as Error).message) } finally { setSessionBusy(null) }
                    }}>
                      <Button size="small" danger type="link" loading={sessionBusy === r.id} icon={<DeleteOutlined />}>踢下线</Button>
                    </Popconfirm>
                  )}
                </Space>
              ),
            },
          ]}
        />
        {activeTab && sessionIds[activeTab.key] && (
          <Typography.Text type="secondary">当前标签会话 #{sessionIds[activeTab.key]}</Typography.Text>
        )}
      </Drawer>
    </div>
  )
}
