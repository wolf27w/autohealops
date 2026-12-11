// 告警处理：告警列表 / 处理记录 / 批量处理
// 风险审批与数据库审批已统一收口至「工单与审批」模块，不再在此重复展示
import { Tabs } from 'antd'
import AlertList from './AlertList'
import ProcessingRecords from './ProcessingRecords'
import BatchOperation from './BatchOperation'

export default function AlertHandling() {
  return (
    <Tabs
      defaultActiveKey="alerts"
      destroyInactiveTabPane
      items={[
        { key: 'alerts', label: '告警列表', children: <AlertList /> },
        { key: 'records', label: '处理记录', children: <ProcessingRecords /> },
        { key: 'batch', label: '批量处理', children: <BatchOperation /> },
      ]}
    />
  )
}
