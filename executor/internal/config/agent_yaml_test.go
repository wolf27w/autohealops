package config

import (
	"encoding/json"
	"testing"
)

func TestJenkinsConfigsUnmarshalArray(t *testing.T) {
	var c JenkinsConfigs
	raw := `[{"name":"a","url":"http://j1:8080","user":"u"},{"name":"b","url":"http://j2:8080"}]`
	if err := json.Unmarshal([]byte(raw), &c); err != nil {
		t.Fatalf("unmarshal array: %v", err)
	}
	if len(c) != 2 || c[0].Name != "a" || c[1].URL != "http://j2:8080" {
		t.Fatalf("unexpected: %+v", c)
	}
}

func TestJenkinsConfigsUnmarshalSingleObject(t *testing.T) {
	var c JenkinsConfigs
	raw := `{"url":"http://j:8080","user":"u","token_env":"T"}`
	if err := json.Unmarshal([]byte(raw), &c); err != nil {
		t.Fatalf("unmarshal object: %v", err)
	}
	if len(c) != 1 || c[0].TokenEnv != "T" {
		t.Fatalf("unexpected: %+v", c)
	}
}

func TestJenkinsConfigsEmpty(t *testing.T) {
	var c JenkinsConfigs
	if err := json.Unmarshal([]byte(`[]`), &c); err != nil {
		t.Fatalf("unmarshal empty: %v", err)
	}
	if len(c) != 0 {
		t.Fatalf("expect empty, got %+v", c)
	}
}
