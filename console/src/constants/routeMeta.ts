// 路由元数据唯一事实源（2026-12-13）
// 本文件只放「数据」：分组、叶子路由、概览、旧项目菜单。
// 权限判定 / 路径匹配 / 菜单过滤等「行为」统一在 src/constants/nav.ts。
// 约束：菜单最多两级（NAV_GROUPS → ROUTES）；叶子 path 必须是 App.tsx 里真实注册的路由。

export type Role = 'admin' | 'operator' | 'viewer'
export type ProjectRole = 'read' | 'operate' | 'manager'

/** 分组 key：仅分组标识，不是路由 */
export type NavGroupKey = 'g-alert' | 'g-diagnose' | 'g-ops' | 'g-resource' | 'g-platform'

export interface NavGroupMeta {
  key: NavGroupKey
  label: string
  icon: string
}

/** 叶子路由元数据（不含分组归属，供概览/旧菜单复用） */
export interface RouteLeaf {
  path: string              // 路由路径（真实 URL）
  label: string
  icon: string              // 图标名（MainLayout 映射成组件，本文件不依赖 antd）
  minRole?: Role            // 缺省 = 所有登录用户可见
  minProjectRole?: ProjectRole // 项目视图二元权限门槛
  requiresGrant?: 'host'    // 授权可见：admin，或被授予主机组权限的用户
}

export interface RouteMeta extends RouteLeaf {
  group: NavGroupKey        // 所属分组，决定菜单归属
}

/** 五个平台菜单分组（顺序 = 侧栏顺序） */
export const NAV_GROUPS: NavGroupMeta[] = [
  { key: 'g-alert', label: '告警监控', icon: 'WarningOutlined' },
  { key: 'g-diagnose', label: '诊断与自愈', icon: 'MedicineBoxOutlined' },
  { key: 'g-ops', label: '运维协同', icon: 'ThunderboltOutlined' },
  { key: 'g-resource', label: '资源池', icon: 'ClusterOutlined' },
  { key: 'g-platform', label: '平台设置', icon: 'SettingOutlined' },
]

/** 概览单独置顶，不占分组名额 */
export const OVERVIEW: RouteLeaf = { path: '/dashboard', label: '概览', icon: 'DashboardOutlined' }

