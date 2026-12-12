// 按权限渲染：有权限渲染 children，否则渲染 fallback（默认 null）
import type { ReactNode } from 'react'
import { useCapabilities } from '../hooks/useCapabilities'

interface CanProps {
  action: string
  fallback?: ReactNode
  children: ReactNode
}

export default function Can({ action, fallback = null, children }: CanProps) {
  const { can } = useCapabilities()
  return <>{can(action) ? children : fallback}</>
}
