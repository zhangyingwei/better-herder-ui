package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestResolveDataDir(t *testing.T) {
	home := filepath.Join(string(filepath.Separator), "home", "user")
	cases := []struct {
		name string
		env  map[string]string
		want string
	}{
		{
			name: "default lives in the home directory",
			want: filepath.Join(home, ".better-herdr"),
		},
		{
			name: "absolute override wins",
			env:  map[string]string{"BETTER_HERDR_DATA": filepath.Join(string(filepath.Separator), "srv", "herdr")},
			want: filepath.Join(string(filepath.Separator), "srv", "herdr"),
		},
		{
			name: "relative override resolves against the home directory",
			env:  map[string]string{"BETTER_HERDR_DATA": "herdr-state"},
			want: filepath.Join(home, "herdr-state"),
		},
		{
			name: "blank override falls back to the default",
			env:  map[string]string{"BETTER_HERDR_DATA": "   "},
			want: filepath.Join(home, ".better-herdr"),
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			getenv := func(key string) string { return test.env[key] }
			if got := resolveDataDir(getenv, home); got != test.want {
				t.Fatalf("resolveDataDir() = %q, want %q", got, test.want)
			}
		})
	}
}

func TestAccessURLRequiresFreshPortFile(t *testing.T) {
	dataDir := t.TempDir()
	writeFile(t, filepath.Join(dataDir, "access-token"), "token-123\n")
	portFile := filepath.Join(dataDir, "port")
	writeFile(t, portFile, "5527\n")

	stale := time.Now().Add(time.Minute)
	if url, ok := accessURL(dataDir, stale); ok {
		t.Fatalf("accessURL() = %q, true; a port file older than the launch must be ignored", url)
	}

	started := time.Now().Add(-time.Minute)
	if url, ok := accessURL(dataDir, started); !ok || url != "http://127.0.0.1:5527/#token=token-123" {
		t.Fatalf("accessURL() = %q, %v; want http://127.0.0.1:5527/#token=token-123", url, ok)
	}
}

func TestAccessURLUsesHTTPSWhenCertificatesExist(t *testing.T) {
	dataDir := t.TempDir()
	writeFile(t, filepath.Join(dataDir, "access-token"), "token-123")
	writeFile(t, filepath.Join(dataDir, "port"), "5525")
	writeFile(t, filepath.Join(dataDir, "tls", "server.crt"), "cert")
	writeFile(t, filepath.Join(dataDir, "tls", "server.key"), "key")

	url, ok := accessURL(dataDir, time.Now().Add(-time.Second))
	if !ok || url != "https://127.0.0.1:5525/#token=token-123" {
		t.Fatalf("accessURL() = %q, %v; want https://127.0.0.1:5525/#token=token-123", url, ok)
	}
}

func TestAccessURLRejectsIncompleteState(t *testing.T) {
	started := time.Now().Add(-time.Minute)
	cases := []struct {
		name  string
		setup func(string)
	}{
		{
			name:  "missing token",
			setup: func(dir string) { writeFile(t, filepath.Join(dir, "port"), "5525") },
		},
		{
			name: "missing port",
			setup: func(dir string) {
				writeFile(t, filepath.Join(dir, "access-token"), "token-123")
			},
		},
		{
			name: "unparseable port",
			setup: func(dir string) {
				writeFile(t, filepath.Join(dir, "access-token"), "token-123")
				writeFile(t, filepath.Join(dir, "port"), "not-a-port")
			},
		},
		{
			name: "out of range port",
			setup: func(dir string) {
				writeFile(t, filepath.Join(dir, "access-token"), "token-123")
				writeFile(t, filepath.Join(dir, "port"), "70000")
			},
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			test.setup(dir)
			if url, ok := accessURL(dir, started); ok {
				t.Fatalf("accessURL() = %q, true; want no address", url)
			}
		})
	}
}

func writeFile(t *testing.T, path string, contents string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("create %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}
