// 路由配置（R34-P0：URL 前缀归位 · 资源/告警/诊断/平台）
// 菜单树、角色门槛、旧地址重定向统一在 src/constants/nav.ts
import { Fragment, lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { Spin, message } from 'antd'
import { isAdmin, getCurrentUser } from './utils/auth'
import { getHostGroups } from './services/api'
import MainLayout from './components/MainLayout'
import ProjectScope from './components/ProjectScope'
import { GlobalRefreshProvider } from './components/GlobalRefreshContext'
import { ProjectProvider, useProject } from './components/ProjectContext'
import { LEGACY_REDIRECTS, minRoleForPath, minProjectRoleForPath, PROJECT_ROLE_RANK } from './constants/nav'
import { OVERVIEW as OVERVIEW_META, ROUTES } from './constants/routeMeta'
import type { ProjectRole } from './constants/nav'

// 页面按路由懒加载（M5 打包优化）：首屏只加载壳 + 当前页，其余按需加载
const Login = lazy(() => import('./pages/Login'))
const Welcome = lazy(() => import('./pages/Welcome'))
const LogQuery = lazy(() => import('./pages/LogQuery'))
const DiagnosisQuality = lazy(() => import('./pages/DiagnosisQuality'))
const AIUsage = lazy(() => import('./pages/AIUsage'))
const MyCenter = lazy(() => import('./pages/MyCenter'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const ProjectWorkspace = lazy(() => import('./pages/ProjectWorkspace'))
const ClusterList = lazy(() => import('./pages/ClusterList'))
// R32-P1：集群内布局与子页面
const ClusterLayout = lazy(() => import('./pages/cluster/ClusterLayout'))
const ClusterOverviewRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.ClusterOverviewRoute })))
const NodesRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.NodesRoute })))
const WorkloadsRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.WorkloadsRoute })))
const WorkloadDetail = lazy(() => import('./pages/cluster/WorkloadDetail'))
const PodsRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.PodsRoute })))
const ServicesRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.ServicesRoute })))
const IngressListRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.IngressListRoute })))
const StorageRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.StorageRoute })))
const ConfigsRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.ConfigsRoute })))
const ConfigMapsRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.ConfigMapsRoute })))
const SecretsRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.SecretsRoute })))
const StorageClassesRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.StorageClassesRoute })))
const ClusterStatus = lazy(() => import('./pages/cluster/ClusterStatus'))
const InspectionRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.InspectionRoute })))
const GovernanceRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.GovernanceRoute })))
const ServiceAccountsRoute = lazy(() => import('./pages/cluster/adapters').then(m => ({ default: m.ServiceAccountsRoute })))
// 资源中心
const AgentEndpoints = lazy(() => import('./pages/AgentEndpoints'))
const HostManagement = lazy(() => import('./pages/HostManagement'))
const WebTerminal = lazy(() => import('./pages/WebTerminal'))
const HostSessionReplay = lazy(() => import('./pages/HostSessionReplay'))
const DbResourceList = lazy(() => import('./pages/DbResourceList'))
const ApplicationCenter = lazy(() => import('./pages/ApplicationCenter'))
const DbSync = lazy(() => import('./pages/DbSync'))
const VmApps = lazy(() => import('./pages/VmApps'))
const DbDetail = lazy(() => import('./pages/DbDetail'))
const SqlTerminal = lazy(() => import('./pages/SqlTerminal'))
// 告警监控
const AlertHandling = lazy(() => import('./pages/AlertHandling'))
const Tickets = lazy(() => import('./pages/Tickets'))
const AlertRulesHub = lazy(() => import('./pages/AlertRulesHub'))
const AlertSilences = lazy(() => import('./pages/AlertSilences'))
const NotificationCenter = lazy(() => import('./pages/NotificationCenter'))
const OnDuty = lazy(() => import('./pages/OnDuty'))
const LogSources = lazy(() => import('./pages/LogSources'))
// 诊断与自愈
const Runs = lazy(() => import('./pages/Runs'))
const RunDetail = lazy(() => import('./pages/RunDetail'))
const ApprovalHub = lazy(() => import('./pages/ApprovalHub'))
const AutomationPolicy = lazy(() => import('./pages/AutomationPolicy'))
const CustomTasks = lazy(() => import('./pages/CustomTasks'))
const ReleaseHistory = lazy(() => import('./pages/ReleaseHistory'))
const DiagnoseInsights = lazy(() => import('./pages/DiagnoseInsights'))
const ExecutionDetail = lazy(() => import('./pages/ExecutionDetail'))
// 平台
const ProjectResources = lazy(() => import('./pages/ProjectResources'))
const UserPermission = lazy(() => import('./pages/UserPermission'))
const PlatformAI = lazy(() => import('./pages/PlatformAI'))
const AuditTrace = lazy(() => import('./pages/AuditTrace'))
const Reports = lazy(() => import('./pages/Reports'))
const PlatformSettings = lazy(() => import('./pages/PlatformSettings'))
const CodeSecurity = lazy(() => import('./pages/CodeSecurity'))
const ProjectMembers = lazy(() => import('./pages/ProjectMembers'))
const UserAccessMatrix = lazy(() => import('./pages/UserAccessMatrix'))
const NotFound = lazy(() => import('./pages/NotFound'))


