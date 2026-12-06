// 路由清单：从 api-server /internal/routes 拉取所有对外路由，网关逐条匹配。
// 拉取失败时回退到“前缀放行”（保持可用），但会打警告；正常情况下新路由未注册会 404。
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

type manifestRoute struct {
	Path    string   `json:"path"`
	Methods []string `json:"methods"`
}

type routeRule struct {
	segs     []string
	methods  map[string]bool
	catchAll bool
}

type routeTable struct {
	mu     sync.RWMutex
	rules  []routeRule
	loaded bool
	// 未加载时是否放行（仅 GATEWAY_ROUTE_STRICT=false 的开发模式）
	allowUnloaded bool
}

func splitPath(p string) []string {
	p = strings.Trim(p, "/")
	if p == "" {
		return nil
	}
	return strings.Split(p, "/")
}

func (rt *routeTable) set(routes []manifestRoute) {
	rules := make([]routeRule, 0, len(routes))
	for _, r := range routes {
		segs := splitPath(r.Path)
		catchAll := false
		for i, s := range segs {
			if strings.HasPrefix(s, "{") && strings.HasSuffix(s, "}") {
				if strings.Contains(s, ":path") {
					catchAll = true
					segs = segs[:i+1]
					break
				}
			}
		}
		methods := map[string]bool{}
		for _, m := range r.Methods {
			methods[strings.ToUpper(m)] = true
		}
		rules = append(rules, routeRule{segs: segs, methods: methods, catchAll: catchAll})
	}
	rt.mu.Lock()
	rt.rules = rules
	rt.loaded = true
	rt.mu.Unlock()
	slog.Info("route manifest loaded", "routes", len(rules))
}

func (rt *routeTable) isLoaded() bool {
	rt.mu.RLock()
	defer rt.mu.RUnlock()
	return rt.loaded
}

// loadFile 读取静态路由清单（构建产物 / 挂载文件）。失败返回错误，由启动方决定 strict 行为。
func (rt *routeTable) loadFile(path string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var body struct {
		Version int             `json:"version"`
		Routes  []manifestRoute `json:"routes"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		return fmt.Errorf("parse %s: %w", path, err)
	}
	if len(body.Routes) == 0 {
		return fmt.Errorf("empty routes in %s", path)
	}
	rt.set(body.Routes)
	slog.Info("static route manifest loaded", "file", path, "routes", len(body.Routes))
	return nil
}

func (rt *routeTable) setAllowUnloaded(v bool) {
	rt.mu.Lock()
	rt.allowUnloaded = v
	rt.mu.Unlock()
}

func (rt *routeTable) allowed(path, method string) bool {
	rt.mu.RLock()
	defer rt.mu.RUnlock()
	if !rt.loaded {
		return rt.allowUnloaded // strict=true（默认）→ 拒绝；strict=false → 前缀放行（仅开发）
	}
	method = strings.ToUpper(method)
	if method == "OPTIONS" {
		return true // CORS 预检
	}
	segs := splitPath(path)
	for _, r := range rt.rules {
		if !routeMatch(r, segs) {
			continue
		}
		if r.methods[method] {
			return true
		}
		if method == "HEAD" && r.methods["GET"] {
			return true
		}
	}
	return false
}

func routeMatch(r routeRule, segs []string) bool {
	for i, rs := range r.segs {
		if r.catchAll && i == len(r.segs)-1 {
			// {path:path} 匹配剩余非空路径
			return i < len(segs)
		}
		if i >= len(segs) {
			return false
		}
		if strings.HasPrefix(rs, "{") && strings.HasSuffix(rs, "}") {
			continue
		}
		if rs != segs[i] {
			return false
		}
	}
	return len(segs) == len(r.segs)
}

func fetchManifest(url, token string) ([]manifestRoute, error) {
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	if token != "" {
		req.Header.Set("X-Internal-Token", token)
	}
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	var body struct {
		Data struct {
			Routes []manifestRoute `json:"routes"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return nil, err
	}
	if len(body.Data.Routes) == 0 {
		return nil, fmt.Errorf("empty manifest")
	}
	return body.Data.Routes, nil
}

// run 首次重试拉取（api-server 可能后启动），之后每 60s 刷新。
func (rt *routeTable) run(ctx context.Context, url, token string) {
	for i := 1; i <= 30; i++ {
		routes, err := fetchManifest(url, token)
		if err == nil {
			rt.set(routes)
			break
		}
		slog.Warn("route manifest fetch failed", "url", url, "attempt", i, "err", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
	ticker := time.NewTicker(60 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			routes, err := fetchManifest(url, token)
			if err != nil {
				slog.Warn("route manifest refresh failed", "err", err)
				continue
			}
			rt.set(routes)
		}
	}
}
