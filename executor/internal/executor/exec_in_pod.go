// Package executor 容器内命令执行（应用诊断）：ExecInPod
package executor

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"bytes"
	"context"
	"fmt"
	"path"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/tools/remotecommand"
)

// blockedShellVerbs 拦截 shell / 脚本解释器：防止用 `sh -c "..."` / `python -c "..."` 绕过单命令限制执行任意代码
var blockedShellVerbs = map[string]bool{
	"sh": true, "bash": true, "ash": true, "dash": true, "zsh": true, "fish": true,
	"python": true, "python2": true, "python3": true, "perl": true, "ruby": true,
	"php": true, "node": true, "lua": true, "pwsh": true, "powershell": true,
}

// commandWrapperVerbs 拦截「能间接执行任意命令/开 shell」的命令包装器：
// 防止 env sh -c "..." / busybox sh -c "..." / xargs sh -c 等绕过上面的解释器拦截。
var commandWrapperVerbs = map[string]bool{
	"env": true, "busybox": true, "xargs": true,
	"su": true, "sudo": true, "doas": true, "setsid": true, "nohup": true,
}

// interpreterLike 判断第一个词是否是解释器类命令（含带版本号的情况）：
// python3.11 / python2.7 / nodejs 这类 basename 不在 blockedShellVerbs 里，需要前缀识别。
func interpreterLike(base string) bool {
	if blockedShellVerbs[base] {
		return true
	}
	for _, p := range []string{"python", "perl", "ruby", "php", "node", "lua"} {
		if strings.HasPrefix(base, p) {
			return true
		}
	}
	return false
}

// checkCommand 校验诊断命令：非空 + 拒绝 shell 特性 + 拦截解释器。
// 老板口径（2026-09-23）：应用诊断应在容器内「操作所有东西」（安装缺失工具、调整配置），
// 故不再限制为只读白名单，允许任意命令。但仍以单命令（binary+args）执行、不经 shell，
// 并拦截 sh/python 等解释器，从根上阻断命令注入/串联。
func checkCommand(command string) error {
	fields := strings.Fields(command)
	if len(fields) == 0 {
		return fmt.Errorf("空命令")
	}
	// 取 basename 后再比对：/bin/sh、/usr/bin/bash、/usr/bin/python3 等绝对路径也拦（2026-12-11 修复绕过）
	verb := path.Base(fields[0])
	if blockedShellVerbs[verb] {
		return fmt.Errorf("命令 %q 被拦截（不允许 shell/脚本解释器）", verb)
	}
	if commandWrapperVerbs[verb] {
		return fmt.Errorf("命令 %q 被拦截（命令包装器可绕过解释器拦截）", verb)
	}
	// 解释器 + 内联执行参数（-c / -e）：python3.11 -c、node -e、perl -e 任意代码执行
	if interpreterLike(verb) {
		for _, a := range fields[1:] {
			if a == "-c" || a == "-e" {
				return fmt.Errorf("命令 %q 带 %s 被拦截（不允许解释器内联执行代码）", verb, a)
			}
		}
	}
	// 拒绝 shell 特性（管道/重定向/命令替换/分号/连接符），防注入
	for _, ch := range []string{"|", ">", "<", ";", "$(", "`", "&&", "||"} {
		if strings.Contains(command, ch) {
			return fmt.Errorf("诊断命令包含非法字符 %q（不允许管道/重定向/命令连接）", ch)
		}
	}
	return nil
}

// ExecInPod 在指定 Pod 容器内执行诊断命令，返回输出
func (e *Executor) ExecInPod(ctx context.Context, namespace, podName, container, command string) (string, error) {
	if err := checkCommand(command); err != nil {
		return "", err
	}
	if e.restConfig == nil {
		return "", fmt.Errorf("集群 rest.Config 不可用")
	}
	// 容器名为空时自动选主容器（多容器 Pod 不指定容器会被 API Server 拒绝）
	if container == "" {
		if pod, err := e.clientset.CoreV1().Pods(namespace).Get(ctx, podName, metav1.GetOptions{}); err == nil {
			container = pickDefaultContainer(pod)
		}
	}

	req := e.clientset.CoreV1().RESTClient().Post().
		Resource("pods").
		Name(podName).
		Namespace(namespace).
		SubResource("exec").
		VersionedParams(&corev1.PodExecOptions{
			Container: container,
			Command:   strings.Fields(command),
			Stdout:    true,
			Stderr:    true,
		}, scheme.ParameterCodec)

	exec, err := remotecommand.NewSPDYExecutor(e.restConfig, "POST", req.URL())
	if err != nil {
		return "", fmt.Errorf("创建 exec 执行器失败: %w", err)
	}

	var stdout, stderr bytes.Buffer
	// 90s 显式超时：覆盖安装缺失诊断工具（apt-get/yum/apk）等耗时命令；挂起的 exec 仍能较快失败
	execCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	err = exec.StreamWithContext(execCtx, remotecommand.StreamOptions{
		Stdout: &stdout,
		Stderr: &stderr,
	})
	if err != nil {
		return stdout.String(), fmt.Errorf("exec 失败: %v %s", err, stderr.String())
	}
	out := stdout.String()
	if stderr.Len() > 0 {
		out += stderr.String()
	}
	return out, nil
}
