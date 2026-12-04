# Agent 接入凭据生命周期（Token / 证书 / 重连）

> 回答两个问题：
> 1. Agent 连平台用的 token 会不会自动续期/自动更新？
> 2. 需求里说的“自动续期”到底指什么？
>
> 结论：**需要自动续期的是 Agent 客户端证书（mTLS），不是引导 token。**
> 当前代码两者都**没有**自动续期；需求 B4/A5 要求补上证书生命周期。

---

## 1. 三种凭据，别混

| 凭据 | 用途 | 生命周期 | 是否自动续期 |
|---|---|---|---|
| **Bootstrap Token** | 首次接入/拉 install.yaml | 短期（默认 24h） | **否**，过期重新生成 |
| **Agent 客户端证书（mTLS）** | Agent 身份 + 重连 | 当前 5 年；目标 90 天 | **是**（目标） |
| **Agent 版本** | 能力协商/升级 | 跟随镜像 | 独立升级，不是 token |

> “Token 自动续期”不是好设计：token 是引导凭证，长期有效面太大。
> 正确做法：**token 短命 + 证书自动轮换**。

---

## 2. 当前实现（as-is）

### 2.1 Token
- 生成：`_new_agent_token()`，存 SHA256（`agent_token_hash`）。
- TTL：`AGENT_TOKEN_TTL_MINUTES` 默认 **1440 分钟（24h）**。
- 过期校验：只在 **`install.yaml` 拉取**时校验；`_verify_and_mark()` 只校验 hash，**不校验过期**。
- 重新生成：`agent_regenerate` 仅允许 `pending`；已 `connected/disconnected` 的集群不允许，必须吊销后重装。
- 吊销：`agent_revoke` 清空 token hash + 状态 `revoked`。
- 重连：agent 每次重连仍带 token；token 是长期重连凭证（当前事实）。

### 2.2 证书
- 签发：`agent_pki.issue_client_cert(cluster_id, days=1825)` → **5 年**。
- CN：`autohealops-agent-<cluster_id>`。
- 续期：**没有**；到期只能重装/重签。
- 吊销：当前只清 token/状态，**没有证书 CRL/序列号黑名单**（证书本身到期前仍有效，需网关侧按状态拒绝）。

### 2.3 结论
- **Token 不会自动续期。**
- **证书也不会自动续期。**
- 需求里说的“自动续期/轮换”，落点是**证书**，不是 token。

---

## 3. 目标设计（to-be）

### 3.1 原则
1. Token 只用于**首次接入**；接入成功后，重连靠证书。
2. 证书短周期 + 自动续期；到期前轮换，不中断。
3. 吊销即时生效（状态 + CRL/序列号）。
4. 所有签发/续期/吊销都审计。

### 3.2 Token
- TTL：30–60 分钟（可配）；一次性。
- 只用于 `install.yaml` / 首次注册。
- 过期 → 重新生成；**不自动续期**。
- 首次接入成功后，token 可失效（不影响重连）。

### 3.3 证书
- TTL：90 天（可配）。
- 自动续期：到期前 **2/3（约 60 天）**。
- 续期方式：Agent 用**当前 mTLS 连接**调 `RenewAgentCert`；平台 CA 签新证书。
- 重叠期：新旧证书并存 7 天；新证书生效后旧证书可吊销。
- 吊销：按证书序列号（CRL/黑名单）+ 集群状态；网关拒绝。

### 3.4 重连
- Agent 重连：**mTLS 证书为主**；token 可选（兼容期）。
- 证书过期/吊销 → 拒绝；Agent 退避重试，提示重新接入。
- 平台可查看：证书到期时间、上次续期、序列号、状态。

### 3.5 证书签发后，Token 还有没有用？

**对“这次连接”没用了；对“下一次入场”仍有用。**

| 场景 | 是否需要 Token |
|---|---|
| 首次接入 / 拉 install.yaml | 需要 |
| 已持有有效证书，重连 | 不需要（目标设计） |
| 证书自动续期 | 不需要（用现有 mTLS） |
| 证书丢失 / 私钥损坏 | 需要新 token 或管理员重签 |
| 吊销后重新接入 | 需要新 token |
| 新增 Agent | 需要新 token |

结论：
- Token 是**一次性入场券**；证书是**长期工牌**。
- 证书签发成功后，token 可以立即失效，不影响重连/续期。
- 但 token 不能取消：没有证书的首次接入、重装、换机，仍然需要它。

