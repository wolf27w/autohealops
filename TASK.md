# TASK.md — 任务板

> 规则：
> 1. 一条需求一个 T 编号，写清「做什么 / 像谁 / 怎么算完成」。
> 2. 验收项逐条打勾，**没打勾 = 没做完**，不许口头说"已完成"。
> 3. 跨会话保留；完成的挪到归档区，只留最近 10 条。

## 进行中

（空）

## 待办

### 后续（不在本轮）
- [x] B1：A1 剩余单维度 `visible_*` 已迁移 12 个模块（alerts/approvals/on_duty/clusters/code_security/db_diagnosis/stats/release/timeline/eval/trace/agent_endpoints）；`runs` 保留独立实现（其可见项目=直接项目 ∪ 直连集群关联项目，与 visible_scope 口径不同）
- [x] F6：深色模式第一轮（侧栏/菜单/集群侧栏/卡片/文本色 token 化；浅色硬编码 239 处改 CSS 变量；CDP 实测 dashboard 背景 rgb(14,20,18)）
- [x] F8：移动端基础可用（<768px 侧栏改抽屉、表格横滚、弹窗不超屏、头部精简；CDP 实测 375px 登录/仪表盘 scrollWidth=375，抽屉可打开；告警页仅保留 5 个关键列、审批页保留 3 个关键列，均无横向溢出）
- [x] B6：日志轮转已接系统 cron（`17 * * * *`，`scripts/rotate_logs.sh`，>50MB 才转，归档保留 7 份）
- [x] B7：IM 告警群已按项目 `notify_config_id` 路由，审批走项目流程；无新增缺口

### T-20261212-26 前端补齐：AI 用量与诊断配额 ✅
- [x] `GET /ai-usage/summary`：今日/窗口调用、tokens、成本；按模型/按天/按项目
- [x] `GET /ai-usage/logs`：明细（非 admin 只看自己）
- [x] 今日额度读 Redis 配额计数（用户维度 + 项目维度）
- [x] 前端 `/ai-usage` 页 + 平台/项目菜单
- [x] 实测 admin scope=all / viewer scope=mine，接口 200；ci_check ✅
- 提交：`573d53a6` `10244814`

### T-20261212-25 自动标注 + 质量预警 + 模型回填 ✅
- [x] `POST /eval/auto-annotate`：隐式反馈→评测标注（correct/wrong），人工优先不覆盖
- [x] 质量预警：故障类型有用率<50% 且评价≥5 → 通知管理员（Redis 每日去重），每小时巡检
- [x] `scripts/backfill_diagnosis_model.py`：按 model_config_id 回填（实测 0 候选——历史 model_config_id 全空，无法回填）
- [x] 前端「按修复结果自动标注」按钮
- [x] 实测：auto-annotate 0 候选、alert-check 0 告警（当前数据未触发）
- [x] ci_check ✅
- 提交：`57a85811` `ac1d36ab`

### T-20261212-24 诊断质量三项对比 + 评测趋势 ✅
- [x] 按故障类型：诊断数/已评价/有用率（Top10）——实测 CrashLoopBackOff 451 条 / 88.9%
- [x] 按模型：解析 model_used 统计（flash 136 / pro 42 / unknown 435 老数据）
- [x] 评测趋势：run_history 保留 50 次 + `GET /eval/history`（实测写入 1 条）
- [x] 前端：两张对比表 + 趋势表
- [x] ci_check ✅
- 提交：`704339c8` `3fdc1945`

### T-20261212-23 低质量诊断自动进评测集 ✅
- [x] 近 N 天「置信度<0.5」或「被标无用」→ trace_id(alert-<id>)
- [x] 滚动评估集「自动待评（近N天）」，幂等合并（实测 8 条，二次 0 条）
- [x] `POST /api/v1/eval/auto-enroll`（operator/admin）+ 质量页按钮
- [x] ci_check ✅
- 提交：`0aed32ea` `64400ead`

