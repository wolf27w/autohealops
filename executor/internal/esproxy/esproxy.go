// Package esproxy 提供通用的 Elasticsearch HTTP 代理：平台经 agent 隧道下发
// 一次 HTTP 请求，由 agent 在集群内代查私有 ES，再把状态码与响应体原样回传。
//
// 设计口径：
//   - HTTP 非 2xx 不算错误，原样返回 status + body（调用方自己判断）；
//   - 只有网络错误 / 参数非法才返回 Go error；
//   - 响应体是合法 JSON 时放 body，否则放 body_text；
//   - 仅允许 http/https、GET/POST，禁止重定向、userinfo，响应体上限 16MB；
//   - 只用标准库，不引入任何依赖。
package esproxy

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	defaultTimeoutSec = 10
	maxTimeoutSec     = 60
	maxResponseBytes  = 16 << 20 // 16MB
)

// Request 平台下发的代理请求。
type Request struct {
	URL        string          `json:"url"`
	Method     string          `json:"method"`
	Body       json.RawMessage `json:"body"`
	Username   string          `json:"username"`
	Password   string          `json:"password"`
	TimeoutSec int             `json:"timeout_sec"`
	TraceID    string          `json:"trace_id"`
}

// Response 回传给平台的结果。body 与 body_text 二选一。
type Response struct {
	Status   int             `json:"status"`
	Body     json.RawMessage `json:"body,omitempty"`
	BodyText string          `json:"body_text,omitempty"`
}

// Handle 执行一次 ES HTTP 代理请求。payload 为 Request 的 JSON 编码。
func Handle(ctx context.Context, payload []byte) ([]byte, error) {
	var req Request
	if err := json.Unmarshal(payload, &req); err != nil {
		return nil, fmt.Errorf("解析 ESRequest 请求失败: %w", err)
	}

	target, err := validateURL(req.URL)
	if err != nil {
		return nil, err
	}
	method, err := normalizeMethod(req.Method)
	if err != nil {
		return nil, err
	}
	timeout := normalizeTimeout(req.TimeoutSec)

	var bodyReader io.Reader
	if len(req.Body) > 0 && string(req.Body) != "null" {
		bodyReader = bytes.NewReader(req.Body)
	}

	httpReq, err := http.NewRequestWithContext(ctx, method, target, bodyReader)
	if err != nil {
		return nil, fmt.Errorf("构造请求失败: %w", err)
	}
	if bodyReader != nil {
		httpReq.Header.Set("Content-Type", "application/json")
	}
	if req.TraceID != "" {
		httpReq.Header.Set("X-Trace-Id", req.TraceID)
	}
	if req.Username != "" || req.Password != "" {
		httpReq.SetBasicAuth(req.Username, req.Password)
	}

	client := &http.Client{
		Timeout: timeout,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("请求 ES 失败: %w", err)
	}
	defer resp.Body.Close()

	// 多读 1 字节用于判定是否超限。
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		return nil, fmt.Errorf("读取 ES 响应失败: %w", err)
	}
	if len(raw) > maxResponseBytes {
		return nil, fmt.Errorf("ES 响应体超过 %dMB，请缩小查询范围", maxResponseBytes>>20)
	}

	out := Response{Status: resp.StatusCode}
	if len(raw) > 0 && json.Valid(raw) {
		out.Body = json.RawMessage(raw)
	} else {
		out.BodyText = string(raw)
	}

	data, err := json.Marshal(out)
	if err != nil {
		return nil, fmt.Errorf("序列化响应失败: %w", err)
	}
	return data, nil
}

// validateURL 只允许 http/https、必须有 host、禁止 userinfo。
func validateURL(raw string) (string, error) {
	if strings.TrimSpace(raw) == "" {
		return "", fmt.Errorf("url 必填")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("url 非法: %w", err)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", fmt.Errorf("只允许 http/https，收到 %q", u.Scheme)
	}
	if u.Host == "" {
		return "", fmt.Errorf("url 缺少 host")
	}
	if u.User != nil {
		return "", fmt.Errorf("url 不允许包含 userinfo，请用 username/password 字段")
	}
	return u.String(), nil
}

// normalizeMethod 只允许 GET/POST，空值默认 GET。
func normalizeMethod(raw string) (string, error) {
	m := strings.ToUpper(strings.TrimSpace(raw))
	if m == "" {
		return http.MethodGet, nil
	}
	if m != http.MethodGet && m != http.MethodPost {
		return "", fmt.Errorf("method 只允许 GET/POST，收到 %q", raw)
	}
	return m, nil
}

// normalizeTimeout 默认 10s，超过 60s 夹到 60s。
func normalizeTimeout(sec int) time.Duration {
	if sec <= 0 {
		return defaultTimeoutSec * time.Second
	}
	if sec > maxTimeoutSec {
		sec = maxTimeoutSec
	}
	return time.Duration(sec) * time.Second
}
