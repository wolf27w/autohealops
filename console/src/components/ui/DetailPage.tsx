// 详情页模板：统一页头（PageHeader）+ 状态标签 + 右侧操作 + 返回 + Tabs 内容容器
// 视觉约定：颜色全部取 theme token / 零阴影 / 1px 细线分隔；内容由各 Tab 自行组织 Card
import type { ReactNode } from 'react'
import { Tabs, theme } from 'antd'
import PageHeader from './PageHeader'

export interface DetailPageTab {
  key: string
  label: ReactNode
  children?: ReactNode
}

export interface DetailPageProps {
  title: ReactNode
  subtitle?: ReactNode
  /** 标题右侧状态标签，如「运行中」「待审批」 */
  status?: ReactNode
  /** 状态标签颜色，缺省由 PageHeader 决定 */
  statusColor?: string
  /** 页头右侧操作区（按钮 / 下拉等） */
  extra?: ReactNode
  /** 返回入口，透传给 PageHeader */
  back?: {
    label: string
    onClick: () => void
  }
  /** Tab 列表；不传或为空时直接渲染 children */
  tabs?: DetailPageTab[]
  children?: ReactNode
}

export default function DetailPage({
  title,
  subtitle,
  status,
  statusColor,
  extra,
  back,
  tabs,
  children,
}: DetailPageProps) {
  const { token } = theme.useToken()
  const items = tabs?.map((tab) => ({
    key: tab.key,
    label: tab.label,
    children: tab.children,
  }))

  return (
    <div style={{ color: token.colorText, minWidth: 0 }}>
      <PageHeader
        title={title}
        subtitle={subtitle}
        roleTag={status ? { label: status, color: statusColor } : undefined}
        extra={extra}
        back={back}
      />

      <div style={{ minWidth: 0 }}>
        {items && items.length > 0 ? (
          <Tabs items={items} destroyInactiveTabPane={false} />
        ) : (
          children
        )}
      </div>
    </div>
  )
}
