// Package config 提供 Agent 客户端 YAML 配置加载与基础校验。
package config

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strings"

	"sigs.k8s.io/yaml"
)

// AgentYAMLConfig 定义 Agent 客户端 agent.yaml 的顶层配置结构。
type AgentYAMLConfig struct {
	Runtime     RuntimeConfig        `yaml:"runtime" json:"runtime"`
	Logs        []LogCollectorConfig `yaml:"logs,omitempty" json:"logs,omitempty"`
	JarServices []JarServiceConfig   `yaml:"jar_services,omitempty" json:"jar_services,omitempty"`
	Databases   []DBCollectorConfig  `yaml:"databases,omitempty" json:"databases,omitempty"`
	Jenkins     JenkinsConfigs       `yaml:"jenkins,omitempty" json:"jenkins,omitempty"`
	Monitoring  *MonitoringConfig    `yaml:"monitoring,omitempty" json:"monitoring,omitempty"`
	WebProxies  []WebProxyConfig     `yaml:"web_proxies,omitempty" json:"web_proxies,omitempty"`
}

// RuntimeConfig 定义当前节点启用的运行环境采集能力开关。
type RuntimeConfig struct {
	Host         bool `yaml:"host" json:"host"`
	Docker       bool `yaml:"docker" json:"docker"`
	SwarmCluster bool `yaml:"swarm_cluster" json:"swarm_cluster"`
	K8s          bool `yaml:"k8s" json:"k8s"`
}

// LogCollectorConfig 定义本地文件日志采集项。
type LogCollectorConfig struct {
	Name    string `yaml:"name" json:"name"`
	Path    string `yaml:"path" json:"path"`
	Service string `yaml:"service,omitempty" json:"service,omitempty"`
	Project string `yaml:"project,omitempty" json:"project,omitempty"`
}

// JarServiceConfig 定义宿主直接运行的 Java/JAR 服务探测配置。
type JarServiceConfig struct {
	Name         string `yaml:"name" json:"name"`
	MatchPattern string `yaml:"match_pattern" json:"match_pattern"`
	Port         int    `yaml:"port,omitempty" json:"port,omitempty"`
	HealthURL    string `yaml:"health_url,omitempty" json:"health_url,omitempty"`
	Project      string `yaml:"project,omitempty" json:"project,omitempty"`
}

// DBCollectorConfig 定义数据库连接与采集配置。
type DBCollectorConfig struct {
	Name          string `yaml:"name" json:"name"`
	Type          string `yaml:"type" json:"type"`
	Host          string `yaml:"host" json:"host"`
	Port          int    `yaml:"port" json:"port"`
	Database      string `yaml:"database,omitempty" json:"database,omitempty"`
	CredentialEnv string `yaml:"credential_env,omitempty" json:"credential_env,omitempty"`
	Project       string `yaml:"project,omitempty" json:"project,omitempty"`
}

// JenkinsConfig 定义 Jenkins 接入配置（认证令牌通过环境变量注入）。
type JenkinsConfig struct {
	// Name 配置标识（平台侧用它在隧道请求中路由；缺省用 url 作为标识）
	Name     string `yaml:"name,omitempty" json:"name,omitempty"`
	URL      string `yaml:"url" json:"url"`
	User     string `yaml:"user,omitempty" json:"user,omitempty"`
	TokenEnv string `yaml:"token_env,omitempty" json:"token_env,omitempty"`
}

// JenkinsConfigs 允许 jenkins 写成单个对象（旧格式）或数组（多 Jenkins）。
type JenkinsConfigs []JenkinsConfig

// UnmarshalJSON 兼容对象与数组两种写法（sigs.k8s.io/yaml 最终走 JSON 反序列化）。
func (j *JenkinsConfigs) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	if len(b) > 0 && b[0] == '[' {
		var list []JenkinsConfig
		if err := json.Unmarshal(b, &list); err != nil {
			return err
		}
		*j = list
		return nil
	}
	var one JenkinsConfig
	if err := json.Unmarshal(b, &one); err != nil {
		return err
	}
	*j = JenkinsConfigs{one}
	return nil
}

// MonitoringConfig 定义监控指标采集配置。
type MonitoringConfig struct {
	PrometheusURL     string `yaml:"prometheus_url" json:"prometheus_url"`
	ScrapeIntervalSec int    `yaml:"scrape_interval_sec,omitempty" json:"scrape_interval_sec,omitempty"`
}

// WebProxyConfig 定义允许通过 Agent 反向代理访问的内网 Web 服务白名单项。
type WebProxyConfig struct {
	Key                string `yaml:"key" json:"key"`
	Name               string `yaml:"name,omitempty" json:"name,omitempty"`
	TargetURL          string `yaml:"target_url" json:"target_url"`
	HostHeader         string `yaml:"host_header,omitempty" json:"host_header,omitempty"`
	InsecureSkipVerify bool   `yaml:"insecure_skip_verify,omitempty" json:"insecure_skip_verify,omitempty"`
}

