// DbWorkbench 相关共享类型/常量：子组件与主组件共用，避免子组件反向 import 主组件造成循环依赖。

export interface ConsoleConn {
  id: number
  name: string
  db_type?: string
  database?: string
  group_name?: string
  host?: string
  port?: number
  source?: string
  status?: string
  cluster_id?: number | null
  collect_enabled?: boolean
  inspect_enabled?: boolean
}

export interface SchemaData {
  databases: string[]
  tables: { db: string; name: string }[]
  views: { db: string; name: string }[]
  routines: { db: string; name: string; type: string }[]
  events: { db: string; name: string; extra?: string }[]
}

export const EMPTY_SCHEMA: SchemaData = { databases: [], tables: [], views: [], routines: [], events: [] }
