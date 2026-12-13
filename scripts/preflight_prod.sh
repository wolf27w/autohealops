#!/usr/bin/env bash
# ============================================================
# A6 生产部署前置检查（只读，不做任何变更）
#
#   ./scripts/preflight_prod.sh --context <context> [--namespace autohealops] [--dry-run]
#
# 设计原则：
#   - 必须显式传 --context（或 KUBE_CONTEXT），绝不默认操作任何集群；
#   - 只执行 get / config view，不 apply / delete / patch / exec；
#   - --dry-run 只打印将要执行的 kubectl 命令，不访问集群；
#   - 退出码：有「阻断」= 1，否则 0（警告不阻断）。
#
# 资源名以 k8s/ 目录清单为准：
#   Secret      autohealops-secrets / autohealops-backup-secret
#   ConfigMap   api-config / executor-config / ai-config
#   Job         api-migrate
#   CronJob     autohealops-db-backup
#   PVC         autohealops-agent-ca / autohealops-backup-pvc
#   Deployment  api / hub / executor / executor-logs / ai / console / edge
# ============================================================
set -euo pipefail

SCRIPT_NAME="$(basename "$0")"
CONTEXT="${KUBE_CONTEXT:-}"
NAMESPACE="${KUBE_NAMESPACE:-autohealops}"
DRY_RUN=0
ALLOW_PRODUCTION=0

PASS=0
WARN=0
FAIL=0
SKIP=0

# api-config 里的值，供副本红线检查复用
GATEWAY_MODE=""
CONTEXT_VALID=0

usage() {
  cat <<EOF
用法: ${SCRIPT_NAME} --context <kubectl-context> [选项]

必填:
  --context <name>        kubectl context（也可用环境变量 KUBE_CONTEXT）
                          不传则直接退出：脚本不会默认操作任何集群。

选项:
  --namespace <name>      命名空间（默认 autohealops，可用 KUBE_NAMESPACE）
  --dry-run               只打印将要执行的 kubectl 命令，不访问集群
  --allow-production      允许对名称含 prod/prd/production 的 context 执行检查
  -h, --help              显示帮助

退出码:
  0  无阻断（可能有警告）
  1  存在阻断项，禁止继续部署
  2  参数错误（未指定 context 等）
EOF
}

die() {
  printf '错误: %s\n' "$*" >&2
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --context)
      [ "$#" -ge 2 ] || die "--context 缺少参数"
      CONTEXT="$2"
      shift 2
      ;;
    --context=*)
      CONTEXT="${1#*=}"
      shift
      ;;
    --namespace)
      [ "$#" -ge 2 ] || die "--namespace 缺少参数"
      NAMESPACE="$2"
      shift 2
      ;;
    --namespace=*)
      NAMESPACE="${1#*=}"
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --allow-production)
      ALLOW_PRODUCTION=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "未知参数: $1（用 --help 查看用法）"
      ;;
  esac
done

if [ -z "$CONTEXT" ]; then
  cat >&2 <<EOF
错误: 必须显式指定 --context（或环境变量 KUBE_CONTEXT）。

本脚本刻意不提供默认 context —— 生产部署前置检查绝不能因为
「当前 kubectl 恰好指向生产」而在错误的集群上执行。

示例:
  KUBE_CONTEXT=prod-hk ${SCRIPT_NAME}
  ${SCRIPT_NAME} --context prod-hk --namespace autohealops
  ${SCRIPT_NAME} --context test-context --dry-run
EOF
  exit 2
fi

if [ -z "$NAMESPACE" ]; then
  die "命名空间不能为空"
fi

if [ "$DRY_RUN" -ne 1 ] && ! command -v kubectl >/dev/null 2>&1; then
  die "未找到 kubectl，无法执行只读检查（--dry-run 不需要 kubectl）"
fi

# 生产 context 需显式确认，防止手滑
CONTEXT_LC="$(printf '%s' "$CONTEXT" | tr '[:upper:]' '[:lower:]')"
case "$CONTEXT_LC" in
  *prod*|*prd*|*production*)
    if [ "$ALLOW_PRODUCTION" -ne 1 ]; then
      cat >&2 <<EOF
