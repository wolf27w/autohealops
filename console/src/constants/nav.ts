// 导航唯一事实源：菜单树 / 角色门槛 / 路径匹配 / 旧地址重定向
// 约束：菜单最多两级（NavGroup → NavLeaf）；叶子 key 必须是真实路由路径
// 详见 docs/P0-NAV-EXECUTION-PLAN-2026-11-13.md

export type Role = 'admin' | 'operator' | 'viewer'
export type ProjectRole = 'read' | 'operate' | 'manager'
export type ViewMode = 'platform' | 'project'

export interface NavLeaf {
  key: string              // 路由路径
  label: string
  icon: string             // 图标名（MainLayout 里映射成组件，本文件不依赖 antd）
  minRole?: Role           // 缺省 = 所有登录用户可见
  minProjectRole?: ProjectRole // 项目视图二元权限门槛
  requiresGrant?: 'host'   // 授权可见：admin，或被授予主机组权限的用户（由 canSee/visibleNav 按 hostGrant 判定）
}

export interface NavGroup {
  key: string              // g-*，仅分组标识，不是路由
  label: string
  icon: string
  children: NavLeaf[]
}

export const ROLE_RANK: Record<Role, number> = { viewer: 1, operator: 2, admin: 3 }
export const PROJECT_ROLE_RANK: Record<ProjectRole, number> = { read: 1, operate: 2, manager: 3 }

// 概览单独置顶，不占模块名额
export const OVERVIEW: NavLeaf = { key: '/dashboard', label: '概览', icon: 'DashboardOutlined' }

// 超管平台管理视图（≤ 2 级分组）
export const PLATFORM_NAV: NavGroup[] = [
  {
    key: 'g-alert', label: '告警监控', icon: 'WarningOutlined',
    children: [
      { key: '/alerts/handling', label: '实时告警', icon: 'AlertOutlined' },
      { key: '/logs/query', label: '日志查询', icon: 'FileSearchOutlined' },
      { key: '/alerts/policies', label: '告警策略与屏蔽', icon: 'SafetyOutlined', minRole: 'admin' },
      { key: '/alerts/sources', label: '采集与监控源', icon: 'DatabaseOutlined', minRole: 'admin' },
    ],
  },
  {
    key: 'g-diagnose', label: '诊断与自愈', icon: 'MedicineBoxOutlined',
    children: [
      { key: '/diagnose/insights', label: '诊断中心', icon: 'NodeIndexOutlined' },
      { key: '/diagnose/quality', label: '诊断质量', icon: 'LineChartOutlined' },
      { key: '/ai-usage', label: 'AI 用量', icon: 'BarChartOutlined' },
      { key: '/diagnose/automation', label: '自愈策略', icon: 'ControlOutlined', minRole: 'admin' },
    ],
  },
  {
    key: 'g-ops', label: '运维协同', icon: 'ThunderboltOutlined',
    children: [
      { key: '/my', label: '我的工作台', icon: 'UserOutlined' },
      { key: '/approvals', label: '工单与审批', icon: 'AuditOutlined' },
      { key: '/alerts/on-duty', label: '排班管理', icon: 'CalendarOutlined' },
      { key: '/diagnose/release', label: '发布历史', icon: 'RocketOutlined' },
      { key: '/platform/reports', label: '报表', icon: 'BarChartOutlined' },
      { key: '/projects/members', label: '成员管理', icon: 'TeamOutlined', minProjectRole: 'manager' },
      { key: '/code-security', label: '代码与安全', icon: 'CodeOutlined', minProjectRole: 'manager' },
      { key: '/diagnose/tasks', label: '定时与批量任务', icon: 'ClockCircleOutlined', minRole: 'admin' },
    ],
  },
  {
    key: 'g-resource', label: '资源池', icon: 'ClusterOutlined',
    children: [
      { key: '/clusters', label: '容器集群', icon: 'ClusterOutlined' },
      { key: '/resources/hosts', label: '主机与虚拟机', icon: 'DesktopOutlined', requiresGrant: 'host' },
      { key: '/resources/databases', label: '数据库管理', icon: 'DatabaseOutlined' },
      { key: '/resources/applications', label: '应用中心', icon: 'AppstoreOutlined' },
      { key: '/resources/db-sync', label: '数据库同步', icon: 'DatabaseOutlined', minProjectRole: 'operate' },
      { key: '/resources/vm-apps', label: '虚拟机应用', icon: 'DesktopOutlined', minProjectRole: 'operate' },
      { key: '/resources/agents', label: 'Agent 接入', icon: 'ApiOutlined', minRole: 'admin' },
    ],
  },
  {
    key: 'g-platform', label: '平台设置', icon: 'SettingOutlined',
    children: [
      { key: '/platform/projects', label: '项目管理', icon: 'ApartmentOutlined', minRole: 'admin' },
      { key: '/platform/users', label: '用户与权限', icon: 'UserOutlined', minRole: 'admin' },
      { key: '/platform/access-matrix', label: '权限矩阵', icon: 'TeamOutlined', minRole: 'admin' },
      { key: '/platform/ai', label: 'AI 配置与知识库', icon: 'RobotOutlined', minRole: 'admin' },
      { key: '/platform/notifications', label: '通知配置', icon: 'NotificationOutlined', minRole: 'admin' },
      { key: '/platform/audit', label: '审计日志', icon: 'AuditOutlined', minRole: 'admin' },
      { key: '/platform/settings', label: '系统设置', icon: 'SettingOutlined', minRole: 'admin' },
    ],
  },
]

