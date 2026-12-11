// Package webproxy 提供基于本地白名单的内网 Web 服务代理查询与 HTTP/HTTPS 请求转发能力。
package webproxy

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/autohealops/executor/internal/config"
)

const (
	// EnvAgentConfigFile 指定 agent.yaml 配置文件路径。
	EnvAgentConfigFile = "AGENT_CONFIG_FILE"
	// EnvWebProxiesJSON 指定 JSON 数组格式的 web_proxies 环境变量（便于 Docker/K8s 部署）。
	EnvWebProxiesJSON = "AGENT_WEB_PROXIES_JSON"

	// MaxResponseBodyBytes 限制代理响应体最大为 10MB，防止 OOM。
	MaxResponseBodyBytes = 10 << 20
	// defaultProxyTimeout 默认单次代理转发超时时间。
	defaultProxyTimeout = 30 * time.Second
)

// ProxySummary 表示对外暴露的白名单内网 Web 服务摘要信息。
type ProxySummary struct {
	Key       string `json:"key"`
	Name      string `json:"name"`
	TargetURL string `json:"target_url"`
}

// ProxyRequest 表示内网 Web 代理转发请求入参。
type ProxyRequest struct {
	Key     string            `json:"key"`
	Method  string            `json:"method"`
	Path    string            `json:"path"`
	Query   string            `json:"query"`
	Headers map[string]string `json:"headers"`
	BodyB64 string            `json:"body_b64"`
}

// ProxyResponse 表示内网 Web 代理转发响应出参。
type ProxyResponse struct {
	Status      int               `json:"status"`
	Headers     map[string]string `json:"headers"`
	ContentType string            `json:"content_type"`
	BodyB64     string            `json:"body_b64"`
}

// hopByHopHeaders 为不应透传的逐跳 HTTP 头（小写）。
var hopByHopHeaders = map[string]struct{}{
	"connection":          {},
	"keep-alive":          {},
	"proxy-authenticate":  {},
	"proxy-authorization": {},
	"te":                  {},
	"trailer":             {},
	"transfer-encoding":   {},
	"upgrade":             {},
}

// HandleList 返回当前 Agent 已配置的所有内网 Web 代理白名单列表。
func HandleList(_ context.Context, _ []byte) ([]byte, error) {
	proxies, err := loadWebProxies()
	if err != nil {
		return nil, err
	}

	summaries := make([]ProxySummary, 0, len(proxies))
	for _, p := range proxies {
		summaries = append(summaries, ProxySummary{
			Key:       p.Key,
			Name:      p.Name,
			TargetURL: p.TargetURL,
		})
	}

	return json.Marshal(summaries)
}

// HandleRequest 严格按白名单 key 转发 HTTP/HTTPS 请求到对应的内网 Web 服务。
func HandleRequest(ctx context.Context, payload []byte) ([]byte, error) {
	var reqPayload ProxyRequest
	if err := json.Unmarshal(payload, &reqPayload); err != nil {
		return nil, fmt.Errorf("invalid web proxy request payload: %w", err)
	}

	key := strings.TrimSpace(reqPayload.Key)
	if key == "" {
		return nil, fmt.Errorf("web proxy key is required")
	}

	proxies, err := loadWebProxies()
	if err != nil {
		return nil, err
	}

	target, ok := findProxyByKey(proxies, key)
	if !ok {
		return nil, fmt.Errorf("web proxy key %q is not in allowlist", key)
	}

	targetURL, err := buildTargetURL(target.TargetURL, reqPayload.Path, reqPayload.Query)
	if err != nil {
		return nil, err
	}

	method := strings.ToUpper(strings.TrimSpace(reqPayload.Method))
	if method == "" {
		method = http.MethodGet
	}

	var bodyReader io.Reader
	if reqPayload.BodyB64 != "" {
		decoded, err := base64.StdEncoding.DecodeString(reqPayload.BodyB64)
		if err != nil {
			return nil, fmt.Errorf("decode request body_b64: %w", err)
		}
		bodyReader = bytes.NewReader(decoded)
	}

	if ctx == nil {
		ctx = context.Background()
	}
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, defaultProxyTimeout)
		defer cancel()
	}

	httpReq, err := http.NewRequestWithContext(ctx, method, targetURL, bodyReader)
	if err != nil {
		return nil, fmt.Errorf("build upstream request: %w", err)
	}

	for k, v := range reqPayload.Headers {
		lower := strings.ToLower(strings.TrimSpace(k))
		if lower == "" || lower == "host" {
			continue
		}
		if _, isHop := hopByHopHeaders[lower]; isHop {
			continue
		}
		httpReq.Header.Set(k, v)
	}

	if hostHeader := strings.TrimSpace(target.HostHeader); hostHeader != "" {
		httpReq.Host = hostHeader
	}

	transport := http.DefaultTransport.(*http.Transport).Clone()
	if target.InsecureSkipVerify {
		if transport.TLSClientConfig == nil {
			transport.TLSClientConfig = &tls.Config{}
		}
		transport.TLSClientConfig.InsecureSkipVerify = true
	}

	client := &http.Client{
		Transport: transport,
		// 不自动跟随重定向，将 3xx 响应原样返回给调用方，避免通过重定向绕过白名单产生 SSRF。
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("forward request to %q: %w", key, err)
	}
	defer resp.Body.Close()

	limitedBody, err := io.ReadAll(io.LimitReader(resp.Body, MaxResponseBodyBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read upstream response body: %w", err)
	}
	if len(limitedBody) > MaxResponseBodyBytes {
		return nil, fmt.Errorf("upstream response body exceeds %d bytes limit", MaxResponseBodyBytes)
	}

	respHeaders := make(map[string]string, len(resp.Header))
	for k, vals := range resp.Header {
		if _, isHop := hopByHopHeaders[strings.ToLower(k)]; isHop {
			continue
		}
		respHeaders[k] = strings.Join(vals, ", ")
	}

	out := ProxyResponse{
		Status:      resp.StatusCode,
		Headers:     respHeaders,
		ContentType: resp.Header.Get("Content-Type"),
		BodyB64:     base64.StdEncoding.EncodeToString(limitedBody),
	}

	return json.Marshal(out)
}

