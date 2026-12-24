package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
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
		{
			name: "surrounding whitespace is trimmed",
			env:  map[string]string{"BETTER_HERDR_DATA": "  herdr-state  "},
			want: filepath.Join(home, "herdr-state"),
		},
		{
			name: "absolute override is cleaned",
			env:  map[string]string{"BETTER_HERDR_DATA": filepath.Join(string(filepath.Separator), "srv", ".", "herdr") + string(filepath.Separator)},
			want: filepath.Join(string(filepath.Separator), "srv", "herdr"),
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
	writeTestFile(t, filepath.Join(dataDir, "access-token"), "token-123\n")
	writeTestFile(t, filepath.Join(dataDir, "port"), "5527\n")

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
	writeTestFile(t, filepath.Join(dataDir, "access-token"), "token-123")
	writeTestFile(t, filepath.Join(dataDir, "port"), "5525")
	writeTestFile(t, filepath.Join(dataDir, "tls", "server.crt"), "cert")
	writeTestFile(t, filepath.Join(dataDir, "tls", "server.key"), "key")

	url, ok := accessURL(dataDir, time.Now().Add(-time.Second))
	if !ok || url != "https://127.0.0.1:5525/#token=token-123" {
		t.Fatalf("accessURL() = %q, %v; want https://127.0.0.1:5525/#token=token-123", url, ok)
	}
}

