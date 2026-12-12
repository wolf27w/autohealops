// Package jenkinsproxy 提供 Jenkins HTTP 代理：平台经 agent 隧道下发一次 HTTP 请求，
// 由 agent 在集群内代调 Jenkins，再把状态码与响应体原样回传。
//
// 设计口径（对齐 esproxy）：
//   - 非 2xx 不算错误，原样返回 status + body（调用方自己判断）；
//   - 只有网络错误 / 参数非法才返回 Go error；
//   - 仅允许 http/https，方法允许 GET/POST/PUT/DELETE/HEAD；
//   - 凭据由平台通过 Authorization 头下发（不落 agent 配置）；
//   - 只用标准库。
package jenkinsproxy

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
	defaultTimeoutSec = 20
	maxTimeoutSec     = 120
	maxResponseBytes  = 32 << 20 // 32MB（构建日志可能较大）
)

// Request 平台下发的代理请求。
type Request struct {
	URL           string `json:"url"`
	Method        string `json:"method"`
	Body          string `json:"body"`
	Authorization string `json:"authorization"`
	TimeoutSec    int    `json:"timeout_sec"`
}

// Response 回传给平台的结果。
type Response struct {
	Status int    `json:"status"`
	Body   string `json:"body"`
}

// Handle 执行一次 Jenkins HTTP 代理请求。payload 为 Request 的 JSON 编码。
func Handle(ctx context.Context, payload []byte) ([]byte, error) {
	var req Request
	if err := json.Unmarshal(payload, &req); err != nil {
		return nil, fmt.Errorf("解析 JenkinsRequest 请求失败: %w", err)
	}
	target, err := validateURL(req.URL)
	if err != nil {
		return nil, err
	}
	method := strings.ToUpper(strings.TrimSpace(req.Method))
	switch method {
	case "":
		method = http.MethodGet
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodHead:
	default:
		return nil, fmt.Errorf("不支持的 HTTP 方法: %s", method)
	}

	timeout := req.TimeoutSec
	if timeout <= 0 {
		timeout = defaultTimeoutSec
	}
	if timeout > maxTimeoutSec {
		timeout = maxTimeoutSec
	}
	cctx, cancel := context.WithTimeout(ctx, time.Duration(timeout)*time.Second)
	defer cancel()

	var body io.Reader
	if req.Body != "" && method != http.MethodGet && method != http.MethodHead {
		body = bytes.NewBufferString(req.Body)
	}
	hreq, err := http.NewRequestWithContext(cctx, method, target.String(), body)
	if err != nil {
		return nil, fmt.Errorf("构造请求失败: %w", err)
	}
	if req.Authorization != "" {
		hreq.Header.Set("Authorization", req.Authorization)
	}
	hreq.Header.Set("Accept", "application/json, text/plain, */*")

	client := &http.Client{
		Timeout: time.Duration(timeout) * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse // 不自动跟随重定向，由调用方判断
		},
	}
	resp, err := client.Do(hreq)
	if err != nil {
		return nil, fmt.Errorf("请求 Jenkins 失败: %w", err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return nil, fmt.Errorf("读取响应失败: %w", err)
	}
	return json.Marshal(Response{Status: resp.StatusCode, Body: string(raw)})
}

func validateURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return nil, fmt.Errorf("URL 非法: %s", raw)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("仅支持 http/https: %s", u.Scheme)
	}
	if u.User != nil {
		return nil, fmt.Errorf("URL 不允许携带 userinfo")
	}
	return u, nil
}
