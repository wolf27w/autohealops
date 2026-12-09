package esproxy

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHandlePostJSON(t *testing.T) {
	var gotMethod, gotTrace, gotCT, gotAuth string
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod = r.Method
		gotTrace = r.Header.Get("X-Trace-Id")
		gotCT = r.Header.Get("Content-Type")
		gotAuth = r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"hits":{"total":1}}`))
	}))
	defer srv.Close()

	payload, _ := json.Marshal(map[string]any{
		"url":      srv.URL + "/idx/_search",
		"method":   "POST",
		"body":     map[string]any{"query": map[string]any{"match_all": map[string]any{}}},
		"username": "elastic",
		"password": "secret",
		"trace_id": "trace-123",
	})
	out, err := Handle(context.Background(), payload)
	if err != nil {
		t.Fatalf("Handle 返回错误: %v", err)
	}

	var resp Response
	if err := json.Unmarshal(out, &resp); err != nil {
		t.Fatalf("响应不是合法 JSON: %v (%s)", err, out)
	}
	if resp.Status != 200 {
		t.Errorf("status = %d, want 200", resp.Status)
	}
	var body map[string]any
	if err := json.Unmarshal(resp.Body, &body); err != nil {
		t.Fatalf("body 非法: %v", err)
	}
	if _, ok := body["hits"]; !ok {
		t.Errorf("body 缺少 hits: %v", body)
	}

	if gotMethod != "POST" {
		t.Errorf("method = %q, want POST", gotMethod)
	}
	if gotTrace != "trace-123" {
		t.Errorf("X-Trace-Id = %q", gotTrace)
	}
	if gotCT != "application/json" {
		t.Errorf("Content-Type = %q", gotCT)
	}
	if gotAuth == "" {
		t.Errorf("缺少 Basic Auth")
	}
	if gotBody["query"] == nil {
		t.Errorf("请求体未透传: %v", gotBody)
	}
}

func TestHandleHTTP404Passthrough(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":"index_not_found"}`))
	}))
	defer srv.Close()

	out, err := Handle(context.Background(), []byte(`{"url":`+quote(srv.URL+"/nope/_search")+`,"method":"GET"}`))
	if err != nil {
		t.Fatalf("非 2xx 不应视为错误: %v", err)
	}
	var resp Response
	if err := json.Unmarshal(out, &resp); err != nil {
		t.Fatalf("响应非法: %v", err)
	}
	if resp.Status != 404 {
		t.Errorf("status = %d, want 404", resp.Status)
	}
	if string(resp.Body) == "" || string(resp.Body) == "null" {
		t.Errorf("404 body 未透传: %s", out)
	}
}

func TestHandleNonJSONUsesBodyText(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("not-json <html>"))
	}))
	defer srv.Close()

	out, err := Handle(context.Background(), []byte(`{"url":`+quote(srv.URL)+`,"method":"GET"}`))
	if err != nil {
		t.Fatalf("Handle 错误: %v", err)
	}
	var resp Response
	if err := json.Unmarshal(out, &resp); err != nil {
		t.Fatalf("响应非法: %v", err)
	}
	if resp.BodyText != "not-json <html>" {
		t.Errorf("body_text = %q", resp.BodyText)
	}
	if len(resp.Body) != 0 {
		t.Errorf("非 JSON 响应不应设置 body: %s", resp.Body)
	}
}

func TestHandleRejectsInvalidScheme(t *testing.T) {
	cases := []string{
		`{"url":"ftp://es:9200/x"}`,
		`{"url":"file:///etc/passwd"}`,
		`{"url":"http://user:pass@es:9200/x"}`,
		`{"url":"/relative/path"}`,
	}
	for _, c := range cases {
		if _, err := Handle(context.Background(), []byte(c)); err == nil {
			t.Errorf("期望报错，实际通过: %s", c)
		}
	}
}

func TestHandleRejectsInvalidMethod(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer srv.Close()
	_, err := Handle(context.Background(), []byte(`{"url":`+quote(srv.URL)+`,"method":"DELETE"}`))
	if err == nil {
		t.Fatal("DELETE 应被拒绝")
	}
	// 空 method 默认 GET，不报错
	if _, err := Handle(context.Background(), []byte(`{"url":`+quote(srv.URL)+`}`)); err != nil {
		t.Errorf("空 method 应默认 GET: %v", err)
	}
}

func quote(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
