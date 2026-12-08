// 审批统一入口（阶段 A-1）：审批中心 / 执行明细 / 自愈规则 / 审批流程 / 决策策略
// 规则类配置仅管理员可见；普通用户只看审批与执行记录
import { Tabs } from 'antd'
import { useSearchParams } from 'react-router-dom'
import ApprovalCenter from './ApprovalCenter'
import ExecutionsPage from './ExecutionsPage'
import SelfHealRules from './SelfHealRules'
import ApprovalFlows from './ApprovalFlows'
import DecisionPolicies from './DecisionPolicies'
import { isAdmin } from '../utils/auth'

const ALL_TABS = ['center', 'executions', 'rules', 'flows', 'decision'] as const
type TabKey = typeof ALL_TABS[number]

export default function ApprovalHub() {
  const [sp, setSp] = useSearchParams()
  const admin = isAdmin()
  const allowed: TabKey[] = admin ? [...ALL_TABS] : ['center', 'executions']
  const raw = sp.get('tab') as TabKey | null
  const active: TabKey = raw && allowed.includes(raw) ? raw : 'center'

  const items = [
    { key: 'center', label: '审批中心', children: <ApprovalCenter /> },
    { key: 'executions', label: '执行明细', children: <ExecutionsPage /> },
    ...(admin ? [
      { key: 'rules', label: '自愈规则', children: <SelfHealRules /> },
      { key: 'flows', label: '审批流程', children: <ApprovalFlows /> },
      { key: 'decision', label: '决策策略', children: <DecisionPolicies /> },
    ] : []),
  ]

  return (
    <>
      <div style={{ marginBottom: 8, color: '#8c8c8c', fontSize: 12 }}>
        <b>审批中心</b>=待办与历史审批；<b>执行明细</b>=审批通过后的执行步骤与结果
        {admin ? <>；<b>自愈规则/审批流程/决策策略</b>=审批与自动处理的规则配置</> : null}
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
