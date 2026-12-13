package jenkinsproxy

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// 本文件只做「假 Jenkins + 假 agent 配置」的端到端转发测试：
// 不连数据库、不读真实 agent.yaml、不依赖外部网络。

const fakeJobsJSON = `{"jobs":[{"name":"demo"}]}`

type recordedRequest struct {
	Method        string
	Path          string
	RawQuery      string
	Authorization string
	Body          string
}

type fakeJenkins struct {
	*httptest.Server
	mu   sync.Mutex
	hits int
	last recordedRequest
}

func newFakeJenkins(t *testing.T) *fakeJenkins {
	t.Helper()
	f := &fakeJenkins{}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.hits++
		f.last = recordedRequest{
			Method:        r.Method,
			Path:          r.URL.Path,
			RawQuery:      r.URL.RawQuery,
			Authorization: r.Header.Get("Authorization"),
			Body:          string(body),
		}
		f.mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPost {
			w.WriteHeader(http.StatusCreated)
			_, _ = io.WriteString(w, `{"ok":true}`)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, fakeJobsJSON)
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeJenkins) snapshot() (recordedRequest, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.last, f.hits
}

// agentJenkinsConfig 对应 agent.yaml 中的 jenkins 配置项（只保留测试所需字段）。
type agentJenkinsConfig struct {
	Name  string
	URL   string
	User  string
	Token string
}

// agentHandle 按 cmd/agent 的 handleJenkinsProxy 同口径复现路由：
// 按 key 匹配 → 回退 URL 前缀匹配 → 前缀范围内校验 → 注入 Basic Auth → 调用 Handle。
// 该逻辑位于 package main，无法从本包导入，因此在此复现，用于验证真实转发链路。
func agentHandle(ctx context.Context, cfgs []agentJenkinsConfig, payload []byte) ([]byte, error) {
	var req struct {
		JenkinsKey string `json:"jenkins_key"`
		URL        string `json:"url"`
		Method     string `json:"method"`
		Body       string `json:"body"`
		TimeoutSec int    `json:"timeout_sec"`
	}
	if err := json.Unmarshal(payload, &req); err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.URL) == "" {
		return nil, errors.New("url 必填")
	}
	cfg, ok := pickJenkinsConfig(cfgs, req.JenkinsKey, req.URL)
	if !ok {
		return nil, errors.New("agent 未配置该 Jenkins")
	}
	base := strings.TrimRight(strings.TrimSpace(cfg.URL), "/")
	if base == "" || !strings.HasPrefix(req.URL, base) {
		return nil, errors.New("url 不在该 Jenkins 配置范围内")
	}

	auth := ""
	if cfg.User != "" {
		auth = "Basic " + base64.StdEncoding.EncodeToString([]byte(cfg.User+":"+cfg.Token))
	}
	out, err := json.Marshal(map[string]any{
		"url":           req.URL,
		"method":        req.Method,
		"body":          req.Body,
		"authorization": auth,
		"timeout_sec":   req.TimeoutSec,
	})
	if err != nil {
		return nil, err
	}
	return Handle(ctx, out)
}

func pickJenkinsConfig(cfgs []agentJenkinsConfig, key, targetURL string) (agentJenkinsConfig, bool) {
	key = strings.TrimSpace(key)
	for _, c := range cfgs {
		name := strings.TrimSpace(c.Name)
		if name == "" {
			name = "jenkins-1"
		}
		if key != "" && name == key {
			return c, true
		}
	}
	for _, c := range cfgs {
		base := strings.TrimRight(strings.TrimSpace(c.URL), "/")
		if base != "" && strings.HasPrefix(targetURL, base) {
			return c, true
		}
	}
	return agentJenkinsConfig{}, false
}

func mustPayload(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	return raw
}

func decodeResponse(t *testing.T, raw []byte) Response {
	t.Helper()
	var resp Response
	if err := json.Unmarshal(raw, &resp); err != nil {
		t.Fatalf("unmarshal response %q: %v", raw, err)
	}
	return resp
}

// GET：路径、查询参数、Authorization Basic 头原样到达，响应 body/status 原样返回。
func TestIntegrationGetForward(t *testing.T) {
	fake := newFakeJenkins(t)
	base := fake.URL + "/jenkins"
	cfgs := []agentJenkinsConfig{{Name: "prod", URL: base, User: "deploy", Token: "s3cret"}}

	payload := mustPayload(t, map[string]any{
		"jenkins_key": "prod",
		"url":         base + "/api/json?tree=jobs[name]",
		"method":      "GET",
	})
	raw, err := agentHandle(context.Background(), cfgs, payload)
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	resp := decodeResponse(t, raw)
	if resp.Status != http.StatusOK {
		t.Fatalf("status: got %d want 200", resp.Status)
	}
	if resp.Body != fakeJobsJSON {
		t.Fatalf("body: got %q want %q", resp.Body, fakeJobsJSON)
	}

	rec, hits := fake.snapshot()
	if hits != 1 {
		t.Fatalf("fake jenkins hits: got %d want 1", hits)
	}
	if rec.Method != http.MethodGet {
		t.Fatalf("method: got %q want GET", rec.Method)
	}
	if rec.Path != "/jenkins/api/json" {
		t.Fatalf("path: got %q want /jenkins/api/json", rec.Path)
	}
	if !strings.Contains(rec.RawQuery, "tree=jobs") {
		t.Fatalf("query: got %q want to contain tree=jobs", rec.RawQuery)
	}
	wantAuth := "Basic " + base64.StdEncoding.EncodeToString([]byte("deploy:s3cret"))
	if rec.Authorization != wantAuth {
		t.Fatalf("authorization: got %q want %q", rec.Authorization, wantAuth)
	}
}

