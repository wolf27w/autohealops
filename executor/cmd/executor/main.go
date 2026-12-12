// k8s-executor 入口：配置 → 日志 → 数据库 → 客户端池 → watch → 调度器 → gRPC server
package main

import (
	"context"
	"crypto/subtle"
	"flag"
	"fmt"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/autohealops/executor/internal/bootstrap"
	"github.com/autohealops/executor/internal/config"
	"github.com/autohealops/executor/internal/database"
	"github.com/autohealops/executor/internal/eventstore"
	"github.com/autohealops/executor/internal/executor"
	execgrpc "github.com/autohealops/executor/internal/grpc"
	"github.com/autohealops/executor/internal/health"
	"github.com/autohealops/executor/internal/k8sclient"
	"github.com/autohealops/executor/internal/logstream"
	"github.com/autohealops/executor/internal/metrics"
	"github.com/autohealops/executor/internal/quota"
	"github.com/autohealops/executor/internal/script"
	"github.com/autohealops/executor/internal/watcher"
	pb "github.com/autohealops/executor/proto"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

func main() {
	// 0. 命令行角色（本地开发便于同二进制起两个单端口实例；K8s 仍用 EXECUTOR_ROLE）
	roleFlag := flag.String("role", "", "实例角色 all/grpc/logstream（覆盖 EXECUTOR_ROLE）")
	flag.Parse()

	// 1. 配置
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintf(os.Stderr, "加载配置失败: %v\n", err)
		os.Exit(1)
	}
	if *roleFlag != "" {
		if *roleFlag != "all" && *roleFlag != "grpc" && *roleFlag != "logstream" {
			fmt.Fprintf(os.Stderr, "-role 非法: %q（可选 all/grpc/logstream）\n", *roleFlag)
			os.Exit(1)
		}
		cfg.Role = *roleFlag
	}

	// 2. zap logger（JSON 结构化）
	logger := newLogger(cfg.LogLevel)
	defer logger.Sync()

	// 3. 数据库（不迁移，只校验连接）
	if err := database.Init(cfg.DatabaseURL); err != nil {
		logger.Fatal("数据库连接失败", zap.Error(err))
	}

	// 4. 加密密钥
	if err := k8sclient.SetEncryptionKey(cfg.EncryptionKey); err != nil {
		logger.Fatal("加密密钥配置错误", zap.Error(err))
	}

	// 5. 多集群客户端池（从数据库加载 kubeconfig）
	manager := k8sclient.NewManager(loadKubeconfig)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// 5.4 角色拆分（一个进程只监听一个端口）：
	//   logstream 角色只提供实时日志 HTTP（9099），不跑 watcher/采集/gRPC；
	//   由独立 Deployment/Service 承载，避免同一进程同时占用 9090 与 9099。
	if cfg.Role == "logstream" {
		if cfg.LogStreamAddr == "" {
			cfg.LogStreamAddr = ":9099"
		}
		srv := logstream.NewServer(manager, cfg.LogStreamAddr, cfg.InternalToken, logger)
		if err := srv.Start(ctx); err != nil {
			logger.Fatal("日志流服务启动失败", zap.Error(err))
		}
		logger.Info("k8s-executor 启动（logstream 角色）", zap.String("addr", cfg.LogStreamAddr))
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
		<-sigCh
		logger.Info("收到退出信号，优雅关闭...")
		srv.Stop()
		cancel()
		return
	}

	// 5.5 本集群自动接入（P3-a）：仅在集群内运行时生效（本地开发 / 集群外自动跳过）
	if id, err := bootstrap.EnsureInCluster(ctx, manager, logger); err != nil {
		logger.Warn("本集群自动接入失败", zap.Error(err))
	} else if id > 0 {
		logger.Info("本集群已纳入管理", zap.Uint("cluster", id))
	}

	// 6. watch 管理器 + 启动所有集群监听
	watcher.InitAlertNotify(cfg.APIURL, cfg.InternalToken, logger)
	watchManager := watcher.NewWatchManager(manager, logger)
	if err := watchManager.StartAllWatches(ctx); err != nil {
		logger.Warn("启动 watch 失败", zap.Error(err))
	}

	// 7. 健康检查 + 配额采集调度器
	healthChecker := health.NewChecker(manager, logger)
	healthChecker.StartHealthCheckScheduler(ctx)
	quotaCollector := quota.NewCollector(manager, logger)
	quotaCollector.StartQuotaCollectScheduler(ctx)

	// 7.5 Pod 指标采集（CPU/内存/网络，每分钟全量；保留期与 api-server 同口径，R27-1）
	metricsCollector := metrics.NewCollector(manager, logger, time.Duration(cfg.MetricsRetentionHours)*time.Hour)
	metricsCollector.StartCollectScheduler(ctx)

	// k8s 事件历史（k8s 默认只留 1h，这里自存 7 天）
	eventstore.NewCollector(manager, logger).StartScheduler(ctx)

	// 杂项资源缓存保活刷新（SWR 后台刷新最近访问过的 key）
	go executor.StartMiscCacheKeepalive(ctx)

	// 8. 脚本执行器
	scriptRunner := script.NewRunner(manager, logger)

	// 9. gRPC server（服务间鉴权：必须带 x-internal-token；关闭 reflection 减面）
	grpcServer := grpc.NewServer(
		grpc.UnaryInterceptor(internalAuthUnary(cfg.InternalToken)),
		grpc.StreamInterceptor(internalAuthStream(cfg.InternalToken)),
	)
	server := execgrpc.NewServer(cfg, manager, watchManager, healthChecker, quotaCollector, scriptRunner, logger)
	pb.RegisterExecutorServiceServer(grpcServer, server)

	// 9.6 实时日志跟随 HTTP（P1-R5，可选；仅 all 角色；grpc 角色不监听第二个端口）
	var logStreamSrv *logstream.Server
	if cfg.LogStreamAddr != "" && cfg.Role == "all" {
		logStreamSrv = logstream.NewServer(manager, cfg.LogStreamAddr, cfg.InternalToken, logger)
		if err := logStreamSrv.Start(ctx); err != nil {
			logger.Warn("日志流服务启动失败", zap.Error(err))
		}
	}

	lis, err := net.Listen("tcp", ":"+cfg.GRPCPort)
	if err != nil {
		logger.Fatal("gRPC 监听失败", zap.String("port", cfg.GRPCPort), zap.Error(err))
	}

	logger.Info("k8s-executor 启动", zap.String("grpc_port", cfg.GRPCPort))

	go func() {
		if err := grpcServer.Serve(lis); err != nil {
			logger.Error("gRPC server 退出", zap.Error(err))
		}
	}()

	// 10. 优雅退出
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	<-sigCh
	logger.Info("收到退出信号，优雅关闭...")
	grpcServer.GracefulStop()
	if logStreamSrv != nil {
		logStreamSrv.Stop()
	}
	cancel()
}

