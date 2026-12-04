# AutoHealOps 安全加固与“规则展示”口径

> 背景：平台部署在 K8s；担心应用被攻破后代码/逻辑被破解。
> 先说结论：**没有“攻不破/破解不了”的应用**。证书和隐藏规则不是防线；目标是减少入口、限制影响、可检测、可恢复。

---

## 1. 先分清三件事

| 说法 | 实际含义 | 证书/隐藏规则能解决吗 |
|---|---|---|
| **攻破应用** | 攻击者拿到代码执行/账号/接口权限 | 不能；靠漏洞管理、最小权限、隔离 |
| **破解应用** | 逆向代码、抄逻辑、绕过授权 | 不能；靠服务端执行、法律/合同，不靠混淆 |
| **防篡改** | 别人改镜像/二进制 | 镜像签名、准入控制、代码签名 |

> 如果攻击者已经拿到 Pod 的执行权限，他就能读镜像、配置、环境变量、ServiceAccount Token；这时只能靠“他拿不到什么”和“能多快发现”。

---

## 2. K8s 加固清单（优先做）

### 2.1 网络
- [ ] 默认拒绝的 `NetworkPolicy`（namespace 内 default-deny）。
- [ ] 只放行必要流量：
  - `edge → api`
  - `api → ai / executor / executor-logs / hub`
  - `hub → agent`（出站）
  - 监控/日志采集按需
- [ ] 禁止 Pod 直接访问公网（除必要出口，走 egress gateway/白名单）。
- [ ] 禁止 `hostNetwork`、`hostPath`（除明确需要，如 CA/PVC）。
- [ ] 不把 Docker socket 挂进业务 Pod。

### 2.2 身份与权限
- [ ] 每个服务一个 ServiceAccount，不共用 `default`。
- [ ] `automountServiceAccountToken: false`（不需要 K8s API 的服务）。
- [ ] RBAC 最小权限；禁止 `cluster-admin` 绑定到业务 SA。
- [ ] 禁止在 Pod 里用长期 kubeconfig；用 SA + 短期 Token。
- [ ] 人类运维走 SSO + MFA，不用共享账号。

### 2.3 Pod 安全
- [ ] 启用 Pod Security Standards `restricted`（或等价）：
  - `runAsNonRoot: true`
  - `allowPrivilegeEscalation: false`
  - `readOnlyRootFilesystem: true`（需要写的目录用 emptyDir/PVC）
  - `capabilities.drop: ["ALL"]`
  - `seccompProfile: RuntimeDefault`
  - AppArmor/SELinux（节点支持时）
- [ ] 禁止 `privileged: true`。
- [ ] 设置 requests/limits，防资源耗尽。
- [ ] 只读挂载 ConfigMap/Secret。

### 2.4 Secret 与配置
- [ ] K8s Secret 开启静态加密（KMS/外部 KMS）。
- [ ] 生产用 External Secrets/Sealed Secrets，不把明文 Secret 放 Git。
- [ ] Secret 不以环境变量全量注入（能挂文件就挂文件）。
- [ ] 密钥轮换：DB/Token/CA/证书分别有周期。
- [ ] 禁止把 Secret 打到日志/异常/工单。

### 2.5 镜像与供应链
- [ ] 镜像用 digest 固定，不用 `latest`。
- [ ] 私有仓库 + 镜像扫描（漏洞/恶意层）。
- [ ] 镜像签名（cosign/Notation）+ 准入校验（Kyverno/Gatekeeper）。
- [ ] SBOM 生成与归档。
- [ ] 基础镜像最小化（distroless/alpine），不带 shell/包管理器（除非需要）。
- [ ] CI 里做依赖漏洞扫描。

### 2.6 运行时与审计
- [ ] K8s audit log 开启，保留足够时间。
- [ ] 运行时检测（Falco/Tetragon 等）告警异常进程/逃逸/敏感文件访问。
- [ ] 限制 `exec`/`attach`/`port-forward` 权限；生产走审批。
- [ ] 监控异常外联、DNS、横向移动。
- [ ] 定期演练：Pod 被攻破后的隔离/取证/轮换。

### 2.7 平台自身
- [ ] Edge 只暴露 443/8000；9095 只对 Agent 网段。
- [ ] 内部服务不暴露公网。
- [ ] WAF/限流/防暴力破解。
- [ ] 管理接口加 MFA/审批。
- [ ] 备份 + 恢复演练（含 CA/证书/Secret）。

