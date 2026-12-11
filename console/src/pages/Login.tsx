// 登录页：蓝色渐变背景 + 品牌区 + 登录表单（LDAP 勾选方式）
import { useState, useEffect } from 'react'
import { Form, Input, Button, message, Checkbox } from 'antd'
import { UserOutlined, LockOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { login } from '../services/api'

// 「记住密码」存储键：勾选后把账号密码存 localStorage，下次进登录页自动回填
const REMEMBER_KEY = 'remembered_credentials'

export default function Login() {
  const navigate = useNavigate()
  const [form] = Form.useForm()
  const [ldapEnabled, setLdapEnabled] = useState(false)
  const [ldapLogin, setLdapLogin] = useState(false)
  const [remember, setRemember] = useState(() => {
    try { return !!localStorage.getItem(REMEMBER_KEY) } catch { return false }
  })

  // 获取公开认证配置，判断后端是否开启 LDAP 登录
  useEffect(() => {
    let active = true
    fetch('/api/v1/auth/config')
      .then((res) => (res.ok ? res.json() : null))
      .then((res) => {
        if (active) {
          setLdapEnabled(Boolean(res?.data?.ldap_enabled))
        }
      })
      .catch(() => {
        if (active) setLdapEnabled(false)
      })
    return () => { active = false }
  }, [])

  // 进入登录页时，若之前勾选过「记住密码」，自动回填账号密码
  useEffect(() => {
    try {
      const raw = localStorage.getItem(REMEMBER_KEY)
      if (!raw) return
      const c = JSON.parse(raw)
      if (c && typeof c === 'object' && c.username) {
        form.setFieldsValue({ username: c.username, password: c.password || '' })
      }
    } catch { /* ignore */ }
  }, [form])

  const onFinish = async (values: { username: string; password: string }) => {
    try {
      const data = await login({ ...values, auth_type: ldapEnabled && ldapLogin ? 'ldap' : 'local' })
      localStorage.setItem('token', data.token)
      localStorage.setItem('user', JSON.stringify(data.user))
      // 记住密码：勾选则存，未勾选则清掉
      if (remember) {
        localStorage.setItem(REMEMBER_KEY, JSON.stringify({ username: values.username, password: values.password }))
      } else {
        localStorage.removeItem(REMEMBER_KEY)
      }
      message.success('登录成功')
      navigate('/dashboard')
    } catch (e) {
      // 错误已由拦截器提示
    }
  }

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      background: 'linear-gradient(135deg, #1677ff 0%, #0958d9 40%, #003eb3 100%)',
      position: 'relative',
      overflow: 'hidden',
    }}>
      {/* 装饰圆 */}
      <div style={{ position: 'absolute', top: -120, right: -120, width: 400, height: 400, borderRadius: '50%', background: 'rgba(255,255,255,0.06)' }} />
      <div style={{ position: 'absolute', bottom: -160, left: -80, width: 500, height: 500, borderRadius: '50%', background: 'rgba(255,255,255,0.04)' }} />

      {/* 左侧品牌区 */}
      <div style={{
        flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center',
        padding: '0 60px', color: '#fff', zIndex: 1,
      }}>
        <div style={{ fontSize: 40, fontWeight: 'bold', marginBottom: 16, display: 'flex', alignItems: 'center', gap: 12 }}>
          <SafetyCertificateOutlined />
          AutoHealOps 自愈平台
        </div>
        <div style={{ fontSize: 20, opacity: 0.9, marginBottom: 8 }}>多集群智能运维 · AI 诊断自愈</div>
        <div style={{ fontSize: 14, opacity: 0.7, lineHeight: 1.8 }}>
          统一管理 Kubernetes 集群，AI 智能诊断故障、生成修复方案，
          <br />决策审批后自动执行修复，全链路审计可追溯。
        </div>
      </div>

      {/* 右侧登录卡片（居中，不贴边） */}
      <div style={{
        flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1,
      }}>
        <div style={{
          width: 360, background: '#fff', borderRadius: 12, padding: '36px 32px',
          boxShadow: '0 8px 32px rgba(0,0,0,0.2)',
        }}>
          <div style={{ fontSize: 22, fontWeight: 'bold', textAlign: 'center', marginBottom: 8, color: '#1677ff' }}>
            欢迎登录
          </div>
          <div style={{ textAlign: 'center', color: '#999', fontSize: 13, marginBottom: 24 }}>
            请输入账号信息登录
          </div>
          <Form form={form} onFinish={onFinish} size="large" autoComplete="on">
            <Form.Item name="username" rules={[{ required: true, message: '请输入用户名' }]}>
              <Input name="username" autoComplete="username" prefix={<UserOutlined style={{ color: '#bfbfbf' }} />} placeholder="用户名" />
            </Form.Item>
            <Form.Item name="password" rules={[{ required: true, message: '请输入密码' }]}>
              <Input.Password name="password" autoComplete="current-password" prefix={<LockOutlined style={{ color: '#bfbfbf' }} />} placeholder="密码" />
            </Form.Item>
            <Form.Item style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                {ldapEnabled && (
                  <Checkbox checked={ldapLogin} onChange={(e) => setLdapLogin(e.target.checked)}>
                    LDAP 登录
                  </Checkbox>
                )}
                <Checkbox checked={remember} onChange={(e) => setRemember(e.target.checked)}>
                  记住密码
                </Checkbox>
              </div>
            </Form.Item>
            <Form.Item style={{ marginBottom: 0 }}>
              <Button type="primary" htmlType="submit" block style={{ height: 44, borderRadius: 6 }}>
                登 录
              </Button>
            </Form.Item>
          </Form>
        </div>
      </div>
    </div>
  )
}