// internalAuthUnary gRPC 一元调用鉴权：仅接受带正确 x-internal-token 的调用
func internalAuthUnary(token string) grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		if !hasInternalToken(ctx, token) {
			return nil, status.Error(codes.Unauthenticated, "internal token required")
		}
		return handler(ctx, req)
	}
}

// internalAuthStream gRPC 流式调用鉴权
func internalAuthStream(token string) grpc.StreamServerInterceptor {
	return func(srv any, ss grpc.ServerStream, info *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
		if !hasInternalToken(ss.Context(), token) {
			return status.Error(codes.Unauthenticated, "internal token required")
		}
		return handler(srv, ss)
	}
}

func hasInternalToken(ctx context.Context, token string) bool {
	if token == "" {
		return false
	}
	md, ok := metadata.FromIncomingContext(ctx)
	if !ok {
		return false
	}
	for _, v := range md.Get("x-internal-token") {
		if len(v) == len(token) && subtle.ConstantTimeCompare([]byte(v), []byte(token)) == 1 {
			return true
		}
	}
	return false
}

// loadKubeconfig 从数据库加载并解密 kubeconfig（供 k8sclient.Manager 回调）
func loadKubeconfig(ctx context.Context, clusterID uint) (string, error) {
	var cluster database.Cluster
	if err := database.GetDB().First(&cluster, clusterID).Error; err != nil {
		return "", fmt.Errorf("查询集群 %d 失败: %w", clusterID, err)
	}
	return k8sclient.DecryptKubeconfig(cluster.KubeconfigEncrypted)
}

// newLogger 构建 JSON 结构化 zap logger
func newLogger(level string) *zap.Logger {
	var lvl zapcore.Level
	switch level {
	case "debug":
		lvl = zapcore.DebugLevel
	case "warn":
		lvl = zapcore.WarnLevel
	case "error":
		lvl = zapcore.ErrorLevel
	default:
		lvl = zapcore.InfoLevel
	}
	cfg := zap.NewProductionConfig()
	cfg.Level = zap.NewAtomicLevelAt(lvl)
	cfg.Encoding = "json"
	cfg.EncoderConfig.TimeKey = "ts"
	cfg.EncoderConfig.MessageKey = "msg"
	cfg.EncoderConfig.LevelKey = "level"
	logger, _ := cfg.Build()
	return logger
}
