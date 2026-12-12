// Package agentbridge —— agent 侧「集群内 executor」桥（P1：全方法反向代理）
//
// 背景：agent 模式原先只实现了 ExecuteCommand / GetPodLogs 两个方法，其余 30+ 个 RPC
// 一律返回「agent 暂不支持」，导致 agent 接入的集群在平台上「连得上但用不了」
// （容器诊断/节点管理/镜像更新/工作负载 YAML 全部不可用）。
//
// 做法：不再逐方法写 switch —— agent 在进程内起一个**真实的 ExecutorService gRPC server**
// （复用 internal/grpc.Server 全部实现），把隧道请求按「方法名 + 原始 protobuf 字节」原样转发进去。
// 这样 33 个 unary 方法全部自动可用，将来平台侧加新 RPC 也不用改 agent。
//
// 传输：本机 loopback 监听 + 自定义 raw codec（客户端收发原始字节；服务端用标准 proto
// 反序列化到具体 message），无需知道每个方法的请求/响应 Go 类型。
//
// 流式 RPC（2026-11-04 补齐）：隧道新增 stream_open / stream_msg / stream_end / stream_error 帧，
// 服务端流式（ExecutePlan / BatchExecute）逐条回传；双向流（ExecPodStream 终端）双向转发。
package agentbridge

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"time"

	"github.com/autohealops/executor/internal/config"
	grpcsrv "github.com/autohealops/executor/internal/grpc"
	"github.com/autohealops/executor/internal/health"
	"github.com/autohealops/executor/internal/k8sclient"
	"github.com/autohealops/executor/internal/quota"
	"github.com/autohealops/executor/internal/script"
	"github.com/autohealops/executor/internal/watcher"
	pb "github.com/autohealops/executor/proto"
	"go.uber.org/zap"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// 流式 RPC：走 stream_* 帧（2026-11-04 起已支持）
var streamingMethods = map[string]bool{
	"ExecutePlan":   true,
	"BatchExecute":  true,
	"ExecPodStream": true,
}

// Bridge agent 侧进程内 executor（隧道请求 → 本地 ExecutorService）
type Bridge struct {
	clusterID uint
	conn      *grpc.ClientConn
	server    *grpc.Server
	lis       net.Listener
	svc       *bridgeService
	logger    *zap.Logger
}

// kubeconfigFromRest 由 rest.Config 合成一份单集群 kubeconfig（给 Manager 用；
// in-cluster 模式没有 kubeconfig 文件，只能这样回填 SA token/CA）。
func kubeconfigFromRest(rc *rest.Config) (string, error) {
	const name = "agent"
	// in-cluster 配置里 CA 常常是「文件路径」（rc.CAFile），不是内联数据；
	// 合成 kubeconfig 必须把文件内容读进来，否则集群内 agent 调 apiserver 会 x509 unknown authority。
	caData := rc.CAData
	if len(caData) == 0 && rc.CAFile != "" {
		if b, err := os.ReadFile(rc.CAFile); err == nil {
			caData = b
		}
	}
	cfg := clientcmdapi.NewConfig()
	cfg.Clusters[name] = &clientcmdapi.Cluster{
		Server:                   rc.Host,
		CertificateAuthorityData: caData,
		InsecureSkipTLSVerify:    rc.Insecure,
	}
	cfg.AuthInfos[name] = &clientcmdapi.AuthInfo{
		Token:                 rc.BearerToken,
		TokenFile:             rc.BearerTokenFile,
		ClientCertificateData: rc.CertData,
		ClientKeyData:         rc.KeyData,
		Username:              rc.Username,
		Password:              rc.Password,
	}
	cfg.Contexts[name] = &clientcmdapi.Context{Cluster: name, AuthInfo: name}
	cfg.CurrentContext = name
	out, err := clientcmd.Write(*cfg)
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// New 创建桥并启动进程内 server（失败即返回错误，agent 启动时调用一次）
func New(clusterID uint, rc *rest.Config, cs *kubernetes.Clientset, whitelist []string, logger *zap.Logger) (*Bridge, error) {
	kubeJSON, err := kubeconfigFromRest(rc)
	if err != nil {
		return nil, fmt.Errorf("合成 kubeconfig 失败: %w", err)
	}
	// 客户端池：不论请求里的 cluster_id 是多少，都返回本集群（agent 只服务一个集群）
	manager := k8sclient.NewManager(func(_ context.Context, id uint) (string, error) {
		logger.Debug("agent 桥加载 kubeconfig", zap.Uint("request_cluster_id", id), zap.Int("bytes", len(kubeJSON)))
		return kubeJSON, nil
	})

	cfg := &config.Config{CommandWhitelist: whitelist}
	impl := grpcsrv.NewServer(
		cfg, manager,
		watcher.NewWatchManager(manager, logger),
		health.NewChecker(manager, logger),
		quota.NewCollector(manager, logger),
		script.NewRunner(manager, logger),
		logger,
	)

	svc := &bridgeService{Server: impl, clientset: cs, logger: logger}
	srv := grpc.NewServer(grpc.ForceServerCodec(rawServerCodec{}))
	pb.RegisterExecutorServiceServer(srv, svc)

	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("进程内监听失败: %w", err)
	}
	go func() {
		if err := srv.Serve(lis); err != nil {
			logger.Warn("agent 进程内 executor 退出", zap.Error(err))
		}
	}()

	conn, err := grpc.NewClient(lis.Addr().String(),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithDefaultCallOptions(grpc.ForceCodec(rawClientCodec{})),
	)
	if err != nil {
		srv.Stop()
		return nil, fmt.Errorf("连接进程内 executor 失败: %w", err)
	}

	logger.Info("agent 进程内 executor 已就绪", zap.Uint("cluster", clusterID), zap.String("addr", lis.Addr().String()))
	return &Bridge{clusterID: clusterID, conn: conn, server: srv, lis: lis, svc: svc, logger: logger}, nil
}