// LoadAgentYAML 从指定路径读取并解析 agent.yaml，并执行基础校验。
func LoadAgentYAML(path string) (*AgentYAMLConfig, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return nil, fmt.Errorf("agent yaml path is empty")
	}

	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read agent yaml %q: %w", path, err)
	}

	var cfg AgentYAMLConfig
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse agent yaml %q: %w", path, err)
	}

	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("validate agent yaml %q: %w", path, err)
	}

	return &cfg, nil
}

// Validate 对 AgentYAMLConfig 执行基础合法性校验。
func (c *AgentYAMLConfig) Validate() error {
	if c == nil {
		return fmt.Errorf("agent yaml config is nil")
	}

	logNames := make(map[string]struct{}, len(c.Logs))
	for i, item := range c.Logs {
		name := strings.TrimSpace(item.Name)
		if name == "" {
			return fmt.Errorf("logs[%d].name is required", i)
		}
		if _, exists := logNames[name]; exists {
			return fmt.Errorf("logs[%d].name %q is duplicated", i, name)
		}
		logNames[name] = struct{}{}

		if strings.TrimSpace(item.Path) == "" {
			return fmt.Errorf("logs[%d].path is required", i)
		}
	}

	jarNames := make(map[string]struct{}, len(c.JarServices))
	for i, item := range c.JarServices {
		name := strings.TrimSpace(item.Name)
		if name == "" {
			return fmt.Errorf("jar_services[%d].name is required", i)
		}
		if _, exists := jarNames[name]; exists {
			return fmt.Errorf("jar_services[%d].name %q is duplicated", i, name)
		}
		jarNames[name] = struct{}{}

		if strings.TrimSpace(item.MatchPattern) == "" {
			return fmt.Errorf("jar_services[%d].match_pattern is required", i)
		}
		if item.Port < 0 || item.Port > 65535 {
			return fmt.Errorf("jar_services[%d].port must be between 0 and 65535", i)
		}
		if strings.TrimSpace(item.HealthURL) != "" {
			if err := validateHTTPURL(item.HealthURL); err != nil {
				return fmt.Errorf("jar_services[%d].health_url: %w", i, err)
			}
		}
	}

	dbNames := make(map[string]struct{}, len(c.Databases))
	for i, item := range c.Databases {
		name := strings.TrimSpace(item.Name)
		if name == "" {
			return fmt.Errorf("databases[%d].name is required", i)
		}
		if _, exists := dbNames[name]; exists {
			return fmt.Errorf("databases[%d].name %q is duplicated", i, name)
		}
		dbNames[name] = struct{}{}

		dbType := strings.ToLower(strings.TrimSpace(item.Type))
		if dbType == "" {
			return fmt.Errorf("databases[%d].type is required", i)
		}
		switch dbType {
		case "mysql", "postgres", "postgresql", "redis", "mongodb":
		default:
			return fmt.Errorf("databases[%d].type %q is not supported", i, item.Type)
		}

		if strings.TrimSpace(item.Host) == "" {
			return fmt.Errorf("databases[%d].host is required", i)
		}
		if item.Port <= 0 || item.Port > 65535 {
			return fmt.Errorf("databases[%d].port must be between 1 and 65535", i)
		}
	}

	for i, jk := range c.Jenkins {
		if strings.TrimSpace(jk.URL) == "" {
			return fmt.Errorf("jenkins[%d].url is required", i)
		}
		if err := validateHTTPURL(jk.URL); err != nil {
			return fmt.Errorf("jenkins[%d].url: %w", i, err)
		}
	}

	if c.Monitoring != nil {
		if strings.TrimSpace(c.Monitoring.PrometheusURL) == "" {
			return fmt.Errorf("monitoring.prometheus_url is required")
		}
		if err := validateHTTPURL(c.Monitoring.PrometheusURL); err != nil {
			return fmt.Errorf("monitoring.prometheus_url: %w", err)
		}
		if c.Monitoring.ScrapeIntervalSec < 0 {
			return fmt.Errorf("monitoring.scrape_interval_sec must be >= 0")
		}
	}

	webProxyKeys := make(map[string]struct{}, len(c.WebProxies))
	for i, item := range c.WebProxies {
		key := strings.TrimSpace(item.Key)
		if key == "" {
			return fmt.Errorf("web_proxies[%d].key is required", i)
		}
		if _, exists := webProxyKeys[key]; exists {
			return fmt.Errorf("web_proxies[%d].key %q is duplicated", i, key)
		}
		webProxyKeys[key] = struct{}{}

		if strings.TrimSpace(item.TargetURL) == "" {
			return fmt.Errorf("web_proxies[%d].target_url is required", i)
		}
		if err := validateHTTPURL(item.TargetURL); err != nil {
			return fmt.Errorf("web_proxies[%d].target_url: %w", i, err)
		}
	}

	return nil
}

func validateHTTPURL(raw string) error {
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