// loadWebProxies 从 AGENT_CONFIG_FILE（agent.yaml）与 AGENT_WEB_PROXIES_JSON 加载白名单。
// 每次调用轻量读取，天然支持配置热更新；若同时配置，环境变量中的同 key 项会覆盖文件配置。
func loadWebProxies() ([]config.WebProxyConfig, error) {
	var merged []config.WebProxyConfig
	indexByKey := make(map[string]int)

	appendProxy := func(item config.WebProxyConfig) error {
		item.Key = strings.TrimSpace(item.Key)
		item.Name = strings.TrimSpace(item.Name)
		item.TargetURL = strings.TrimSpace(item.TargetURL)
		item.HostHeader = strings.TrimSpace(item.HostHeader)

		if item.Key == "" {
			return fmt.Errorf("web proxy key is required")
		}
		if err := validateTargetURL(item.TargetURL); err != nil {
			return fmt.Errorf("web proxy %q target_url: %w", item.Key, err)
		}

		if idx, exists := indexByKey[item.Key]; exists {
			merged[idx] = item
		} else {
			indexByKey[item.Key] = len(merged)
			merged = append(merged, item)
		}
		return nil
	}

	if cfgPath := strings.TrimSpace(os.Getenv(EnvAgentConfigFile)); cfgPath != "" {
		cfg, err := config.LoadAgentYAML(cfgPath)
		if err != nil {
			return nil, fmt.Errorf("load %s: %w", EnvAgentConfigFile, err)
		}
		for _, item := range cfg.WebProxies {
			if err := appendProxy(item); err != nil {
				return nil, err
			}
		}
	}

	if rawJSON := strings.TrimSpace(os.Getenv(EnvWebProxiesJSON)); rawJSON != "" {
		var envProxies []config.WebProxyConfig
		if err := json.Unmarshal([]byte(rawJSON), &envProxies); err != nil {
			return nil, fmt.Errorf("parse %s: %w", EnvWebProxiesJSON, err)
		}
		seenEnvKeys := make(map[string]struct{}, len(envProxies))
		for i, item := range envProxies {
			key := strings.TrimSpace(item.Key)
			if _, dup := seenEnvKeys[key]; dup {
				return nil, fmt.Errorf("%s[%d].key %q is duplicated", EnvWebProxiesJSON, i, key)
			}
			seenEnvKeys[key] = struct{}{}
			if err := appendProxy(item); err != nil {
				return nil, err
			}
		}
	}

	return merged, nil
}

func findProxyByKey(proxies []config.WebProxyConfig, key string) (config.WebProxyConfig, bool) {
	for _, p := range proxies {
		if p.Key == key {
			return p, true
		}
	}
	return config.WebProxyConfig{}, false
}

func validateTargetURL(raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return fmt.Errorf("invalid url %q: %w", raw, err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("url %q must use http or https scheme", raw)
	}
	if u.Host == "" {
		return fmt.Errorf("url %q must include host", raw)
	}
	return nil
}

// buildTargetURL 将白名单基准地址与请求 path、query 安全拼接，禁止通过 path 篡改目标 scheme/host。
func buildTargetURL(baseRaw, reqPath, reqQuery string) (string, error) {
	baseURL, err := url.Parse(strings.TrimSpace(baseRaw))
	if err != nil {
		return "", fmt.Errorf("parse target_url %q: %w", baseRaw, err)
	}

	cleanPath := strings.TrimSpace(reqPath)
	if cleanPath != "" {
		if !strings.HasPrefix(cleanPath, "/") {
			cleanPath = "/" + cleanPath
		}
		basePath := strings.TrimRight(baseURL.Path, "/")
		baseURL.Path = basePath + cleanPath
	} else if baseURL.Path == "" {
		baseURL.Path = "/"
	}

	cleanQuery := strings.TrimPrefix(strings.TrimSpace(reqQuery), "?")
	if cleanQuery != "" {
		if baseURL.RawQuery != "" {
			baseURL.RawQuery = baseURL.RawQuery + "&" + cleanQuery
		} else {
			baseURL.RawQuery = cleanQuery
		}
	}

	return baseURL.String(), nil
}