// 项目上下文访问旧扁平集群地址（/clusters/:id/*）时，自动补上 /p/:projectId 前缀
// —— 集群子页（工作负载详情、返回集群等）里可能仍写死扁平地址，此守卫保证项目内始终带前缀
function ProjectClusterRedirect({ children }: { children: JSX.Element }) {
  const { viewMode, activeProjectId } = useProject()
  const location = useLocation()
  if (viewMode === 'project' && activeProjectId && !location.pathname.startsWith('/p/')) {
    return <Navigate to={`/p/${activeProjectId}${location.pathname}${location.search}${location.hash}`} replace />
  }
  return children
}

function DashboardEntry() {
  const { viewMode } = useProject()
  return viewMode === 'project' ? <ProjectWorkspace /> : <Dashboard />
}

// 集群详情子路由：平台 /clusters/:id 与项目 /p/:projectId/clusters/:id 共用同一套
function clusterChildRoutes() {
  return [
    <Route key="overview" index element={<ClusterOverviewRoute />} />,
    <Route key="status" path="status" element={<ClusterStatus />} />,
    <Route key="nodes" path="nodes" element={<NodesRoute />} />,
    <Route key="workloads" path="workloads/:kind" element={<WorkloadsRoute />} />,
    <Route key="workload-detail" path="workloads/:kind/:namespace/:name" element={<WorkloadDetail />} />,
    <Route key="pods" path="pods" element={<PodsRoute />} />,
    <Route key="services" path="services" element={<ServicesRoute />} />,
    <Route key="ingresses" path="ingresses" element={<IngressListRoute />} />,
    <Route key="storage" path="storage" element={<StorageRoute />} />,
    <Route key="storageclasses" path="storageclasses" element={<StorageClassesRoute />} />,
    <Route key="configs" path="configs" element={<ConfigsRoute />} />,
    <Route key="governance" path="governance" element={<GovernanceRoute />} />,
    <Route key="configmaps" path="configmaps" element={<ConfigMapsRoute />} />,
    <Route key="secrets" path="secrets" element={<SecretsRoute />} />,
    <Route key="serviceaccounts" path="serviceaccounts" element={<ServiceAccountsRoute />} />,
    <Route key="inspection" path="inspection" element={<InspectionRoute />} />,
  ]
}

function RequireAuth({ children }: { children: JSX.Element }) {
  const token = localStorage.getItem('token')
  return token ? children : <Navigate to="/login" replace />
}

// 角色守卫：非指定角色跳转首页（admin 专属页面防越权访问）
function RequireRole({ role, children }: { role: string; children: JSX.Element }) {
  const token = localStorage.getItem('token')
  if (!token) return <Navigate to="/login" replace />
  let user: { role?: string } = {}
  try {
    user = JSON.parse(localStorage.getItem('user') || '{}')
  } catch {
    user = {}
  }
  if (user.role !== role) return <Navigate to="/dashboard" replace />
  return children
}

// 页面级守卫：最低角色统一从 nav.ts 查（不再手写每一条）
function guard(path: string, el: JSX.Element) {
  return minRoleForPath(path) === 'admin' ? <RequireRole role="admin">{el}</RequireRole> : el
}

// 无项目用户 → /welcome 空态页（保持登录态，不踢回登录页）
function ProjectGate({ children }: { children: JSX.Element }) {
  const { projectsReady, projects } = useProject()
  const user = getCurrentUser()
  if (user.role === 'admin') return children
  if (!projectsReady) {
    return <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 120 }}><Spin size="large" /></div>
  }
  if (projects.length === 0) return <Navigate to="/welcome" replace />
  return children
}

