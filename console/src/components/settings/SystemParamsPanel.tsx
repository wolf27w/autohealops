// 平台设置 →「系统参数」：诊断配额 / 工单 SLA / 质量预警
// 约定：表单值统一按字符串提交；留空 = 跟随环境变量默认值，0 = 关闭/不限。
import { useEffect, useState } from 'react'
import { Button, Card, Divider, Form, InputNumber, Space, Typography, message, theme } from 'antd'
import { getSettings, updateSettings } from '../../services/api'

type FieldDef = {
  key: string
  label: string
  suffix: string
  hint: string
}

type FieldGroup = {
  title: string
  desc: string
  fields: FieldDef[]
}

const GROUPS: FieldGroup[] = [
  {
    title: '诊断配额',
    desc: '控制 AI 诊断的调用频率与成本上限。',
    fields: [
      {
        key: 'diag_quota_user_daily',
        label: '单用户每日诊断次数',
        suffix: '次/天',
        hint: '同一用户 24 小时内最多发起的诊断次数。',
      },
      {
        key: 'diag_quota_project_daily',
        label: '单项目每日诊断次数',
        suffix: '次/天',
        hint: '同一项目 24 小时内的诊断总次数上限。',
      },
      {
        key: 'diag_quota_alert_daily',
        label: '单告警 24h 重诊上限',
        suffix: '次',
        hint: '同一告警 24 小时内允许重复诊断的次数。',
      },
      {
        key: 'diag_quota_alert_interval_seconds',
        label: '同告警最小间隔',
        suffix: '秒',
        hint: '同一告警两次诊断之间的最小间隔时间。',
      },
    ],
  },
  {
    title: '工单 SLA',
    desc: '工单超时提醒与升级的时间阈值。',
    fields: [
      {
        key: 'ticket_sla_remind_hours',
        label: '工单超时提醒',
        suffix: '小时',
        hint: '超过该时长未处理时提醒责任人。',
      },
      {
        key: 'ticket_sla_escalate_hours',
        label: '工单超时升级',
        suffix: '小时',
        hint: '超过该时长未处理时升级至上级。',
      },
    ],
  },
  {
    title: '质量预警',
    desc: 'AI 诊断质量下降时的预警条件。',
    fields: [
      {
        key: 'quality_alert_threshold',
        label: '质量预警有用率阈值',
        suffix: '%',
        hint: '有用率低于该值时触发质量预警。',
      },
      {
        key: 'quality_alert_min_judged',
        label: '质量预警最小评价样本数',
        suffix: '条',
        hint: '评价样本少于该数量时不触发预警，避免小样本误报。',
      },
    ],
  },
]

const ALL_FIELDS: FieldDef[] = GROUPS.flatMap((g) => g.fields)

type FormValues = Record<string, number | null | undefined>

// settings 里可能存字符串/数字/空，统一转成 InputNumber 可用的值
function toNumberOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

export default function SystemParamsPanel() {
  const { token } = theme.useToken()
  const [form] = Form.useForm<FormValues>()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    setLoading(true)
    getSettings()
      .then((settings) => {
        if (!alive) return
        const next: FormValues = {}
        ALL_FIELDS.forEach((f) => {
          next[f.key] = toNumberOrNull(settings?.[f.key])
        })
        form.setFieldsValue(next)
      })
      .catch(() => {
        // 失败提示由 axios 拦截器统一弹出
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [form])

  const handleSave = async () => {
    const values = form.getFieldsValue()
    const payload: Record<string, string> = {}
    ALL_FIELDS.forEach((f) => {
      const v = values[f.key]
      payload[f.key] = String(v ?? '')
    })
    setSaving(true)
    try {
      await updateSettings(payload)
      message.success('已保存')
    } catch {
      // 失败提示由 axios 拦截器统一弹出
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card
      title="系统参数"
      style={{ borderRadius: token.borderRadius, boxShadow: 'none' }}
      styles={{ body: { paddingTop: token.padding } }}
    >
      <Typography.Paragraph type="secondary" style={{ marginBottom: token.margin }}>
        所有参数留空表示跟随环境变量默认值；填 <Typography.Text code>0</Typography.Text> 表示关闭或不限制。
        修改后立即生效。
      </Typography.Paragraph>

      <Form form={form} layout="vertical" disabled={loading} requiredMark={false}>
        {GROUPS.map((group, index) => (
          <div key={group.title}>
            {index > 0 && <Divider style={{ margin: `${token.marginLG}px 0 ${token.margin}px` }} />}
            <Typography.Text strong>{group.title}</Typography.Text>
            <div style={{ color: token.colorTextTertiary, fontSize: token.fontSizeSM, margin: '2px 0 12px' }}>
              {group.desc}
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
                columnGap: token.marginLG,
              }}
            >
              {group.fields.map((field) => (
                <Form.Item
                  key={field.key}
                  name={field.key}
                  label={field.label}
                  extra={field.hint}
                  style={{ marginBottom: token.margin }}
                >
                  <InputNumber
                    min={0}
                    precision={0}
                    style={{ width: 220 }}
                    placeholder="跟随环境变量默认值"
                    addonAfter={field.suffix}
                  />
                </Form.Item>
              ))}
            </div>
          </div>
        ))}

        <Space style={{ marginTop: token.margin }}>
          <Button type="primary" loading={saving} onClick={handleSave}>
            保存
          </Button>
        </Space>
      </Form>
    </Card>
  )
}