### T-20261212-22 诊断质量看板 ✅
- [x] `/fault-diagnoses/quality` 增强：评价分布 + 有用率 + 低置信度清单 + 被标无用清单
- [x] 诊断质量/失败统计按用户可见范围收敛（非 admin 只看自己可见告警/集群）
- [x] 前端 `/diagnose/quality`：KPI + 失败原因分布 + 失败 Top 故障 + 待复盘两个清单
- [x] 实测：admin 69 条诊断 / 16 条低置信度；viewer 0（范围内无诊断）
- [x] ci_check ✅
- 提交：`e9f03a4f` `1917dae5`

### T-20261212-21 A2 第一步：统一待办只读视图 ✅
- [x] `GET /api/v1/requests`：聚合工单/审批单/DB 审核单，统一结构 + 计数
- [x] 可见性：admin 全量；非 admin 按项目/数据库收敛（实测 admin 205 → viewer 32）
- [x] 前端 `/workbench` 待办中心（筛选/计数/跳转），平台与项目菜单都有
- [x] 3 个归一化单测；全量 1409 用例 + ci_check ✅
- [x] 已知限制：每源取最近 200 条；工单源沿用「在途」口径
- 提交：`a3a4fd55` `7ccdf944`

### T-20261212-20 A3 状态机表驱动（工单）✅
- [x] `state_machines.TICKET`：状态/流转/标签单一定义
- [x] `ticket_service` 从状态机派生常量（单一事实源）
- [x] `GET /api/v1/meta/state-machine/{name}`（实测返回 6 个状态、open 可流转 4 个）
- [x] 前端工单按钮改由接口生成，保留本地兜底表
- [x] 7 个单测 + 全量 1406 用例通过，ci_check ✅
- 提交：`cd81b6f5` `76261bda`

### T-20261212-19 A1 可见性统一入口（第一批）✅
- [x] `Scope` + `visible_scope` + `can` + `alert_visible_conds`
- [x] 迁移 8 个高风险模块（诊断/证据/资源/仪表盘/工单/告警）
- [x] 直接 `visible_*` 调用 64 → 46；新增 5 个纯函数单测
- [x] 全量单测 1399 用例通过，ci_check ✅
- 提交：`8cbd0ee5` `9aab728f` `c9d6bb53`

### T-20261212-14 角色页面细化（第 2 波余下）
- [x] 三个角色首页差异化：平台总览（admin 快捷入口条）/ 项目页同壳按角色模块配置渲染（manager：覆盖+告警+诊断+队列+管理工具；operate：覆盖+告警+诊断+我的待办；read：覆盖+告警+诊断+申请引导）
- [x] 项目管理员「成员管理」页（增删本项目成员，只能授 read/operate）
- [x] `Can` 组件 + `useCapabilities`（动作级权限）
- [x] 死页面清理（ApprovalCenter / DiagnosticCenter / FaultDiagnosis 已删）
- [x] 成员页提示已补：顶部说明「项目管理员可添加只读/运维；manager 角色由平台管理员授予」

### T-20261212-15 会签 + DB 工单接入
- [x] 指派排除申请者；已有处理人时仅当前处理人/admin 可结单
- [x] DB 审核单自动建工单 + 审批/驳回同步（迁移 p13dbticket001）
- [x] 会签策略：老板定「任一人批准即可」——现有节点 receivers=项目全部 manager、approve_count=1，已符合

### T-20261212-16 agent 代理 Jenkins
- [x] agent 新增 JenkinsRequest 隧道代理（jenkinsproxy，限制 http/https + 方法白名单 + 32MB）
- [x] JenkinsInstance 加 mode/cluster_id（迁移 p14jenkinsagent001）
- [x] JenkinsClient 用 httpx 自定义 transport 走隧道，现有方法零改动
- [x] 前端实例表单：接入方式 direct/agent + 所属集群
- [x] agent 自报：`-config agent.yaml` → 注册后发 plugin_report → 平台自动建实例（mode=agent）
- [x] token 只留 agent：上报只带 name/url/user，平台 `api_token_encrypted` 留空
- [x] 多 Jenkins：`jenkins:` 支持数组（每项 name/url/user/token_env），按 agent_key 路由
- [x] 同集群只保留一条，重复上报即更新（实测 upsert：agent-99999 建/更新/清理）
- [ ] 未实测：本机无在线 agent（hub.connected=[]），需在有 agent 的集群验证真实构建
- [ ] 部署要求：agent 挂载 agent.yaml（`-config` 或 AGENT_CONFIG_FILE）+ 环境变量注入 Jenkins token")

