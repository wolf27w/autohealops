// 日志查询：按日志源 / 命名空间 / Pod / 关键词检索 ES 日志，逐行展示并支持复制、下载
import { useEffect, useMemo, useState } from 'react'
import {
  Alert, Button, Card, Empty, Input, Select, Space, Spin, Tag, Tooltip, message, theme,
} from 'antd'
import { CopyOutlined, DownloadOutlined, SearchOutlined } from '@ant-design/icons'
import { getLogSources, searchLogs } from '../services/api'
import type { LogSource } from '../types'

/** /logs/search 返回体（拦截器已解包 data） */
interface LogSearchResult {
  logs?: string[]
  error?: string
  source?: string
}

const TAIL_OPTIONS = [
  { value: 100, label: '100 行' },
  { value: 500, label: '500 行' },
  { value: 1000, label: '1000 行' },
]

export default function LogQuery() {
  const { token } = theme.useToken()

  const [sources, setSources] = useState<LogSource[]>([])
  const [sourceId, setSourceId] = useState<number | undefined>()
  const [namespace, setNamespace] = useState('')
  const [pod, setPod] = useState('')
  const [keyword, setKeyword] = useState('')
  const [index, setIndex] = useState('')
  const [tail, setTail] = useState(500)

  const [lines, setLines] = useState<string[]>([])
  const [sourceLabel, setSourceLabel] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [searched, setSearched] = useState(false)

  useEffect(() => {
    getLogSources()
      .then((d) => {
        const list = d || []
        setSources(list)
        const def = list.find((s) => s.is_default && s.enabled) || list.find((s) => s.enabled)
        if (def) setSourceId(def.id)
      })
      .catch(() => { /* 拦截器已提示 */ })
  }, [])

  const runSearch = async () => {
    setLoading(true)
    setError('')
    try {
      const res = (await searchLogs({
        log_source_id: sourceId,
        namespace: namespace.trim(),
        pod: pod.trim(),
        tail,
        keyword: keyword.trim(),
        index: index.trim(),
      })) as LogSearchResult
      setLines(res.logs || [])
      setSourceLabel(res.source || sources.find((s) => s.id === sourceId)?.name || '-')
      if (res.error) setError(res.error)
      setSearched(true)
    } catch (e) {
      setLines([])
      setError((e as Error).message || '查询失败')
      setSearched(true)
    } finally {
      setLoading(false)
    }
  }

  // 后端接口不带关键词参数，这里按行过滤（大小写不敏感）
  const shown = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    if (!kw) return lines
    return lines.filter((l) => l.toLowerCase().includes(kw))
  }, [lines, keyword])

  const text = useMemo(() => shown.join('\n'), [shown])

  const copyAll = async () => {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      message.success(`已复制 ${shown.length} 行`)
    } catch {
      message.error('复制失败，请手动选择文本复制')
    }
  }

  const download = () => {
    if (!text) return
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const name = `logs-${(sourceLabel || 'query').replace(/[^\w.-]+/g, '_')}-${stamp}.log`
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    URL.revokeObjectURL(url)
  }

  const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 16, fontWeight: 600 }}>日志查询</span>
        <span style={{ fontSize: 12, color: token.colorTextTertiary }}>
          Elasticsearch 数据源 · 按日志源 / 命名空间 / Pod 检索
        </span>
      </div>

      <Card size="small">
        <Space wrap size={8}>
          <span style={{ fontSize: 13, color: token.colorTextSecondary }}>日志源</span>
          <Select
            value={sourceId}
            onChange={setSourceId}
            placeholder="默认日志源"
            allowClear
            style={{ width: 200 }}
            options={sources.map((s) => ({
              value: s.id,
              label: `${s.name}${s.enabled ? '' : '（已停用）'}`,
            }))}
          />
          <span style={{ fontSize: 13, color: token.colorTextSecondary }}>命名空间</span>
          <Input
            value={namespace}
            onChange={(e) => setNamespace(e.target.value)}
            onPressEnter={runSearch}
            placeholder="如 default"
            allowClear
            style={{ width: 160 }}
          />
          <span style={{ fontSize: 13, color: token.colorTextSecondary }}>Pod</span>
          <Input
            value={pod}
            onChange={(e) => setPod(e.target.value)}
            onPressEnter={runSearch}
            placeholder="Pod 名称，支持前缀"
            allowClear
            style={{ width: 200 }}
          />
          <span style={{ fontSize: 13, color: token.colorTextSecondary }}>索引（可选）</span>
          <Input
            value={index}
            onChange={(e) => setIndex(e.target.value)}
            onPressEnter={runSearch}
            placeholder="留空=日志源默认索引，如 k8s-prod-*"
            allowClear
            style={{ width: 220 }}
          />
          <span style={{ fontSize: 13, color: token.colorTextSecondary }}>关键词</span>
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onPressEnter={runSearch}
            placeholder="按行过滤，不区分大小写"
            allowClear
            style={{ width: 220 }}
          />
          <span style={{ fontSize: 13, color: token.colorTextSecondary }}>行数</span>
          <Select value={tail} onChange={setTail} style={{ width: 110 }} options={TAIL_OPTIONS} />
          <Button type="primary" icon={<SearchOutlined />} loading={loading} onClick={runSearch}>
            查询
          </Button>
        </Space>
      </Card>

      {error && (
        <Alert
          type="error"
          showIcon
          message="查询出错"
          description={error}
          closable
          onClose={() => setError('')}
        />
      )}

      <Card
        size="small"
        title={
          <Space size={8} wrap>
            <span style={{ fontSize: 13 }}>查询结果</span>
            <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
              共 {shown.length} 行
              {keyword.trim() && lines.length !== shown.length ? ` / 原始 ${lines.length} 行` : ''}
            </Tag>
            <span style={{ fontSize: 12, color: token.colorTextTertiary }}>
              来源：{sourceLabel || '-'}
            </span>
          </Space>
        }
        extra={
          <Space size={8}>
            <Tooltip title={shown.length ? '' : '暂无可复制内容'}>
              <Button size="small" icon={<CopyOutlined />} onClick={copyAll} disabled={!shown.length}>
                复制全部
              </Button>
            </Tooltip>
            <Tooltip title={shown.length ? '' : '暂无可下载内容'}>
              <Button size="small" icon={<DownloadOutlined />} onClick={download} disabled={!shown.length}>
                下载 .log
              </Button>
            </Tooltip>
          </Space>
        }
        styles={{ body: { padding: 0 } }}
      >
        <Spin spinning={loading}>
          <div
            style={{
              minHeight: 240,
              maxHeight: 'calc(100vh - 360px)',
              overflow: 'auto',
              background: token.colorFillQuaternary,
              borderTop: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: 6,
              padding: shown.length ? '10px 12px' : 0,
            }}
          >
            {shown.length ? (
              <pre
                style={{
                  margin: 0,
                  fontFamily: mono,
                  fontSize: 12,
                  lineHeight: 1.65,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                  color: token.colorText,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {text}
              </pre>
            ) : (
              <div style={{ padding: '48px 0' }}>
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    loading
                      ? '查询中…'
                      : searched
                        ? keyword.trim()
                          ? '没有匹配关键词的日志行'
                          : '该条件下没有查询到日志'
                        : '设置筛选条件后点击「查询」'
                  }
                />
              </div>
            )}
          </div>
        </Spin>
      </Card>
    </div>
  )
}
