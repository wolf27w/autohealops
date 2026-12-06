package tcptunnel

import (
	"context"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func mustAllowlist(t *testing.T, spec string) *Allowlist {
	t.Helper()
	al, err := ParseAllowlist(spec)
	if err != nil {
		t.Fatalf("parse allowlist: %v", err)
	}
	return al
}

func TestAllowlistMatch(t *testing.T) {
	al := mustAllowlist(t, "10.0.0.0/8:9200,es.internal:9200,*.svc.local:443,192.168.1.5,*:6379")
	cases := []struct {
		host string
		port int
		want bool
	}{
		{"10.1.2.3", 9200, true},
		{"10.1.2.3", 9201, false},
		{"es.internal", 9200, true},
		{"es.internal", 443, false},
		{"a.svc.local", 443, true},
		{"a.b.svc.local", 443, true},
		{"svc.local", 443, true},
		{"evil.local", 443, false},
		{"192.168.1.5", 1234, true},
		{"1.1.1.1", 6379, true},
		{"1.1.1.1", 6380, false},
	}
	for _, c := range cases {
		if got := al.Allowed(c.host, c.port); got != c.want {
			t.Errorf("Allowed(%s:%d)=%v want %v", c.host, c.port, got, c.want)
		}
	}
}

func TestEmptyAllowlistDenies(t *testing.T) {
	al := mustAllowlist(t, "")
	if al.Allowed("10.0.0.1", 80) {
		t.Fatal("empty allowlist should deny")
	}
}

func TestBlockedMetadata(t *testing.T) {
	al := mustAllowlist(t, "169.254.169.254:80,0.0.0.0:80")
	ctx := context.Background()
	if _, err := al.Dial(ctx, "169.254.169.254", 80, time.Second); err == nil ||
		!strings.Contains(err.Error(), "禁止") {
		t.Fatalf("metadata should be blocked, err=%v", err)
	}
	if _, err := al.Dial(ctx, "0.0.0.0", 80, time.Second); err == nil {
		t.Fatal("0.0.0.0 should be blocked")
	}
}

func TestDialAndRelayLoopback(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		_, _ = io.Copy(c, c) // echo
	}()

	port := ln.Addr().(*net.TCPAddr).Port
	al := mustAllowlist(t, "127.0.0.1:"+itoa(port))
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, err := al.Dial(ctx, "127.0.0.1", port, time.Second)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()

	msg := []byte("hello-tunnel")
	if _, err := conn.Write(msg); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, len(msg))
	if _, err := io.ReadFull(conn, buf); err != nil {
		t.Fatal(err)
	}
	if string(buf) != string(msg) {
		t.Fatalf("echo mismatch: %q", buf)
	}
}

func TestDialDenied(t *testing.T) {
	al := mustAllowlist(t, "10.0.0.0/8:80")
	if _, err := al.Dial(context.Background(), "127.0.0.1", 80, time.Second); err == nil {
		t.Fatal("should deny non-allowlisted target")
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}

func TestRelayPipe(t *testing.T) {
	c1, s1 := net.Pipe()
	c2, s2 := net.Pipe()
	go Relay(s1, s2)
	defer c1.Close()
	defer c2.Close()

	msg := []byte("relay-ok")
	go func() { _, _ = c1.Write(msg) }()
	buf := make([]byte, len(msg))
	if _, err := io.ReadFull(c2, buf); err != nil {
		t.Fatalf("read: %v", err)
	}
	if string(buf) != string(msg) {
		t.Fatalf("relay mismatch: %q", buf)
	}
}