### T-20261212-09 第 1 波：角色契约（后端）
- **做什么**：`/auth/me` 返回 `projects[{id,name,role}]` + `has_project` + `platform_role`；`visible_scope(user)` 统一入口；`GET /auth/capabilities` 动作表
- **验收**：
  - [x] 三种账号（admin / 项目 manager / 无项目用户）调用 `/auth/me` 返回正确结构
  - [x] 现有列表接口改走 visible_scope 后 `make test` 全绿
- **状态**：已完成

### T-20261212-10 第 2 波：前端三视角布局
- **做什么**：`/admin/*`、`/p/:pid/*`、`/welcome` 路由重构；项目切换器；`platformNav`/`projectNav`；`<Can action>`；三张首页 + 空态页
- **验收**：
  - [x] 三种角色登录后落点正确
  - [x] 无项目用户看到空态页（不白屏、不跳登录）
  - [x] 菜单与路由守卫同源（直接输 URL 也拦得住）
- **状态**：已完成

### T-20261212-11 日志轮转自动化
- **做什么**：`rotate_logs.sh` 接 crontab 或 K8s CronJob
- **状态**：待确认（不擅自建定时任务）

## 已完成（最近 10 条）

### T-20261213-14 A1 SSE/WS ticket + B3 项目集群 URL + B6 详情/设置模板 ✅
- [x] A1：新增 `POST /auth/ws-ticket`（Redis 一次性 ticket，60s）；dashboard/screen/workload SSE 与 Pod 日志 WS 全部改 `?ticket=`，`?token=` 返回 401/close 4001
- [x] 前端：Dashboard、WorkloadLogsModal、PodLogStreamModal 全部先换票再建连；重连自动换新票
- [x] B3：新增 `/p/:projectId/clusters/:id/*`，项目内集群链接带项目前缀；旧 `/clusters/:id` 保留
- [x] B6：新增 `DetailPage` / `SettingsPage` 模板并导出
- [x] 验证：ticket 实测 `ticket=` SSE 200、`token=` 401；`make ci` ✅（1461+109）；`tsc`/build 4.24s；routes 475


### T-20261213-13 批次 1+2 并发：告警项目隔离 + AI 用量项目汇总 + 页面模板迁移 ✅
- [x] A2 告警合并：合并键加入项目归属（project_id + cluster + ns + fault_type + service），跨项目同名服务不再合并；6 个单测
- [x] A3 AI 用量：`/ai-usage/summary?project_id=` 返回 `project_scope`（总/今日/成员 Top），read 成员不返回；前端概览新增本项目用量卡
- [x] B1 页面迁移 9 个：用户管理/权限/项目成员、应用中心/日志查询/日志源、告警规则/排班/发布历史
- [x] 验证：`make ci` ✅（1461 + 109）；`tsc -b` 0；`npm run build` 4.37s；admin 项目汇总冒烟 200


### T-20261213-12 服务层拆分 + 页面模板批次 2 ✅
- [x] 新增 `console/src/services/http.ts`：axios 实例/401 提示/业务码解包集中管理；`api.ts` 只保留接口函数
- [x] 工单列表：PageHeader + FilterBar + DataTable
- [x] 主机管理：PageHeader + FilterBar + DataTable + EmptyState；分组选择保留原行为
- [x] 用户与权限：壳层页头改 PageHeader；UserManagement/Permissions 子页待下一批迁
- [x] 验证：`tsc -b` 0；`npm run build` 4.27s