func TestAccessURLUsesHTTPWhenOnlyOneCertificateFileExists(t *testing.T) {
	dataDir := t.TempDir()
	writeTestFile(t, filepath.Join(dataDir, "access-token"), "token-123")
	writeTestFile(t, filepath.Join(dataDir, "port"), "5525")
	writeTestFile(t, filepath.Join(dataDir, "tls", "server.crt"), "cert")

	url, ok := accessURL(dataDir, time.Now().Add(-time.Second))
	if !ok || url != "http://127.0.0.1:5525/#token=token-123" {
		t.Fatalf("accessURL() = %q, %v; want http://127.0.0.1:5525/#token=token-123", url, ok)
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
			setup: func(dir string) { writeTestFile(t, filepath.Join(dir, "port"), "5525") },
		},
		{
			name: "whitespace token",
			setup: func(dir string) {
				writeTestFile(t, filepath.Join(dir, "access-token"), "   \n")
				writeTestFile(t, filepath.Join(dir, "port"), "5525")
			},
		},
		{
			name: "missing port",
			setup: func(dir string) {
				writeTestFile(t, filepath.Join(dir, "access-token"), "token-123")
			},
		},
		{
			name: "unparseable port",
			setup: func(dir string) {
				writeTestFile(t, filepath.Join(dir, "access-token"), "token-123")
				writeTestFile(t, filepath.Join(dir, "port"), "not-a-port")
			},
		},
		{
			name: "out of range port",
			setup: func(dir string) {
				writeTestFile(t, filepath.Join(dir, "access-token"), "token-123")
				writeTestFile(t, filepath.Join(dir, "port"), "70000")
			},
		},
		{
			name: "zero port",
			setup: func(dir string) {
				writeTestFile(t, filepath.Join(dir, "access-token"), "token-123")
				writeTestFile(t, filepath.Join(dir, "port"), "0")
			},
		},
		{
			name: "negative port",
			setup: func(dir string) {
				writeTestFile(t, filepath.Join(dir, "access-token"), "token-123")
				writeTestFile(t, filepath.Join(dir, "port"), "-1")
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

func TestMenuSpec(t *testing.T) {
	const version = "1.0.20"
	states := []struct {
		name   string
		state  menuState
		hasURL bool
	}{
		{name: "starting", state: menuState{Status: "启动中…", Version: version}},
		{name: "running", state: menuState{Status: "运行中（http://127.0.0.1:5525）", Version: version, HasURL: true}, hasURL: true},
		{name: "stopped", state: menuState{Status: "已停止（退出码 7）", Version: version}},
		{name: "missing server", state: menuState{Status: "缺少服务程序", Version: version}},
	}
	certs := []struct {
		goos string
		want func(menuState, bool) []menuItemSpec
	}{
		{goos: "darwin", want: expectedDarwinMenu},
		{goos: "windows", want: expectedDesktopMenu},
		{goos: "linux", want: expectedDesktopMenu},
	}
	for _, cert := range certs {
		for _, tc := range states {
			t.Run(cert.goos+"/"+tc.name, func(t *testing.T) {
				got := menuSpec(cert.goos, tc.state)
				want := cert.want(tc.state, tc.hasURL)
				if !reflect.DeepEqual(got, want) {
					t.Fatalf("menuSpec(%q, %#v) = %#v, want %#v", cert.goos, tc.state, got, want)
				}
			})
		}
	}
}

func expectedDarwinMenu(state menuState, hasURL bool) []menuItemSpec {
	return []menuItemSpec{
		{ID: "status", Label: state.Status, Disabled: true},
		{ID: "version", Label: "版本 " + state.Version, Disabled: true},
		{ID: "sep-status", Separator: true},
		{ID: "open-workbench", Label: "打开工作台", Accelerator: "CmdOrCtrl+O", Disabled: !hasURL, Action: actionOpenWorkbench},
		{ID: "copy-address", Label: "复制访问地址", Accelerator: "CmdOrCtrl+C", Disabled: !hasURL, Action: actionCopyAddress},
		{ID: "sep-actions", Separator: true},
		{ID: "check-updates", Label: "检查更新…", Action: actionCheckUpdates},
		{ID: "sep-quit", Separator: true},
		{ID: "quit", Label: "退出 Better Herdr", Accelerator: "CmdOrCtrl+Q", Action: actionQuit},
	}
}

func expectedDesktopMenu(state menuState, hasURL bool) []menuItemSpec {
	return []menuItemSpec{
		{ID: "status", Label: state.Status, Disabled: true},
		{ID: "version", Label: "版本 " + state.Version, Disabled: true},
		{ID: "sep-status", Separator: true},
		{ID: "open-workbench", Label: "打开工作台", Disabled: !hasURL, Action: actionOpenWorkbench},
		{ID: "copy-address", Label: "复制访问地址", Disabled: !hasURL, Action: actionCopyAddress},
		{ID: "open-data-dir", Label: "打开数据目录", Action: actionOpenDataDir},
		{ID: "sep-actions", Separator: true},
		{ID: "check-updates", Label: "检查更新…", Action: actionCheckUpdates},
		{ID: "sep-quit", Separator: true},
		{ID: "quit", Label: "退出 Better Herdr", Action: actionQuit},
	}
}

func TestTooltipText(t *testing.T) {
	cases := []struct {
		name  string
		goos  string
		phase phase
		base  string
		want  string
	}{
		{name: "darwin starting", goos: "darwin", phase: phaseStarting, want: "Better Herdr"},
		{name: "darwin running", goos: "darwin", phase: phaseRunning, base: "http://127.0.0.1:5525", want: "Better Herdr"},
		{name: "darwin stopped", goos: "darwin", phase: phaseStopped, want: "Better Herdr"},
		{name: "windows starting", goos: "windows", phase: phaseStarting, want: "Better Herdr 1.0.20"},
		{name: "windows running", goos: "windows", phase: phaseRunning, base: "http://127.0.0.1:5525", want: "Better Herdr 1.0.20 · http://127.0.0.1:5525"},
		{name: "windows stopped", goos: "windows", phase: phaseStopped, want: "Better Herdr 1.0.20 · 已停止"},
		{name: "windows error", goos: "windows", phase: phaseError, want: "Better Herdr 1.0.20"},
		{name: "linux running", goos: "linux", phase: phaseRunning, base: "https://127.0.0.1:5528", want: "Better Herdr 1.0.20 · https://127.0.0.1:5528"},
		{name: "linux stopped", goos: "linux", phase: phaseStopped, want: "Better Herdr 1.0.20 · 已停止"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if got := tooltipText(test.goos, "1.0.20", test.phase, test.base); got != test.want {
				t.Fatalf("tooltipText() = %q, want %q", got, test.want)
			}
		})
	}
}

func TestLauncherAccessURLAndNoOpen(t *testing.T) {
	var opened []string
	var menus []menuState
	var tooltips []string
	l := newLauncher("windows", "1.0.20")
	l.openExternalFn = func(url string) error {
		opened = append(opened, url)
		return nil
	}
	l.updateMenuFn = func(state menuState) { menus = append(menus, state) }
	l.updateToolTipFn = func(tip string) { tooltips = append(tooltips, tip) }

	first := "http://127.0.0.1:5525/#token=one"
	l.onAccessURL(first, true)
	if len(opened) != 1 || opened[0] != first {
		t.Fatalf("opened = %q, want the first URL once", opened)
	}
	lastMenu := menus[len(menus)-1]
	if lastMenu.Status != "运行中（http://127.0.0.1:5525）" || !lastMenu.HasURL {
		t.Fatalf("menu state = %#v, want running with URL", lastMenu)
	}
	if got := tooltips[len(tooltips)-1]; got != "Better Herdr 1.0.20 · http://127.0.0.1:5525" {
		t.Fatalf("tooltip = %q, want running base", got)
	}
	menuCount := len(menus)
	l.onAccessURL(first, true)
	if len(opened) != 1 || len(menus) != menuCount {
		t.Fatalf("repeat URL opened=%d menus=%d, want unchanged", len(opened), len(menus))
	}

	second := "https://127.0.0.1:5526/#token=two"
	l.onAccessURL(second, true)
	if len(opened) != 1 {
		t.Fatalf("opened = %q, want browser opened only once per launch", opened)
	}
	lastMenu = menus[len(menus)-1]
	if lastMenu.Status != "运行中（https://127.0.0.1:5526）" || !lastMenu.HasURL {
		t.Fatalf("menu state = %#v, want updated running URL", lastMenu)
	}
	if got := tooltips[len(tooltips)-1]; got != "Better Herdr 1.0.20 · https://127.0.0.1:5526" {
		t.Fatalf("tooltip = %q, want updated base", got)
	}

	// BETTER_HERDR_NO_OPEN: only an empty value allows opening.
	for _, test := range []struct {
		value string
		want  bool
	}{
		{value: "", want: true},
		{value: "1", want: false},
		{value: "0", want: false},
		{value: " ", want: false},
	} {
		noOpen := test.value
		l.getenv = func(key string) string {
			if key == "BETTER_HERDR_NO_OPEN" {
				return noOpen
			}
			return ""
		}
		if got := l.autoOpenAllowed(); got != test.want {
			t.Fatalf("autoOpenAllowed() with BETTER_HERDR_NO_OPEN=%q = %v, want %v", test.value, got, test.want)
		}
	}

	noOpenLauncher := newLauncher("linux", "1.0.20")
	noOpenLauncher.getenv = func(key string) string {
		if key == "BETTER_HERDR_NO_OPEN" {
			return "1"
		}
		return ""
	}
	var noOpenCalls []string
	noOpenLauncher.openExternalFn = func(url string) error {
		noOpenCalls = append(noOpenCalls, url)
		return nil
	}
	noOpenLauncher.onAccessURL(first, noOpenLauncher.autoOpenAllowed())
	if len(noOpenCalls) != 0 {
		t.Fatalf("opened = %q with BETTER_HERDR_NO_OPEN=1, want no browser open", noOpenCalls)
	}
	if state := noOpenLauncher.currentMenuState(); !state.HasURL || state.Status != "运行中（http://127.0.0.1:5525）" {
		t.Fatalf("state = %#v, want running even when auto-open is disabled", state)
	}
}

func TestNotifySerializesAndPublishesLatestState(t *testing.T) {
	l := newLauncher("windows", "1.0.20")
	entered := make(chan struct{})
	release := make(chan struct{})
	var blockOnce sync.Once
	var mu sync.Mutex
	var states []menuState
	var tips []string

	l.updateMenuFn = func(state menuState) {
		if state.HasURL {
			blockOnce.Do(func() {
				close(entered)
				<-release
			})
		}
		mu.Lock()
		states = append(states, state)
		mu.Unlock()
	}
	l.updateToolTipFn = func(tip string) {
		mu.Lock()
		tips = append(tips, tip)
		mu.Unlock()
	}

	runningDone := make(chan struct{})
	go func() {
		defer close(runningDone)
		l.onAccessURL("http://127.0.0.1:5525/#token=one", false)
	}()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatalf("running notification callback was not entered")
	}

	l.applyServerStopped(7)
	if state := l.currentMenuState(); state.Status != "已停止（退出码 7）" {
		t.Fatalf("stopped state was not applied while running notification was blocked: %#v", state)
	}
	stoppedDone := make(chan struct{})
	go func() {
		defer close(stoppedDone)
		l.notify()
	}()
	close(release)

	for name, done := range map[string]chan struct{}{"running": runningDone, "stopped": stoppedDone} {
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Fatalf("%s notification did not finish", name)
		}
	}

	mu.Lock()
	defer mu.Unlock()
	if len(states) == 0 || len(tips) == 0 {
		t.Fatalf("notifications = %d menus, %d tooltips; want both", len(states), len(tips))
	}
	lastState := states[len(states)-1]
	if lastState.HasURL || lastState.Status != "已停止（退出码 7）" {
		t.Fatalf("last published menu state = %#v, want stopped state after running", lastState)
	}
	if got := tips[len(tips)-1]; got != "Better Herdr 1.0.20 · 已停止" {
		t.Fatalf("last published tooltip = %q, want stopped tooltip", got)
	}
}

