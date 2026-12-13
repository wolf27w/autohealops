// 项目作用域（/p/:projectId/*）：URL 里的项目 ID 是唯一事实源
// 职责：把 URL 上的 projectId 同步进 ProjectContext，校验项目归属，再渲染子路由
import { useEffect } from 'react'
import { Navigate, Outlet, useParams } from 'react-router-dom'
import { Spin } from 'antd'
import { useProject } from './ProjectContext'
import { getCurrentUser } from '../utils/auth'

/**
 * 项目作用域内已注册的平路径（相对 /p/:id 去掉前缀后的路径）。
 * 菜单 / 搜索项只对这些 key 加 /p/:id 前缀；平台级页面（/platform/*、/terminal 等）保持全局地址。
 */
export const PROJECT_SCOPED_PATHS = new Set<string>([
  '/dashboard',
  '/clusters',
  '/resources/hosts',
  '/resources/databases',
  '/resources/applications',
  '/resources/db-sync',
  '/resources/vm-apps',
  '/alerts/handling',
  '/alerts/tickets',
  '/alerts/on-duty',
  '/logs/query',
  '/diagnose/insights',
  '/diagnose/quality',
  '/diagnose/release',
  '/ai-usage',
  '/approvals',
  '/code-security',
  '/projects/members',
  '/my',
  '/runs',
])

/** 把菜单 key 包上项目前缀（非项目内页面保持原样，避免 404） */
export function scopeNavKey(key: string, prefix: string): string {
  if (!prefix) return key
  if (!PROJECT_SCOPED_PATHS.has(key)) return key
  return `${prefix}${key}`
}

export default function ProjectScope() {
  const { projectId } = useParams<{ projectId: string }>()
  const { projects, projectsReady, setActiveProjectId } = useProject()

  const valid = !!projectId && /^\d+$/.test(projectId)
  const numericId = valid ? Number(projectId) : null

  // URL 即事实源：进入 /p/:id/* 时同步 Context（覆盖 localStorage 里的旧值）
  useEffect(() => {
    if (numericId && numericId > 0) setActiveProjectId(numericId)
  }, [numericId, setActiveProjectId])

  if (!numericId || numericId <= 0) return <Navigate to="/dashboard" replace />

  // 项目列表加载完之前不渲染子页：否则项目角色守卫会拿到空 activeProject 误判越权
  if (!projectsReady) {
    return <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 120 }}><Spin size="large" /></div>
  }

  // 非 admin：项目必须在自己可见列表里，否则回空态页（不踢登录）
  const user = getCurrentUser()
  if (user.role !== 'admin' && !projects.some((p) => p.id === numericId)) {
    return <Navigate to="/welcome" replace />
  }

  return <Outlet />
}
