import { Tabs } from 'antd'
import { useSearchParams } from 'react-router-dom'
import { PageHeader } from '../components/ui'
import AlertPolicies from './AlertPolicies'
import AlertSilences from './AlertSilences'

type AlertRulesTabKey = 'policies' | 'silences'

export default function AlertRulesHub() {
  const [searchParams, setSearchParams] = useSearchParams()
  const activeKey: AlertRulesTabKey =
    searchParams.get('tab') === 'silences' ? 'silences' : 'policies'

  const handleTabChange = (key: string) => {
    const next = new URLSearchParams(searchParams)
    if (key === 'silences') {
      next.set('tab', 'silences')
    } else {
      next.delete('tab')
    }
    setSearchParams(next, { replace: true })
  }

  return (
    <div>
      <PageHeader
        title="告警规则"
        subtitle="故障分类策略、容器资源阈值与告警屏蔽统一在这里维护；规则命中后按通知渠道推送"
      />
      <Tabs
        activeKey={activeKey}
        onChange={handleTabChange}
        items={[
          {
            key: 'policies',
            label: '告警策略',
            children: <AlertPolicies />,
          },
          {
            key: 'silences',
            label: '告警屏蔽',
            children: <AlertSilences />,
          },
        ]}
      />
    </div>
  )
}