// ServePull 以「被平台拉取」的方式对外提供 ExecutorService（R14 pull 模式）。
//
// 与 push 模式的区别：push 是 agent 主动连平台 gateway（反向隧道），pull 是 agent
// 在集群内监听一个 gRPC 端口，平台侧直连调用（适合 agent 出网受限、平台能进集群的场景）。
//
// Auth：
//   - token 非空 → 要求 metadata `authorization: Bearer <token>`，否则 Unauthenticated；
//   - certFile/keyFile 都有 → 启用 TLS；
//   - caFile 非空且启用 TLS → 要求并校验客户端证书（mTLS）。
//
// 注意：pull 模式只提供「平台拉取」能力，agent 侧的推送型功能（watcher 告警上报、
// 指标/事件/配额定时推送）不启用 —— 平台改按需拉取。
func (b *Bridge) ServePull(addr, token, certFile, keyFile, caFile string) error {
	opts, err := b.pullServerOptions(token, certFile, keyFile, caFile)
	if err != nil {
		return err
	}
	srv := grpc.NewServer(opts...)
	pb.RegisterExecutorServiceServer(srv, b.svc)
	// 不注册 gRPC reflection：pull 端口对外，反射会把全部方法暴露给未认证扫描

	lis, lerr := net.Listen("tcp", addr)
	if lerr != nil {
		return fmt.Errorf("pull 模式监听 %s 失败: %w", addr, lerr)
	}
	return b.servePullOn(lis, srv, token, certFile, keyFile, caFile)
}

// pullServerOptions 构建 pull 模式服务端选项（鉴权拦截器 + 可选 TLS/mTLS）
func (b *Bridge) pullServerOptions(token, certFile, keyFile, caFile string) ([]grpc.ServerOption, error) {
	opts := []grpc.ServerOption{
		grpc.UnaryInterceptor(pullUnaryAuth(token)),
		grpc.StreamInterceptor(pullStreamAuth(token)),
	}
	if certFile != "" && keyFile != "" {
		cert, err := tls.LoadX509KeyPair(certFile, keyFile)
		if err != nil {
			return nil, fmt.Errorf("加载 pull 服务端证书失败: %w", err)
		}
		tcfg := &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
		if caFile != "" {
			caPEM, e := os.ReadFile(caFile)
			if e != nil {
				return nil, fmt.Errorf("读取 pull CA 失败: %w", e)
			}
			pool := x509.NewCertPool()
			if !pool.AppendCertsFromPEM(caPEM) {
				return nil, fmt.Errorf("pull CA 解析失败")
			}
			tcfg.ClientCAs = pool
			tcfg.ClientAuth = tls.RequireAndVerifyClientCert // mTLS
		}
		opts = append(opts, grpc.Creds(credentials.NewTLS(tcfg)))
	}
	return opts, nil
}

