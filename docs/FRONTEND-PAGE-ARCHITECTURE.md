# 前端页面架构（2026-12-13）

> 目标：页面骨架统一、路由/菜单/权限同源、加功能只写业务，不重复写布局。
> 当前阶段：路由单一事实源 + UI 组件层已落地；项目 ID 进 URL 为下一步。

## 1. 目录约定

```
console/src/
  constants/routeMeta.ts   # 唯一路由元数据：菜单分组 / 叶子 / 门槛
  constants/nav.ts          # 从 routeMeta 生成菜单/守卫/搜索（兼容旧导出）
  components/ui/            # 通用页面组件
  pages/<domain>/           # 业务页面
  services/                 # 按域拆的 API（新增接口优先放这里）
  app/                      # 后续放路由注册表/守卫（路线图）
```

## 2. 加一个页面

1. 在 `routeMeta.ts` 的 `ROUTES` 加一条：
   ```ts
   { path: '/resources/foo', label: 'Foo', icon: 'AppstoreOutlined', minProjectRole: 'operate' }
   ```
2. 在 `App.tsx` 注册路由（当前阶段仍手写 JSX；DEV 断言会检查覆盖）。
3. 页面使用 UI 组件：
   ```tsx
   <PageHeader title="Foo" extra={<Button>新建</Button>} />
   <FilterBar>...</FilterBar>
   <DataTable rowKey="id" columns={columns} dataSource={rows} loading={loading} errorText={error} onRetry={load} />
   ```
4. 动作按钮优先用 `<PermissionButton action="...">`；页面里不要再写 `isAdmin()` 控制按钮。

## 3. 页面模板

### ListPage

- `PageHeader`：标题 / 副标题 / 角色 Tag / 右侧操作
- `FilterBar`：搜索 + 筛选 + 刷新
- `DataTable`：加载 / 错误 / 空态三态，默认小号表格
- 危险操作二次确认；批量操作收进工具条

### DetailPage

- 页头：对象名 / 状态 / 环境 / 关键操作
- Tabs 分块；每块一个 Card，不自造多层卡片套卡片
- 空态说明“为什么没有”和“下一步做什么”

### SettingsPage

- 分组表单 + 底部固定保存栏
- 保存成功/失败反馈统一

## 4. 权限规则

- 路由级：`routeMeta.ts` 的 `minRole / minProjectRole`
- 动作级：`useCapabilities().can(action)` / `<PermissionButton>`
- 后端：`require_admin / require_operator / require_any_user` + 资源级 `check_*_permission`
- 页面禁止直接写 `isAdmin()` 决定按钮（历史页面逐步迁移）

## 5. 项目上下文（路线图）

当前：`ProjectContext` 用 localStorage 保存活动项目；管理员从「项目管理」进入项目。

目标：
```
/p/:projectId/dashboard
/p/:projectId/alerts
/p/:projectId/tickets
```
- 项目 ID 进 URL，刷新/分享/多标签不串项目
- 平台页保持 `/platform/*`
- 迁移时先改路由与 Context，再逐页去掉 `viewMode` 判断

## 6. 样式纪律

- 颜色只用 `theme.useToken()` 或 CSS 变量（`--brand/--ink/--line/--surface/--bg-soft`）
- 零阴影、圆角 ≤ 8、细线分隔
- 数字等宽；表格默认小号；卡片间距 12–16
- 深色模式必须同时看：`html[data-theme='dark']`

## 7. 迁移顺序

1. 告警、工单审批、数据库列表（样板）
2. 其余列表页
3. 详情页
4. 设置页
5. 项目 URL 化

每迁一页：`tsc -b` + `npm run build` + 页面点通，再提交。
