// 导航行为层：菜单树 / 角色门槛 / 路径匹配 / 旧地址重定向
// 数据（分组、路由、概览、旧项目菜单）唯一事实源在 src/constants/routeMeta.ts
// 约束：菜单最多两级（NavGroup → NavLeaf）；叶子 key 必须是真实路由路径
// 详见 docs/P0-NAV-EXECUTION-PLAN-2026-11-13.md
import { NAV_GROUPS, ROUTES, OVERVIEW as OVERVIEW_META, LEGACY_PROJECT_NAV } from './routeMeta'
import type { Role, ProjectRole, RouteLeaf } from './routeMeta'

export type { Role, ProjectRole } from './routeMeta'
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

/** routeMeta 的 path → NavLeaf.key；未设置的门槛不落键，保持对象形状与旧数据一致 */
function toLeaf(r: RouteLeaf): NavLeaf {
  const leaf: NavLeaf = { key: r.path, label: r.label, icon: r.icon }
  if (r.minRole) leaf.minRole = r.minRole
  if (r.minProjectRole) leaf.minProjectRole = r.minProjectRole
  if (r.requiresGrant) leaf.requiresGrant = r.requiresGrant
  return leaf
}

// 概览单独置顶，不占模块名额
export const OVERVIEW: NavLeaf = toLeaf(OVERVIEW_META)

// 超管平台管理视图（≤ 2 级分组）：分组顺序 = NAV_GROUPS，叶子顺序 = ROUTES
export const PLATFORM_NAV: NavGroup[] = NAV_GROUPS.map((g) => ({
  key: g.key,
  label: g.label,
  icon: g.icon,
  children: ROUTES.filter((r) => r.group === g.key).map(toLeaf),
}))

// 旧的项目导航保留作兼容导出（数据见 routeMeta.LEGACY_PROJECT_NAV）；新代码统一使用 NAV
export const PROJECT_NAV: NavLeaf[] = LEGACY_PROJECT_NAV.map(toLeaf)

// 向后兼容：默认 NAV 指向平台管理视图
export const NAV: NavGroup[] = PLATFORM_NAV

// 开发期自检：路由元数据不能有重复 path / 空分组（不影响生产运行）
if (import.meta.env.DEV) {
  const seen = new Set<string>()
  for (const r of [OVERVIEW_META, ...ROUTES]) {
    if (seen.has(r.path)) console.error(`[nav] routeMeta 存在重复 path: ${r.path}`)
    seen.add(r.path)
  }
  for (const g of NAV_GROUPS) {
    if (!ROUTES.some((r) => r.group === g.key)) console.error(`[nav] routeMeta 分组为空: ${g.key}`)
  }
}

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