func TestBuildServerEnvNormalizesDataDir(t *testing.T) {
	home := filepath.Join(string(filepath.Separator), "home", "user")
	cases := []struct {
		name    string
		goos    string
		base    []string
		raw     string
		wantDir string
	}{
		{
			name:    "relative with surrounding spaces",
			goos:    "linux",
			base:    []string{"PATH=/usr/bin", "BETTER_HERDR_DATA=  herdr-state  ", "BETTER_HERDR_NO_OPEN="},
			raw:     "  herdr-state  ",
			wantDir: filepath.Join(home, "herdr-state"),
		},
		{
			name:    "blank falls back to default",
			goos:    "linux",
			base:    []string{"BETTER_HERDR_DATA=   "},
			raw:     "   ",
			wantDir: filepath.Join(home, ".better-herdr"),
		},
		{
			name:    "absolute is cleaned",
			goos:    "darwin",
			base:    []string{"BETTER_HERDR_DATA=" + filepath.Join(home, "srv", ".", "herdr") + string(filepath.Separator)},
			raw:     filepath.Join(home, "srv", ".", "herdr") + string(filepath.Separator),
			wantDir: filepath.Join(home, "srv", "herdr"),
		},
		{
			name:    "windows key is replaced case-insensitively",
			goos:    "windows",
			base:    []string{"better_herdr_data=  old  ", "Path=C:\\Windows"},
			raw:     "  old  ",
			wantDir: filepath.Join(home, "old"),
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			getenv := func(key string) string {
				if key == "BETTER_HERDR_DATA" {
					return test.raw
				}
				return ""
			}
			dataDir := resolveDataDir(getenv, home)
			if dataDir != test.wantDir {
				t.Fatalf("resolveDataDir() = %q, want %q", dataDir, test.wantDir)
			}
			env := buildServerEnv(test.goos, test.base, dataDir, "")
			if got := envValue(t, env, test.goos, "BETTER_HERDR_DATA"); got != dataDir {
				t.Fatalf("child BETTER_HERDR_DATA = %q, want normalized %q", got, dataDir)
			}
			if count := envCount(env, test.goos, "BETTER_HERDR_DATA"); count != 1 {
				t.Fatalf("child BETTER_HERDR_DATA entries = %d, want 1", count)
			}
			if got := envValue(t, env, test.goos, "BETTER_HERDR_NO_OPEN"); got != "1" {
				t.Fatalf("child BETTER_HERDR_NO_OPEN = %q, want 1", got)
			}
		})
	}
}

