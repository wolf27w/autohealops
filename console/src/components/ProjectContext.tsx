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

const VIEW_MODE_STORAGE_KEY = 'autohealops_view_mode'
const ACTIVE_PROJECT_STORAGE_KEY = 'autohealops_active_project_id'

function readStoredViewMode(): ViewMode {
  if (!isAdmin()) return 'project'
  try {
    const raw = localStorage.getItem(VIEW_MODE_STORAGE_KEY)
    if (raw === 'platform' || raw === 'project') {
      return raw
    }
  } catch {
    // ignore storage errors
  }
  return 'platform'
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
  const [viewMode, setViewModeState] = useState<ViewMode>(() => readStoredViewMode())
  const [projects, setProjects] = useState<ApprovalProjectBrief[]>([])
  const [projectsReady, setProjectsReady] = useState(false)
  const [activeProjectId, setActiveProjectIdState] = useState<number | null>(() =>
    readStoredProjectId(),
  )

  const setViewMode = useCallback((mode: ViewMode) => {
    const nextMode: ViewMode = isAdmin() ? mode : 'project'
    setViewModeState(nextMode)
    if (isAdmin()) {
      try {
        localStorage.setItem(VIEW_MODE_STORAGE_KEY, nextMode)
      } catch {
        // ignore storage errors
      }
    }
  }, [])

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

    // 同步当前用户的 viewMode（登录切换角色后确保非 admin 固定为 project）
    setViewModeState(readStoredViewMode())

    try {
      const data = await listApprovalProjects()
      const list = Array.isArray(data) ? data : []
      setProjects(list)

      setActiveProjectIdState((prev) => {
        const stored = prev ?? readStoredProjectId()
        if (stored !== null && list.some((p) => p.id === stored)) {
          return stored
        }
        const fallback = list.length > 0 ? list[0].id : null
        writeStoredProjectId(fallback)
        return fallback
      })
    } catch {
      setProjects([])
    } finally {
      setProjectsReady(true)
    }
  }, [])

  const location = useLocation()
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
      viewMode: isAdmin() ? viewMode : 'project',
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
