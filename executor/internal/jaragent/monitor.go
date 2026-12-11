// Package jaragent 提供虚拟机/宿主机上 Jar 进程探活与本地日志安全读取能力。
package jaragent

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/autohealops/executor/internal/config"
)

const (
	defaultHealthTimeout = 5 * time.Second
	defaultMaxLogLines   = 200
	hardMaxLogLines      = 2000
	maxTailReadBytes     = 512 * 1024 // 512KB
)

// JarStatus 表示单个 Jar 服务的进程探活与健康检查结果。
type JarStatus struct {
	Name       string `json:"name"`
	Alive      bool   `json:"alive"`
	PIDs       []int  `json:"pids,omitempty"`
	HealthOK   bool   `json:"health_ok"`
	StatusCode int    `json:"status_code,omitempty"`
	LatencyMs  int64  `json:"latency_ms,omitempty"`
	Error      string `json:"error,omitempty"`
}

// CheckJarService 通过 pgrep 检测 Jar 进程是否存活；若存活且配置了 HealthURL，则执行带 5s 超时的 HTTP GET 健康检查。
func CheckJarService(ctx context.Context, cfg config.JarServiceConfig) JarStatus {
	status := JarStatus{
		Name: cfg.Name,
	}

	if ctx == nil {
		ctx = context.Background()
	}

	pattern := strings.TrimSpace(cfg.MatchPattern)
	if pattern == "" {
		status.Error = "match_pattern is empty"
		return status
	}

	pids, err := findProcessPIDs(ctx, pattern)
	if err != nil {
		status.Error = err.Error()
		return status
	}

	if len(pids) == 0 {
		return status
	}

	status.Alive = true
	status.PIDs = pids

	healthURL := strings.TrimSpace(cfg.HealthURL)
	if healthURL == "" {
		status.HealthOK = true
		return status
	}

	healthCtx, cancel := context.WithTimeout(ctx, defaultHealthTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(healthCtx, http.MethodGet, healthURL, nil)
	if err != nil {
		status.Error = fmt.Sprintf("build health request: %v", err)
		return status
	}

	client := &http.Client{
		Timeout: defaultHealthTimeout,
	}

	start := time.Now()
	resp, err := client.Do(req)
	status.LatencyMs = time.Since(start).Milliseconds()
	if err != nil {
		status.Error = fmt.Sprintf("health check failed: %v", err)
		return status
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()

	status.StatusCode = resp.StatusCode
	status.HealthOK = resp.StatusCode >= http.StatusOK && resp.StatusCode < http.StatusMultipleChoices
	if !status.HealthOK {
		status.Error = fmt.Sprintf("unexpected health status code: %d", resp.StatusCode)
	}

	return status
}

func findProcessPIDs(ctx context.Context, pattern string) ([]int, error) {
	cmd := exec.CommandContext(ctx, "pgrep", "-f", pattern)
	out, err := cmd.Output()
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 1 {
			// pgrep 返回 1 表示未匹配到进程，属于正常未存活状态。
			return nil, nil
		}
		return nil, fmt.Errorf("pgrep failed: %w", err)
	}

	selfPID := os.Getpid()
	fields := strings.Fields(string(out))
	pids := make([]int, 0, len(fields))
	for _, f := range fields {
		pid, convErr := strconv.Atoi(f)
		if convErr != nil || pid <= 0 || pid == selfPID {
			continue
		}
		pids = append(pids, pid)
	}

	return pids, nil
}

// TailLocalLog 安全读取本地日志文件末尾最多 maxLines 行。
// maxLines 默认为 200，硬上限为 2000，且最多仅读取文件末尾 512KB 以防止内存溢出。
func TailLocalLog(path string, maxLines int) (string, error) {
	if strings.TrimSpace(path) == "" {
		return "", errors.New("log path is empty")
	}
	if !filepath.IsAbs(path) {
		return "", fmt.Errorf("log path %q must be an absolute path", path)
	}
	if strings.Contains(path, "..") {
		return "", fmt.Errorf("log path %q must not contain '..'", path)
	}

	if maxLines <= 0 {
		maxLines = defaultMaxLogLines
	}
	if maxLines > hardMaxLogLines {
		maxLines = hardMaxLogLines
	}

	f, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("open log file %q: %w", path, err)
	}
	defer func() {
		_ = f.Close()
	}()

	info, err := f.Stat()
	if err != nil {
		return "", fmt.Errorf("stat log file %q: %w", path, err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("log path %q is a directory", path)
	}

	size := info.Size()
	if size == 0 {
		return "", nil
	}

	offset := int64(0)
	truncated := false
	if size > maxTailReadBytes {
		offset = size - maxTailReadBytes
		truncated = true
	}

	if offset > 0 {
		if _, err := f.Seek(offset, io.SeekStart); err != nil {
			return "", fmt.Errorf("seek log file %q: %w", path, err)
		}
	}

	data, err := io.ReadAll(io.LimitReader(f, maxTailReadBytes))
	if err != nil {
		return "", fmt.Errorf("read log file %q: %w", path, err)
	}

	if truncated {
		if idx := bytes.IndexByte(data, '\n'); idx >= 0 && idx+1 < len(data) {
			data = data[idx+1:]
		}
	}

	content := strings.TrimRight(string(data), "\r\n")
	if content == "" {
		return "", nil
	}

	lines := strings.Split(content, "\n")
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}

	return strings.Join(lines, "\n"), nil
}