func TestBuildServerEnvPathOverrideOnlyOnDarwin(t *testing.T) {
	base := []string{"PATH=/usr/bin:/bin"}
	if got := envValue(t, buildServerEnv("darwin", base, "/data", "/opt/homebrew/bin:/usr/bin"), "darwin", "PATH"); got != "/opt/homebrew/bin:/usr/bin" {
		t.Fatalf("darwin PATH = %q, want login shell PATH", got)
	}
	if got := envValue(t, buildServerEnv("darwin", base, "/data", ""), "darwin", "PATH"); got != "/usr/bin:/bin" {
		t.Fatalf("darwin PATH without login path = %q, want inherited", got)
	}
	if got := envValue(t, buildServerEnv("linux", base, "/data", "/opt/homebrew/bin:/usr/bin"), "linux", "PATH"); got != "/usr/bin:/bin" {
		t.Fatalf("linux PATH = %q, want inherited", got)
	}
}

func envValue(t *testing.T, env []string, goos, key string) string {
	t.Helper()
	for _, entry := range env {
		name := entry
		value := ""
		if index := strings.IndexByte(entry, '='); index >= 0 {
			name, value = entry[:index], entry[index+1:]
		}
		matches := name == key
		if goos == "windows" {
			matches = strings.EqualFold(name, key)
		}
		if matches {
			return value
		}
	}
	t.Fatalf("environment has no %s entry: %q", key, env)
	return ""
}