// 旧的项目导航保留作兼容导出；新代码统一使用 NAV（同一套菜单，权限过滤）
export const PROJECT_NAV: NavLeaf[] = [
  { key: '/dashboard', label: '项目概览', icon: 'DashboardOutlined' },
  { key: '/clusters', label: '集群', icon: 'ClusterOutlined' },
  { key: '/resources/databases', label: '数据库', icon: 'DatabaseOutlined' },
  { key: '/resources/hosts', label: '主机跳板机', icon: 'DesktopOutlined', requiresGrant: 'host' },
  { key: '/alerts/handling', label: '告警监控', icon: 'AlertOutlined' },
  { key: '/logs/query', label: '日志查询', icon: 'FileSearchOutlined' },
  { key: '/diagnose/insights', label: '诊断中心', icon: 'MedicineBoxOutlined' },
  { key: '/diagnose/quality', label: '诊断质量', icon: 'LineChartOutlined' },
  { key: '/ai-usage', label: 'AI 用量', icon: 'BarChartOutlined' },
  { key: '/approvals', label: '工单与审批', icon: 'AuditOutlined' },
  { key: '/alerts/on-duty', label: '排班管理', icon: 'CalendarOutlined' },
  { key: '/diagnose/release', label: '发布历史', icon: 'RocketOutlined' },
  { key: '/code-security', label: '代码与安全', icon: 'CodeOutlined' },
  { key: '/projects/members', label: '成员管理', icon: 'TeamOutlined', minProjectRole: 'manager' },
]

// 向后兼容：默认 NAV 指向平台管理视图
export const NAV: NavGroup[] = PLATFORM_NAV

/** 拍平所有叶子（全局搜索、最长前缀匹配都用它） */
export function flattenNav(): NavLeaf[] {
  return NAV.flatMap((g) => g.children)
}

/** canSee / visibleNav 的可选判定参数 */
export interface NavSeeOpts {
  /** 是否已授予主机组权限（admin 恒为 true 由其自身判定，无需额外传） */
  hostGrant?: boolean
  /** 当前项目内角色（read / operate / manager），用于二元权限判定 */
  projectRole?: ProjectRole | string | null
}

/** 该叶子是否需要主机组授权（admin 或 my_role 非空才可见） */
export function needsHostGrant(leaf: NavLeaf): boolean {
  return leaf.requiresGrant === 'host'
}

export function canSee(role: string, leaf: NavLeaf, opts?: NavSeeOpts): boolean {
  // 超级管理员恒可见
  if (role === 'admin') return true
  // 主机授权叶子：非 admin 按 hostGrant 判定
  if (needsHostGrant(leaf) && !opts?.hostGrant) return false
  // 项目角色门槛判定
  if (leaf.minProjectRole) {
    const rank = PROJECT_ROLE_RANK[(opts?.projectRole ?? '') as ProjectRole] ?? 0
    if (rank < PROJECT_ROLE_RANK[leaf.minProjectRole]) return false
  }
  // 平台角色门槛判定
  if (leaf.minRole) {
    return (ROLE_RANK[role as Role] ?? 0) >= ROLE_RANK[leaf.minRole]
  }
  return true
}

/** 按角色过滤平台菜单：整组为空则不渲染。不传 opts 时主机授权叶子仅 admin 可见（向后兼容） */
export function visibleNav(role: string, opts?: NavSeeOpts): NavGroup[] {
  return NAV
    .map((g) => ({ ...g, children: g.children.filter((n) => canSee(role, n, opts)) }))
    .filter((g) => g.children.length > 0)
}

