package main

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"
)

func TestLoginShellPathSuccess(t *testing.T) {
	getenv := func(key string) string {
		if key == "SHELL" {
			return "/bin/zsh"
		}
		return ""
	}
	isExec := func(path string) bool { return path == "/bin/zsh" }
	var gotName string
	var gotArgs []string
	run := func(ctx context.Context, name string, args ...string) ([]byte, error) {
		gotName = name
		gotArgs = append([]string(nil), args...)
		return []byte("HOME=/Users/me\nPATH=/opt/homebrew/bin:/usr/bin\nLANG=zh_CN\n"), nil
	}

	got := loginShellPath(getenv, isExec, run, time.Second)
	want := "/opt/homebrew/bin:/usr/bin"
	if got != want {
		t.Fatalf("loginShellPath() = %q, want %q", got, want)
	}
	if gotName != "/bin/zsh" {
		t.Fatalf("shell = %q, want /bin/zsh", gotName)
	}
	wantArgs := []string{"-ilc", "env"}
	if !reflect.DeepEqual(gotArgs, wantArgs) {
		t.Fatalf("args = %q, want %q", gotArgs, wantArgs)
	}
}

func TestLoginShellPathDefaultsToZsh(t *testing.T) {
	getenv := func(string) string { return "" }
	isExec := func(path string) bool { return path == "/bin/zsh" }
	var gotName string
	run := func(ctx context.Context, name string, args ...string) ([]byte, error) {
		gotName = name
		return []byte("PATH=/usr/bin\n"), nil
	}
	got := loginShellPath(getenv, isExec, run, time.Second)
	if got != "/usr/bin" {
		t.Fatalf("loginShellPath() = %q, want /usr/bin", got)
	}
	if gotName != "/bin/zsh" {
		t.Fatalf("shell = %q, want default /bin/zsh", gotName)
	}
}

func TestLoginShellPathUsesFirstNonEmptyPath(t *testing.T) {
	getenv := func(string) string { return "/bin/bash" }
	isExec := func(string) bool { return true }
	cases := []struct {
		name   string
		output string
		want   string
	}{
		{
			name:   "ignores empty PATH line",
			output: "PATH=\nPATH=/first/bin\nPATH=/second/bin\n",
			want:   "/first/bin",
		},
		{
			name:   "returns first non-empty PATH",
			output: "OTHER=1\nPATH=/one\nPATH=/two\n",
			want:   "/one",
		},
		{
			name:   "strips carriage return",
			output: "PATH=/win/bin\r\n",
			want:   "/win/bin",
		},
		{
			name:   "no PATH line",
			output: "HOME=/Users/me\n",
			want:   "",
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			run := func(ctx context.Context, name string, args ...string) ([]byte, error) {
				return []byte(test.output), nil
			}
			if got := loginShellPath(getenv, isExec, run, time.Second); got != test.want {
				t.Fatalf("loginShellPath() = %q, want %q", got, test.want)
			}
		})
	}
}

func TestLoginShellPathMissingShell(t *testing.T) {
	getenv := func(string) string { return "/no/such/shell" }
	called := false
	run := func(ctx context.Context, name string, args ...string) ([]byte, error) {
		called = true
		return []byte("PATH=/should/not/run\n"), nil
	}
	if got := loginShellPath(getenv, func(string) bool { return false }, run, time.Second); got != "" {
		t.Fatalf("loginShellPath() = %q, want empty", got)
	}
	if called {
		t.Fatalf("runner was called for a missing shell")
	}
}

func TestLoginShellPathNonZeroExit(t *testing.T) {
	getenv := func(string) string { return "/bin/zsh" }
	run := func(ctx context.Context, name string, args ...string) ([]byte, error) {
		return []byte("PATH=/should/not/use\n"), errors.New("exit status 1")
	}
	if got := loginShellPath(getenv, func(string) bool { return true }, run, time.Second); got != "" {
		t.Fatalf("loginShellPath() = %q, want empty on non-zero exit", got)
	}
}

func TestLoginShellPathTimeout(t *testing.T) {
	getenv := func(string) string { return "/bin/zsh" }
	run := func(ctx context.Context, name string, args ...string) ([]byte, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	start := time.Now()
	got := loginShellPath(getenv, func(string) bool { return true }, run, 30*time.Millisecond)
	if got != "" {
		t.Fatalf("loginShellPath() = %q, want empty on timeout", got)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("loginShellPath took %v on timeout, want bounded", elapsed)
	}
}
