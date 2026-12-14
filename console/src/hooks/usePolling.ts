import { useEffect, useRef } from 'react'
import { useGlobalRefresh } from '../components/GlobalRefreshContext'

export interface UsePollingOptions {
  /** 是否启用轮询（默认 true） */
  enabled?: boolean
  /** 挂载时是否立即执行一次（默认 true） */
  immediate?: boolean
  /** 页面隐藏时跳过（默认 true） */
  skipWhenHidden?: boolean
  /** 是否响应顶栏全局刷新按钮（默认 true） */
  respondToRefresh?: boolean
}

/**
 * 统一轮询 hook：setInterval + 页面隐藏跳过 + 卸载清理 + 响应顶栏全局刷新。
 *
 * fn 用 ref 持有，每次渲染更新到最新，interval 不会因 fn 依赖变化而反复重建；
 * enabled 变化时自动启停轮询。
 *
 * 用法：
 *   usePolling(() => load(true), 5000, { enabled: hasActive })
 */
export function usePolling(fn: () => void, intervalMs: number, options: UsePollingOptions = {}) {
  const { version } = useGlobalRefresh()
  const fnRef = useRef(fn)
  fnRef.current = fn
  const prevVersion = useRef(version)

  const enabled = options.enabled !== false
  const skipWhenHidden = options.skipWhenHidden !== false

  useEffect(() => {
    if (!enabled) return
    if (options.immediate !== false) fnRef.current()
    const timer = window.setInterval(() => {
      if (skipWhenHidden && document.hidden) return
      fnRef.current()
    }, intervalMs)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, enabled, skipWhenHidden])

  useEffect(() => {
    if (options.respondToRefresh === false) return
    if (version !== prevVersion.current) {
      prevVersion.current = version
      fnRef.current()
    }
  }, [version, options.respondToRefresh])
}

export default usePolling
