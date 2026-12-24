package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	loginShellTimeout = 6 * time.Second
	pollInterval      = 500 * time.Millisecond
	shutdownGrace     = 3 * time.Second
	killWait          = 2 * time.Second
)

// phase is the coarse state of the bundled server, used for status text,
// tooltip and menu state.
type phase int

const (
	phaseStarting phase = iota
	phaseRunning
	phaseStopped
	phaseError
)

type menuAction string

const (
	actionOpenWorkbench menuAction = "open-workbench"
	actionCopyAddress   menuAction = "copy-address"
	actionOpenDataDir   menuAction = "open-data-dir"
	actionCheckUpdates  menuAction = "check-updates"
	actionQuit          menuAction = "quit"
)

// menuState is the input to menuSpec. It is a value so tests can describe a
// menu without a running application.
type menuState struct {
	Status  string
	Version string
	HasURL  bool
}

// menuItemSpec is a platform-neutral description of one tray menu item.
type menuItemSpec struct {
	ID          string
	Label       string
	Separator   bool
	Accelerator string
	Disabled    bool
	Action      menuAction
}

// menuSpec builds the platform-neutral tray menu spec consumed by buildMenu.
// Platform-specific items and the shared "检查更新…" item follow
// docs/subsystems/desktop.md.
func menuSpec(goos string, state menuState) []menuItemSpec {
	items := []menuItemSpec{
		{ID: "status", Label: state.Status, Disabled: true},
		{ID: "version", Label: "版本 " + state.Version, Disabled: true},
		{ID: "sep-status", Separator: true},
		{ID: "open-workbench", Label: "打开工作台", Action: actionOpenWorkbench, Disabled: !state.HasURL},
		{ID: "copy-address", Label: "复制访问地址", Action: actionCopyAddress, Disabled: !state.HasURL},
	}
	if goos == "darwin" {
		items[3].Accelerator = "CmdOrCtrl+O"
		items[4].Accelerator = "CmdOrCtrl+C"
	} else {
		items = append(items, menuItemSpec{ID: "open-data-dir", Label: "打开数据目录", Action: actionOpenDataDir})
	}
	items = append(items,
		menuItemSpec{ID: "sep-actions", Separator: true},
		menuItemSpec{ID: "check-updates", Label: "检查更新…", Action: actionCheckUpdates},
		menuItemSpec{ID: "sep-quit", Separator: true},
		menuItemSpec{ID: "quit", Label: "退出 Better Herdr", Action: actionQuit},
	)
	if goos == "darwin" {
		items[len(items)-1].Accelerator = "CmdOrCtrl+Q"
	}
	return items
}

// menuActions are the callbacks bound to menuSpec's actions.
type menuActions struct {
	openWorkbench func()
	copyAddress   func()
	openDataDir   func()
	checkUpdates  func()
	quit          func()
}

type launcher struct {
	goos    string
	version string

	getenv          func(string) string
	userHomeDirFn   func() (string, error)
	resourcesDirFn  func() (string, error)
	openExternalFn  func(string) error
	openPathFn      func(string) error
	copyTextFn      func(string)
	quitFn          func()
	checkUpdatesFn  func()
	updateMenuFn    func(menuState)
	updateToolTipFn func(string)

	mu       sync.Mutex
	notifyMu sync.Mutex
	phase    phase
	status   string
	url      string
	base     string
	dataDir  string
	opened   bool
	finished bool
	stopping bool
	cmd      *exec.Cmd
	done     chan struct{}
	logFile  *os.File
}

func newLauncher(goos, version string) *launcher {
	return &launcher{
		goos:    goos,
		version: version,
		phase:   phaseStarting,
		status:  "启动中…",
	}
}

func (l *launcher) env(key string) string {
	if l.getenv != nil {
		return l.getenv(key)
	}
	return os.Getenv(key)
}

func (l *launcher) userHomeDir() (string, error) {
	if l.userHomeDirFn != nil {
		return l.userHomeDirFn()
	}
	return os.UserHomeDir()
}

func (l *launcher) resourcesDir() (string, error) {
	if l.resourcesDirFn != nil {
		return l.resourcesDirFn()
	}
	return "", errors.New("资源目录未配置")
}

func (l *launcher) currentMenuState() menuState {
	l.mu.Lock()
	defer l.mu.Unlock()
	return menuState{
		Status:  l.status,
		Version: l.version,
		HasURL:  l.url != "",
	}
}

