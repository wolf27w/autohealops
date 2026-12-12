// 权限能力：GET /api/v1/auth/capabilities -> { actions: string[] }
// 模块级缓存：整个前端只发一次请求（同一 token 内），失败也不阻塞渲染
import { useCallback, useEffect, useState } from 'react'

interface CapabilitiesBody {
  actions?: string[]
  data?: { actions?: string[] }
}

const EMPTY_ACTIONS: string[] = []

let cachedToken: string | null = null
let cachedActions: string[] | null = null
let inflightToken: string | null = null
let inflight: Promise<string[]> | null = null

function readToken(): string | null {
  try {
    return localStorage.getItem('token')
  } catch {
    return null
  }
}

function normalizeActions(body: unknown): string[] {
  if (!body || typeof body !== 'object') return EMPTY_ACTIONS
  const parsed = body as CapabilitiesBody
  const raw = Array.isArray(parsed.actions) ? parsed.actions : parsed.data?.actions
  if (!Array.isArray(raw)) return EMPTY_ACTIONS
  return raw.filter((item): item is string => typeof item === 'string')
}

async function requestActions(token: string): Promise<string[]> {
  try {
    const res = await fetch('/api/v1/auth/capabilities', {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) return EMPTY_ACTIONS
    const body: unknown = await res.json()
    return normalizeActions(body)
  } catch {
    return EMPTY_ACTIONS
  }
}

function loadActions(token: string): Promise<string[]> {
  if (cachedActions && cachedToken === token) return Promise.resolve(cachedActions)
  if (inflight && inflightToken === token) return inflight

  inflightToken = token
  inflight = requestActions(token).then(
    (actions) => {
      cachedToken = token
      cachedActions = actions
      inflight = null
      inflightToken = null
      return actions
    },
    () => {
      cachedToken = token
      cachedActions = EMPTY_ACTIONS
      inflight = null
      inflightToken = null
      return EMPTY_ACTIONS
    },
  )
  return inflight
}

export function hasAction(actions: string[], action: string): boolean {
  if (actions.includes('platform:*')) return true
  return actions.includes(action)
}

export function useCapabilities(): {
  actions: string[]
  can: (action: string) => boolean
  loading: boolean
} {
  const initialToken = readToken()
  const initialCached = initialToken && cachedToken === initialToken ? cachedActions : null
  const [actions, setActions] = useState<string[]>(() => initialCached ?? EMPTY_ACTIONS)
  const [loading, setLoading] = useState<boolean>(() => !initialCached && Boolean(initialToken))

  useEffect(() => {
    let alive = true
    const token = readToken()
    if (!token) {
      setActions(EMPTY_ACTIONS)
      setLoading(false)
      return () => {
        alive = false
      }
    }
    if (cachedActions && cachedToken === token) {
      setActions(cachedActions)
      setLoading(false)
      return () => {
        alive = false
      }
    }
    setLoading(true)
    loadActions(token).then((next) => {
      if (!alive) return
      setActions(next)
      setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [])

  const can = useCallback((action: string): boolean => hasAction(actions, action), [actions])

  return { actions, can, loading }
}