阻断: context '$CONTEXT' 看起来是生产环境。
如果确认要检查它，请加 --allow-production 再执行一次。
EOF
      exit 1
    fi
    ;;
esac

# ---------- 输出样式 ----------
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET=$'\033[0m'
  C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'
  C_RED=$'\033[31m'
  C_DIM=$'\033[2m'
  C_BOLD=$'\033[1m'
else
  C_RESET=""
  C_GREEN=""
  C_YELLOW=""
  C_RED=""
  C_DIM=""
  C_BOLD=""
fi

section() {
  printf '\n%s%s%s\n' "$C_BOLD" "== $* ==" "$C_RESET"
}

pass() {
  PASS=$((PASS + 1))
  printf '%s[通过]%s %s\n' "$C_GREEN" "$C_RESET" "$*"
}

warn() {
  WARN=$((WARN + 1))
  printf '%s[警告]%s %s\n' "$C_YELLOW" "$C_RESET" "$*"
}

block() {
  FAIL=$((FAIL + 1))
  printf '%s[阻断]%s %s\n' "$C_RED" "$C_RESET" "$*"
}

skip() {
  SKIP=$((SKIP + 1))
  printf '%s[跳过]%s %s\n' "$C_DIM" "$C_RESET" "$*"
}

shell_quote() {
  case "$1" in
    *[!A-Za-z0-9_./:=@-]*)
      printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
      ;;
    *)
      printf '%s' "$1"
      ;;
  esac
}

plan() {
  printf '        %s[dry-run] 将执行:%s kubectl --context %s -n %s' \
    "$C_DIM" "$C_RESET" "$(shell_quote "$CONTEXT")" "$(shell_quote "$NAMESPACE")"
  local arg
  for arg in "$@"; do
    printf ' %s' "$(shell_quote "$arg")"
  done
  printf '\n'
}

is_dry_run() {
  [ "$DRY_RUN" -eq 1 ]
}

# 真实执行入口；dry-run 时调用方必须提前 return，不会走到这里
kc() {
  kubectl --context "$CONTEXT" -n "$NAMESPACE" "$@"
}

# ============================================================
# 1. context 有效性
# ============================================================
check_context() {
  section "1/9 kubectl 上下文"

  if is_dry_run; then
    plan config get-contexts "$CONTEXT"
    plan get --raw=/version
    plan config view --minify -o 'jsonpath={.clusters[0].cluster.server}'
    skip "context 有效性与 API server 可达性（dry-run 未访问集群）"
    return
  fi

  if ! kubectl config get-contexts "$CONTEXT" >/dev/null 2>&1; then
    block "kubectl context '$CONTEXT' 不存在（kubectl config get-contexts）"
    return
  fi

  if ! kubectl --context "$CONTEXT" get --raw=/version >/dev/null 2>&1; then
    block "context '$CONTEXT' 存在，但 API server 不可达（检查网络/VPN/证书/权限）"
    return
  fi

  local server current
  server="$(kubectl --context "$CONTEXT" config view --minify \
    -o 'jsonpath={.clusters[0].cluster.server}' 2>/dev/null || true)"
  current="$(kubectl config current-context 2>/dev/null || true)"

  pass "context '$CONTEXT' 存在且 API server 可达（API server: ${server:-未知}）"
  CONTEXT_VALID=1

  if [ "$current" != "$CONTEXT" ]; then
    warn "当前 current-context 是 '${current:-<none>}'，不是 '$CONTEXT'；后续命令必须显式带 --context"
  fi
}

# ============================================================
# 2. 命名空间
# ============================================================
check_namespace() {
  section "2/9 命名空间"

  if is_dry_run; then
    plan get namespace "$NAMESPACE" -o name
    skip "命名空间 '$NAMESPACE' 存在性（dry-run）"
    return
  fi

  if kc get namespace "$NAMESPACE" -o name >/dev/null 2>&1; then
    pass "命名空间 '$NAMESPACE' 存在"
  else
    block "命名空间 '$NAMESPACE' 不存在（首次部署先 apply k8s/namespace.yaml）"
  fi
}

