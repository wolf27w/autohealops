// Package tcptunnel 提供 H1 通用 TCP 隧道的 agent 侧核心：
// 目标白名单 + 安全拨号 + 双向中继。平台侧（hub 流 / API）后续接入。
//
// 白名单条目格式（逗号分隔）：
//
//	10.0.0.0/8:9200      CIDR + 端口
//	es.internal:9200     域名 + 端口
//	*.svc.local:443      通配域名 + 端口
//	*:443                任意主机 + 指定端口
//	10.0.0.5             任意端口（不推荐）
//
// 未写端口 = 任意端口。默认拒绝；0.0.0.0/8、169.254.0.0/16（云 metadata）、
// 组播/保留地址一律拒绝，即使白名单命中。
package tcptunnel

import (
	"context"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"
)

// Rule 单条白名单规则。
type Rule struct {
	raw      string
	anyHost  bool
	anyPort  bool
	port     int
	ipNet    *net.IPNet
	ip       net.IP
	domain   string
	wildcard bool // *.example.com
}

// Allowlist 白名单。
type Allowlist struct {
	rules []Rule
}

// ParseAllowlist 解析逗号分隔的白名单；空串表示全部拒绝。
func ParseAllowlist(spec string) (*Allowlist, error) {
	al := &Allowlist{}
	for _, part := range strings.Split(spec, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		r, err := parseRule(part)
		if err != nil {
			return nil, err
		}
		al.rules = append(al.rules, r)
	}
	return al, nil
}

func parseRule(raw string) (Rule, error) {
	r := Rule{raw: raw}
	host, portStr := raw, ""
	if strings.HasPrefix(raw, "[") { // IPv6 形式 [::1]:80
		if i := strings.LastIndex(raw, "]"); i > 0 {
			host = raw[1:i]
			if rest := raw[i+1:]; strings.HasPrefix(rest, ":") {
				portStr = rest[1:]
			}
		}
	} else if i := strings.LastIndex(raw, ":"); i > 0 && strings.Count(raw, ":") == 1 {
		host, portStr = raw[:i], raw[i+1:]
	}
	if portStr == "" || portStr == "*" {
		r.anyPort = true
	} else {
		p, err := strconv.Atoi(portStr)
		if err != nil || p <= 0 || p > 65535 {
			return r, fmt.Errorf("非法端口: %s", raw)
		}
		r.port = p
	}
	switch {
	case host == "*":
		r.anyHost = true
	case strings.HasPrefix(host, "*."):
		r.wildcard = true
		r.domain = strings.ToLower(strings.TrimPrefix(host, "*."))
	case strings.Contains(host, "/"):
		_, ipNet, err := net.ParseCIDR(host)
		if err != nil {
			return r, fmt.Errorf("非法 CIDR: %s", raw)
		}
		r.ipNet = ipNet
	default:
		if ip := net.ParseIP(host); ip != nil {
			r.ip = ip
		} else {
			r.domain = strings.ToLower(host)
		}
	}
	return r, nil
}

// Allowed 判断目标是否在白名单内。
func (a *Allowlist) Allowed(host string, port int) bool {
	if a == nil || len(a.rules) == 0 {
		return false
	}
	host = strings.ToLower(strings.TrimSpace(host))
	ip := net.ParseIP(host)
	for _, r := range a.rules {
		if !r.anyPort && r.port != port {
			continue
		}
		switch {
		case r.anyHost:
			return true
		case r.ipNet != nil:
			if ip != nil && r.ipNet.Contains(ip) {
				return true
			}
		case r.ip != nil:
			if ip != nil && r.ip.Equal(ip) {
				return true
			}
		case r.wildcard:
			if strings.HasSuffix(host, "."+r.domain) || host == r.domain {
				return true
			}
		default:
			if host == r.domain {
				return true
			}
		}
	}
	return false
}

// blockedIP 默认拒绝的危险目标（即使白名单命中）。
func blockedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip.IsUnspecified() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return true
	}
	// 0.0.0.0/8
	if v4 := ip.To4(); v4 != nil && v4[0] == 0 {
		return true
	}
	// 169.254.0.0/16 已在 IsLinkLocalUnicast 覆盖，显式保留
	if ip4 := ip.To4(); ip4 != nil && ip4[0] == 169 && ip4[1] == 254 {
		return true
	}
	return false
}

// Dial 按白名单拨号；不在白名单/危险地址直接拒绝。
func (a *Allowlist) Dial(ctx context.Context, host string, port int, timeout time.Duration) (net.Conn, error) {
	if !a.Allowed(host, port) {
		return nil, fmt.Errorf("目标不在白名单: %s:%d", host, port)
	}
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	if ip := net.ParseIP(host); ip != nil && blockedIP(ip) {
		return nil, fmt.Errorf("目标地址被禁止: %s", host)
	}
	d := net.Dialer{Timeout: timeout}
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	if tcpAddr, ok := conn.RemoteAddr().(*net.TCPAddr); ok && blockedIP(tcpAddr.IP) {
		_ = conn.Close()
		return nil, fmt.Errorf("解析到被禁止的地址: %s", tcpAddr.IP)
	}
	return conn, nil
}

// Relay 双向复制，任一方向结束后半关闭（不立即关闭另一方向，避免截断响应）。
func Relay(a, b net.Conn) {
	done := make(chan struct{}, 2)
	cp := func(dst, src net.Conn) {
		_, _ = ioCopy(dst, src)
		if cw, ok := dst.(interface{ CloseWrite() error }); ok {
			_ = cw.CloseWrite()
		}
		done <- struct{}{}
	}
	go cp(a, b)
	go cp(b, a)
	<-done
	<-done
	_ = a.Close()
	_ = b.Close()
}

// 便于测试替换；生产即 io.Copy。
var ioCopy = func(dst, src net.Conn) (int64, error) {
	buf := make([]byte, 32*1024)
	var total int64
	for {
		n, err := src.Read(buf)
		if n > 0 {
			w, werr := dst.Write(buf[:n])
			total += int64(w)
			if werr != nil {
				return total, werr
			}
		}
		if err != nil {
			return total, err
		}
	}
}
