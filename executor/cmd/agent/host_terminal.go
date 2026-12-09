package main

import (
	"context"
	"encoding/base64"
	"encoding/json"

	"github.com/autohealops/executor/internal/hostagent"
	agentpb "github.com/autohealops/executor/proto/agent"
)

// serveHostTerminal 处理 HostTerminalStream：agent 侧建 SSH PTY，平台侧收发终端字节。
// 输入帧为 JSON：{"type":"input","data":"<base64>"} / {"type":"resize","cols":..,"rows":..} / {"type":"close"}
// 输出帧为原始终端字节（stream_msg payload）。
func serveHostTerminal(ctx context.Context, reqID string, payload []byte, in <-chan *agentpb.AgentFrame,
	send func(*agentpb.AgentFrame) error, hosts []hostagent.HostConfig, sshKeyPath string,
	cancel context.CancelFunc, cleanup func()) {
	defer cleanup()
	defer cancel()

	var req struct {
		Key  string `json:"key"`
		Cols int    `json:"cols"`
		Rows int    `json:"rows"`
		Term string `json:"term"`
	}
	if err := json.Unmarshal(payload, &req); err != nil {
		_ = send(&agentpb.AgentFrame{Type: "stream_error", ReqId: reqID, Error: "解析 HostTerminalStream 请求失败: " + err.Error()})
		return
	}
	ts, err := hostagent.OpenTerminal(ctx, hosts, sshKeyPath, req.Key, req.Cols, req.Rows, req.Term)
	if err != nil {
		_ = send(&agentpb.AgentFrame{Type: "stream_error", ReqId: reqID, Error: err.Error()})
		return
	}
	defer ts.Close()

	go func() {
		for chunk := range ts.Output() {
			if err := send(&agentpb.AgentFrame{Type: "stream_msg", ReqId: reqID, Payload: chunk}); err != nil {
				cancel()
				return
			}
		}
		select {
		case err := <-ts.Err():
			if err != nil {
				_ = send(&agentpb.AgentFrame{Type: "stream_error", ReqId: reqID, Error: err.Error()})
				return
			}
		default:
		}
		_ = send(&agentpb.AgentFrame{Type: "stream_end", ReqId: reqID})
	}()

	for f := range in {
		if f.Type == "stream_end" {
			ts.Close()
			return
		}
		if f.Type != "stream_msg" {
			continue
		}
		var msg struct {
			Type string `json:"type"`
			Data string `json:"data"`
			Cols int    `json:"cols"`
			Rows int    `json:"rows"`
		}
		if err := json.Unmarshal(f.Payload, &msg); err != nil {
			continue
		}
		switch msg.Type {
		case "input":
			data, err := base64.StdEncoding.DecodeString(msg.Data)
			if err == nil {
				_ = ts.Write(data)
			}
		case "resize":
			_ = ts.Resize(msg.Cols, msg.Rows)
		case "close":
			ts.Close()
			return
		}
	}
}