### T-20261213-11 项目 ID 进 URL（架构第 3 步）✅
- [x] 新增 `/p/:projectId/*` 嵌套路由（dashboard/clusters/resources/alerts/logs/diagnose/ai-usage/approvals/code-security/members/my/runs）
- [x] `ProjectScope`：URL 项目校验 + Context 同步；非成员回 `/welcome`
- [x] `ProjectContext`：activeProjectId 优先 URL，localStorage 仅旧平路径兜底
- [x] `MainLayout`：菜单/搜索/选中态自动带 `/p/:id` 前缀，平台菜单不加前缀
- [x] 项目管理「进入项目」跳 `/p/{id}/dashboard`；CDP 深链刷新/菜单跳转/返回项目管理均验证通过
- [x] `tsc -b` 0；`npm run build` 4.17s


### T-20261213-10 页面模板迁移样板（告警/工单/数据库）✅
- [x] 告警页：PageHeader + FilterBar + DataTable，筛选/列/展开/批量解决/轮询逻辑不变
- [x] 工单审批页：PageHeader + FilterBar + 三张 DataTable；can_decide 审批逻辑不变
- [x] 数据库列表：PageHeader + FilterBar + DataTable + PermissionButton；增删改/批量诊断/行点击不变
- [x] 新增 `docs/FRONTEND-PAGE-ARCHITECTURE.md`：加页面流程、三种模板、权限规则、迁移顺序
- [x] 验证：`tsc -b` 0；`npm run build` 4.34s


### T-20261213-09 页面/架构地基：路由单一事实源 + UI 组件层 ✅
- [x] 新增 `console/src/constants/routeMeta.ts`：5 个导航分组 + 30 个叶子 + 概览，作为菜单/门槛/搜索的唯一数据源
- [x] `nav.ts` 改为从 routeMeta 构建，保留原导出签名；结构深比较与旧 NAV/PROJECT_NAV 完全一致
- [x] `App.tsx` 增加 DEV-only 路由覆盖断言：nav 中每个 path 必须在 App 注册
- [x] 新增 UI 组件层：`PageHeader / DataTable / FilterBar / PermissionButton / EmptyState`
- [x] ProjectWorkspace 样板迁移：页头改 PageHeader、无项目空态改 EmptyState
- [x] 验证：`tsc -b` 0；`npm run build` 4.04s；路由/菜单行为无变化


### T-20261213-08 RBAC 审计与权限收口（第二批 P1）✅
- [x] 工单转单：from-alert 校验告警读权限，from-approval 校验项目/申请人权限
- [x] 审批：列表/详情返回 `can_decide`，前端审批按钮按它显隐
- [x] 评测写接口（annotations/sets/run）收紧为 operator；GET 保持登录可见
- [x] Run 全部子资源加读/写权限校验；Execution 详情/回滚按告警集群权限校验
- [x] VM 应用：列表按可见主机过滤，建/改/删/探测校验 host operate
- [x] 告警屏蔽：列表/预览/增删改统一 operator，viewer 不可见
- [x] 日志查询：cluster_id + log_source_id 必须同集群；全局源仅 admin
- [x] AI 用量：非 admin 传 project_id 必须属于该项目
- [x] 验证：`make ci` ✅（1455 + 109）；`tsc -b`/`npm run build` ✅；viewer 实测 alert-silences/eval-annotations/vm-apps 403，approvals can_decide=false


### T-20261213-07 RBAC 审计与权限收口（第一批）✅
- [x] 后端 P0：db-sync 按库授权校验/列表过滤；custom-tasks toggle/run-now 补任务权限；alert-actions 补告警访问权限；资源治理批量扩缩/重启逐集群 operate 校验（force 仅 admin）
- [x] 前端：补齐 `/resources/agents`、`/platform/audit`、`/code-security`、`/resources/db-sync`、`/resources/vm-apps` 路由守卫；全局搜索只搜当前角色可见菜单
- [x] 集群页写权限：项目 read 隐藏编辑/删除/改副本/重启/发布/exec/隔离；operate 可日常操作；manager/admin 可删除/创建
- [x] 补充：存储挂载/环境变量编辑、HPA 创建/编辑/删除也已按 canOperate/canManage 收紧；PodDetailDrawer/ClusterOverview 为纯只读无需改
- [x] 验证：`tsc -b` 0；`npm run build` 4.51s；`make ci` ✅（1455 + 109 用例）


