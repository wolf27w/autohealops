// Package hostagent：交互式 SSH 终端（R4）——agent 在集群内建立 SSH PTY，
// 平台通过隧道收发终端字节；凭据仍只在 agent 侧。
package hostagent

import (
	"context"
	"fmt"
	"io"
	"sync"
	"time"

	"go.uber.org/zap"
	"golang.org/x/crypto/ssh"
)

// TerminalSession 一条交互式 SSH 会话。
type TerminalSession struct {
	client    *ssh.Client
	session   *ssh.Session
	stdin     io.WriteCloser
	output    chan []byte
	errCh     chan error
	done      chan struct{}
	closeOnce sync.Once
}

// OpenTerminal 按 key 连接 hosts.json 中的主机并申请 PTY。cols/rows 为初始窗口大小。
func OpenTerminal(ctx context.Context, hosts []HostConfig, sshKeyPath, key string, cols, rows int, term string) (*TerminalSession, error) {
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 32
	}
	if term == "" {
		term = "xterm-256color"
	}
	var host *HostConfig
	for i := range hosts {
		if hosts[i].Key == key {
			host = &hosts[i]
			break
		}
	}
	if host == nil {
		return nil, fmt.Errorf("未找到主机配置 key=%q（请检查 agent hosts.json）", key)
	}
	signer := loadSigner(sshKeyPath, zap.NewNop())
	if signer == nil {
		return nil, fmt.Errorf("SSH 私钥未配置或无效")
	}
	port := host.Port
	if port == 0 {
		port = 22
	}
	user := host.User
	if user == "" {
		user = "root"
	}
	// 主机密钥校验（2026-12-11）：默认 known_hosts，未录入直接报错
	hostKeyCb, err := hostKeyCallback()
	if err != nil {
		return nil, err
	}
	cfg := &ssh.ClientConfig{
		User:            user,
		Auth:            []ssh.AuthMethod{ssh.PublicKeys(signer)},
		HostKeyCallback: hostKeyCb,
		Timeout:         8 * time.Second,
	}
	client, err := ssh.Dial("tcp", fmt.Sprintf("%s:%d", host.Address, port), cfg)
	if err != nil {
		return nil, fmt.Errorf("SSH 连接失败: %w", err)
	}
	session, err := client.NewSession()
	if err != nil {
		_ = client.Close()
		return nil, fmt.Errorf("创建 SSH 会话失败: %w", err)
	}
	stdin, err := session.StdinPipe()
	if err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, fmt.Errorf("获取 stdin 失败: %w", err)
	}
	stdout, err := session.StdoutPipe()
	if err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, fmt.Errorf("获取 stdout 失败: %w", err)
	}
	stderr, err := session.StderrPipe()
	if err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, fmt.Errorf("获取 stderr 失败: %w", err)
	}
	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	if err := session.RequestPty(term, rows, cols, modes); err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, fmt.Errorf("申请 PTY 失败: %w", err)
	}

	t := &TerminalSession{
		client: client, session: session, stdin: stdin,
		output: make(chan []byte, 64), errCh: make(chan error, 1), done: make(chan struct{}),
	}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); readTerminal(stdout, t.output, t.done) }()
	go func() { defer wg.Done(); readTerminal(stderr, t.output, t.done) }()
	go func() {
		err := session.Shell()
		if ee, ok := err.(*ssh.ExitError); ok && ee.ExitStatus() == 0 {
			err = nil
		}
		if err != nil {
			select {
			case t.errCh <- err:
			default:
			}
		}
		wg.Wait()
		close(t.output)
	}()
	return t, nil
}

func readTerminal(r io.Reader, out chan<- []byte, done <-chan struct{}) {
	buf := make([]byte, 8192)
	for {
		n, err := r.Read(buf)
		if n > 0 {
			chunk := make([]byte, n)
			copy(chunk, buf[:n])
			select {
			case out <- chunk:
			case <-done:
				return
			}
		}
		if err != nil {
			return
		}
	}
}

// Write 向终端写输入（原始字节）。
func (t *TerminalSession) Write(p []byte) error {
	_, err := t.stdin.Write(p)
	return err
}

// Resize 调整 PTY 窗口大小。
func (t *TerminalSession) Resize(cols, rows int) error {
	if cols <= 0 || rows <= 0 {
		return nil
	}
	return t.session.WindowChange(rows, cols)
}

// Output 终端输出字节流；会话结束时关闭。
func (t *TerminalSession) Output() <-chan []byte { return t.output }

// Err 会话异常（正常退出为空）。
func (t *TerminalSession) Err() <-chan error { return t.errCh }

// Close 关闭会话与连接（幂等）。
func (t *TerminalSession) Close() error {
	t.closeOnce.Do(func() {
		close(t.done)
		_ = t.session.Close()
		_ = t.client.Close()
	})
	return nil
}
