import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useLocation } from 'react-router-dom'
import { listApprovalProjects } from '../services/api'
import type { ApprovalProjectBrief } from '../types'
import { isAdmin } from '../utils/auth'

export type ViewMode = 'platform' | 'project'

const ACTIVE_PROJECT_STORAGE_KEY = 'autohealops_active_project_id'

/** 从 URL 解析项目作用域 ID：/p/12/dashboard → 12；非项目路径 → null */
export function projectIdFromPath(pathname: string): number | null {
  const m = /^\/p\/(\d+)(?:\/|$)/.exec(pathname)
  if (!m) return null
  const id = Number(m[1])
  return Number.isFinite(id) && id > 0 ? id : null
}

/** 项目上下文路径前缀：有项目 → /p/{id}；无项目（平台）→ 空串 */
export function projectPathPrefix(projectId: number | null | undefined): string {
  return projectId ? `/p/${projectId}` : ''
}

/**
 * 集群详情基路径。项目上下文 → /p/{projectId}/clusters/{clusterId}；平台 → /clusters/{clusterId}。
 * 传 null/undefined 的 projectId 表示平台上下文（保持旧地址兼容）。
 */
export function clusterBasePath(clusterId: number | string, projectId: number | null | undefined): string {
  return `${projectPathPrefix(projectId)}/clusters/${clusterId}`
}

function readStoredProjectId(): number | null {
  try {
    const raw = localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  } catch {
    return null
  }
}

function writeStoredProjectId(id: number | null) {
  try {
    if (id === null) {
      localStorage.removeItem(ACTIVE_PROJECT_STORAGE_KEY)
    } else {
      localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, String(id))
    }
  } catch {
    // ignore storage errors
  }
}

export interface ProjectContextValue {
  viewMode: ViewMode
  projects: ApprovalProjectBrief[]
  /** 项目列表是否已加载完（用于「无项目用户 → /welcome」判定，避免闪跳） */
  projectsReady: boolean
  activeProjectId: number | null
  activeProject: ApprovalProjectBrief | null
  setActiveProjectId: (id: number | null) => void
  setViewMode: (mode: ViewMode) => void
  refreshProjects: () => Promise<void>
}

const ProjectContext = createContext<ProjectContextValue | undefined>(undefined)

export function ProjectProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<ApprovalProjectBrief[]>([])
  const [projectsReady, setProjectsReady] = useState(false)
  const [storedProjectId, setActiveProjectIdState] = useState<number | null>(() =>
    readStoredProjectId(),
  )

  const location = useLocation()
  // 优先级：URL(/p/:id/*) > localStorage 兜底（旧平路径）
  const urlProjectId = useMemo(() => projectIdFromPath(location.pathname), [location.pathname])
  const activeProjectId = urlProjectId ?? storedProjectId

  // URL 带项目时把最新项目记到本地，离开 /p 前缀后（旧平路径）仍落到同一个项目
  useEffect(() => {
    if (urlProjectId === null || urlProjectId === storedProjectId) return
    setActiveProjectIdState(urlProjectId)
    writeStoredProjectId(urlProjectId)
  }, [urlProjectId, storedProjectId])

  // 统一页面：viewMode 不再由用户切换，而是由「是否选中项目」推导
  // admin 不选项目 = 平台总览；选中项目 = 项目视图。普通用户恒为项目视图。
  const viewMode: ViewMode = isAdmin() ? (activeProjectId ? 'project' : 'platform') : 'project'
  const setViewMode = useCallback((mode: ViewMode) => {
    if (!isAdmin()) return
    if (mode === 'platform') {
      setActiveProjectIdState(null)
      writeStoredProjectId(null)
      return
    }
    setActiveProjectIdState((prev) => {
      const next = prev ?? projects[0]?.id ?? null
      writeStoredProjectId(next)
      return next
    })
  }, [projects])

  const setActiveProjectId = useCallback((id: number | null) => {
    setActiveProjectIdState(id)
    writeStoredProjectId(id)
  }, [])

  const refreshProjects = useCallback(async () => {
    let token: string | null = null
    try {
      token = localStorage.getItem('token')
    } catch {
      token = null
    }

    if (!token) {
      setProjects([])
      setActiveProjectIdState(null)
      setProjectsReady(true)
      return
    }

    try {
      const data = await listApprovalProjects()
      const list = Array.isArray(data) ? data : []
      setProjects(list)

      setActiveProjectIdState((prev) => {
        const stored = prev ?? readStoredProjectId()
        if (stored !== null && list.some((p) => p.id === stored)) {
          return stored
        }
        // admin 默认「全部项目」（null = 平台总览）；普通用户默认第一个项目
        const fallback = isAdmin() ? null : (list.length > 0 ? list[0].id : null)
        writeStoredProjectId(fallback)
        return fallback
      })
    } catch {
      setProjects([])
    } finally {
      setProjectsReady(true)
    }
  }, [])

  const currentToken = (() => {
    try { return localStorage.getItem('token') || '' } catch { return '' }
  })()

  useEffect(() => {
    if (location.pathname === '/login') return
    void refreshProjects()
  }, [refreshProjects, currentToken, location.pathname === '/login'])

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId],
  )

  const value = useMemo<ProjectContextValue>(
    () => ({
      viewMode,
      projects,
      projectsReady,
      activeProjectId,
      activeProject,
      setActiveProjectId,
      setViewMode,
      refreshProjects,
    }),
    [viewMode, projects, projectsReady, activeProjectId, activeProject, setActiveProjectId, setViewMode, refreshProjects],
  )

  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>
}

export function useProject(): ProjectContextValue {
  const ctx = useContext(ProjectContext)
  if (!ctx) {
    throw new Error('useProject must be used within a ProjectProvider')
  }
  return ctx
}