// 项目内角色守卫：路由与菜单同源（minProjectRoleForPath）
function RequireProjectRole({ need, children }: { need: ProjectRole; children: JSX.Element }) {
  const { activeProject } = useProject()
  const user = getCurrentUser()
  const navigate = useNavigate()
  // 平台管理员不受项目角色门槛限制（同一页面，权限更高）
  const isPlatformAdmin = user.role === 'admin'
  const rank = PROJECT_ROLE_RANK[(activeProject?.my_role || '') as ProjectRole] ?? 0
  const denied = !isPlatformAdmin && rank < PROJECT_ROLE_RANK[need]
  // 越权：只提示一次再回首页（dashboard 无项目角色门槛，不会循环跳转）
  const warned = useRef(false)
  useEffect(() => {
    if (denied && !warned.current) {
      warned.current = true
      message.warning('无该项目权限')
      navigate('/dashboard', { replace: true })
    }
  }, [denied, navigate])
  if (denied) return null
  return children
}

function guardProject(path: string, el: JSX.Element) {
  const need = minProjectRoleForPath(path)
  return need ? <RequireProjectRole need={need}>{el}</RequireProjectRole> : el
}

// 主机授权守卫：独立整屏页（/terminal）不在 MainLayout 内，需自行判定主机组授权
function RequireHostGrant({ children }: { children: JSX.Element }) {
  const [ok, setOk] = useState<boolean | null>(isAdmin() ? true : null)
  const navigate = useNavigate()
  useEffect(() => {
    if (isAdmin()) { setOk(true); return }
    getHostGroups()
      .then((d) => {
        const groups = (d as { groups?: Array<{ my_role?: string }> })?.groups || []
        setOk(groups.some((g) => !!g.my_role))
      })
      .catch(() => setOk(false))
  }, [])
  useEffect(() => {
    if (ok === false) {
      message.warning('无该主机组权限，请联系管理员授权')
      navigate('/dashboard', { replace: true })
    }
  }, [ok, navigate])
  if (ok === null) return <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 120 }}><Spin size="large" /></div>
  return ok ? children : null
}

// 旧地址重定向：替换前缀、保留尾部路径与 query（如 /web-terminal → /terminal）
function LegacyRedirect({ from, to }: { from: string; to: string }) {
  const loc = useLocation()
  const rest = loc.pathname.slice(from.length)
  const [path, query] = to.split('?')
  return <Navigate to={`${path}${rest}${query ? `?${query}` : loc.search}`} replace />
}

// 需要保留尾部路径（带参数）的旧前缀；其余旧地址只做精确匹配，避免吞掉未知路径
const LEGACY_PARAM_PREFIXES = new Set(['/web-terminal', '/executions'])

// 本文件已注册的菜单页路径（供开发期校验用，新增页面时两边同步）
const REGISTERED_NAV_PATHS = new Set([
  '/dashboard',
  '/logs/query',
  '/projects/members',
  '/diagnose/quality',
  '/ai-usage',
  '/my',
  '/clusters',
  '/resources/hosts',
  '/resources/agents',
  '/resources/databases',
  '/resources/applications',
  '/resources/db-sync',
  '/resources/vm-apps',
  '/alerts/handling',
  '/alerts/policies',
  '/alerts/on-duty',
  '/alerts/sources',
  '/approvals',
  '/diagnose/automation',
  '/diagnose/tasks',
  '/diagnose/release',
  '/code-security',
  '/diagnose/insights',
  '/platform/projects',
  '/platform/users',
  '/platform/access-matrix',
  '/platform/ai',
  '/platform/notifications',
  '/platform/audit',
  '/platform/reports',
  '/platform/settings',
])

// 开发期自检（生产构建不执行）：菜单事实源里的每个叶子都必须在这里注册路由，否则菜单会指向 404
if (import.meta.env.DEV) {
  const missing = [OVERVIEW_META.path, ...ROUTES.map((r) => r.path)].filter((p) => !REGISTERED_NAV_PATHS.has(p))
  if (missing.length) console.error('[nav] 下列菜单路径没有注册路由:', missing)
}

