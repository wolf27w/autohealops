// 统一页头：标题 + 副标题 + 角色 Tag + 右侧操作 + 可选返回
// 视觉约定：颜色全部取 theme token，零阴影，用 1px 细线分隔
import type { ReactNode } from 'react'
import { Button, Space, Tag, Typography, theme } from 'antd'
import { ArrowLeftOutlined } from '@ant-design/icons'

export interface PageHeaderRoleTag {
  label: ReactNode
  color?: string
}

export interface PageHeaderProps {
  title: ReactNode
  subtitle?: ReactNode
  roleTag?: PageHeaderRoleTag
  extra?: ReactNode
  back?: {
    label: string
    onClick: () => void
  }
}

export default function PageHeader({ title, subtitle, roleTag, extra, back }: PageHeaderProps) {
  const { token } = theme.useToken()

  return (
    <div style={{ marginBottom: 16 }}>
      {back ? (
        <Button
          type="link"
          size="small"
          icon={<ArrowLeftOutlined />}
          onClick={back.onClick}
          style={{ paddingInline: 0, marginBottom: 4, color: token.colorTextSecondary }}
        >
          {back.label}
        </Button>
      ) : null}

      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <Space size={8} align="center" wrap>
            <Typography.Title level={4} style={{ margin: 0, color: token.colorText }}>
              {title}
            </Typography.Title>
            {roleTag ? <Tag color={roleTag.color ?? 'blue'}>{roleTag.label}</Tag> : null}
          </Space>
          {subtitle ? (
            <div
              style={{
                marginTop: 4,
                color: token.colorTextSecondary,
                fontSize: 13,
                lineHeight: 1.6,
              }}
            >
              {subtitle}
            </div>
          ) : null}
        </div>

        {extra ? (
          <Space size={8} wrap>
            {extra}
          </Space>
        ) : null}
      </div>

      <div style={{ marginTop: 12, borderBottom: `1px solid ${token.colorBorderSecondary}` }} />
    </div>
  )
}