---

## 3. 应用加固清单

- [ ] 认证：SSO/OIDC、MFA、会话过期、登出失效。
- [ ] 授权：每个接口都校验资源权限，不靠前端隐藏。
- [ ] 输入校验：类型/长度/白名单；SQL 参数化；命令参数化。
- [ ] 输出编码：防 XSS；安全响应头（CSP/HSTS/X-Frame-Options）。
- [ ] SSRF：URL allowlist，禁止内网/metadata。
- [ ] 文件上传：类型/大小/病毒扫描；不落 Web 根目录。
- [ ] 反序列化：禁用不安全反序列化。
- [ ] 依赖：锁定版本、漏洞扫描、SBOM。
- [ ] 错误处理：不泄露堆栈/路径/密钥。
- [ ] 日志：审计关键操作；脱敏。
- [ ] 速率限制：登录/API/导出/批量。
- [ ] 备份/恢复：DB/配置/证书。

---

## 4. “规则展示”怎么定

### 4.1 可以公开的
- 面向用户的安全政策/隐私政策。
- 漏洞披露政策（security.txt / 安全响应邮箱）。
- 高层级安全说明（“我们使用 mTLS、最小权限、审计”）。
- 用户可见的业务规则：审批步骤、权限说明、风控提示。
- 状态页/公告。

### 4.2 不要公开的
- NetworkPolicy/RBAC/防火墙的具体规则。
- 内部 IP/端口/拓扑/服务名。
- Secret/Token/证书私钥/CA 私钥。
- WAF 规则、限流阈值、风控阈值。
- 管理接口/调试接口/内部 API。
- 代码里的授权算法/许可证校验细节。

> 公开“规则”不会让攻击者放弃；只会降低他的成本。**安全不能靠隐藏，但也没必要主动给地图。**

### 4.3 如果“规则”是业务规则
- 可以在 UI 展示，提升透明度/信任。
- 但**必须服务端强制执行**；前端展示只是说明，不是控制。
- 不要暴露精确阈值/内部评分模型；展示“规则类别 + 用户该怎么做”即可。

---

## 5. 如果担心“被攻破后破解应用”

| 目标 | 做法 |
|---|---|
| 不让攻击者拿到代码 | 做不到（镜像/运行时总能被读）；只能不把敏感逻辑放客户端 |
| 不让攻击者拿到密钥 | 最小权限、Secret 挂载、短周期、KMS/HSM、轮换 |
| 不让攻击者横向移动 | NetworkPolicy、SA 隔离、禁止 cluster-admin |
| 不让攻击者长期停留 | 运行时检测、审计、告警、隔离 |
| 不让攻击者改镜像 | 镜像签名 + 准入控制 |
| 降低逆向价值 | 核心逻辑服务端执行；客户端只做展示 |
| 法律保护 | 许可协议、代码签名、版权；不是技术“防破解” |

**结论**：如果攻击者已经攻破 Pod，代码被读是必然的；你要做的是让他**拿不到密钥、出不去、留不久、改了会被发现**。

---

## 6. 建议的落地顺序

1. **网络**：default-deny NetworkPolicy + 只放行必要流量。
2. **权限**：每服务 SA、关 automount、RBAC 最小化。
3. **Pod**：restricted 安全上下文、非 root、只读根、drop caps。
4. **Secret**：KMS 加密、外部 Secret、轮换。
5. **镜像**：digest 固定、扫描、签名、准入。
6. **审计/检测**：audit log、运行时告警、异常外联。
7. **应用**：权限/输入/SSRF/限流/依赖扫描。
8. **演练**：Pod 被攻破、密钥泄露、CA 轮换。

---

## 7. 验收标准

- **AC-1**：namespace 默认拒绝，只有白名单流量通。
- **AC-2**：业务 Pod 非 root、只读根、drop ALL、无 privilege。
- **AC-3**：无业务 Pod 挂 docker.sock / hostPath（除审批例外）。
- **AC-4**：Secret 加密，Git 无明文。
- **AC-5**：镜像 digest 固定 + 扫描 + 签名校验。
- **AC-6**：K8s audit + 运行时告警可用。
- **AC-7**：管理接口 MFA/审批；exec 有审计。
- **AC-8**：公开页面不含内部拓扑/RBAC/阈值/密钥。
- **AC-9**：被攻破演练能在 30 分钟内隔离、轮换、恢复。

---

*本文是安全加固基线；“规则展示”按第 4 节口径执行。*