/** 平台菜单全部叶子：数组顺序 = 菜单顺序 */
export const ROUTES: RouteMeta[] = [
  // 告警监控
  { path: '/alerts/handling', label: '实时告警', icon: 'AlertOutlined', group: 'g-alert' },
  { path: '/logs/query', label: '日志查询', icon: 'FileSearchOutlined', group: 'g-alert' },
  { path: '/alerts/policies', label: '告警策略与屏蔽', icon: 'SafetyOutlined', group: 'g-alert', minRole: 'admin' },
  { path: '/alerts/sources', label: '采集与监控源', icon: 'DatabaseOutlined', group: 'g-alert', minRole: 'admin' },

  // 诊断与自愈
  { path: '/diagnose/insights', label: '诊断中心', icon: 'NodeIndexOutlined', group: 'g-diagnose' },
  { path: '/runs', label: '诊断记录', icon: 'HistoryOutlined', group: 'g-diagnose' },
  { path: '/diagnose/quality', label: '诊断质量', icon: 'LineChartOutlined', group: 'g-diagnose' },
  { path: '/ai-usage', label: 'AI 用量', icon: 'BarChartOutlined', group: 'g-diagnose' },
  { path: '/diagnose/automation', label: '自愈策略', icon: 'ControlOutlined', group: 'g-diagnose', minRole: 'admin' },

  // 运维协同
  { path: '/approvals', label: '工单与审批', icon: 'AuditOutlined', group: 'g-ops' },
  { path: '/alerts/on-duty', label: '排班管理', icon: 'CalendarOutlined', group: 'g-ops' },
  { path: '/diagnose/release', label: '发布历史', icon: 'RocketOutlined', group: 'g-ops' },
  { path: '/platform/reports', label: '报表', icon: 'BarChartOutlined', group: 'g-ops' },
  { path: '/projects/members', label: '成员管理', icon: 'TeamOutlined', group: 'g-ops', minProjectRole: 'manager' },
  { path: '/code-security', label: '代码与安全', icon: 'CodeOutlined', group: 'g-ops', minProjectRole: 'manager' },
  { path: '/diagnose/tasks', label: '定时与批量任务', icon: 'ClockCircleOutlined', group: 'g-ops', minRole: 'admin' },

  // 资源池
  { path: '/clusters', label: '容器集群', icon: 'ClusterOutlined', group: 'g-resource' },
  { path: '/resources/hosts', label: '主机与虚拟机', icon: 'DesktopOutlined', group: 'g-resource', requiresGrant: 'host' },
  { path: '/resources/databases', label: '数据库管理', icon: 'DatabaseOutlined', group: 'g-resource' },
  { path: '/resources/applications', label: '应用中心', icon: 'AppstoreOutlined', group: 'g-resource' },
  { path: '/resources/db-sync', label: '数据库同步', icon: 'DatabaseOutlined', group: 'g-resource', minProjectRole: 'operate' },
  { path: '/resources/vm-apps', label: '虚拟机应用', icon: 'DesktopOutlined', group: 'g-resource', minProjectRole: 'operate' },
  { path: '/resources/agents', label: 'Agent 接入', icon: 'ApiOutlined', group: 'g-resource', minRole: 'admin' },

  // 平台设置
  { path: '/platform/projects', label: '项目管理', icon: 'ApartmentOutlined', group: 'g-platform', minRole: 'admin' },
  { path: '/platform/users', label: '用户与权限', icon: 'UserOutlined', group: 'g-platform', minRole: 'admin' },
  { path: '/platform/access-matrix', label: '权限矩阵', icon: 'TeamOutlined', group: 'g-platform', minRole: 'admin' },
  { path: '/platform/ai', label: 'AI 配置与知识库', icon: 'RobotOutlined', group: 'g-platform', minRole: 'admin' },
  { path: '/platform/notifications', label: '通知配置', icon: 'NotificationOutlined', group: 'g-platform', minRole: 'admin' },
  { path: '/platform/audit', label: '审计日志', icon: 'AuditOutlined', group: 'g-platform', minRole: 'admin' },
  { path: '/platform/settings', label: '系统设置', icon: 'SettingOutlined', group: 'g-platform', minRole: 'admin' },
]

/**
 * @deprecated 旧项目工作台一级菜单，仅保留兼容（visibleProjectNav / minProjectRoleForPath）。
 * 新代码统一用 ROUTES + visibleNav；项目视图与平台视图同一套菜单。
 */
export const LEGACY_PROJECT_NAV: RouteLeaf[] = [
  { path: '/dashboard', label: '项目概览', icon: 'DashboardOutlined' },
  { path: '/clusters', label: '集群', icon: 'ClusterOutlined' },
  { path: '/resources/databases', label: '数据库', icon: 'DatabaseOutlined' },
  { path: '/resources/hosts', label: '主机跳板机', icon: 'DesktopOutlined', requiresGrant: 'host' },
  { path: '/alerts/handling', label: '告警监控', icon: 'AlertOutlined' },
  { path: '/logs/query', label: '日志查询', icon: 'FileSearchOutlined' },
  { path: '/diagnose/insights', label: '诊断中心', icon: 'MedicineBoxOutlined' },
  { path: '/diagnose/quality', label: '诊断质量', icon: 'LineChartOutlined' },
  { path: '/ai-usage', label: 'AI 用量', icon: 'BarChartOutlined' },
  { path: '/approvals', label: '工单与审批', icon: 'AuditOutlined' },
  { path: '/alerts/on-duty', label: '排班管理', icon: 'CalendarOutlined' },
  { path: '/diagnose/release', label: '发布历史', icon: 'RocketOutlined' },
  { path: '/code-security', label: '代码与安全', icon: 'CodeOutlined' },
  { path: '/projects/members', label: '成员管理', icon: 'TeamOutlined', minProjectRole: 'manager' },
]