// notify publishes the current state and tooltip to the tray. notifyMu
// serializes publication across goroutines and the snapshot is read inside
// it, so a slow callback for an older state can never be published after a
// newer one: whichever goroutine publishes last re-reads the latest state.
// l.mu is released before the UI callbacks to avoid deadlocks.
func (l *launcher) notify() {
	l.notifyMu.Lock()
	defer l.notifyMu.Unlock()

	l.mu.Lock()
	if l.stopping {
		l.mu.Unlock()
		return
	}
	state := menuState{Status: l.status, Version: l.version, HasURL: l.url != ""}
	tooltip := tooltipText(l.goos, l.version, l.phase, l.base)
	onMenu := l.updateMenuFn
	onToolTip := l.updateToolTipFn
	l.mu.Unlock()
	if onMenu != nil {
		onMenu(state)
	}
	if onToolTip != nil {
		onToolTip(tooltip)
	}
}

// resolveDataDir keeps the legacy launcher rule: an explicit BETTER_HERDR_DATA
// wins (trimmed), relative values resolve against the user's home directory,
// otherwise state lives in <home>/.better-herdr.
func resolveDataDir(getenv func(string) string, home string) string {
	if value := strings.TrimSpace(getenv("BETTER_HERDR_DATA")); value != "" {
		if filepath.IsAbs(value) {
			return filepath.Clean(value)
		}
		return filepath.Join(home, value)
	}
	return filepath.Join(home, ".better-herdr")
}