func envCount(env []string, goos, key string) int {
	count := 0
	for _, entry := range env {
		name := entry
		if index := strings.IndexByte(entry, '='); index >= 0 {
			name = entry[:index]
		}
		if name == key || (goos == "windows" && strings.EqualFold(name, key)) {
			count++
		}
	}
	return count
}

func TestServerStoppedStatusAndTooltip(t *testing.T) {
	for _, goos := range []string{"darwin", "windows", "linux"} {
		t.Run(goos, func(t *testing.T) {
			l := newLauncher(goos, "1.0.20")
			var menus []menuState
			var tooltips []string
			l.updateMenuFn = func(state menuState) { menus = append(menus, state) }
			l.updateToolTipFn = func(tip string) { tooltips = append(tooltips, tip) }
			l.onAccessURL("http://127.0.0.1:5525/#token=one", false)
			l.applyServerStopped(7)
			l.notify()

			state := menus[len(menus)-1]
			if state.Status != "已停止（退出码 7）" || state.HasURL {
				t.Fatalf("menu state = %#v, want stopped with exit code and no URL", state)
			}
			spec := menuSpec(goos, state)
			for _, item := range spec {
				if item.ID == "open-workbench" || item.ID == "copy-address" {
					if !item.Disabled {
						t.Fatalf("%s should be disabled after server exit", item.ID)
					}
				}
				if item.ID == "check-updates" && item.Disabled {
					t.Fatalf("check-updates should stay enabled after server exit")
				}
			}
			wantTip := "Better Herdr"
			if goos != "darwin" {
				wantTip = "Better Herdr 1.0.20 · 已停止"
			}
			if got := tooltips[len(tooltips)-1]; got != wantTip {
				t.Fatalf("tooltip = %q, want %q", got, wantTip)
			}
		})
	}
}

func TestOnAccessURLIgnoredAfterExit(t *testing.T) {
	var opened []string
	l := newLauncher("windows", "1.0.20")
	l.openExternalFn = func(url string) error {
		opened = append(opened, url)
		return nil
	}
	l.applyServerStopped(0)
	l.notify()
	l.onAccessURL("http://127.0.0.1:5525/#token=late", true)
	if len(opened) != 0 {
		t.Fatalf("opened = %q, want no open after server exit", opened)
	}
	if state := l.currentMenuState(); state.HasURL || state.Status != "已停止（退出码 0）" {
		t.Fatalf("state = %#v, want stopped state preserved", state)
	}
}

