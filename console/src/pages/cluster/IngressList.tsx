// 应用路由列表页（Ingress）：列对齐 KubeSphere 3.4.1（名称 / 网关地址 / 项目 / 创建时间）
// 行操作：编辑信息 / 编辑 YAML / 编辑路由规则 / 编辑注解 / 编辑 TLS（我们追加）/ 删除（置底）
import { useEffect, useState } from 'react'
import { Card, Table, Button, Dropdown, Modal, message, Select, Space, Tag } from 'antd'
import { MoreOutlined } from '@ant-design/icons'
import api, { getMiscResources, deleteObject } from '../../services/api'
import { useClusterNamespace, NS_ALL, nsParam } from './NamespaceContext'
import { useProject } from '../../components/ProjectContext'
import ConfigObjectYamlModal, { type ConfigObjectTarget } from '../../components/ConfigObjectYamlModal'
import IngressSettingsModal from '../../components/IngressSettingsModal'
import ObjectMetaModal from '../../components/ObjectMetaModal'

interface MiscRow { namespace: string; name: string; [key: string]: unknown }
interface MiscData {
  services: MiscRow[]
  ingresses: MiscRow[]
  configmaps: MiscRow[]
  secrets: MiscRow[]
  pvcs: MiscRow[]
}

function extractIngressUrl(r: MiscRow): { host: string; url: string } | null {
  let host = ''
  if (Array.isArray(r.hosts) && r.hosts.length > 0) host = String(r.hosts[0] || '').trim()
  else if (typeof r.hosts === 'string' && r.hosts.trim()) host = r.hosts.split(',')[0].trim()
  else if (typeof r.host === 'string' && r.host.trim()) host = r.host.trim()
  else if (typeof r.address === 'string' && r.address.trim()) host = r.address.split(',')[0].trim()
  if (!host || host === '-') return null
  if (/^https?:\/\//i.test(host)) return { host: host.replace(/^https?:\/\//i, ''), url: host }
  const hasTls = Boolean(r.tls && (!Array.isArray(r.tls) || r.tls.length > 0))
  return { host, url: `${hasTls ? 'https' : 'http'}://${host}` }
}

const fmt = (v?: unknown) => (v ? String(v).slice(0, 19).replace('T', ' ') : '-')

export default function IngressList({ clusterId }: { clusterId: number }) {
  const { viewMode } = useProject()
  const isProjectView = viewMode === 'project'
  const { ns, setNs, namespaces, loading: nsLoading } = useClusterNamespace()
  const [misc, setMisc] = useState<MiscData>({ services: [], ingresses: [], configmaps: [], secrets: [], pvcs: [] })
  const [loading, setLoading] = useState(false)
  const [proxyTargets, setProxyTargets] = useState<Array<{ key: string; name?: string; target_url?: string; host_header?: string }>>([])

  useEffect(() => {
    api.get(`/web-proxy/${clusterId}/targets`)
      .then((res) => {
        const list = (res as unknown as Array<{ key: string; name?: string; target_url?: string; host_header?: string }>) || []
        setProxyTargets(Array.isArray(list) ? list : [])
      })
      .catch(() => setProxyTargets([]))
  }, [clusterId])
  const [yamlObj, setYamlObj] = useState<ConfigObjectTarget | null>(null)
  const [infoObj, setInfoObj] = useState<ConfigObjectTarget | null>(null)
  const [ingObj, setIngObj] = useState<ConfigObjectTarget | null>(null)
  const [ingMode, setIngMode] = useState<'rules' | 'annotations' | 'tls'>('rules')

  const load = () => {
    setLoading(true)
    getMiscResources(clusterId, nsParam(ns))
      .then((d) => setMisc(d as unknown as MiscData))
      .catch(() => setMisc({ services: [], ingresses: [], configmaps: [], secrets: [], pvcs: [] }))
      .finally(() => setLoading(false))
  }
  useEffect(() => { load() }, [clusterId, ns]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleDelete = (nsName: string, name: string) => {
    Modal.confirm({
      title: `删除路由 ${name}？`,
      content: '删除路由后，对应域名/路径的入口将失效。',
      okText: '确认删除',
      okButtonProps: { danger: true },
      onOk: () => deleteObject(clusterId, 'ingress', nsName, name)
        .then(() => { message.success('已删除'); load() })
        .catch(() => message.error('删除失败')),
    })
  }

  const dropdown = (r: MiscRow) => (
    <Dropdown trigger={['click']} menu={{
      items: [
        { key: 'info', label: '编辑信息' },
        { key: 'yaml', label: '编辑 YAML' },
        { key: 'rules', label: '编辑路由规则' },
        { key: 'annotations', label: '编辑注解' },
        { key: 'tls', label: '编辑 TLS' },   // 我们追加的入口（KubeSphere 没有，功能不砍）
        { type: 'divider' as const },
        { key: 'delete', label: '删除', danger: true },
      ],
      onClick: ({ key }) => {
        const t = { clusterId, kind: 'ingress', namespace: r.namespace, name: r.name }
        if (key === 'info') setInfoObj(t)
        else if (key === 'yaml') setYamlObj(t)
        else if (key === 'rules') { setIngMode('rules'); setIngObj(t) }
        else if (key === 'annotations') { setIngMode('annotations'); setIngObj(t) }
        else if (key === 'tls') { setIngMode('tls'); setIngObj(t) }
        else if (key === 'delete') handleDelete(r.namespace, r.name)
      },
    }}>
      <Button size="small" type="link"><MoreOutlined /></Button>
    </Dropdown>
  )

  const columns = [
    {
      title: '名称', dataIndex: 'name',
      render: (v: string, r: MiscRow) => {
        const link = extractIngressUrl(r)
        if (!link) return v
        const hostLower = link.host.toLowerCase()
        const matched = proxyTargets.find((t) => {
          const hh = (t.host_header || '').toLowerCase()
          const tu = (t.target_url || '').toLowerCase()
          return (hh && hh === hostLower) || (tu && tu.includes(hostLower)) || t.key.toLowerCase() === v.toLowerCase()
        })
        const token = (() => { try { return localStorage.getItem('token') || '' } catch { return '' } })()
        const href = matched
          ? `/api/v1/web-proxy/${clusterId}/open/${encodeURIComponent(matched.key)}${token ? `?token=${encodeURIComponent(token)}` : ''}`
          : link.url
        return (
          <div>
            <Space size={6}>
              <a href={href} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 500 }}>
                {v}
              </a>
              {matched && <Tag color="green" style={{ margin: 0 }}>Agent代理</Tag>}
            </Space>
            <div style={{ fontSize: 12, color: 'var(--faint)' }}>{link.host}</div>
          </div>
        )
      },
    },
    { title: '网关地址', dataIndex: 'address', render: (v: string) => v || '-' },
    { title: '项目', dataIndex: 'namespace', width: 180 },
    { title: '创建时间', key: 'created_at', dataIndex: 'created_at', width: 170, render: fmt },
    ...(!isProjectView ? [{ title: '操作', width: 70, render: (_: unknown, r: MiscRow) => dropdown(r) }] : []),
  ]

  return (
    <div>
      <Card size="small">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <Space size={8}>
            <span style={{ color: '#8aa196', fontSize: 12 }}>命名空间</span>
            <Select
              size="small"
              style={{ width: 200 }}
              value={ns}
              onChange={(v) => setNs(v as string)}
              showSearch
              optionFilterProp="label"
              loading={nsLoading}
              options={[
                { value: NS_ALL, label: '全部命名空间' },
                ...namespaces.map((n) => ({ value: n, label: n })),
              ]}
            />
          </Space>
          {!isProjectView && (
            <Button type="primary" size="small"
              onClick={() => { setIngMode('rules'); setIngObj({ clusterId, kind: 'ingress', namespace: ns === NS_ALL ? 'default' : ns, name: '', create: true }) }}>
              创建路由
            </Button>
          )}
        </div>
        <Table
          rowKey={(r) => `${r.namespace}-${r.name}`}
          size="small"
          loading={loading}
          dataSource={misc.ingresses}
          columns={columns}
          pagination={{ pageSize: 20, showSizeChanger: true, pageSizeOptions: ['10', '20', '50', '100'], showTotal: (t: number) => `共 ${t} 条`, size: 'small' }}
          locale={{ emptyText: '无 Ingress' }}
        />
      </Card>

      {!isProjectView && (
        <>
          <ConfigObjectYamlModal target={yamlObj} onClose={() => setYamlObj(null)} onSaved={load} />
          <ObjectMetaModal open={!!infoObj} clusterId={clusterId} kind="ingress" namespace={infoObj?.namespace ?? ''} name={infoObj?.name ?? ''} onClose={() => setInfoObj(null)} onSaved={load} />
          <IngressSettingsModal target={ingObj} mode={ingMode} onClose={() => setIngObj(null)} onSaved={load} />
        </>
      )}
    </div>
  )
}
