// 设置页模板：页头 + 分组卡片 + 底部 sticky 保存栏
// 视觉约定：颜色全部取 theme token / 零阴影 / 1px 细线分隔
import type { ReactNode } from 'react'
import { Button, Card, theme } from 'antd'
import PageHeader from './PageHeader'

export interface SettingsSection {
  key: string
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
}

export interface SettingsPageProps {
  title: ReactNode
  subtitle?: ReactNode
  sections: SettingsSection[]
  onSave: () => void
  /** 保存中：按钮 loading，防止重复提交 */
  saving?: boolean
  /** 页头右侧操作区 */
  extra?: ReactNode
  /** 保存按钮文案，默认「保存设置」 */
  saveText?: string
}

export default function SettingsPage({
  title,
  subtitle,
  sections,
  onSave,
  saving = false,
  extra,
  saveText = '保存设置',
}: SettingsPageProps) {
  const { token } = theme.useToken()

  return (
    <div style={{ minWidth: 0 }}>
      <PageHeader title={title} subtitle={subtitle} extra={extra} />

      {sections.map((section) => (
        <Card
          key={section.key}
          size="small"
          style={{ marginBottom: 12 }}
          title={
            <div>
              <div style={{ fontSize: 14, fontWeight: 500, color: token.colorText }}>
                {section.title}
              </div>
              {section.description ? (
                <div
                  style={{
                    marginTop: 2,
                    fontSize: 12,
                    fontWeight: 400,
                    color: token.colorTextTertiary,
                    lineHeight: 1.6,
                  }}
                >
                  {section.description}
                </div>
              ) : null}
            </div>
          }
        >
          {section.children}
        </Card>
      ))}

      <div
        style={{
          position: 'sticky',
          bottom: 0,
          zIndex: 10,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 8,
          padding: '12px 0',
          background: token.colorBgLayout,
          borderTop: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Button type="primary" loading={saving} onClick={onSave}>
          {saveText}
        </Button>
      </div>
    </div>
  )
}