func TestExitCode(t *testing.T) {
	if got := exitCode(nil); got != 0 {
		t.Fatalf("exitCode(nil) = %d, want 0", got)
	}
	if got := exitCode(errors.New("not an exit error")); got != 0 {
		t.Fatalf("exitCode(other) = %d, want 0", got)
	}
	if runtime.GOOS == "windows" {
		return
	}
	err := exec.Command("sh", "-c", "exit 7").Run()
	if got := exitCode(err); got != 7 {
		t.Fatalf("exitCode(exit 7) = %d, want 7", got)
	}
}

func TestLauncherLogPath(t *testing.T) {
	home := filepath.Join(string(filepath.Separator), "home", "user")
	dataDir := filepath.Join(home, ".better-herdr")
	env := func(values map[string]string) func(string) string {
		return func(key string) string { return values[key] }
	}
	cases := []struct {
		name string
		goos string
		env  map[string]string
		want string
	}{
		{
			name: "darwin uses Library Logs",
			goos: "darwin",
			want: filepath.Join(home, "Library", "Logs", "Better Herdr.log"),
		},
		{
			name: "windows uses LOCALAPPDATA",
			goos: "windows",
			env:  map[string]string{"LOCALAPPDATA": filepath.Join(home, "AppData", "Local")},
			want: filepath.Join(home, "AppData", "Local", "Better Herdr", "launcher.log"),
		},
		{
			name: "windows falls back to data directory",
			goos: "windows",
			want: filepath.Join(dataDir, "launcher.log"),
		},
		{
			name: "linux uses absolute XDG_STATE_HOME",
			goos: "linux",
			env:  map[string]string{"XDG_STATE_HOME": filepath.Join(home, "state")},
			want: filepath.Join(home, "state", "better-herdr", "launcher.log"),
		},
		{
			name: "linux defaults to local state",
			goos: "linux",
			want: filepath.Join(home, ".local", "state", "better-herdr", "launcher.log"),
		},
		{
			name: "linux ignores relative XDG_STATE_HOME",
			goos: "linux",
			env:  map[string]string{"XDG_STATE_HOME": "relative/state"},
			want: filepath.Join(home, ".local", "state", "better-herdr", "launcher.log"),
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if got := launcherLogPath(test.goos, home, dataDir, env(test.env)); got != test.want {
				t.Fatalf("launcherLogPath() = %q, want %q", got, test.want)
			}
		})
	}
}

func TestStartServerMissingExecutable(t *testing.T) {
	cases := []struct {
		goos     string
		wantText string
	}{
		{goos: "linux", wantText: "缺少服务程序"},
		{goos: "darwin", wantText: "缺少服务程序"},
		{goos: "windows", wantText: "缺少 better-herdr-server.exe"},
	}
	for _, test := range cases {
		t.Run(test.goos, func(t *testing.T) {
			home := t.TempDir()
			resources := t.TempDir()
			stateHome := filepath.Join(home, "state")
			localAppData := filepath.Join(home, "local")
			l := newLauncher(test.goos, "1.0.20")
			l.userHomeDirFn = func() (string, error) { return home, nil }
			l.resourcesDirFn = func() (string, error) { return resources, nil }
			l.getenv = func(key string) string {
				switch key {
				case "XDG_STATE_HOME":
					return stateHome
				case "LOCALAPPDATA":
					return localAppData
				default:
					return ""
				}
			}
			var menus []menuState
			l.updateMenuFn = func(state menuState) { menus = append(menus, state) }
			l.startServer()
			defer l.closeLog()

			if len(menus) == 0 {
				t.Fatalf("no menu update after missing executable")
			}
			if got := menus[len(menus)-1].Status; got != test.wantText {
				t.Fatalf("status = %q, want %q", got, test.wantText)
			}
			if state := menus[len(menus)-1]; state.HasURL {
				t.Fatalf("state = %#v, want no URL", state)
			}
			logPath := launcherLogPath(test.goos, home, filepath.Join(home, ".better-herdr"), l.env)
			data, err := os.ReadFile(logPath)
			if err != nil {
				t.Fatalf("read launcher log %s: %v", logPath, err)
			}
			if !strings.Contains(string(data), "缺少") {
				t.Fatalf("log = %q, want missing executable entry", data)
			}
		})
	}
}

func writeTestFile(t *testing.T, path string, contents string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("create %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}