### T-20261213-06 项目钻取 + 用户权限矩阵 + 我的工作台 ✅
- [x] 移除管理员顶栏项目下拉，改为「项目管理 → 进入项目」钻取；项目内页头面包屑 +「返回项目管理」
- [x] 管理员默认不选项目（平台总览）；普通用户默认第一个项目
- [x] `/platform/projects` 改为「项目管理」，项目列表/标题区加「进入项目」
- [x] 新增 `GET /api/v1/access-matrix`（用户 + 平台角色 + 项目角色 + 直接授权数，无 N+1）
- [x] 新增「用户与权限矩阵」页 `/platform/access-matrix`（搜索/角色筛选/项目角色 Tag）
- [x] 新增「我的工作台」页 `/my`（我的工单 / 我的审批 / 我的诊断，只读）
- [x] 验证：`make ci` ✅；迁移无新增；`tsc -b`/`npm run build` ✅；access-matrix 实测 200（4 用户）


### T-20261213-05 统一角色页面（管理员/项目管理/项目用户同一套 UI）✅
- [x] 导航统一：所有角色使用同一 `NAV`（分组结构一致），平台设置组仅 admin 可见；项目管理/项目用户不再使用另一套 PROJECT_NAV
- [x] 去掉「平台管理 / 项目工作台」切换；顶部只保留项目选择器（admin 多「全部项目（平台总览）」）
- [x] `/dashboard` 同一入口：admin 未选项目 = 平台总览，选中项目 = 项目工作台；普通用户恒为项目工作台
- [x] 项目角色门槛对 admin 放行；项目页仍按 manager/operate/read 配模块
- [x] CDP 实测：admin 菜单 6 组（含平台设置）、默认平台首页；viewer 菜单 5 组、无平台设置、落到项目页
- [x] tsc/build 通过


### T-20261213-04 R17 数据库同步 + R41 虚拟机应用（MVP）✅
- [x] R17：新增 `db_sync_tasks` 表/迁移 `p16dbsync001`；MySQL 系 → MySQL 系单向同步，同名主键源库覆盖；显式表清单、无主键表跳过、分批 upsert、状态/结果落库
- [x] R17 API：`GET/POST/PUT/DELETE /db-sync/tasks` + `POST /{id}/run`；前端 `/resources/db-sync`
- [x] R41：新增 `vm_apps` 表/迁移 `p17vmapp001`；VM 应用纳管（host_id / systemd unit / 部署目录 / 日志白名单 / 端口）
- [x] R41 探测：进程 TOP / systemd 状态 / 日志尾部 / 磁盘占用，固定只读角色；前端 `/resources/vm-apps`
- [x] 验证：42 个新单测通过；迁移 p15→p17 已执行；`make ci` ✅（1413+109）；`tsc -b`/`npm run build` ✅；接口 `/db-sync/tasks`、`/vm-apps` 200
- 说明：R41 本轮只做「资产 + 只读探测」；接入诊断 Agent 的 vm-app 域（工具路由/提示词/风险矩阵）未做，需下一轮


### T-20261213-03 A6 部署前置包 + 前端错误边界 + Jenkins 代理集成测试 ✅
- [x] A6：新增 `scripts/preflight_prod.sh`（9 组只读检查、强制显式 context、生产 context 默认拒绝、dry-run）与 `docs/RUNBOOK-A6-PRODUCTION-DEPLOY.md`
- [x] 前端：新增全局 `ErrorBoundary` + `NotFound` 404 页；未知路由不再白屏
- [x] Jenkins：新增 `jenkinsproxy` HTTP 集成测试（GET/POST 转发、URL 前缀/方法拒绝、空 token），`go test` + `go build` 通过
- [x] 验证：`bash -n` 0、preflight dry-run 9 组全跳过且不访问集群；`tsc -b` 0；`npm run build` 4.18s；`make ci` ✅（1413 + 109 用例）


