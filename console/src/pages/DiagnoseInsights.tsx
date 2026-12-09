// 诊断分析统一入口：诊断结果 / Agent 轨迹 / 诊断质量 / 对象时间线
// 诊断结果 = 所有 Run（告警自动 + 巡检 + 手动）；手动发起诊断也在这里
import { Tabs } from 'antd'
import { useSearchParams } from 'react-router-dom'
import AgentTrace from './AgentTrace'
import AgentEval from './AgentEval'
import TimelinePage from './TimelinePage'
import Runs from './Runs'
import { isAdmin } from '../utils/auth'

const ALL_TABS = ['runs', 'traces', 'eval', 'timeline'] as const
type TabKey = typeof ALL_TABS[number]

export default function DiagnoseInsights() {
  const [sp, setSp] = useSearchParams()
  const admin = isAdmin()
  const allowed: TabKey[] = admin ? [...ALL_TABS] : ['runs', 'traces', 'timeline']
  const raw = sp.get('tab') as TabKey | null
  const active: TabKey = raw && allowed.includes(raw) ? raw : 'runs'

  const items = [
    { key: 'runs', label: '诊断过程', children: <Runs /> },
    { key: 'traces', label: 'Agent 轨迹', children: <AgentTrace /> },
    ...(admin ? [{ key: 'eval', label: '诊断质量', children: <AgentEval /> }] : []),
    { key: 'timeline', label: '对象时间线', children: <TimelinePage /> },
  ]
  return (
    <>
      <div style={{ marginBottom: 8, color: '#8c8c8c', fontSize: 12 }}>
        <b>诊断过程</b>=所有诊断任务从异常到分析结果的完整过程（可手动发起）；<b>Agent 轨迹</b>=工具调用链与耗时；
        <b>对象时间线</b>=告警→诊断→审批→执行的完整链路
        {admin ? <>；<b>诊断质量</b>=采纳率与有效性统计</> : null}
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
    </>
  )
}