# ============================================================
# 3. Secret
# ============================================================
check_secret() {
  section "3/9 Secret（autohealops-secrets）"

  if is_dry_run; then
    plan get secret autohealops-secrets -o name
    plan get secret autohealops-secrets -o 'go-template={{range $k,$v := .data}}{{$k}}{{"\n"}}{{end}}'
    plan get secret autohealops-secrets -o 'go-template={{index .data "ENCRYPTION_KEY" | base64decode}}'
    skip "Secret 存在性、必需键、占位值（dry-run）"
    return
  fi

  if ! kc get secret autohealops-secrets -o name >/dev/null 2>&1; then
    block "Secret autohealops-secrets 不存在（apply k8s/generated/secret.yaml）"
    return
  fi
  pass "Secret autohealops-secrets 存在"

  local keys missing="" key
  keys="$(kc get secret autohealops-secrets \
    -o 'go-template={{range $k,$v := .data}}{{$k}}{{"\n"}}{{end}}' 2>/dev/null || true)"

  for key in DATABASE_URL REDIS_URL JWT_SECRET_KEY INTERNAL_TOKEN ENCRYPTION_KEY; do
    if ! printf '%s\n' "$keys" | grep -qx -- "$key"; then
      missing="${missing} ${key}"
    fi
  done

  if [ -n "$missing" ]; then
    block "Secret 缺少必需键:${missing}"
  else
    pass "必需键齐全（DATABASE_URL / REDIS_URL / JWT_SECRET_KEY / INTERNAL_TOKEN / ENCRYPTION_KEY）"
  fi

  local jwt internal enc db redis placeholder=0
  jwt="$(kc get secret autohealops-secrets \
    -o 'go-template={{index .data "JWT_SECRET_KEY" | base64decode}}' 2>/dev/null || true)"
  internal="$(kc get secret autohealops-secrets \
    -o 'go-template={{index .data "INTERNAL_TOKEN" | base64decode}}' 2>/dev/null || true)"
  enc="$(kc get secret autohealops-secrets \
    -o 'go-template={{index .data "ENCRYPTION_KEY" | base64decode}}' 2>/dev/null || true)"
  db="$(kc get secret autohealops-secrets \
    -o 'go-template={{index .data "DATABASE_URL" | base64decode}}' 2>/dev/null || true)"
  redis="$(kc get secret autohealops-secrets \
    -o 'go-template={{index .data "REDIS_URL" | base64decode}}' 2>/dev/null || true)"

  case "$jwt" in ""|*REPLACE_ME*) placeholder=1 ;; esac
  case "$internal" in ""|*REPLACE_ME*) placeholder=1 ;; esac
  case "$enc" in ""|*REPLACE_ME*) placeholder=1 ;; esac
  case "$db" in ""|*REPLACE_ME*|*USER:PASSWORD@*) placeholder=1 ;; esac
  case "$redis" in ""|*REPLACE_ME*|*:PASSWORD@*) placeholder=1 ;; esac

  if [ "$placeholder" -eq 1 ]; then
    block "Secret 仍是模板占位值（含 REPLACE_ME / USER:PASSWORD），禁止上生产"
  else
    pass "5 个必需键均非模板占位值"
  fi

  if [ -z "$enc" ]; then
    warn "ENCRYPTION_KEY 为空"
  elif [ "${#enc}" -lt 32 ]; then
    warn "ENCRYPTION_KEY 长度 ${#enc} < 32 字节（生产要求 32 字节 / 256 位）"
  else
    pass "ENCRYPTION_KEY 长度 ${#enc} 字节（≥32）"
  fi
}

