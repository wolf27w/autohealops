// 通用数据表：antd Table 泛型包装
// 统一 small 尺寸 / loading / error / empty 三态 / 默认分页 10
import type { ReactNode } from 'react'
import { Alert, Button, Table, theme } from 'antd'
import type { TableProps } from 'antd'
import EmptyState from './EmptyState'

export interface DataTableProps<T> extends Omit<TableProps<T>, 'rowKey' | 'pagination'> {
  /** 必填，沿用 antd Table 的 rowKey */
  rowKey: NonNullable<TableProps<T>['rowKey']>
  /** 分页配置，默认每页 10 条；传 false 关闭分页 */
  pagination?: TableProps<T>['pagination']
  /** 错误文案；有值时整表替换为 Alert + 重试 */
  errorText?: ReactNode
  onRetry?: () => void
  /** 空态标题 / 描述 */
  emptyTitle?: ReactNode
  emptyDescription?: ReactNode
  /** 空态自定义内容，优先级高于 emptyTitle/emptyDescription */
  emptyContent?: ReactNode
  size?: TableProps<T>['size']
}

export default function DataTable<T extends object>({
  rowKey,
  columns,
  dataSource,
  loading,
  pagination,
  errorText,
  onRetry,
  emptyTitle,
  emptyDescription,
  emptyContent,
  locale,
  size = 'small',
  ...rest
}: DataTableProps<T>) {
  const { token } = theme.useToken()

  if (errorText) {
    return (
      <Alert
        type="error"
        showIcon
        message={errorText}
        action={
          onRetry ? (
            <Button size="small" onClick={onRetry}>
              重试
            </Button>
          ) : undefined
        }
        style={{ borderColor: token.colorErrorBorder }}
      />
    )
  }

  const mergedPagination: TableProps<T>['pagination'] =
    pagination === undefined
      ? {
          pageSize: 10,
          showSizeChanger: true,
          pageSizeOptions: [10, 20, 50, 100],
          showTotal: (total: number) => `共 ${total} 条`,
        }
      : pagination

  return (
    <Table<T>
      {...rest}
      rowKey={rowKey}
      columns={columns}
      dataSource={dataSource}
      loading={loading}
      size={size}
      pagination={mergedPagination}
      locale={{
        emptyText: emptyContent ?? <EmptyState title={emptyTitle} description={emptyDescription} />,
        ...locale,
      }}
    />
  )
}