// servePullOn 在已建好的监听器上服务（测试用；生产走 ServePull）
func (b *Bridge) servePullOn(lis net.Listener, srv *grpc.Server, token, certFile, keyFile, caFile string) error {
	b.logger.Info("agent pull 模式已监听", zap.String("addr", lis.Addr().String()), zap.Bool("token", token != ""),
		zap.Bool("tls", certFile != "" && keyFile != ""), zap.Bool("mtls", caFile != ""))
	return srv.Serve(lis)
}

func pullAuthOK(ctx context.Context, token string) error {
	if token == "" {
		return status.Error(codes.Unauthenticated, "pull 模式令牌未配置，拒绝无鉴权访问")
	}
	md, _ := metadata.FromIncomingContext(ctx)
	for _, v := range md.Get("authorization") {
		if pullTokenMatch(v, token) {
			return nil
		}
	}
	return status.Error(codes.Unauthenticated, "pull 模式令牌无效")
}

// pullTokenMatch 恒定时间比较，兼容 "Bearer <token>" 与裸 token 两种形式。
func pullTokenMatch(provided, expected string) bool {
	provided = strings.TrimPrefix(provided, "Bearer ")
	return len(provided) == len(expected) && subtle.ConstantTimeCompare([]byte(provided), []byte(expected)) == 1
}

func pullUnaryAuth(token string) grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, _ *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		if err := pullAuthOK(ctx, token); err != nil {
			return nil, err
		}
		return handler(ctx, req)
	}
}

func pullStreamAuth(token string) grpc.StreamServerInterceptor {
	return func(srv any, ss grpc.ServerStream, _ *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
		if err := pullAuthOK(ss.Context(), token); err != nil {
			return err
		}
		return handler(srv, ss)
	}
}

// Close 关闭桥
func (b *Bridge) Close() {
	if b.conn != nil {
		_ = b.conn.Close()
	}
	if b.server != nil {
		b.server.Stop()
	}
}

// Call 把一次隧道请求转发给本地 ExecutorService，返回响应原始 protobuf 字节。
// method 就是 proto 里的 rpc 名（ExecuteCommand / ListPods / GetPodDetail ...）。
func (b *Bridge) Call(ctx context.Context, method string, payload []byte) ([]byte, error) {
	if method == "" {
		return nil, fmt.Errorf("method 为空")
	}
	if streamingMethods[method] {
		return nil, fmt.Errorf("流式方法 %s 请用 ServerStream/Bidi 调用", method)
	}
	if _, ok := ctx.Deadline(); !ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 60*time.Second)
		defer cancel()
	}
	out := &rawMessage{}
	if err := b.conn.Invoke(ctx, "/executor.ExecutorService/"+method, &rawMessage{data: payload}, out); err != nil {
		return nil, err
	}
	return out.data, nil
}

// ServerStream 调用服务端流式方法，逐条回调响应；返回 nil 表示正常结束
func (b *Bridge) ServerStream(ctx context.Context, method string, payload []byte, onMsg func([]byte) error) error {
	desc := &grpc.StreamDesc{ServerStreams: true}
	stream, err := b.conn.NewStream(ctx, desc, "/executor.ExecutorService/"+method)
	if err != nil {
		return err
	}
	if err := stream.SendMsg(&rawMessage{data: payload}); err != nil {
		return err
	}
	if err := stream.CloseSend(); err != nil {
		return err
	}
	for {
		out := &rawMessage{}
		if err := stream.RecvMsg(out); err != nil {
			if err == io.EOF {
				return nil
			}
			return err
		}
		if err := onMsg(out.data); err != nil {
			return err
		}
	}
}