# ============================================================
# 4. ConfigMap
# ============================================================
check_configmaps() {
  section "4/9 ConfigMap（api-config / executor-config / ai-config）"

  if is_dry_run; then
    local name
    for name in api-config executor-config ai-config; do
      plan get configmap "$name" -o name
    done
    plan get configmap api-config -o 'jsonpath={.data.AGENT_GATEWAY_MODE}'
    plan get configmap api-config -o 'jsonpath={.data.AGENT_GATEWAY_PUBLIC_ADDR}{"\t"}{.data.CORS_ORIGINS}{"\t"}{.data.ENVIRONMENT}{"\t"}{.data.ENABLE_API_DOCS}'
    plan get configmap api-config -o 'jsonpath={.data.AGENT_IMAGE}'
    plan get configmap executor-config -o 'jsonpath={.data.CLUSTER_ENV_TAG}'
    skip "ConfigMap 存在性与关键配置（dry-run）"
    return
  fi

  local name missing=""
  for name in api-config executor-config ai-config; do
    if ! kc get configmap "$name" >/dev/null 2>&1; then
      missing="${missing} ${name}"
    fi
  done

  if [ -n "$missing" ]; then
    block "ConfigMap 不存在:${missing}（apply k8s/generated/configmap.yaml）"
    return
  fi
  pass "ConfigMap api-config / executor-config / ai-config 均存在"

  GATEWAY_MODE="$(kc get configmap api-config \
    -o 'jsonpath={.data.AGENT_GATEWAY_MODE}' 2>/dev/null || true)"
  if [ -z "$GATEWAY_MODE" ]; then
    warn "api-config 未设置 AGENT_GATEWAY_MODE（代码默认 inproc；api 多副本会重复启动网关）"
  elif [ "$GATEWAY_MODE" = "remote" ]; then
    pass "AGENT_GATEWAY_MODE=remote（隧道由独立 hub 承载）"
  else
    warn "AGENT_GATEWAY_MODE=${GATEWAY_MODE}（非 remote，api 必须单副本）"
  fi

  local env_tag
  env_tag="$(kc get configmap executor-config \
    -o 'jsonpath={.data.CLUSTER_ENV_TAG}' 2>/dev/null || true)"
  if [ "$env_tag" = "prod" ]; then
    pass "CLUSTER_ENV_TAG=prod"
  else
    warn "CLUSTER_ENV_TAG='${env_tag:-<空>}'（生产应为 prod，仅影响 in-cluster 自动接入标签）"
  fi

  local pub_addr cors environment docs_enabled agent_image
  pub_addr="$(kc get configmap api-config \
    -o 'jsonpath={.data.AGENT_GATEWAY_PUBLIC_ADDR}' 2>/dev/null || true)"
  cors="$(kc get configmap api-config \
    -o 'jsonpath={.data.CORS_ORIGINS}' 2>/dev/null || true)"
  environment="$(kc get configmap api-config \
    -o 'jsonpath={.data.ENVIRONMENT}' 2>/dev/null || true)"
  docs_enabled="$(kc get configmap api-config \
    -o 'jsonpath={.data.ENABLE_API_DOCS}' 2>/dev/null || true)"
  agent_image="$(kc get configmap api-config \
    -o 'jsonpath={.data.AGENT_IMAGE}' 2>/dev/null || true)"

  case "$pub_addr" in
    "") warn "AGENT_GATEWAY_PUBLIC_ADDR 为空：agent 无法生成正确的服务端证书 SAN" ;;
    *REPLACE_ME*|*example.com*) warn "AGENT_GATEWAY_PUBLIC_ADDR='$pub_addr' 仍是模板值：必须换成真实的对外地址:端口" ;;
    *) pass "AGENT_GATEWAY_PUBLIC_ADDR=$pub_addr" ;;
  esac

  if [ -z "$cors" ]; then
    warn "CORS_ORIGINS 为空（生产应显式配置前端域名）"
  else
    pass "CORS_ORIGINS=$cors"
  fi

  if [ "$environment" = "production" ]; then
    pass "ENVIRONMENT=production"
  else
    warn "ENVIRONMENT='${environment:-<空>}'（生产应为 production，否则弱密钥不会拒绝启动）"
  fi

  if [ "$docs_enabled" = "false" ]; then
    pass "ENABLE_API_DOCS=false"
  else
    warn "ENABLE_API_DOCS='${docs_enabled:-<空>}'（生产应关闭 /docs）"
  fi

  case "$agent_image" in
    *:latest) warn "AGENT_IMAGE=$agent_image（agent 镜像不要用 latest，升级不可控）" ;;
    "") warn "AGENT_IMAGE 为空：平台无法下发 agent install.yaml" ;;
    *) pass "AGENT_IMAGE=$agent_image" ;;
  esac
}

