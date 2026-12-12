package executor

import "testing"

func TestParseScaleReplicas(t *testing.T) {
	cases := []struct {
		name    string
		args    []string
		want    int32
		wantErr bool
	}{
		{"space form", []string{"--replicas", "5"}, 5, false},
		{"equals form", []string{"--replicas=5"}, 5, false},
		{"zero", []string{"--replicas=0"}, 0, false},
		{"missing value", []string{"--replicas"}, 0, true},
		{"negative", []string{"--replicas=-1"}, 0, true},
		{"garbage", []string{"--replicas=abc"}, 0, true},
		{"absent", []string{}, 0, true},
		{"last wins", []string{"--replicas=2", "--replicas", "7"}, 7, false},
	}
	for _, c := range cases {
		got, err := parseScaleReplicas(c.args)
		if c.wantErr {
			if err == nil {
				t.Fatalf("%s: expected error, got %d", c.name, got)
			}
			continue
		}
		if err != nil {
			t.Fatalf("%s: unexpected error: %v", c.name, err)
		}
		if got != c.want {
			t.Fatalf("%s: got %d want %d", c.name, got, c.want)
		}
	}
}
