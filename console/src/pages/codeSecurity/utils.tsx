import { Tag } from 'antd'
import type { AxiosRequestConfig } from 'axios'
import api from '../../services/api'

// 复用 api.ts 的 axios 实例（拦截器已将 AxiosResponse 解包为 body.data）
export const http = {
  get: <T = unknown>(url: string, config?: AxiosRequestConfig) =>
    api.get(url, config) as unknown as Promise<T>,
  post: <T = unknown>(url: string, data?: unknown, config?: AxiosRequestConfig) =>
    api.post(url, data, config) as unknown as Promise<T>,
  delete: <T = unknown>(url: string, config?: AxiosRequestConfig) =>
    api.delete(url, config) as unknown as Promise<T>,
}

export const AUTH_TYPE_META: Record<string, { label: string; color: string }> = {
  token: { label: 'Token', color: 'blue' },
  ssh: { label: 'SSH Key', color: 'purple' },
  basic: { label: 'Basic', color: 'cyan' },
}

export const TASK_TYPE_META: Record<string, { label: string; color: string }> = {
  sast: { label: 'SAST', color: 'geekblue' },
  sca: { label: 'SCA', color: 'purple' },
  plugin_upgrade: { label: '插件升级', color: 'orange' },
}

export const STATUS_META: Record<string, { label: string; color: string }> = {
  pending: { label: '待执行', color: 'default' },
  running: { label: '执行中', color: 'processing' },
  success: { label: '已完成', color: 'success' },
  completed: { label: '已完成', color: 'success' },
  passed: { label: '通过', color: 'success' },
  failed: { label: '失败', color: 'error' },
  blocked: { label: '已拦截', color: 'warning' },
}

export const FORBIDDEN_BRANCHES = new Set(['main', 'master', 'prod', 'production', 'release'])

export function formatTime(value?: string | null): string {
  if (!value) return '-'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString('zh-CN', { hour12: false })
}

export function renderStatusTag(status?: string | null) {
  if (!status) return <Tag>未扫描</Tag>
  const key = status.toLowerCase()
  const meta = STATUS_META[key]
  return <Tag color={meta?.color ?? 'default'}>{meta?.label ?? status}</Tag>
}
