# TASK.md — 任务板

> 规则：
> 1. 一条需求一个 T 编号，写清「做什么 / 像谁 / 怎么算完成」。
> 2. 验收项逐条打勾，**没打勾 = 没做完**，不许口头说"已完成"。
> 3. 跨会话保留；完成的挪到归档区，只留最近 10 条。

## 进行中

（空）

## 待办

### T-20261212-02 处理未提交的安全加固批次（15 个文件）
- **做什么**：审阅并提交 api 11 个 + executor 4 个安全改动（hmac 比较、Secret 明文审计、可见范围过滤）
- **验收**：
  - [ ] 逐个 diff 审阅，确认无半成品
  - [ ] 分笔提交（按 api / executor）
  - [ ] 提交后 CI 本地 8 步全绿
- **状态**：待确认

### T-20261212-03 日志清理与轮转
- **做什么**：executor.log 已 937M，配置轮转（scripts/rotate_logs.sh，>50MB 触发/保留 7 份）
- **验收**：
  - [ ] logs/ 总量降到 <200M
  - [ ] 轮转任务可自动执行（crontab 或 K8s CronJob）
- **状态**：待确认

### T-20261212-04 补跑单元测试
- **做什么**：`api/tests/test_host_credentials.py` 连真实 MySQL，需要 192.168.6.99 可达
- **验收**：
  - [ ] VPN 覆盖 192.168.6.0/24 后 `make test` 全绿（588+ 用例）
- **状态**：阻塞（环境：DB 不可达）

## 已完成（最近 10 条）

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