### T-20261213-01 第 1 批：可配置 + 可见（B4/F1/F2）✅
- [x] B4：诊断配额 / 工单 SLA / 质量预警阈值存入 system_settings，空值回退 .env，改完即生效
- [x] F1：系统设置新增「系统参数」页签（8 个参数，留空跟随 env、0=关闭/不限）
- [x] F2：新增 `GET /stats/dashboard-extras`（诊断有用率/低置信度、AI 今日成本、待认领工单，按可见范围收敛）
- [x] F2 前端：仪表盘态势脊柱下三格指标带，独立异步接口不拖慢首屏
- [x] 实测：admin/viewer 接口 200；settings 写入 12/3/45 后读回一致，重置为空恢复默认；`get_int` 回退 10
- [x] `make ci` ✅（OpenAPI 已重生成、routes 467 条）；`tsc -b` + `npm run build` ✅（4.09s）

### T-20261213-02 第 2 批：权限与流程收口（B2/B3/F3/F4/F5）✅
- [x] B2：状态机注册 `approval` / `db_approval`，`/meta/state-machines` 返回 3 个；新增 2 组单测
- [x] B3：工单审批页数据库审核单支持直接通过/驳回（立即执行 / 驳回理由）
- [x] F3：项目工作台增加平台管理员提示条、manager/read 角色标签、角色范围说明
- [x] F4：CodeSecurity / DbResourceList / DbDetail 的 admin 按钮改用 `<Can action="platform:*">`
- [x] F5：顶栏项目切换器旁显示项目角色徽标（项目管理员/运维成员/只读成员）
- [x] F7：补「审计日志」「Agent 接入」两个有路由无菜单入口
- [x] 验证：`tsc -b` + `npm run build` ✅；`make ci` ✅（1409 用例通过，skip 1）

### T-20261212-18 自动诊断广播 + 审批台待认领 + 指定索引日志 ✅
- [x] 自动诊断落库后按项目广播站内消息（根因+建议，直达告警）
- [x] ApprovalHub 新增「待认领」（未指派 + project 范围 + open），工单序列化补 assignee_scope
- [x] `/logs/search` 支持 `index` 覆盖日志源默认索引；日志页新增索引输入框
- [x] 全量验证：compileall / tsc / build 4.12s / ci_check ✅
- 提交：`f9b2ec0d` `0519f1a9`


### T-20261212-17 并发批：角色契约 + 通知广播 + 日志页 + 待认领 ✅
- **验收（实测）**：
  - [x] `/auth/me`：admin → projects=[{BGS项目,manager}]、has_project=true；viewer → projects=[{BGS项目,operate}]
  - [x] `/auth/capabilities`：admin=`[platform:*]`；viewer(operate)=`[diagnosis:view,ticket:create,service:operate]`
  - [x] 诊断结果广播：`notify_project_members` 已接到手动重诊成功路径
  - [x] 日志查询页 `/logs/query`（平台+项目菜单）
  - [x] 批量发布改走 `/release/batch-trigger`（service_names 数组）
  - [x] 无项目用户 → `/welcome` 空态页（ProjectGate）
  - [x] `tsc` / `npm run build` / `ci_check.sh` 全绿；api+edge 重启后 health 200
- **提交**：`cc40fb21` `078d9433` `6d688afb` `1f8142e7` `0a96ab03`

### T-20261212-13 诊断配额 + 工单待认领 + SLA ✅
- **验收（全部通过）**：
  - [x] 三级配额实测：同一告警第 **4 次**被拒（上限 3）；间隔锁生效（10 分钟内重诊直接拒）
  - [x] `ai_usage_logs` 表已建（12 列），`tickets.assignee_scope` 已加
  - [x] 自动转人工单带 `assignee_scope=project`，工单页支持「待认领」筛选
  - [x] 项目工作台待办纳入待认领单
  - [x] SLA 扫描挂入后台（5 分钟）：2h 提醒项目/平台管理员，24h 升级平台管理员
  - [x] `ci_check.sh` ✅ passed，api 重启后 health 200
