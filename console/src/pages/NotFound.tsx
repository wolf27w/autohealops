// 404 兜底页（审计缺口补齐）：主布局内未知路由不再白屏
// 套在 MainLayout 子路由里使用，因此可直接用 useNavigate 回首页
import { Button, Result, theme } from 'antd'
import { useNavigate } from 'react-router-dom'

export default function NotFound() {
  const navigate = useNavigate()
  const { token } = theme.useToken()
  return (
    <div style={{ paddingTop: 48 }}>
      <Result
        status="404"
        title="404"
        subTitle="抱歉，你访问的页面不存在，或地址已被移动。"
        extra={
          <Button type="primary" onClick={() => navigate('/dashboard', { replace: true })}>
            回首页
          </Button>
        }
        style={{ color: token.colorText }}
      />
    </div>
  )
}