# ============================================================
# 5. 镜像 tag
# ============================================================
check_images() {
  section "5/9 关键镜像（只读取，不拉取）"

  if is_dry_run; then
    plan get deploy -o 'jsonpath={range .items[*]}{.metadata.name}{"\t"}{range .spec.template.spec.containers[*]}{.image}{" "}{end}{"\n"}{end}'
    skip "镜像清单与 tag 固化（dry-run）"
    return
  fi

  local rows
  rows="$(kc get deploy \
    -o 'jsonpath={range .items[*]}{.metadata.name}{"\t"}{range .spec.template.spec.containers[*]}{.image}{" "}{end}{"\n"}{end}' \
    2>/dev/null || true)"

  if [ -z "$rows" ]; then
    warn "命名空间内暂无 Deployment（首次部署可忽略；apply 后再跑一次）"
    return
  fi

  printf '        当前镜像:\n'
  printf '%s\n' "$rows" | while IFS= read -r line; do
    [ -n "$line" ] && printf '          %s\n' "$line"
  done

  if printf '%s\n' "$rows" | grep -q ':latest'; then
    warn "存在 :latest 镜像 tag —— 生产必须固化为版本 tag 或 @sha256:digest"
  else
    pass "未发现 :latest 镜像 tag"
  fi

  if printf '%s\n' "$rows" | grep -q '@sha256:'; then
    pass "存在 digest 固定（@sha256:）的镜像"
  else
    warn "没有镜像使用 @sha256:digest 固定；建议发布前记录 digest 作为回滚点"
  fi
}

# ============================================================
# 6. 迁移 Job
# ============================================================
check_migrate_job() {
  section "6/9 数据库迁移 Job（api-migrate）"

  if is_dry_run; then
    plan get job api-migrate -o 'jsonpath={.status.conditions[?(@.type=="Complete")].status}'
    plan get job api-migrate -o 'jsonpath={.status.conditions[?(@.type=="Failed")].status}'
    plan get job api-migrate -o 'jsonpath={.status.succeeded}'
    plan get job api-migrate -o 'jsonpath={.status.failed}'
    skip "迁移 Job 存在性与完成状态（dry-run）"
    return
  fi

  if ! kc get job api-migrate -o name >/dev/null 2>&1; then
    warn "Job api-migrate 不存在：发布前必须 delete + apply k8s/migrate-job.yaml，并等待 Complete（首次部署可忽略）"
    return
  fi

  local complete failed_cond succeeded failed_count
  complete="$(kc get job api-migrate \
    -o 'jsonpath={.status.conditions[?(@.type=="Complete")].status}' 2>/dev/null || true)"
  failed_cond="$(kc get job api-migrate \
    -o 'jsonpath={.status.conditions[?(@.type=="Failed")].status}' 2>/dev/null || true)"
  succeeded="$(kc get job api-migrate \
    -o 'jsonpath={.status.succeeded}' 2>/dev/null || true)"
  failed_count="$(kc get job api-migrate \
    -o 'jsonpath={.status.failed}' 2>/dev/null || true)"

  if [ "$complete" = "True" ]; then
    pass "Job api-migrate 最近一次已 Complete（succeeded=${succeeded:-?}）"
  elif [ "$failed_cond" = "True" ]; then
    block "Job api-migrate 最近一次 Failed（failed=${failed_count:-?}）：先查日志 job/api-migrate，禁止继续发布"
  else
    warn "Job api-migrate 存在但未完成（succeeded=${succeeded:-0}, failed=${failed_count:-0}）：等待 Complete 或先排障"
  fi

  local job_image
  job_image="$(kc get job api-migrate \
    -o 'jsonpath={.spec.template.spec.containers[0].image}' 2>/dev/null || true)"
  case "$job_image" in
    *:latest|"") warn "迁移 Job 镜像为 '${job_image:-<空>}'：必须与本次发布镜像一致，禁止 latest" ;;
    *) pass "迁移 Job 镜像: ${job_image}" ;;
  esac
}

