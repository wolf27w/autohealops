// 全局错误边界（审计缺口补齐）：任何渲染期异常不再白屏，统一兜底为 Result 页
// 口径：颜色全部取 theme token，不硬编码新色（见 DESIGN.md「冷静的作战指挥台」）
import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { Button, Result, Space, Typography, theme } from 'antd'

type Props = { children: ReactNode }
type State = { error: Error | null }

type FallbackProps = {
  error: Error
  onRetry: () => void
  onHome: () => void
}

function ErrorFallback({ error, onRetry, onHome }: FallbackProps) {
  const { token } = theme.useToken()
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        background: token.colorBgLayout,
      }}
    >
      <Result
        status="error"
        title="页面出错了"
        subTitle="当前页面渲染时发生异常，可重试或返回首页。若持续出现请联系管理员。"
        extra={
          <Space>
            <Button type="primary" onClick={onRetry}>
              重试
            </Button>
            <Button onClick={onHome}>回首页</Button>
          </Space>
        }
      >
        <Typography.Paragraph
          style={{
            margin: 0,
            padding: 12,
            background: token.colorFillTertiary,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadius,
            color: token.colorTextSecondary,
            fontSize: token.fontSizeSM,
            fontFamily: token.fontFamilyCode,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
            maxHeight: 220,
            overflow: 'auto',
          }}
        >
          {String(error).slice(0, 300)}
        </Typography.Paragraph>
      </Result>
    </div>
  )
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 开发期保留完整栈，生产由控制台/埋点收集
    console.error('[ErrorBoundary]', error, info.componentStack)
  }

  handleRetry = () => {
    this.setState({ error: null })
  }

  handleHome = () => {
    window.location.href = '/dashboard'
  }

  render() {
    const { error } = this.state
    if (error) {
      return <ErrorFallback error={error} onRetry={this.handleRetry} onHome={this.handleHome} />
    }
    return this.props.children
  }
}
