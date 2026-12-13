// 权限按钮：基于 useCapabilities().can(action)
// 有权限渲染 Button，无权限渲染 fallback（默认 null）
import type { ReactNode } from 'react'
import { Button } from 'antd'
import type { ButtonProps } from 'antd'
import { useCapabilities } from '../../hooks/useCapabilities'

export interface PermissionButtonProps extends ButtonProps {
  /** 权限动作，如 cluster:delete */
  action: string
  /** 无权限时渲染的内容，默认 null */
  fallback?: ReactNode
}

export default function PermissionButton({ action, fallback = null, ...buttonProps }: PermissionButtonProps) {
  const { can } = useCapabilities()

  if (!can(action)) return <>{fallback}</>

  return <Button {...buttonProps} />
}