// accessURL reads the port and token files the server writes while starting.
// The port file must not be older than startedAt so a file left behind by a
// previous instance cannot send the menu to a dead port.
func accessURL(dataDir string, startedAt time.Time) (string, bool) {
	portFile := filepath.Join(dataDir, "port")
	info, err := os.Stat(portFile)
	if err != nil || info.ModTime().Before(startedAt) {
		return "", false
	}
	rawPort, err := os.ReadFile(portFile)
	if err != nil {
		return "", false
	}
	port, err := strconv.Atoi(strings.TrimSpace(string(rawPort)))
	if err != nil || port < 1 || port > 65535 {
		return "", false
	}

	rawToken, err := os.ReadFile(filepath.Join(dataDir, "access-token"))
	if err != nil {
		return "", false
	}
	token := strings.TrimSpace(string(rawToken))
	if token == "" {
		return "", false
	}

	scheme := "http"
	if fileExists(filepath.Join(dataDir, "tls", "server.crt")) && fileExists(filepath.Join(dataDir, "tls", "server.key")) {
		scheme = "https"
	}
	return fmt.Sprintf("%s://127.0.0.1:%d/#token=%s", scheme, port, token), true
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func tooltipText(goos, version string, p phase, base string) string {
	if goos == "darwin" {
		return "Better Herdr"
	}
	prefix := "Better Herdr"
	if version != "" {
		prefix += " " + version
	}
	switch p {
	case phaseRunning:
		if base != "" {
			return prefix + " · " + base
		}
		return prefix
	case phaseStopped:
		return prefix + " · 已停止"
	default:
		return prefix
	}
}

func baseAddress(rawURL string) string {
	if index := strings.Index(rawURL, "/#"); index >= 0 {
		return rawURL[:index]
	}
	return rawURL
}

func runningStatus(base string) string {
	return "运行中（" + base + "）"
}

func stoppedStatus(code int) string {
	return fmt.Sprintf("已停止（退出码 %d）", code)
}

func missingServerText(goos string) string {
	if goos == "windows" {
		return "缺少 better-herdr-server.exe"
	}
	return "缺少服务程序"
}

func exitCode(err error) int {
	if err == nil {
		return 0
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return exitErr.ExitCode()
	}
	return 0
}

func serverResourcePath(goos, resourcesDir string) string {
	name := "better-herdr-server"
	if goos == "windows" {
		name += ".exe"
	}
	return filepath.Join(resourcesDir, "bin", name)
}

// launcherLogPath keeps the old per-platform log locations.
func launcherLogPath(goos, home, dataDir string, getenv func(string) string) string {
	switch goos {
	case "darwin":
		return filepath.Join(home, "Library", "Logs", "Better Herdr.log")
	case "windows":
		dir := getenv("LOCALAPPDATA")
		if dir == "" {
			dir = dataDir
		} else {
			dir = filepath.Join(dir, "Better Herdr")
		}
		return filepath.Join(dir, "launcher.log")
	default:
		if stateHome := getenv("XDG_STATE_HOME"); stateHome != "" && filepath.IsAbs(stateHome) {
			return filepath.Join(stateHome, "better-herdr", "launcher.log")
		}
		return filepath.Join(home, ".local", "state", "better-herdr", "launcher.log")
	}
}

func openLogFile(path string) (*os.File, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	return os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
}

func withEnv(env []string, goos, key, value string) []string {
	prefix := key + "="
	out := make([]string, 0, len(env)+1)
	replaced := false
	for _, entry := range env {
		name := entry
		if index := strings.IndexByte(entry, '='); index >= 0 {
			name = entry[:index]
		}
		matches := name == key
		if goos == "windows" {
			matches = strings.EqualFold(name, key)
		}
		if matches {
			if !replaced {
				out = append(out, prefix+value)
				replaced = true
			}
			continue
		}
		out = append(out, entry)
	}
	if !replaced {
		out = append(out, prefix+value)
	}
	return out
}

// buildServerEnv prepares the server's environment. BETTER_HERDR_DATA is
// always overwritten with the normalized absolute dataDir the launcher polls,
// so a padded or relative BETTER_HERDR_DATA cannot make the server write to a
// different directory than the menu watches.
func buildServerEnv(goos string, base []string, dataDir, loginShellPath string) []string {
	env := withEnv(base, goos, "BETTER_HERDR_NO_OPEN", "1")
	env = withEnv(env, goos, "BETTER_HERDR_DATA", dataDir)
	if goos == "darwin" && loginShellPath != "" {
		env = withEnv(env, goos, "PATH", loginShellPath)
	}
	return env
}

func (l *launcher) openLog(home, dataDir string) {
	file, err := openLogFile(launcherLogPath(l.goos, home, dataDir, l.env))
	if err != nil {
		return
	}
	l.mu.Lock()
	if l.stopping || l.logFile != nil {
		l.mu.Unlock()
		_ = file.Close()
		return
	}
	l.logFile = file
	l.mu.Unlock()
}

func (l *launcher) appendLog(text string) {
	if text == "" {
		return
	}
	if !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	if l.goos == "windows" {
		text = time.Now().Format(time.RFC3339) + " " + text
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.logFile == nil {
		return
	}
	_, _ = l.logFile.WriteString(text)
}

func (l *launcher) closeLog() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.logFile != nil {
		_ = l.logFile.Close()
		l.logFile = nil
	}
}

func (l *launcher) setError(status string) {
	l.mu.Lock()
	l.phase = phaseError
	l.status = status
	l.mu.Unlock()
	l.notify()
}

func (l *launcher) startServer() {
	home, err := l.userHomeDir()
	if err != nil {
		fmt.Fprintf(os.Stderr, "better-herdr: 无法定位用户目录: %v\n", err)
		l.setError("无法定位用户目录")
		return
	}
	dataDir := resolveDataDir(l.env, home)
	l.mu.Lock()
	l.dataDir = dataDir
	l.mu.Unlock()

	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		message := "无法创建数据目录：" + err.Error()
		l.openLog(home, dataDir)
		l.appendLog(message)
		l.setError(message)
		return
	}
	l.openLog(home, dataDir)

	resources, err := l.resourcesDir()
	if err != nil {
		message := missingServerText(l.goos)
		l.appendLog(message + "：" + err.Error())
		l.setError(message)
		return
	}
	resourceExe := serverResourcePath(l.goos, resources)
	if !fileExists(resourceExe) {
		l.appendLog("缺少 " + resourceExe)
		l.setError(missingServerText(l.goos))
		return
	}
	executable, err := prepareServerExecutable(l.goos, resources, dataDir, l.version, nil)
	if err != nil {
		l.appendLog("复制服务程序失败，回退使用资源目录副本：" + err.Error())
	}

	// A stale port file would make the menu open the previous instance.
	_ = os.Remove(filepath.Join(dataDir, "port"))
	startedAt := time.Now()

	shellPath := ""
	if l.goos == "darwin" {
		shellPath = loginShellPath(l.env, isExecutableFile, defaultCommandRunner, loginShellTimeout)
	}
	env := buildServerEnv(l.goos, os.Environ(), dataDir, shellPath)

	cmd := exec.Command(executable)
	cmd.Dir = home
	cmd.Env = env
	configureServerCommand(cmd)

	done := make(chan struct{})
	l.mu.Lock()
	if l.stopping {
		l.mu.Unlock()
		return
	}
	if l.logFile != nil {
		cmd.Stdout = l.logFile
		cmd.Stderr = l.logFile
	}
	if err := cmd.Start(); err != nil {
		l.mu.Unlock()
		message := "启动失败：" + err.Error()
		l.appendLog(message)
		l.setError(message)
		l.closeLog()
		return
	}
	l.cmd = cmd
	l.done = done
	l.mu.Unlock()

	go func() {
		waitErr := cmd.Wait()
		l.applyServerStopped(exitCode(waitErr))
		close(done)
		l.notify()
		l.closeLog()
	}()

	l.poll(dataDir, startedAt, done)
}

func (l *launcher) poll(dataDir string, startedAt time.Time, done <-chan struct{}) {
	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-ticker.C:
		}
		url, ok := accessURL(dataDir, startedAt)
		if !ok {
			continue
		}
		l.onAccessURL(url, l.autoOpenAllowed())
	}
}

