// AutoHealOps 统一入口网关（Go 实现，无第三方依赖）
//
// 职责（网关的作用）：
//   - 统一入口：HTTP 8000（用户/API/前端）+ TCP 9095（被管集群 agent 隧道）
//   - 路由转发：/api/v1/**、/mcp -> api-server；/ -> frontend
//   - 边缘鉴权：校验 JWT 签名/过期（可开关；api-server 仍会二次校验）
//   - 限流：登录接口单独限流，普通 API 按 IP 限流
//   - 可观测：X-Trace-Id 贯穿、访问日志、健康检查
//   - 安全：安全响应头、隐藏 /docs /metrics、未注册 /api/** 直接 404
//   - 协议：HTTP/WebSocket 反向代理 + agent gRPC/mTLS 四层 TCP 透传
package main

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type config struct {
	HTTPAddr        string
	AgentAddr       string
	APIServer       string
	Frontend        string
	AgentTunnel     string
	AuthEnabled     bool
	JWTSecret       string
	ManifestEnabled bool
	ManifestURL     string
	ManifestToken   string
	RoutesFile      string
	RouteStrict     bool
	RateRPS         float64
	RateBurst       float64
	LoginRPS        float64
	LoginBurst      float64
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func envFloat(k string, def float64) float64 {
	if v := os.Getenv(k); v != "" {
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			return f
		}
	}
	return def
}

func envBool(k string, def bool) bool {
	if v := os.Getenv(k); v != "" {
		if b, err := strconv.ParseBool(v); err == nil {
			return b
		}
	}
	return def
}

func internalToken() string {
	if t := os.Getenv("INTERNAL_TOKEN"); t != "" {
		return t
	}
	return os.Getenv("JWT_SECRET_KEY")
}

// loadDotEnv 本地运行（非容器）时从项目根 .env 读取配置；容器里文件不存在则跳过。
func loadDotEnv() {
	path := os.Getenv("GATEWAY_ENV_FILE")
	if path == "" {
		path = "../.env"
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || !strings.Contains(line, "=") {
			continue
		}
		k, v, _ := strings.Cut(line, "=")
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		v = strings.Trim(v, `"'`)
		if os.Getenv(k) == "" {
			_ = os.Setenv(k, v)
		}
	}
}

func loadConfig() config {
	agentAddr := ":9095"
	if v, ok := os.LookupEnv("GATEWAY_AGENT_ADDR"); ok {
		agentAddr = v // 显式置空 = 关闭 agent TCP
	}
	apiServer := env("API_SERVER_URL", "http://api:8080")
	manifestURL := env("GATEWAY_MANIFEST_URL", strings.TrimRight(apiServer, "/")+"/internal/routes")
	return config{
		HTTPAddr:        env("GATEWAY_HTTP_ADDR", ":8000"),
		AgentAddr:       agentAddr,
		APIServer:       apiServer,
		Frontend:        env("FRONTEND_URL", "http://console:80"),
		AgentTunnel:     env("AGENT_TUNNEL_ADDR", "hub:9095"),
		AuthEnabled:     envBool("GATEWAY_AUTH_ENABLED", false),
		JWTSecret:       os.Getenv("JWT_SECRET_KEY"),
		ManifestEnabled: envBool("GATEWAY_MANIFEST_ENABLED", true),
		ManifestURL:     manifestURL,
		ManifestToken:   internalToken(),
		RoutesFile:      env("GATEWAY_ROUTES_FILE", "/etc/autohealops/routes.json"),
		RouteStrict:     envBool("GATEWAY_ROUTE_STRICT", true),
		RateRPS:         envFloat("GATEWAY_RATE_RPS", 30),
		RateBurst:       envFloat("GATEWAY_RATE_BURST", 100),
		LoginRPS:        envFloat("GATEWAY_LOGIN_RPS", 5),
		LoginBurst:      envFloat("GATEWAY_LOGIN_BURST", 10),
	}
}

// ---------- 限流（每 IP 令牌桶） ----------
type tokenBucket struct {
	tokens float64
	last   time.Time
}

type rateLimiter struct {
	mu      sync.Mutex
	buckets map[string]*tokenBucket
	rps     float64
	burst   float64
}

func newRateLimiter(rps, burst float64) *rateLimiter {
	if rps <= 0 {
		rps = 30
	}
	if burst <= 0 {
		burst = rps
	}
	l := &rateLimiter{buckets: make(map[string]*tokenBucket), rps: rps, burst: burst}
	go l.cleanupLoop()
	return l
}