// POST：body 原样到达，响应 body/status 原样返回。
func TestIntegrationPostForward(t *testing.T) {
	fake := newFakeJenkins(t)
	base := fake.URL + "/jenkins"
	cfgs := []agentJenkinsConfig{{Name: "prod", URL: base, User: "deploy", Token: "s3cret"}}
	reqBody := `{"name":"demo"}`

	payload := mustPayload(t, map[string]any{
		"jenkins_key": "prod",
		"url":         base + "/job/demo/build",
		"method":      "POST",
		"body":        reqBody,
	})
	raw, err := agentHandle(context.Background(), cfgs, payload)
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	resp := decodeResponse(t, raw)
	if resp.Status != http.StatusCreated {
		t.Fatalf("status: got %d want 201", resp.Status)
	}
	if resp.Body != `{"ok":true}` {
		t.Fatalf("body: got %q want {\"ok\":true}", resp.Body)
	}

	rec, hits := fake.snapshot()
	if hits != 1 {
		t.Fatalf("fake jenkins hits: got %d want 1", hits)
	}
	if rec.Method != http.MethodPost {
		t.Fatalf("method: got %q want POST", rec.Method)
	}
	if rec.Path != "/jenkins/job/demo/build" {
		t.Fatalf("path: got %q", rec.Path)
	}
	if rec.Body != reqBody {
		t.Fatalf("request body: got %q want %q", rec.Body, reqBody)
	}
	wantAuth := "Basic " + base64.StdEncoding.EncodeToString([]byte("deploy:s3cret"))
	if rec.Authorization != wantAuth {
		t.Fatalf("authorization: got %q want %q", rec.Authorization, wantAuth)
	}
}

// 目标 URL 不在配置 base URL 前缀内：拒绝，且绝不打到假 Jenkins。
func TestIntegrationRejectsURLOutsideBase(t *testing.T) {
	fake := newFakeJenkins(t)
	cfgs := []agentJenkinsConfig{{Name: "prod", URL: fake.URL + "/jenkins", User: "deploy", Token: "s3cret"}}

	payload := mustPayload(t, map[string]any{
		"jenkins_key": "prod",
		"url":         fake.URL + "/other/api/json",
		"method":      "GET",
	})
	if _, err := agentHandle(context.Background(), cfgs, payload); err == nil {
		t.Fatal("expect error for url outside configured base")
	}
	if _, hits := fake.snapshot(); hits != 0 {
		t.Fatalf("fake jenkins must not be hit, got %d", hits)
	}
}

// 方法白名单外（PATCH）：拒绝，且绝不打到假 Jenkins。
func TestIntegrationRejectsUnsupportedMethod(t *testing.T) {
	fake := newFakeJenkins(t)
	base := fake.URL + "/jenkins"
	cfgs := []agentJenkinsConfig{{Name: "prod", URL: base, User: "deploy", Token: "s3cret"}}

	payload := mustPayload(t, map[string]any{
		"jenkins_key": "prod",
		"url":         base + "/api/json",
		"method":      "PATCH",
	})
	if _, err := agentHandle(context.Background(), cfgs, payload); err == nil {
		t.Fatal("expect error for unsupported method PATCH")
	}
	if _, hits := fake.snapshot(); hits != 0 {
		t.Fatalf("fake jenkins must not be hit, got %d", hits)
	}
}

// 未配置 user/token：token 为空仍能转发，且不带 Authorization 头。
func TestIntegrationEmptyTokenForwards(t *testing.T) {
	fake := newFakeJenkins(t)
	base := fake.URL + "/jenkins"
	cfgs := []agentJenkinsConfig{{Name: "prod", URL: base}} // User/Token 均为空

	payload := mustPayload(t, map[string]any{
		"jenkins_key": "prod",
		"url":         base + "/api/json",
		"method":      "GET",
	})
	raw, err := agentHandle(context.Background(), cfgs, payload)
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	resp := decodeResponse(t, raw)
	if resp.Status != http.StatusOK {
		t.Fatalf("status: got %d want 200", resp.Status)
	}

	rec, hits := fake.snapshot()
	if hits != 1 {
		t.Fatalf("fake jenkins hits: got %d want 1", hits)
	}
	if rec.Authorization != "" {
		t.Fatalf("authorization: got %q want empty", rec.Authorization)
	}
}
