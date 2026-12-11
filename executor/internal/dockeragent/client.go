package dockeragent

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	defaultSocketPath = "/var/run/docker.sock"
	defaultTimeout    = 30 * time.Second
	dockerBaseURL     = "http://docker"
)

// Client is a lightweight Docker Engine & Swarm REST API client over Unix Domain Socket.
type Client struct {
	socketPath string
	httpClient *http.Client
}

// ContainerInfo represents summary information about a Docker container.
type ContainerInfo struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Image  string `json:"image"`
	State  string `json:"state"`
	Status string `json:"status"`
}

// SwarmServiceInfo represents summary information about a Docker Swarm service.
type SwarmServiceInfo struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Image     string    `json:"image"`
	Replicas  uint64    `json:"replicas"`
	UpdatedAt time.Time `json:"updated_at"`
}

// NewClient creates a new Docker Engine client using the given Unix socket path.
// If socketPath is empty, it defaults to /var/run/docker.sock.
func NewClient(socketPath string) *Client {
	path := strings.TrimSpace(socketPath)
	if path == "" {
		path = defaultSocketPath
	}

	dialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}

	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, "unix", path)
		},
	}

	return &Client{
		socketPath: path,
		httpClient: &http.Client{
			Transport: transport,
			Timeout:   defaultTimeout,
		},
	}
}

// ListContainers returns all containers (running and stopped) from GET /containers/json?all=true.
func (c *Client) ListContainers(ctx context.Context) ([]ContainerInfo, error) {
	body, err := c.doRequest(ctx, http.MethodGet, "/containers/json?all=true")
	if err != nil {
		return nil, err
	}

	var raw []struct {
		ID     string   `json:"Id"`
		Names  []string `json:"Names"`
		Image  string   `json:"Image"`
		State  string   `json:"State"`
		Status string   `json:"Status"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, fmt.Errorf("decode containers response: %w", err)
	}

	containers := make([]ContainerInfo, 0, len(raw))
	for _, item := range raw {
		name := ""
		if len(item.Names) > 0 {
			name = strings.TrimPrefix(item.Names[0], "/")
		}
		containers = append(containers, ContainerInfo{
			ID:     item.ID,
			Name:   name,
			Image:  item.Image,
			State:  item.State,
			Status: item.Status,
		})
	}
	return containers, nil
}

// ContainerLogs fetches stdout and stderr logs for a container and strips Docker's 8-byte multiplexed stream headers.
func (c *Client) ContainerLogs(ctx context.Context, containerID string, tail int) (string, error) {
	id := strings.TrimSpace(containerID)
	if id == "" {
		return "", fmt.Errorf("containerID is required")
	}

	tailParam := "all"
	if tail > 0 {
		tailParam = fmt.Sprintf("%d", tail)
	}

	endpoint := fmt.Sprintf("/containers/%s/logs?stdout=true&stderr=true&tail=%s", url.PathEscape(id), tailParam)
	body, err := c.doRequest(ctx, http.MethodGet, endpoint)
	if err != nil {
		return "", err
	}

	return stripDockerStreamHeaders(body), nil
}

// RestartContainer restarts the specified container via POST /containers/{id}/restart.
func (c *Client) RestartContainer(ctx context.Context, containerID string) error {
	id := strings.TrimSpace(containerID)
	if id == "" {
		return fmt.Errorf("containerID is required")
	}

	endpoint := fmt.Sprintf("/containers/%s/restart", url.PathEscape(id))
	_, err := c.doRequest(ctx, http.MethodPost, endpoint)
	return err
}

// ListSwarmServices returns Docker Swarm services from GET /services.
func (c *Client) ListSwarmServices(ctx context.Context) ([]SwarmServiceInfo, error) {
	body, err := c.doRequest(ctx, http.MethodGet, "/services")
	if err != nil {
		return nil, err
	}

	var raw []struct {
		ID        string    `json:"ID"`
		UpdatedAt time.Time `json:"UpdatedAt"`
		Spec      struct {
			Name         string `json:"Name"`
			TaskTemplate struct {
				ContainerSpec struct {
					Image string `json:"Image"`
				} `json:"ContainerSpec"`
			} `json:"TaskTemplate"`
			Mode struct {
				Replicated *struct {
					Replicas *uint64 `json:"Replicas"`
				} `json:"Replicated"`
			} `json:"Mode"`
		} `json:"Spec"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, fmt.Errorf("decode swarm services response: %w", err)
	}

	services := make([]SwarmServiceInfo, 0, len(raw))
	for _, item := range raw {
		var replicas uint64
		if item.Spec.Mode.Replicated != nil && item.Spec.Mode.Replicated.Replicas != nil {
			replicas = *item.Spec.Mode.Replicated.Replicas
		}
		services = append(services, SwarmServiceInfo{
			ID:        item.ID,
			Name:      item.Spec.Name,
			Image:     item.Spec.TaskTemplate.ContainerSpec.Image,
			Replicas:  replicas,
			UpdatedAt: item.UpdatedAt,
		})
	}
	return services, nil
}

func (c *Client) doRequest(ctx context.Context, method, path string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, dockerBaseURL+path, nil)
	if err != nil {
		return nil, fmt.Errorf("build docker request %s %s: %w", method, path, err)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("docker request %s %s via %s: %w", method, path, c.socketPath, err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read docker response %s %s: %w", method, path, err)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(body))
		if msg == "" {
			msg = resp.Status
		}
		return nil, fmt.Errorf("docker API %s %s returned %d: %s", method, path, resp.StatusCode, msg)
	}

	return body, nil
}

// stripDockerStreamHeaders removes Docker's 8-byte multiplexed stream frame headers
// ([stream_type, 0, 0, 0, size_be32...]) while falling back to raw text for TTY logs.
func stripDockerStreamHeaders(data []byte) string {
	if len(data) < 8 {
		return string(data)
	}

	var out strings.Builder
	offset := 0
	parsedAny := false

	for offset+8 <= len(data) {
		streamType := data[offset]
		if (streamType != 0 && streamType != 1 && streamType != 2) ||
			data[offset+1] != 0 || data[offset+2] != 0 || data[offset+3] != 0 {
			if !parsedAny {
				return string(data)
			}
			out.Write(data[offset:])
			return out.String()
		}

		frameSize := int(binary.BigEndian.Uint32(data[offset+4 : offset+8]))
		if frameSize < 0 || offset+8+frameSize > len(data) {
			if !parsedAny {
				return string(data)
			}
			out.Write(data[offset:])
			return out.String()
		}

		out.Write(data[offset+8 : offset+8+frameSize])
		offset += 8 + frameSize
		parsedAny = true
	}

	if offset < len(data) {
		out.Write(data[offset:])
	}
	return out.String()
}
