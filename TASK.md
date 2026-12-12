# TASK.md — 任务板

> 规则：
> 1. 一条需求一个 T 编号，写清「做什么 / 像谁 / 怎么算完成」。
> 2. 验收项逐条打勾，**没打勾 = 没做完**，不许口头说"已完成"。
> 3. 跨会话保留；完成的挪到归档区，只留最近 10 条。

## 进行中

### T-20261212-07 登录页：LDAP 开关联动 + 恢复记住账号 + 视觉重做
- **做什么**：
  1. LDAP：`ldap_enabled=true` 时显示「本地 / LDAP」切换，关闭则完全不显示
  2. 恢复「记住账号」（用户名存 localStorage；**密码不落本地**，交给浏览器密码管理器）
  3. 按 DESIGN.md 重做视觉：冷灰纸 + 石绿、零阴影、细线、6–8px 圆角、深浅色都适配
- **像谁（参照）**：项目统一口径（DESIGN.md「冷静的作战指挥台」），与 Dashboard 同一套 token
- **验收**：
  - [ ] `npm run build` 通过
  - [ ] 8000 端口打开登录页正常渲染，无控制台报错
  - [ ] LDAP 开关打开/关闭两种状态显示正确
  - [ ] 勾选记住账号 → 刷新页面用户名自动回填；取消勾选 → 清除
  - [ ] 深色模式下登录页不闪白、对比度正常
- **落点**：`console/src/pages/Login.tsx`（必要时 `index.css` 加登录页专用类）
- **状态**：进行中

## 待办

### T-20261212-05 日志轮转自动化
- **做什么**：`rotate_logs.sh` 手工跑过一次，未接入定时（crontab 或 K8s CronJob）
- **验收**：
  - [ ] 定时任务生效且保留策略正确
- **状态**：待确认（老板未授权建定时任务）

### T-20261212-06 启动整套服务做真实冒烟
- **做什么**：验证 edge 路由放行后，Runs/CodeSecurity/ProjectWorkspace/IngressList/登录页接口不再 404
- **验收**：
  - [ ] `curl` 上述接口返回非 404
  - [ ] 页面能点通
- **状态**：待确认（会连共享 DB，需老板点头）

## 已完成（最近 10 条）

### T-20261212-04 全量 CI + 安全改动提交 + 日志轮转 ✅
- **验收（全部通过）**：
  - [x] VPN 连通后 `./scripts/ci_check.sh --with-frontend-build` **✅ CI check passed**
  - [x] 单测 **1389 + 109 = 1498** 个用例全绿（4.9s / 0.1s）
  - [x] 安全加固 15 个文件审阅完毕，按 5 个主题分笔提交（a25d70a1 / 693d572c / aba25638 / fa5294c0 / f767935b）
  - [x] 校验引用完整性：`text` 已导入、`_check_can_operate` 存在、`visible_*` 四个函数齐全、`ImpersonatedClient` 无调用方
  - [x] 日志轮转：`logs/` **1.0G → 197M**（executor.log 937M → archive/*.gz）
  - [x] 前端 dist 重新构建（21:03）

### T-20261212-01 修复网关路由 / proto / 配置覆盖 / OpenAPI 漂移 ✅
- **做什么**：修掉"功能写好但跑不通"的四类问题
- **验收（全部通过）**：
  - [x] proto 两份一致（`CreateNamespace` 已同步，stub 本就齐全）
  - [x] `make routes` → edge/routes.json **436 → 456 条**，补齐 20 条（runs/code-security/web-proxy/approvals.summary/auth.config）
  - [x] 配置覆盖补齐 7 项（AGENT_RUN_MAX_DEPTH/CALLS/SECONDS/TOKENS、AGENT_CALL_TIMEOUT_SECONDS/RETRIES、ENABLE_BACKGROUND_WORKERS）
  - [x] OpenAPI 契约重新导出，`--check` 通过
  - [x] py_compile api/ai、tsc、go build executor/edge、crypto-test 全绿
- **提交**：ba71dd4c / 2268c138 / 39d72929 / e51afa5f

## 遗留 / 风险

- 单元测试无法在离线环境跑完：588 个用例通过后卡在 `test_host_credentials`（连 192.168.6.99 真实库，TCP 无响应）。
- 本地 8 个端口全部无监听，服务已停约 25h；启动依赖 VPN 覆盖 192.168.6.0/24。
- `console/dist` 比源码旧（`MainLayout.tsx`、`Login.tsx` 有改动未构建）。

## 使用说明（给我自己）

- 开工：把老板这句话填进「进行中」，缺项就**先问**。
- 收工：跑验收命令，贴关键数字，打勾。
- 需求变更：新开一条，不覆盖旧的验收项。