# ============================================================
# 7. PVC / PV
# ============================================================
check_pvc() {
  section "7/9 PVC / PV 绑定（autohealops-agent-ca / autohealops-backup-pvc）"

  if is_dry_run; then
    local pvc
    for pvc in autohealops-agent-ca autohealops-backup-pvc; do
      plan get pvc "$pvc" -o 'jsonpath={.metadata.name}{"\t"}{.status.phase}{"\t"}{.spec.volumeName}'
    done
    skip "PVC 绑定状态（dry-run）"
    return
  fi

  local pvc phase volume
  for pvc in autohealops-agent-ca autohealops-backup-pvc; do
    if ! kc get pvc "$pvc" -o name >/dev/null 2>&1; then
      warn "PVC $pvc 不存在（首次部署将由清单创建）"
      continue
    fi

    phase="$(kc get pvc "$pvc" -o 'jsonpath={.status.phase}' 2>/dev/null || true)"
    volume="$(kc get pvc "$pvc" -o 'jsonpath={.spec.volumeName}' 2>/dev/null || true)"

    if [ "$phase" = "Bound" ]; then
      pass "PVC $pvc 已 Bound（PV: ${volume:-?}）"
      if [ -n "$volume" ] && ! kc get pv "$volume" >/dev/null 2>&1; then
        warn "PVC $pvc 绑定的 PV '$volume' 查询不到（权限或已删除）"
      fi
    else
      block "PVC $pvc 状态为 '${phase:-Unknown}'，必须 Bound 后才能部署"
    fi
  done
}

# ============================================================
# 8. 备份 CronJob
# ============================================================
check_backup() {
  section "8/9 备份 CronJob（autohealops-db-backup）"

  if is_dry_run; then
    plan get cronjob autohealops-db-backup -o 'jsonpath={.spec.schedule}{" "}{.status.lastSuccessfulTime}'
    plan get secret autohealops-backup-secret -o name
    skip "备份 CronJob 与备份 Secret（dry-run）"
    return
  fi

  if ! kc get cronjob autohealops-db-backup -o name >/dev/null 2>&1; then
    warn "CronJob autohealops-db-backup 不存在：无每日备份保障，承载生产流量前必须 apply k8s/backup-cronjob.yaml"
    return
  fi

  local schedule last
  schedule="$(kc get cronjob autohealops-db-backup \
    -o 'jsonpath={.spec.schedule}' 2>/dev/null || true)"
  last="$(kc get cronjob autohealops-db-backup \
    -o 'jsonpath={.status.lastSuccessfulTime}' 2>/dev/null || true)"
  pass "CronJob autohealops-db-backup 存在（schedule: ${schedule:-?}）"

  if [ -n "$last" ]; then
    pass "最近一次备份成功时间: $last"
  else
    warn "CronJob 尚无成功记录：部署前先手工触发一次并验证备份包可解压"
  fi

  if kc get secret autohealops-backup-secret -o name >/dev/null 2>&1; then
    pass "Secret autohealops-backup-secret 存在"
  else
    warn "Secret autohealops-backup-secret 不存在：备份 Job 会 EnvFrom 失败（含 MYSQL_* 与 ENCRYPTION_KEY）"
  fi
}

