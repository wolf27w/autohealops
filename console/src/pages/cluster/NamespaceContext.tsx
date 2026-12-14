// 集群内「命名空间」上下文（2026-11-13 老板要求）
// 口径：进入集群默认显示 default；在任一页面切换命名空间，服务 / 路由 / 容器组 / 工作负载 / 存储 / 配置 跟着一起切；
// 选择结果按集群记住（localStorage），刷新/来回切页不丢。
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getClusterNamespaces, getProjectResources } from '../../services/api'
import { useProject } from '../../components/ProjectContext'

/** 「全部命名空间」的哨兵值（不要用空串，避免和后端"未指定"混淆） */
export const NS_ALL = '__all__'
const DEFAULT_NS = 'default'

const storageKey = (clusterId: number) => `cluster_ns_${clusterId}`

interface ClusterNamespaceCtx {
  clusterId: number
  ns: string
  setNs: (v: string) => void
  namespaces: string[]
  loading: boolean
  /** 重新拉取命名空间列表（新建 namespace 后可调用） */
  reload: () => void
}

const Ctx = createContext<ClusterNamespaceCtx | null>(null)

export function ClusterNamespaceProvider({ clusterId, children }: { clusterId: number; children: ReactNode }) {
  const { viewMode, activeProjectId } = useProject()
  const [searchParams] = useSearchParams()
  const lockNs = searchParams.get('lock_ns') || ''
  const allowedNsRaw = searchParams.get('allowed_ns') || ''
  const urlAllowed = useMemo(() => {
    const arr = allowedNsRaw.split(',').map((s) => s.trim()).filter(Boolean)
    if (lockNs && !arr.includes(lockNs)) arr.unshift(lockNs)
    return arr
  }, [allowedNsRaw, lockNs])
  const [projectAllowed, setProjectAllowed] = useState<string[] | null>(null)
  const allowedList = useMemo(() => {
    if (viewMode === 'project' && projectAllowed !== null) return projectAllowed
    return urlAllowed
  }, [viewMode, projectAllowed, urlAllowed])
  const urlNs = searchParams.get('ns') || searchParams.get('namespace') || lockNs || urlAllowed[0] || ''
  const [namespaces, setNamespaces] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [ns, setNsState] = useState<string>(() => urlNs || localStorage.getItem(storageKey(clusterId)) || DEFAULT_NS)

  useEffect(() => {
    if (urlNs) {
      setNsState(urlNs)
      localStorage.setItem(storageKey(clusterId), urlNs)
    }
  }, [urlNs, clusterId])

  const reload = useCallback((silent = false) => {
    if (viewMode === 'project') {
      if (!activeProjectId) {
        setProjectAllowed([])
        setNamespaces([])
        if (!silent) setLoading(false)
        return
      }
      if (!silent) setLoading(true)
      getProjectResources(activeProjectId)
        .then((res) => {
          const list = Array.from(new Set(
            (res?.cluster_ns || [])
              .filter((c) => c.cluster_id === clusterId && c.namespace)
              .map((c) => c.namespace),
          ))
          setProjectAllowed(list)
          setNamespaces(list)
          setNsState((prev) => {
            const next = list.includes(prev) ? prev : (list[0] || '')
            if (next) localStorage.setItem(storageKey(clusterId), next)
            return next
          })
        })
        .catch(() => {
          setProjectAllowed([])
          setNamespaces([])
        })
        .finally(() => { if (!silent) setLoading(false) })
      return
    }
    setProjectAllowed(null)
    if (urlAllowed.length > 0) {
      setNamespaces(urlAllowed)
      if (!silent) setLoading(false)
      return
    }
    if (!silent) setLoading(true)
    getClusterNamespaces(clusterId)
      .then((d) => setNamespaces(((d || []) as string[]).filter(Boolean)))
      .catch(() => setNamespaces([]))
      .finally(() => { if (!silent) setLoading(false) })
  }, [clusterId, viewMode, activeProjectId, urlAllowed])

  useEffect(() => { reload() }, [reload])

  // 静默轮询（2026-12-14）：每 15s 后台刷新 namespace 列表，页面隐藏跳过。
  // 管理员授权/新建 namespace 后，普通用户开着页面也能自动看到，无需手动刷新。
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return
      reload(true)
    }, 15000)
    return () => window.clearInterval(timer)
  }, [reload])

  // 记忆值失效（namespace 被删 / 换集群）→ 回退 default，没有 default 就用第一个
  useEffect(() => {
    if (loading || !namespaces.length || ns === NS_ALL) return
    if (!namespaces.includes(ns)) {
      const next = namespaces.includes(DEFAULT_NS) ? DEFAULT_NS : namespaces[0]
      setNsState(next)
      localStorage.setItem(storageKey(clusterId), next)
    }
  }, [loading, namespaces, ns, clusterId])

  const setNs = useCallback((v: string) => {
    if (allowedList.length > 0 && !allowedList.includes(v)) return
    setNsState(v)
    localStorage.setItem(storageKey(clusterId), v)
  }, [clusterId, allowedList])

  const value = useMemo<ClusterNamespaceCtx>(
    () => ({ clusterId, ns, setNs, namespaces, loading, reload }),
    [clusterId, ns, setNs, namespaces, loading, reload],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** 读取当前集群的命名空间选择；不在 Provider 内会抛错（便于早发现接线遗漏） */
export function useClusterNamespace(): ClusterNamespaceCtx {
  const v = useContext(Ctx)
  if (!v) throw new Error('useClusterNamespace 必须在 ClusterNamespaceProvider 内使用')
  return v
}

/** 页面里传给接口的 namespace 参数：选「全部」时传空串（后端口径=全部） */
export function nsParam(ns: string): string {
  return ns === NS_ALL ? '' : ns
}