// autoOpenAllowed reports whether the browser may open automatically. Any
// non-empty BETTER_HERDR_NO_OPEN counts as set, matching the old launchers.
func (l *launcher) autoOpenAllowed() bool {
	return l.env("BETTER_HERDR_NO_OPEN") == ""
}

// onAccessURL applies a freshly discovered access address. The browser opens
// only once per launch, on the first valid address, and only when
// BETTER_HERDR_NO_OPEN is empty.
func (l *launcher) onAccessURL(rawURL string, allowOpen bool) {
	base := baseAddress(rawURL)
	l.mu.Lock()
	if l.finished {
		l.mu.Unlock()
		return
	}
	changed := l.url != rawURL
	l.url = rawURL
	l.base = base
	if changed {
		l.phase = phaseRunning
		l.status = runningStatus(base)
	}
	shouldOpen := !l.opened
	l.opened = true
	l.mu.Unlock()

	if changed {
		l.notify()
	}
	if shouldOpen && allowOpen && l.openExternalFn != nil {
		_ = l.openExternalFn(rawURL)
	}
}

func (l *launcher) applyServerStopped(code int) {
	l.mu.Lock()
	if l.finished {
		l.mu.Unlock()
		return
	}
	l.finished = true
	l.cmd = nil
	l.done = nil
	l.url = ""
	l.base = ""
	l.phase = phaseStopped
	l.status = stoppedStatus(code)
	l.mu.Unlock()
}

func (l *launcher) stopServer() {
	l.mu.Lock()
	l.stopping = true
	cmd := l.cmd
	done := l.done
	l.mu.Unlock()
	if cmd != nil && cmd.Process != nil {
		stopServerProcess(cmd, done)
	}
	l.closeLog()
}

func (l *launcher) openWorkbench() {
	l.mu.Lock()
	url := l.url
	l.mu.Unlock()
	if url == "" || l.openExternalFn == nil {
		return
	}
	_ = l.openExternalFn(url)
}

func (l *launcher) copyAddress() {
	l.mu.Lock()
	url := l.url
	l.mu.Unlock()
	if url == "" || l.copyTextFn == nil {
		return
	}
	l.copyTextFn(url)
}

func (l *launcher) openDataDir() {
	l.mu.Lock()
	dir := l.dataDir
	l.mu.Unlock()
	if dir == "" || l.openPathFn == nil {
		return
	}
	_ = l.openPathFn(dir)
}

func (l *launcher) checkUpdates() {
	if l.checkUpdatesFn != nil {
		l.checkUpdatesFn()
	}
}

func (l *launcher) quit() {
	if l.quitFn != nil {
		l.quitFn()
	}
}

func (l *launcher) menuActions() menuActions {
	return menuActions{
		openWorkbench: l.openWorkbench,
		copyAddress:   l.copyAddress,
		openDataDir:   l.openDataDir,
		checkUpdates:  l.checkUpdates,
		quit:          l.quit,
	}
}

// commandRunner runs a command and returns its standard output. It is
// injectable so login shell resolution can be tested without a real shell.
type commandRunner func(ctx context.Context, name string, args ...string) ([]byte, error)

func defaultCommandRunner(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.WaitDelay = time.Second
	return cmd.Output()
}

func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir() && info.Mode()&0o111 != 0
}

// loginShellPath asks the user's login shell for its environment because
// Finder starts a bundle with launchd's minimal PATH. A stuck shell must not
// block the menu, so the result is abandoned after timeout. Any failure leaves
// the inherited PATH in place.
func loginShellPath(getenv func(string) string, isExecutable func(string) bool, run commandRunner, timeout time.Duration) string {
	shell := getenv("SHELL")
	if shell == "" {
		shell = "/bin/zsh"
	}
	if !isExecutable(shell) {
		return ""
	}
	if timeout <= 0 {
		timeout = loginShellTimeout
	}
	if run == nil {
		run = defaultCommandRunner
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	type result struct {
		output []byte
		err    error
	}
	results := make(chan result, 1)
	go func() {
		output, err := run(ctx, shell, "-ilc", "env")
		results <- result{output: output, err: err}
	}()

	var output []byte
	select {
	case res := <-results:
		if res.err != nil {
			return ""
		}
		output = res.output
	case <-ctx.Done():
		return ""
	}

	for _, line := range strings.Split(string(output), "\n") {
		line = strings.TrimSuffix(line, "\r")
		if strings.HasPrefix(line, "PATH=") {
			if value := line[len("PATH="):]; value != "" {
				return value
			}
		}
	}
	return ""
}

func waitDone(done <-chan struct{}, timeout time.Duration) bool {
	if done == nil {
		return false
	}
	if processDone(done) {
		return true
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-done:
		return true
	case <-timer.C:
		return false
	}
}

func processDone(done <-chan struct{}) bool {
	if done == nil {
		return false
	}
	select {
	case <-done:
		return true
	default:
		return false
	}
}
