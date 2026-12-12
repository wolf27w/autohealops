package jenkinsproxy

import (
	"context"
	"encoding/json"
	"testing"
)

func TestValidateURL(t *testing.T) {
	cases := []struct {
		url string
		ok  bool
	}{
		{"http://jenkins:8080", true},
		{"https://jenkins.internal/job/x", true},
		{"ftp://jenkins:21", false},
		{"http://user:pass@jenkins:8080", false},
		{"", false},
		{"not-a-url", false},
	}
	for _, c := range cases {
		_, err := validateURL(c.url)
		if (err == nil) != c.ok {
			t.Fatalf("url=%q expect ok=%v got err=%v", c.url, c.ok, err)
		}
	}
}

func TestHandleRejectsBadMethod(t *testing.T) {
	raw, _ := json.Marshal(Request{URL: "http://jenkins:8080", Method: "TRACE"})
	if _, err := Handle(context.Background(), raw); err == nil {
		t.Fatal("expect error for unsupported method")
	}
}

func TestHandleRejectsBadPayload(t *testing.T) {
	if _, err := Handle(context.Background(), []byte("not-json")); err == nil {
		t.Fatal("expect error for bad payload")
	}
}
