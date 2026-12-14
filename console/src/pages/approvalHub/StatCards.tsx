import { Card, Col, Row, Statistic } from 'antd'
import type { KindFilter, ViewMode } from './constants'

export interface StatSummary {
  total: number
  pending: number
  done: number
  rejected: number
  approvalCount: number
  ticketCount: number
}

export default function StatCards({ stats, onNavigate }: {
  stats: StatSummary
  onNavigate: (mode: ViewMode, kind?: KindFilter) => void
}) {
  return (
    <Row gutter={12} style={{ marginBottom: 12 }}>
      <Col xs={12} sm={8} md={4}>
        <Card size="small" hoverable onClick={() => onNavigate('all', '')}>
          <Statistic title="全部单据" value={stats.total} />
        </Card>
      </Col>
      <Col xs={12} sm={8} md={4}>
        <Card size="small" hoverable onClick={() => onNavigate('pending')}>
          <Statistic title="未完成" value={stats.pending} valueStyle={{ color: '#faad14' }} />
        </Card>
      </Col>
      <Col xs={12} sm={8} md={4}>
        <Card size="small" hoverable onClick={() => onNavigate('done')}>
          <Statistic title="已完成" value={stats.done} valueStyle={{ color: '#52c41a' }} />
        </Card>
      </Col>
      <Col xs={12} sm={8} md={4}>
        <Card size="small" hoverable onClick={() => onNavigate('rejected')}>
          <Statistic title="已拒绝" value={stats.rejected} valueStyle={{ color: '#ff4d4f' }} />
        </Card>
      </Col>
      <Col xs={12} sm={8} md={4}>
        <Card size="small" hoverable onClick={() => onNavigate('all', 'approval')}>
          <Statistic title="审批单" value={stats.approvalCount} valueStyle={{ color: '#1677ff' }} />
        </Card>
      </Col>
      <Col xs={12} sm={8} md={4}>
        <Card size="small" hoverable onClick={() => onNavigate('all', 'ticket')}>
          <Statistic title="系统工单" value={stats.ticketCount} valueStyle={{ color: '#722ed1' }} />
        </Card>
      </Col>
    </Row>
  )
}