/** 按角色过滤项目工作台菜单（一级直达） */
export function visibleProjectNav(role: string, opts?: NavSeeOpts): NavLeaf[] {
  return PROJECT_NAV.filter((n) => canSee(role, n, opts))
}

/** 最长前缀匹配：/alerts/tickets/12 → /alerts/tickets；/clusters/3/pods → /clusters */
export function matchNavKey(pathname: string): string | undefined {
  const keys = [OVERVIEW.key, ...flattenNav().map((n) => n.key)].sort((a, b) => b.length - a.length)
  return keys.find((k) => pathname === k || pathname.startsWith(k + '/'))
}

/** 该路径要求的最低角色（App.tsx 守卫用，替代手写 RequireRole） */
export function minRoleForPath(pathname: string): Role | undefined {
  const k = matchNavKey(pathname)
  return flattenNav().find((n) => n.key === k)?.minRole
}

/** 该路径要求的项目内最低角色（项目视图守卫用，2026-12-12） */
export function minProjectRoleForPath(pathname: string): ProjectRole | undefined {
  const all = [...flattenNav(), ...PROJECT_NAV]
  const keys = all.map((n) => n.key).sort((a, b) => b.length - a.length)
  const k = keys.find((x) => pathname === x || pathname.startsWith(x + '/'))
  return all.find((n) => n.key === k)?.minProjectRole
}

/** 当前路径应展开的分组 key（手风琴用） */
export function navOpenKeys(pathname: string): string[] {
  const k = matchNavKey(pathname)
  const g = NAV.find((x) => x.children.some((c) => c.key === k))
  return g ? [g.key] : []
}

/** 全局搜索项：label 带上分组名，便于区分同名页面 */
export function searchItems(): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [
    { value: OVERVIEW.key, label: `概览 / ${OVERVIEW.label}` },
  ]
  for (const g of NAV) {
    for (const n of g.children) out.push({ value: n.key, label: `${g.label} / ${n.label}` })
  }
  return out
}

/** 旧地址 → 新地址（前缀匹配，保留尾部路径与 query，见 App.tsx 的 LegacyRedirect） */
export const LEGACY_REDIRECTS: Array<[string, string]> = [
  // 资源
  ['/host-management', '/resources/hosts'],
  ['/web-terminal', '/terminal'],
  ['/resources/terminal', '/terminal'],
  ['/resources/overview', '/platform/projects'],
  ['/resource-governance', '/clusters'],
  ['/zombie-services', '/clusters'],
  ['/node-management', '/clusters'],
  // 告警
  ['/alerts', '/alerts/handling'],
  ['/alert-handling', '/alerts/handling'],
  ['/tickets', '/alerts/tickets'],
  ['/alerts/silences', '/alerts/policies?tab=silences'],
  ['/alert-silences', '/alerts/policies?tab=silences'],
  ['/notifications', '/platform/notifications'],
  ['/notify-center', '/platform/notifications'],
  ['/alerts/notifications', '/platform/notifications'],
  ['/on-duty', '/alerts/on-duty'],
  ['/log-sources', '/alerts/sources'],
  ['/alert-policies', '/alerts/policies'],
  // 旧的重定向遗留
  ['/records', '/alerts/handling'],
  ['/batch', '/alerts/handling'],
  // 诊断
  ['/diagnostic', '/resources/databases'],
  ['/fault-diagnosis', '/alerts/handling'],
  ['/fault-diagnosis/cluster', '/alerts/handling'],
  ['/fault-diagnosis/app', '/alerts/handling'],
  ['/agent', '/diagnose/agent'],
  ['/strategy', '/approvals?tab=rules'],
  ['/self-heal-rules', '/approvals?tab=rules'],
  ['/approval-flows', '/approvals?tab=flows'],
  ['/custom-tasks', '/diagnose/tasks'],
  ['/release-history', '/diagnose/release'],
  ['/executions', '/approvals?tab=executions'],
  // 平台
  ['/user-permission', '/platform/users'],
  ['/users', '/platform/users'],
  ['/projects', '/platform/users'],
  ['/permissions', '/platform/users'],
  ['/ai-models', '/platform/ai'],
  ['/prompts', '/platform/ai?tab=prompts'],
  ['/prompt-suggestions', '/platform/ai?tab=suggestions'],
  ['/knowledge', '/platform/ai?tab=knowledge'],
  ['/im-groups', '/platform/notifications'],
  ['/audit', '/platform/audit'],
  ['/reports', '/platform/reports'],
  ['/stats', '/platform/reports'],
  ['/settings', '/platform/settings'],
]
