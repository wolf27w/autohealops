// 空态：antd Empty 封装，支持标题 / 描述 / 操作
import type { ReactNode } from 'react'
import { Empty, theme } from 'antd'

export interface EmptyStateProps {
  title?: ReactNode
  description?: ReactNode
  action?: ReactNode
}

export default function EmptyState({ title = '暂无数据', description, action }: EmptyStateProps) {
  const { token } = theme.useToken()

  return (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      imageStyle={{ marginBottom: 8 }}
      description={
        <div style={{ padding: '4px 0' }}>
          <div style={{ color: token.colorText, fontSize: 14 }}>{title}</div>
          {description ? (
            <div style={{ color: token.colorTextTertiary, fontSize: 12, marginTop: 4 }}>{description}</div>
          ) : null}
        </div>
      }
    >
      {action ? <div style={{ marginTop: 4 }}>{action}</div> : null}
    </Empty>
  )
}