func (l *rateLimiter) allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	b := l.buckets[key]
	if b == nil {
		b = &tokenBucket{tokens: l.burst, last: now}
		l.buckets[key] = b
	}
	b.tokens = min(l.burst, b.tokens+now.Sub(b.last).Seconds()*l.rps)
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

func (l *rateLimiter) cleanupLoop() {
	ticker := time.NewTicker(10 * time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		cutoff := time.Now().Add(-10 * time.Minute)
		l.mu.Lock()
		for k, b := range l.buckets {
			if b.last.Before(cutoff) {
				delete(l.buckets, k)
			}
		}
		l.mu.Unlock()
	}
}

// ---------- JWT 校验（HS256） ----------
func validateJWT(token, secret string) bool {
	if token == "" || secret == "" {
		return false
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return false
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if subtle.ConstantTimeCompare(sig, mac.Sum(nil)) != 1 {
		return false
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return false
	}
	var claims struct {
		Exp int64 `json:"exp"`
	}
	if json.Unmarshal(payload, &claims) != nil {
		return false
	}
	return claims.Exp == 0 || time.Now().Unix() < claims.Exp
}

func bearerToken(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if strings.HasPrefix(h, "Bearer ") {
		return strings.TrimPrefix(h, "Bearer ")
	}
	return ""
}

// tokenFromRequest HTTP 走 Authorization；WebSocket 终端/日志用 ?token= 传递
func tokenFromRequest(r *http.Request) string {
	if t := bearerToken(r); t != "" {
		return t
	}
	if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		return r.URL.Query().Get("token")
	}
	return ""
}

func authExempt(path string) bool {
	return path == "/api/v1/auth/login" ||
		strings.HasPrefix(path, "/api/v1/webhooks") ||
		strings.HasPrefix(path, "/api/v1/external") ||
		strings.HasPrefix(path, "/api/v1/agent")
}

func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		return strings.TrimSpace(strings.Split(xff, ",")[0])
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}

func newTraceID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(b)
}

func setSecurityHeaders(w http.ResponseWriter) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "SAMEORIGIN")
	h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
	h.Set("Permissions-Policy", "geolocation=(), microphone=(), camera=()")
	h.Set("Content-Security-Policy", "frame-ancestors 'self'")
}

// ---------- 反向代理 ----------
func newReverseProxy(target string) *httputil.ReverseProxy {
	u, err := url.Parse(target)
	if err != nil {
		panic(err)
	}
	p := httputil.NewSingleHostReverseProxy(u)
	// -1 = 立即 flush，保证 WebSocket / SSE / 日志流实时
	p.FlushInterval = -1
	origDirector := p.Director
	p.Director = func(req *http.Request) {
		origDirector(req)
		req.Host = u.Host
		req.Header.Set("X-Real-IP", clientIP(req))
		if req.Header.Get("X-Forwarded-Proto") == "" {
			if req.TLS != nil {
				req.Header.Set("X-Forwarded-Proto", "https")
			} else {
				req.Header.Set("X-Forwarded-Proto", "http")
			}
		}
	}
	p.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		slog.Error("proxy error", "target", target, "path", r.URL.Path, "err", err)
		http.Error(w, "bad gateway", http.StatusBadGateway)
	}
	p.ModifyResponse = func(resp *http.Response) error {
		// 上游若自带同名头，以网关安全策略为准
		resp.Header.Set("X-Content-Type-Options", "nosniff")
		resp.Header.Set("X-Frame-Options", "SAMEORIGIN")
		resp.Header.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		resp.Header.Set("Permissions-Policy", "geolocation=(), microphone=(), camera=()")
		resp.Header.Set("Content-Security-Policy", "frame-ancestors 'self'")
		return nil
	}
	return p
}

// ---------- 网关 ----------
type gateway struct {
	cfg        config
	apiLimiter *rateLimiter
	loginLimit *rateLimiter
	routes     *routeTable
}