# ============================================================
# 9. 副本红线 + 入口/策略
# ============================================================
check_replicas_and_policies() {
  section "9/9 副本红线 / 入口 / 策略"

  if is_dry_run; then
    local dep
    for dep in api hub executor; do
      plan get deploy "$dep" -o 'jsonpath={.spec.replicas}'
    done
    plan get ingress autohealops-ingress -o 'jsonpath={.spec.rules[*].host}{" "}{.spec.tls[*].secretName}'
    plan get hpa api-hpa -o 'jsonpath={.spec.minReplicas}{"\t"}{.spec.maxReplicas}'
    plan get pdb api-pdb -o 'jsonpath={.spec.minAvailable}'
    skip "副本数、Ingress、HPA/PDB（dry-run）"
    return
  fi

  local api hub executor
  api="$(kc get deploy api -o 'jsonpath={.spec.replicas}' 2>/dev/null || true)"
  hub="$(kc get deploy hub -o 'jsonpath={.spec.replicas}' 2>/dev/null || true)"
  executor="$(kc get deploy executor -o 'jsonpath={.spec.replicas}' 2>/dev/null || true)"

  if [ -z "$api" ]; then
    warn "Deployment api 不存在（首次部署可忽略；apply 后必须复检）"
  elif [ "$api" = "1" ]; then
    pass "api 副本数 = 1（符合 A6 红线）"
  else
    block "api 副本数 = $api：A6 红线要求 1。先把 k8s/deployments.yaml 的 api.replicas 改为 1、api-hpa.minReplicas 改为 1；remote 多副本属于后续单独评审，不在本次发布范围"
  fi

  if [ -z "$hub" ]; then
    warn "Deployment hub 不存在（remote 模式必须部署 hub；inproc 模式可忽略）"
  elif [ "$hub" = "1" ]; then
    pass "hub 副本数 = 1（CA 卷 RWO + 进程内连接表要求）"
  else
    block "hub 副本数 = $hub：hub 必须固定 1 副本（RWO CA 卷 + 连接表在进程内）"
  fi

  if [ -z "$executor" ]; then
    warn "Deployment executor 不存在（首次部署可忽略）"
  elif [ "$executor" = "1" ]; then
    pass "executor 副本数 = 1（有状态 watcher，多副本会重复告警）"
  else
    block "executor 副本数 = $executor：executor 必须固定 1 副本，否则同一集群被重复 watch"
  fi

  # Ingress
  if ! kc get ingress autohealops-ingress -o name >/dev/null 2>&1; then
    warn "Ingress autohealops-ingress 不存在（对外 HTTP 入口未配置）"
  else
    local hosts tls
    hosts="$(kc get ingress autohealops-ingress \
      -o 'jsonpath={range .spec.rules[*]}{.host}{" "}{end}' 2>/dev/null || true)"
    tls="$(kc get ingress autohealops-ingress \
      -o 'jsonpath={range .spec.tls[*]}{.secretName}{" "}{end}' 2>/dev/null || true)"

    case "$hosts" in
      *example.com*) warn "Ingress host 仍为模板值 '${hosts% }'：生产必须换成真实域名并配 DNS" ;;
      "") warn "Ingress 未配置 host（将匹配所有域名）" ;;
      *) pass "Ingress host: ${hosts% }" ;;
    esac

    if [ -z "$tls" ]; then
      warn "Ingress 未配置 TLS secret（生产应启用 HTTPS）"
    else
      pass "Ingress TLS secret: ${tls% }"
    fi
  fi

  # HPA / PDB 与副本红线一致性
  local hpa_min hpa_max pdb_min hpa_conflict=0
  if kc get hpa api-hpa -o name >/dev/null 2>&1; then
    hpa_min="$(kc get hpa api-hpa -o 'jsonpath={.spec.minReplicas}' 2>/dev/null || true)"
    hpa_max="$(kc get hpa api-hpa -o 'jsonpath={.spec.maxReplicas}' 2>/dev/null || true)"
    if [ -n "$hpa_min" ] && [ "$hpa_min" -gt 1 ] 2>/dev/null; then
      hpa_conflict=1
    fi
    if [ -n "$hpa_max" ] && [ "$hpa_max" -gt 1 ] 2>/dev/null; then
      hpa_conflict=1
    fi
    if [ -n "$api" ] && [ "$api" = "1" ] && [ "$hpa_conflict" -eq 1 ]; then
      block "api-hpa min=$hpa_min max=$hpa_max 会把 api 扩到多副本，与 A6 红线（api 单副本）冲突；本次不要 apply api-hpa，或把 min/max 都设为 1"
    else
      pass "api-hpa min=${hpa_min:-?} max=${hpa_max:-?} 与当前副本策略不冲突"
    fi
  else
    if [ "$api" = "1" ]; then
      pass "api-hpa 不存在（A6 单副本基线不启用自动扩缩容）"
    else
      warn "HPA api-hpa 不存在（无自动扩缩容）"
    fi
  fi

  if kc get pdb api-pdb -o name >/dev/null 2>&1; then
    pdb_min="$(kc get pdb api-pdb -o 'jsonpath={.spec.minAvailable}' 2>/dev/null || true)"
    if [ -n "$api" ] && [ -n "$pdb_min" ] && [ "$pdb_min" -ge "$api" ] 2>/dev/null; then
      warn "api-pdb minAvailable=$pdb_min ≥ 当前 api 副本数 $api：节点维护时 Pod 可能无法驱逐"
    else
      pass "api-pdb minAvailable=${pdb_min:-?}（api 副本 $api）"
    fi
  else
    if [ "$api" = "1" ]; then
      pass "api-pdb 不存在（A6 单副本基线跳过）"
    else
      warn "PDB api-pdb 不存在"
    fi
  fi
}

