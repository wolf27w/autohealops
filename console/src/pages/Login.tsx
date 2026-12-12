// 登录页（2026-12-12 重做）
// 设计口径：DESIGN.md「冷静的作战指挥台」——冷灰纸底 / 石墨文字 / 单一石绿强调 /
// 细线分隔 / 零阴影 / 6–8px 圆角族。左侧深墨绿品牌区固定深色，右侧随主题切换。
// 安全口径：只记账号（username），绝不把口令写入 localStorage；密码交给浏览器密码管理器。
import { useEffect, useState } from 'react'
import { Button, Checkbox, Form, Grid, Input, Segmented, theme, message } from 'antd'
import { UserOutlined, LockOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { login } from '../services/api'

const REMEMBER_KEY = 'autohealops.login.username'
const LEGACY_REMEMBER_KEY = 'remembered_credentials' // 旧版明文口令键，登录时清掉

// 品牌区固定深色（不随主题变，作为视觉锚点）
const BRAND = {
  bg: '#0b1714',
  line: 'rgba(255,255,255,0.08)',
  text: '#e9efec',
  muted: '#8ca39a',
  accent: '#2fb37f',
}

const CAPABILITIES = [
  ['集群纳管', '多集群统一接入，命名空间级权限隔离'],
  ['AI 诊断', '故障定位、根因分析、方案生成'],
  ['审批自愈', '决策审批后执行，全链路审计可追溯'],
]

export default function Login() {
  const navigate = useNavigate()
  const [form] = Form.useForm()
  const { token } = theme.useToken()
  const screens = Grid.useBreakpoint()
  const showBrand = screens.lg !== false // 窄屏（<992）只留表单

  const [ldapEnabled, setLdapEnabled] = useState(false)
  const [authMode, setAuthMode] = useState<'local' | 'ldap'>('local')
  const [remember, setRemember] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // 公开认证配置：决定是否展示 LDAP 切换
  useEffect(() => {
    let active = true
    fetch('/api/v1/auth/config')
      .then((res) => (res.ok ? res.json() : null))
      .then((res) => {
        if (active) setLdapEnabled(Boolean(res?.data?.ldap_enabled))
      })
      .catch(() => {
        if (active) setLdapEnabled(false)
      })
    return () => {
      active = false
    }
  }, [])

  // 回填记住的账号（只回填账号，密码由浏览器负责）
  useEffect(() => {
    try {
      localStorage.removeItem(LEGACY_REMEMBER_KEY)
      const saved = localStorage.getItem(REMEMBER_KEY)
      if (saved) {
        setRemember(true)
        form.setFieldsValue({ username: saved })
      }
    } catch {
      /* localStorage 不可用时忽略 */
    }
  }, [form])

  const onFinish = async (values: { username: string; password: string }) => {
    setSubmitting(true)
    try {
      const data = await login({
        username: values.username,
        password: values.password,
        auth_type: ldapEnabled && authMode === 'ldap' ? 'ldap' : 'local',
      })
      localStorage.setItem('token', data.token)
      localStorage.setItem('user', JSON.stringify(data.user))
      localStorage.removeItem(LEGACY_REMEMBER_KEY)
      try {
        if (remember) localStorage.setItem(REMEMBER_KEY, values.username)
        else localStorage.removeItem(REMEMBER_KEY)
      } catch {
        /* 忽略 */
      }
      message.success('登录成功')
      navigate('/dashboard')
    } catch {
      // 错误提示由请求拦截器统一处理
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        background: token.colorBgLayout,
        color: token.colorText,
      }}
    >
      {/* ---------- 左：品牌区（固定深色） ---------- */}
      {showBrand && (
        <aside
          style={{
            flex: '0 0 42%',
            maxWidth: 560,
            background: BRAND.bg,
            color: BRAND.text,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: '40px 48px',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          {/* 细线网格：只用 1px 线，不做渐变块 */}
          <div
            aria-hidden
            style={{
              position: 'absolute',
              inset: 0,
              backgroundImage: `linear-gradient(${BRAND.line} 1px, transparent 1px), linear-gradient(90deg, ${BRAND.line} 1px, transparent 1px)`,
              backgroundSize: '48px 48px',
              opacity: 0.5,
              pointerEvents: 'none',
            }}
          />

          <div style={{ position: 'relative' }}>
            <div
              style={{
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 11,
                letterSpacing: 2.4,
                color: BRAND.muted,
                textTransform: 'uppercase',
              }}
            >
              AutoHealOps
            </div>
            <div style={{ width: 28, height: 2, background: BRAND.accent, margin: '14px 0 28px' }} />
            <div style={{ fontSize: 30, fontWeight: 600, lineHeight: 1.25 }}>
              多集群自愈平台
            </div>
            <div style={{ marginTop: 10, fontSize: 14, color: BRAND.muted, lineHeight: 1.7 }}>
              统一纳管 · 智能诊断 · 审批执行
            </div>
          </div>

          <ul
            style={{
              position: 'relative',
              listStyle: 'none',
              margin: 0,
              padding: 0,
              borderTop: `1px solid ${BRAND.line}`,
            }}
          >
            {CAPABILITIES.map(([title, desc]) => (
              <li
                key={title}
                style={{
                  display: 'flex',
                  gap: 12,
                  alignItems: 'baseline',
                  padding: '14px 0',
                  borderBottom: `1px solid ${BRAND.line}`,
                }}
              >
                <span
                  aria-hidden
                  style={{
                    width: 5,
                    height: 5,
                    borderRadius: 1,
                    background: BRAND.accent,
                    flex: '0 0 auto',
                    transform: 'translateY(-3px)',
                  }}
                />
                <span style={{ fontSize: 13, fontWeight: 500, minWidth: 64 }}>{title}</span>
                <span style={{ fontSize: 12.5, color: BRAND.muted }}>{desc}</span>
              </li>
            ))}
          </ul>

          <div
            style={{
              position: 'relative',
              fontSize: 11.5,
              color: BRAND.muted,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              letterSpacing: 0.4,
            }}
          >
            Kubernetes / Docker / Swarm / Host
          </div>
        </aside>
      )}

      {/* ---------- 右：登录表单 ---------- */}
      <main
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '32px 24px',
        }}
      >
        <div style={{ width: '100%', maxWidth: 360 }}>
          <div style={{ fontSize: 22, fontWeight: 600, letterSpacing: 0.2 }}>登录</div>
          <div style={{ fontSize: 13, color: token.colorTextSecondary, marginTop: 6 }}>
            使用平台账号登录控制台
          </div>

          {/* LDAP 开关：只有后端开启才显示，关闭时整块不渲染 */}
          {ldapEnabled && (
            <Segmented
              block
              style={{ marginTop: 20 }}
              value={authMode}
              onChange={(v) => setAuthMode(v as 'local' | 'ldap')}
              options={[
                { label: '本地登录', value: 'local' },
                { label: 'LDAP 登录', value: 'ldap' },
              ]}
            />
          )}

          <Form
            form={form}
            onFinish={onFinish}
            layout="vertical"
            requiredMark={false}
            style={{ marginTop: ldapEnabled ? 16 : 28 }}
          >
            <Form.Item
              name="username"
              label="账号"
              rules={[{ required: true, message: '请输入账号' }]}
              style={{ marginBottom: 16 }}
            >
              <Input
                name="username"
                autoComplete="username"
                autoFocus
                size="large"
                prefix={<UserOutlined style={{ color: token.colorTextTertiary }} />}
                placeholder={authMode === 'ldap' ? 'LDAP 账号' : '用户名'}
                style={{ height: 42 }}
              />
            </Form.Item>

            <Form.Item
              name="password"
              label="密码"
              rules={[{ required: true, message: '请输入密码' }]}
              style={{ marginBottom: 12 }}
            >
              <Input.Password
                name="password"
                autoComplete="current-password"
                size="large"
                prefix={<LockOutlined style={{ color: token.colorTextTertiary }} />}
                placeholder="密码"
                style={{ height: 42 }}
              />
            </Form.Item>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
              <Checkbox checked={remember} onChange={(e) => setRemember(e.target.checked)}>
                记住账号
              </Checkbox>
              <span style={{ fontSize: 12, color: token.colorTextTertiary }}>
                密码由浏览器保存
              </span>
            </div>

            <Button
              type="primary"
              htmlType="submit"
              block
              size="large"
              loading={submitting}
              style={{ height: 44, fontWeight: 500 }}
            >
              登录
            </Button>
          </Form>

          <div
            style={{
              marginTop: 18,
              fontSize: 12,
              color: token.colorTextTertiary,
              lineHeight: 1.7,
            }}
          >
            平台不存储明文口令；勾选「记住账号」只保存账号，
            密码请交给浏览器密码管理器。
          </div>
        </div>
      </main>
    </div>
  )
}