func (g *gateway) ServeHTTP(w http.ResponseWriter, r *http.Request, apiProxy, frontendProxy *httputil.ReverseProxy) {
	setSecurityHeaders(w)

	traceID := r.Header.Get("X-Trace-Id")
	if traceID == "" {
		traceID = newTraceID()
	}
	w.Header().Set("X-Trace-Id", traceID)
	r.Header.Set("X-Trace-Id", traceID)

	path := r.URL.Path
	switch path {
	case "/docs", "/redoc", "/openapi.json", "/metrics":
		http.NotFound(w, r)
		return
	}
	// 内部路由清单等内部端点不对外
	if strings.HasPrefix(path, "/internal") {
		http.NotFound(w, r)
		return
	}
	if path == "/health" || path == "/ready" {
		apiProxy.ServeHTTP(w, r)
		return
	}
	if strings.HasPrefix(path, "/api/v1/") || strings.HasPrefix(path, "/mcp") {
		// 逐条路由白名单：严格模式下未加载/未注册的 path/method 直接 404
		if g.cfg.ManifestEnabled && g.routes != nil && !g.routes.allowed(path, r.Method) {
			http.NotFound(w, r)
			return
		}
		ip := clientIP(r)
		if path == "/api/v1/auth/login" {
			if !g.loginLimit.allow("login:" + ip) {
				http.Error(w, "too many requests", http.StatusTooManyRequests)
				return
			}
		} else if !g.apiLimiter.allow("api:" + ip) {
			http.Error(w, "too many requests", http.StatusTooManyRequests)
			return
		}
		if g.cfg.AuthEnabled && !authExempt(path) {
			if !validateJWT(tokenFromRequest(r), g.cfg.JWTSecret) {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
		}
		apiProxy.ServeHTTP(w, r)
		return
	}
	if strings.HasPrefix(path, "/api/") {
		http.NotFound(w, r)
		return
	}
	frontendProxy.ServeHTTP(w, r)
}

// ---------- agent TCP 四层透传 ----------
func serveAgentProxy(ln net.Listener, upstream string) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		go func(c net.Conn) {
			defer c.Close()
			u, err := net.DialTimeout("tcp", upstream, 10*time.Second)
			if err != nil {
				slog.Warn("agent upstream dial failed", "upstream", upstream, "err", err)
				return
			}
			defer u.Close()
			done := make(chan struct{}, 2)
			go func() { _, _ = io.Copy(u, c); done <- struct{}{} }()
			go func() { _, _ = io.Copy(c, u); done <- struct{}{} }()
			<-done
		}(c)
	}
}

func main() {
	loadDotEnv()
	cfg := loadConfig()
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo})))

	g := &gateway{
		cfg:        cfg,
		apiLimiter: newRateLimiter(cfg.RateRPS, cfg.RateBurst),
		loginLimit: newRateLimiter(cfg.LoginRPS, cfg.LoginBurst),
	}
	if cfg.ManifestEnabled {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		g.routes = &routeTable{}
		// A1：先读静态清单（构建产物/挂载文件），strict 模式下缺失即拒绝启动
		fileErr := g.routes.loadFile(cfg.RoutesFile)
		if fileErr != nil && cfg.RoutesFile == "/etc/autohealops/routes.json" {
			// 本地开发回退：仓库内 edge/routes.json（工作目录为 edge）
			fileErr = g.routes.loadFile("routes.json")
		}
		if fileErr != nil {
			if cfg.RouteStrict {
				slog.Error("静态路由清单加载失败（strict=true，拒绝启动）", "file", cfg.RoutesFile, "err", fileErr)
				os.Exit(1)
			}
			slog.Warn("静态路由清单加载失败（strict=false，未加载前放行）", "file", cfg.RoutesFile, "err", fileErr)
			g.routes.setAllowUnloaded(true)
		}
		go g.routes.run(ctx, cfg.ManifestURL, cfg.ManifestToken)
	}
	apiProxy := newReverseProxy(cfg.APIServer)
	frontendProxy := newReverseProxy(cfg.Frontend)

	mux := http.NewServeMux()
	mux.HandleFunc("/__gateway_health", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "ok\n")
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		g.ServeHTTP(w, r, apiProxy, frontendProxy)
	})
	srv := &http.Server{
		Addr:              cfg.HTTPAddr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	// agent 隧道 L4 入口（本机给空 = 关闭，避免本地与 agent-tunnel 抢 9095）
	var agentLn net.Listener
	if cfg.AgentAddr != "" {
		ln, err := net.Listen("tcp", cfg.AgentAddr)
		if err != nil {
			slog.Error("agent listener failed", "addr", cfg.AgentAddr, "err", err)
			os.Exit(1)
		}
		agentLn = ln
		go serveAgentProxy(ln, cfg.AgentTunnel)
		slog.Info("agent tunnel proxy listening", "addr", cfg.AgentAddr, "upstream", cfg.AgentTunnel)
	}

	go func() {
		slog.Info("gateway HTTP listening", "addr", cfg.HTTPAddr, "api", cfg.APIServer, "frontend", cfg.Frontend, "auth", cfg.AuthEnabled)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("http server failed", "err", err)
			os.Exit(1)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop
	slog.Info("shutting down gateway")
	if agentLn != nil {
		_ = agentLn.Close()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}
