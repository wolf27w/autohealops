// 诊断中心统一入口：实时诊断进度 / Agent 诊断轨迹 / 对象时间线 / 诊断质量与复盘
import { Tabs, Typography } from 'antd'
import type { TabsProps } from 'antd'
import { useSearchParams } from 'react-router-dom'
import Runs from './Runs'
import AgentTrace from './AgentTrace'
import TimelinePage from './TimelinePage'
import AgentEval from './AgentEval'
import DiagnosisQuality from './DiagnosisQuality'
import { isAdmin } from '../utils/auth'
import { useProject } from '../components/ProjectContext'

const ALL_TABS = ['runs', 'trace', 'timeline', 'quality'] as const
type TabKey = typeof ALL_TABS[number]

const TAB_ALIASES: Record<string, TabKey> = {
  runs: 'runs',
  trace: 'trace',
  traces: 'trace',
  timeline: 'timeline',
  quality: 'quality',
  eval: 'quality',
}

function resolveTabKey(raw: string | null, allowed: readonly TabKey[]): TabKey {
  if (!raw) return 'runs'
  const mapped = TAB_ALIASES[raw]
  return mapped && allowed.includes(mapped) ? mapped : 'runs'
}

export default function DiagnoseInsights() {
  const [sp, setSp] = useSearchParams()
  const admin = isAdmin()
  const { viewMode } = useProject()
  if (viewMode === 'project') {
    return <Runs />
  }
  const allowed: TabKey[] = admin ? [...ALL_TABS] : ['runs', 'trace', 'timeline']
  const active: TabKey = resolveTabKey(sp.get('tab'), allowed)

  const items: TabsProps['items'] = [
    { key: 'runs', label: '实时诊断进度', children: <Runs /> },
    { key: 'trace', label: 'Agent 诊断轨迹', children: <AgentTrace /> },
    { key: 'timeline', label: '对象时间线', children: <TimelinePage /> },
    ...(admin
      ? [{
          key: 'quality',
          label: '诊断质量',
          children: (
            <Tabs
              defaultActiveKey="eval"
              items={[
                { key: 'eval', label: '质量评估与复盘', children: <AgentEval /> },
                { key: 'board', label: '质量看板', children: <DiagnosisQuality /> },
              ]}
            />
          ),
        }]
      : []),
  ]

  return (
    <div>
      <div style={{ marginBottom: 12 }}>
        <Typography.Title level={4} style={{ margin: 0 }}>
          诊断中心
        </Typography.Title>
        <div style={{ marginTop: 4, color: 'var(--faint)', fontSize: 12 }}>
          <b>实时诊断进度</b>=查看所有项目的诊断进度、结论与详情（支持手动发起）；
          <b>Agent 诊断轨迹</b>=工具调用链与耗时分析；
          <b>对象时间线</b>=告警→诊断→审批→执行的完整链路
          {admin ? (
            <>
              ；<b>诊断质量与复盘</b>=采纳率、评测与策略效果统计
            </>
          ) : null}
        </div>
      </div>
      <Tabs
        activeKey={active}
        destroyInactiveTabPane
        items={items}
        onChange={(k) => {
          const next = new URLSearchParams(sp)
          next.set('tab', k)
          setSp(next, { replace: true })
        }}
      />
    </div>
  )
}