# ============================================================
# 执行
# ============================================================
printf '%s\n' "AutoHealOps A6 生产部署前置检查"
printf '  context   : %s\n' "$CONTEXT"
printf '  namespace : %s\n' "$NAMESPACE"
printf '  mode      : %s\n' "$([ "$DRY_RUN" -eq 1 ] && echo 'dry-run（不访问集群）' || echo '只读检查')"
printf '  time      : %s\n' "$(date '+%Y-%m-%d %H:%M:%S %z')"

check_context

# context 无效时后续 get 全都会失败，直接收口，避免输出误导性的「资源不存在」
if ! is_dry_run && [ "$CONTEXT_VALID" -ne 1 ]; then
  section "汇总"
  printf '  通过: %d  警告: %d  阻断: %d  跳过: %d\n' "$PASS" "$WARN" "$FAIL" "$SKIP"
  printf '  退出码: 1\n'
  printf '\n%s结论: context 无效，已停止检查。%s\n' "$C_RED" "$C_RESET"
  exit 1
fi

check_namespace
check_secret
check_configmaps
check_images
check_migrate_job
check_pvc
check_backup
check_replicas_and_policies

section "汇总"
printf '  通过: %d  警告: %d  阻断: %d  跳过: %d\n' "$PASS" "$WARN" "$FAIL" "$SKIP"

if is_dry_run; then
  printf '  退出码: 0\n'
  printf '\n%s[dry-run]%s 以上仅为将要执行的命令，未访问任何集群。\n' "$C_DIM" "$C_RESET"
  printf '去掉 --dry-run 并确认 context 后再执行真实检查。\n'
  exit 0
fi

if [ "$FAIL" -gt 0 ]; then
  printf '  退出码: 1\n'
  printf '\n%s结论: 存在 %d 个阻断项，禁止继续生产部署。%s\n' "$C_RED" "$FAIL" "$C_RESET"
  exit 1
fi

if [ "$WARN" -gt 0 ]; then
  printf '  退出码: 0\n'
  printf '\n%s结论: 无阻断，但有 %d 个警告项，逐项确认后再进入部署窗口。%s\n' "$C_YELLOW" "$WARN" "$C_RESET"
else
  printf '  退出码: 0\n'
  printf '\n%s结论: 全部检查通过，可按 docs/RUNBOOK-A6-PRODUCTION-DEPLOY.md 执行。%s\n' "$C_GREEN" "$C_RESET"
fi

exit 0
