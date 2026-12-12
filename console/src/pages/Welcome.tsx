// 无项目用户空态页（2026-12-12）
// 背景：普通用户/项目管理员登录后，若未被加入任何项目 → 项目视图无数据。
// 设计口径：DESIGN.md「冷静的作战指挥台」，与登录页一致（冷灰纸 + 石绿 + 细线 + 零阴影）。
import { useState } from 'react'
import { Button, Typography, message, theme } from 'antd'
import { CopyOutlined, LogoutOutlined, InboxOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { getCurrentUser } from '../utils/auth'
import { logout } from '../services/api'

export default function Welcome() {
  const navigate = useNavigate()
  const { token } = theme.useToken()
  const user = getCurrentUser()
  const [copying, setCopying] = useState(false)

  const copyAccount = async () => {
    setCopying(true)
    try {
      await navigator.clipboard.writeText(String(user.username || ''))
      message.success('账号已复制')
    } catch {
      message.error('复制失败，请手动选择复制')
    } finally {
      setCopying(false)
    }
  }

  const doLogout = async () => {
    try {
      await logout()
    } catch {
      /* 忽略：本地清理即可 */
    } finally {
      localStorage.removeItem('token')
      localStorage.removeItem('user')
      navigate('/login', { replace: true })
    }
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: token.colorBgLayout,
        padding: 24,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 460,
          background: token.colorBgContainer,
          border: `1px solid ${token.colorBorder}`,
          borderRadius: 8,
          padding: '32px 32px 28px',
        }}
      >
        <div
          style={{
            width: 40,
            height: 40,
            borderRadius: 6,
            border: `1px solid ${token.colorBorderSecondary}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: token.colorTextTertiary,
            marginBottom: 18,
          }}
        >
          <InboxOutlined style={{ fontSize: 18 }} />
        </div>

        <Typography.Title level={4} style={{ margin: 0, letterSpacing: 0.2 }}>
          当前账号未加入任何项目
        </Typography.Title>
        <div style={{ marginTop: 8, color: token.colorTextSecondary, fontSize: 13, lineHeight: 1.8 }}>
          请联系项目管理员将你加入项目，或向平台管理员申请开通。
          加入项目后，这里会显示你有权访问的资源、诊断与工单。
        </div>

        <div
          style={{
            marginTop: 20,
            padding: '12px 14px',
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 6,
            background: token.colorFillQuaternary,
            fontSize: 13,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: token.colorTextTertiary }}>账号</span>
            <span style={{ fontWeight: 500 }}>{user.username || '—'}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6 }}>
            <span style={{ color: token.colorTextTertiary }}>平台角色</span>
            <span>{user.role || '—'}</span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 22 }}>
          <Button icon={<CopyOutlined />} onClick={copyAccount} loading={copying}>
            复制账号
          </Button>
          <Button icon={<LogoutOutlined />} onClick={doLogout}>
            退出登录
          </Button>
        </div>
      </div>
    </div>
  )
}
