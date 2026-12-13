// 筛选栏：统一筛选区换行与间距
import type { ReactNode } from 'react'
import { Space } from 'antd'
import type { SpaceProps } from 'antd'

export interface FilterBarProps {
  children?: ReactNode
  /** 右侧操作区（如刷新 / 新建） */
  extra?: ReactNode
  /** Space 间距，默认 [8, 8] */
  size?: SpaceProps['size']
}

export default function FilterBar({ children, extra, size = [8, 8] }: FilterBarProps) {
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        marginBottom: 12,
      }}
    >
      <Space wrap size={size}>
        {children}
      </Space>
      {extra ? (
        <Space wrap size={size}>
          {extra}
        </Space>
      ) : null}
    </div>
  )
}