- **配置**：`DIAG_QUOTA_USER_DAILY=10`、`DIAG_QUOTA_PROJECT_DAILY=20`、`DIAG_QUOTA_ALERT_DAILY=3`、`DIAG_QUOTA_ALERT_INTERVAL_SECONDS=600`、`TICKET_SLA_REMIND_HOURS=2`、`TICKET_SLA_ESCALATE_HOURS=24`
- **提交**：`f6c0cd63` `0d0312c0` `91924f36` `5e95b939`

### T-20261212-12 诊断权限收紧 + 重新诊断按钮 ✅
- **验收（全部通过）**：
  - [x] 创建诊断（app + db）统一要求 `manager`，普通只读成员只能看报告
  - [x] 告警诊断面板：无结果 / 上轮结果（stale）都显示「重新诊断」按钮
  - [x] 重诊成功后删除该告警的失败记录（`diagnosis_failures`）与空结果占位；成功记录保留
  - [x] `compileall` / `tsc` / `npm run build` / `ci_check.sh` 全绿；api 已重启
- **提交**：`2b770b45` `96cba7ac`（+ openapi 同步）

### T-20261212-08 第 0 波：P0 越权止血 + 工单状态机修复 ✅
- **验收（全部通过）**：
  - [x] 诊断创建：`task_type=db` 分支补 `check_db_permission(..., "manager")`
  - [x] DB 诊断执行：`/db-diagnosis/{id}/run` 由 `read` 提升到 `manager`
  - [x] 工单状态机补 `pending_approval` / `in_progress`（含流转表 + 默认列表）
  - [x] 删除工单守卫：仅 `open` 可删，审批通过/执行中/已结单一律拒绝
  - [x] `_sync_ticket` 字段名修复（`username` / `type`），审批拒绝不再 500
  - [x] namespace 配额列表、namespace-list、workloads 列表按可见 ns 收敛
  - [x] `/logs/search` 无 `cluster_id`/`log_source_id` 时拒绝（平台级日志源仅 admin）
  - [x] `compileall` 通过；api 单测 **1389 通过（skip 1）**、ai **109 通过**
  - [x] api 重启后 `/health` 200、edge `/api/v1/auth/config` 200
- **提交**：见 git log（fix(sec)/fix(ticket) 三笔）

### T-20261212-07 登录页重做 ✅
- **验收**：LDAP 开关联动（`ldap_enabled` 控制显隐）；记住账号（不存口令）；`tsc` + `build` 通过；DOM 实测元素齐全
- **提交**：`7c466285`

### T-20261212-01 网关路由 / proto / 配置覆盖 / OpenAPI 漂移 ✅
- **验收**：routes 436→456；proto 一致；配置覆盖 7 项补齐；OpenAPI `--check` 通过
- **提交**：`ba71dd4c` `2268c138` `39d72929` `e51afa5f`

### T-20261212-04 全量 CI + 安全批次提交 + 日志轮转 ✅
- **验收**：CI passed、1498 用例、15 个安全文件分 5 笔提交、logs 1.0G→197M
- **提交**：`a25d70a1` `693d572c` `aba25638` `fa5294c0` `f767935b`

## 遗留 / 风险

- `console/dist` 与源码需保持同步：前端改动后必须 `npm run build`
- 旧代码处置规则：死代码直接删（单独 commit）；有路由无菜单的先判明；旧接口保留一个版本 + Deprecation 头；旧表不删只停写
- 死页面清单（待第 2 波处理）：`ApprovalCenter` / `DiagnosticCenter` / `FaultDiagnosis` 无引用；`Tickets` / `AuditTrace` / `Runs` / `AgentEndpoints` / `ExecutionDetail` 无菜单

## 使用说明（给我自己）

- 开工：把老板这句话填进「进行中」，缺项就**先问**。
- 收工：跑验收命令，贴关键数字，打勾。
- 需求变更：新开一条，不覆盖旧的验收项。