// Bidi 打开双向流：返回发送函数（grpc 允许单 goroutine 发 + 单 goroutine 收并发）。
// onDone 在收方向结束时调用（err=nil 表示对端正常关闭）。
func (b *Bridge) Bidi(ctx context.Context, method string, onMsg func([]byte) error, onDone func(error)) (func([]byte) error, error) {
	desc := &grpc.StreamDesc{ServerStreams: true, ClientStreams: true}
	stream, err := b.conn.NewStream(ctx, desc, "/executor.ExecutorService/"+method)
	if err != nil {
		return nil, err
	}
	go func() {
		for {
			out := &rawMessage{}
			err := stream.RecvMsg(out)
			if err != nil {
				if err == io.EOF {
					onDone(nil)
				} else {
					onDone(err)
				}
				return
			}
			if e := onMsg(out.data); e != nil {
				onDone(e)
				return
			}
		}
	}()
	return func(p []byte) error { return stream.SendMsg(&rawMessage{data: p}) }, nil
}

// ==================== raw codec ====================

// rawMessage 隧道里的原始 protobuf 字节容器
type rawMessage struct{ data []byte }

// rawClientCodec 客户端侧：收发原始字节，不关心具体 message 类型
type rawClientCodec struct{}

func (rawClientCodec) Marshal(v any) ([]byte, error) {
	m, ok := v.(*rawMessage)
	if !ok {
		return nil, fmt.Errorf("rawClientCodec: 期望 *rawMessage，得到 %T", v)
	}
	return m.data, nil
}

func (rawClientCodec) Unmarshal(data []byte, v any) error {
	m, ok := v.(*rawMessage)
	if !ok {
		return fmt.Errorf("rawClientCodec: 期望 *rawMessage，得到 %T", v)
	}
	m.data = append([]byte(nil), data...)
	return nil
}

func (rawClientCodec) Name() string { return "raw" }

// rawServerCodec 服务端侧：入参/出参仍是真实 protobuf message（由 ForceServerCodec 注入）
type rawServerCodec struct{}

func (rawServerCodec) Marshal(v any) ([]byte, error) {
	pm, ok := v.(proto.Message)
	if !ok {
		return nil, fmt.Errorf("rawServerCodec: 期望 proto.Message，得到 %T", v)
	}
	return proto.Marshal(pm)
}

func (rawServerCodec) Unmarshal(data []byte, v any) error {
	pm, ok := v.(proto.Message)
	if !ok {
		return fmt.Errorf("rawServerCodec: 期望 proto.Message，得到 %T", v)
	}
	return proto.Unmarshal(data, pm)
}

func (rawServerCodec) Name() string { return "raw" }

// ==================== agent 里无数据库的 RPC 覆盖 ====================
//
// internal/grpc.Server 的少数方法会写平台库（health 写 clusters.status、quota 写 quota_snapshots）。
// agent 部署在客户集群内、没有平台数据库，直接调用会 gorm nil panic → 这里覆盖掉，改成纯集群内实现。

type bridgeService struct {
	*grpcsrv.Server
	clientset *kubernetes.Clientset
	logger    *zap.Logger
}

// HealthCheck 集群连通性 + 版本（不写库；平台侧由 agents 会话/心跳自行维护状态）
func (s *bridgeService) HealthCheck(ctx context.Context, _ *pb.HealthCheckRequest) (*pb.HealthCheckResponse, error) {
	v, err := s.clientset.Discovery().ServerVersion()
	if err != nil {
		return &pb.HealthCheckResponse{Success: false, Status: "unreachable", Error: err.Error()}, nil
	}
	return &pb.HealthCheckResponse{Success: true, Status: "healthy", Version: v.GitVersion}, nil
}

// CollectQuota 配额快照需要写平台库 → agent 模式不采集（平台侧 executor 或后续 P3 补齐）
func (s *bridgeService) CollectQuota(_ context.Context, _ *pb.CollectQuotaRequest) (*pb.CollectQuotaResponse, error) {
	return &pb.CollectQuotaResponse{Success: false,
		Message: "agent 模式：配额快照由平台侧采集（agent 无平台数据库）"}, nil
}