export default function App() {
  return (
    <ProjectProvider>
    <Suspense fallback={<div style={{ display: 'flex', justifyContent: 'center', paddingTop: 120 }}><Spin size="large" /></div>}>
    <Routes>
      <Route path="/login" element={<Login />} />
      {/* 无项目用户空态页（不渲染侧栏，保持登录态） */}
      <Route path="/welcome" element={<RequireAuth><Welcome /></RequireAuth>} />
      {/* 大屏：独立路由（无侧栏/顶栏框架），加载自研监控大屏（docs/monitor-bigscreen.html → frontend/public 同源服务） */}
      <Route
        path="/screen"
        element={
          <RequireAuth>
            <iframe src="/monitor-bigscreen.html?v=16" title="监控大屏"
              style={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', border: 0 }} />
          </RequireAuth>
        }
      />
      {/* 独立整屏终端：新标签页打开，不套平台侧栏（节点管理→Web 终端、数据库管理→SQL 终端） */}
      <Route path="/terminal" element={<RequireAuth><RequireHostGrant><WebTerminal standalone /></RequireHostGrant></RequireAuth>} />
      {/* 兼容旧地址 /web-terminal/:id、/resources/terminal/:id（重定向后仍带 host 路径段） */}
      <Route path="/terminal/:hostId" element={<RequireAuth><RequireHostGrant><WebTerminal standalone /></RequireHostGrant></RequireAuth>} />
      <Route path="/sql-terminal" element={<RequireAuth><SqlTerminal /></RequireAuth>} />
      <Route
        path="/"
        element={
          <RequireAuth>
            <ProjectGate>
              <GlobalRefreshProvider>
                <MainLayout />
              </GlobalRefreshProvider>
            </ProjectGate>
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="/dashboard" replace />} />
        <Route path="dashboard" element={<DashboardEntry />} />
        {/* ===== 项目作用域 /p/:projectId/*（项目 ID 进 URL，刷新/分享不丢上下文） ===== */}
        {/* 子路由复用同一批页面组件与守卫；ProjectScope 负责把 URL 里的项目同步进 Context */}
        <Route path="p/:projectId" element={<ProjectScope />}>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<DashboardEntry />} />
          <Route path="clusters" element={<ClusterList />} />
          <Route path="resources/hosts" element={guard('/resources/hosts', <HostManagement />)} />
          <Route path="resources/databases" element={<DbResourceList />} />
          <Route path="resources/applications" element={<ApplicationCenter />} />
          <Route path="resources/db-sync" element={guardProject('/resources/db-sync', <DbSync />)} />
          <Route path="resources/vm-apps" element={guardProject('/resources/vm-apps', <VmApps />)} />
          <Route path="alerts/handling" element={<AlertHandling />} />
          <Route path="alerts/tickets" element={<Tickets />} />
          <Route path="alerts/on-duty" element={<OnDuty />} />
          <Route path="logs/query" element={guardProject('/logs/query', <LogQuery />)} />
          <Route path="diagnose/insights" element={<DiagnoseInsights />} />
          <Route path="diagnose/quality" element={<DiagnosisQuality />} />
          <Route path="diagnose/release" element={<ReleaseHistory />} />
          <Route path="ai-usage" element={<AIUsage />} />
          <Route path="approvals" element={<ApprovalHub />} />
          <Route path="code-security" element={guardProject('/code-security', <CodeSecurity />)} />
          <Route path="projects/members" element={guardProject('/projects/members', <ProjectMembers />)} />
          <Route path="my" element={<MyCenter />} />
          <Route path="runs" element={<Runs />} />
          <Route path="runs/:id" element={<RunDetail />} />
        </Route>
        {/* 日志查询（2026-12-12）：平台/项目视图共用 */}
        <Route path="logs/query" element={guardProject('/logs/query', <LogQuery />)} />
        {/* 项目成员管理（项目管理员） */}
        <Route path="projects/members" element={guardProject('/projects/members', <ProjectMembers />)} />
        <Route path="workbench" element={<Navigate to="/approvals" replace />} />
        <Route path="diagnose/quality" element={<DiagnosisQuality />} />
        <Route path="ai-usage" element={<AIUsage />} />
        <Route path="my" element={<MyCenter />} />

        {/* ===== 资源中心 ===== */}
        <Route path="clusters" element={<ClusterList />} />
        <Route path="resources/hosts" element={guard('/resources/hosts', <HostManagement />)} />
        <Route path="resources/agents" element={guard('/resources/agents', <AgentEndpoints />)} />
        <Route path="resources/databases" element={<DbResourceList />} />
        <Route path="resources/applications" element={<ApplicationCenter />} />
        <Route path="resources/db-sync" element={guardProject('/resources/db-sync', <DbSync />)} />
        <Route path="resources/vm-apps" element={guardProject('/resources/vm-apps', <VmApps />)} />
        <Route path="resources/databases/:id" element={<DbDetail />} />
        <Route path="host-sessions/:id/replay" element={<HostSessionReplay />} />

        {/* ===== 告警监控 ===== */}
        <Route path="alerts/handling" element={<AlertHandling />} />
        <Route path="alerts/tickets" element={<Tickets />} />
        <Route path="alerts/policies" element={guard('/alerts/policies', <AlertRulesHub />)} />
        <Route path="alerts/silences" element={<Navigate to="/alerts/policies?tab=silences" replace />} />
        <Route path="alerts/on-duty" element={<OnDuty />} />
        <Route path="alerts/sources" element={guard('/alerts/sources', <LogSources />)} />

        {/* ===== 诊断与自愈 ===== */}
        <Route path="runs" element={<Runs />} />
        <Route path="runs/:id" element={<RunDetail />} />
        {/* R7：应用诊断助手已下线，旧入口重定向到故障处理 */}
        <Route path="diagnose/agent" element={<Navigate to="/runs" replace />} />
        <Route path="approvals" element={<ApprovalHub />} />
        <Route path="diagnose/strategy" element={<Navigate to="/approvals?tab=rules" replace />} />
        <Route path="diagnose/approvals" element={<Navigate to="/approvals?tab=center" replace />} />
        <Route path="diagnose/automation" element={guard('/diagnose/automation', <AutomationPolicy />)} />
        <Route path="diagnose/tasks" element={guard('/diagnose/tasks', <CustomTasks />)} />
        <Route path="diagnose/release" element={<ReleaseHistory />} />
        <Route path="code-security" element={guardProject('/code-security', <CodeSecurity />)} />
        <Route path="diagnose/insights" element={<DiagnoseInsights />} />
        <Route path="diagnose/traces" element={<Navigate to="/diagnose/insights?tab=traces" replace />} />
        <Route path="diagnose/timeline" element={<Navigate to="/diagnose/insights?tab=timeline" replace />} />
        <Route path="diagnose/eval" element={<Navigate to="/diagnose/insights?tab=eval" replace />} />
        <Route path="diagnose/executions" element={<Navigate to="/approvals?tab=executions" replace />} />
        <Route path="diagnose/executions/:planId" element={<ExecutionDetail />} />

        {/* ===== 平台 ===== */}
        <Route path="platform/projects" element={guard('/platform/projects', <ProjectResources />)} />
        <Route path="platform/users" element={guard('/platform/users', <UserPermission />)} />
        <Route path="platform/access-matrix" element={guard('/platform/access-matrix', <UserAccessMatrix />)} />
        <Route path="platform/ai" element={guard('/platform/ai', <PlatformAI />)} />
        <Route path="platform/notifications" element={guard('/platform/notifications', <NotificationCenter />)} />
        <Route path="platform/audit" element={guard('/platform/audit', <AuditTrace />)} />
        <Route path="platform/reports" element={<Reports />} />
        <Route path="platform/settings" element={guard('/platform/settings', <PlatformSettings />)} />

        {/* ===== 旧地址兼容（一条规则覆盖全部，见 constants/nav.ts） ===== */}
        {LEGACY_REDIRECTS.map(([from, to]) => {
          const base = from.replace(/^\//, '')
          return (
            <Fragment key={from}>
              <Route path={base} element={<LegacyRedirect from={from} to={to} />} />
              {LEGACY_PARAM_PREFIXES.has(from) && (
                <Route path={`${base}/*`} element={<LegacyRedirect from={from} to={to} />} />
              )}
            </Fragment>
          )
        })}

        {/* 未知路由兜底（审计缺口）：不再白屏，统一 404 页 */}
        <Route path="*" element={<NotFound />} />
      </Route>

      {/* R32-P1：点进集群 = 独立整页（不套平台 MainLayout），自带顶部返回条 + 集群左导航 */}
      <Route
        path="/clusters/:id"
        element={
          <RequireAuth>
            <ProjectClusterRedirect>
              <ClusterLayout />
            </ProjectClusterRedirect>
          </RequireAuth>
        }
      >
        {clusterChildRoutes()}
      </Route>

      {/* B3：项目内集群详情 /p/:projectId/clusters/:id/*（ProjectScope 校验 + 同 ClusterLayout + 同一套子路由） */}
      <Route
        path="/p/:projectId/clusters/:id"
        element={
          <RequireAuth>
            <ProjectScope />
          </RequireAuth>
        }
      >
        <Route element={<ClusterLayout />}>
          {clusterChildRoutes()}
        </Route>
      </Route>
    </Routes>
    </Suspense>
    </ProjectProvider>
  )
}