### 3.6 哪个更安全？

| 维度 | Token | 证书（mTLS） |
|---|---|---|
| 证明什么 | 持有 bearer secret | 持有私钥 + 证书链 |
| 泄露后果 | 到期/吊销前可冒用 | 需要私钥；可按序列号吊销 |
| 生命周期 | 短（30–60min） | 90 天，自动续期 |
| 适用 | 首次入场 | 长期身份/重连/续期 |
| 结论 | 必要但不适合长期 | **更适合长期身份** |

> 最安全的是“短命 token 换短命证书，证书自动轮换”，不是二选一。

---

## 4. 流程

### 4.1 首次接入
```
admin 创建 endpoint/cluster
  → 生成 bootstrap token（TTL 30–60min）
  → 生成 install.yaml（含 token + CA）
  → agent 启动，带 token + CSR/证书请求
  → hub 校验 token
  → CA 签发客户端证书（90 天）
  → agent 保存证书，建立 mTLS 长连接
  → token 可失效
```

### 4.2 自动续期
```
证书到期前 30 天（2/3 生命周期）
  → agent 通过现有 mTLS 调 RenewAgentCert
  → hub 校验证书/集群状态
  → CA 签新证书（90 天）
  → agent 热加载新证书
  → 旧证书 7 天后吊销
  → 审计：renew
```

### 4.3 吊销
```
admin 吊销 endpoint/cluster
  → 状态 revoked
  → 证书序列号进 CRL/黑名单
  → hub 拒绝该证书
  → agent 断开，退避重试
  → 审计：revoke
```

---

## 5. 数据/接口

### 5.1 表字段（建议）
`agent_endpoints` / `clusters` 增加：
- `cert_serial`：当前证书序列号
- `cert_expires_at`：到期时间
- `cert_renewed_at`：上次续期
- `revoked_at`：吊销时间
- `token_expires_at`：已有
- `token_used_at`：首次使用时间（一次性）

### 5.2 接口/RPC
- `POST /api/v1/agent-endpoints/{id}/rotate-token`：重新生成 bootstrap token（仅未接入/显式重装）。
- `POST /api/v1/agent-endpoints/{id}/revoke`：吊销 token + 证书。
- `RenewAgentCert`（内部 gRPC，mTLS）：Agent 续期。
- `GET /api/v1/agent-endpoints/{id}`：返回证书到期/续期/状态（不返回私钥）。

### 5.3 配置
- `AGENT_TOKEN_TTL_MINUTES`：默认 60。
- `AGENT_CERT_TTL_DAYS`：默认 90。
- `AGENT_CERT_RENEW_BEFORE_DAYS`：默认 30。
- `AGENT_CERT_OVERLAP_DAYS`：默认 7。

---

## 6. 迁移（兼容现有 5 年证书）

1. 新接入 Agent：签 90 天证书，启用自动续期。
2. 存量 Agent：5 年证书继续可用；平台显示到期时间。
3. 可选：对存量 Agent 发“强制轮换”通知，Agent 下次重连时换 90 天证书。
4. 网关同时接受旧/新证书；按序列号/状态校验。
5. 迁移期间 token 仍可用于重连（兼容），但新 Agent 优先证书。

---

## 7. 验收标准

- **AC-1**：token 过期后不能拉 install.yaml；已接入 Agent 不受影响（证书重连）。
- **AC-2**：证书到期前自动续期，连接不中断。
- **AC-3**：吊销后 Agent 立即断开，证书被拒。
- **AC-4**：平台可见证书到期/续期/序列号。
- **AC-5**：所有签发/续期/吊销有审计。
- **AC-6**：存量 5 年证书不回归。

---

## 8. 和需求文档的对应

- `B1 AgentEndpoint`：token/证书字段、rotate/revoke。
- `B4 证书/版本管理`：证书绑定、吊销踢线、版本上报/升级。
- `A5 安全覆盖面`：证书生命周期、密钥轮换。
- `PHASE2-IMPLEMENTATION-SPEC.md` B1：`token_expires_at`、`rotate-token`。

> 注意：B4 的“自动续期”指**证书**；不是 token 自动续期，也不是 Agent 软件自动升级。

---

*本文为 Agent 凭据生命周期基线；实现按 Phase 2 B1/B4 落地。*
