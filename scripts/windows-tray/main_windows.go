//go:build windows

package main

import (
	_ "embed"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"fyne.io/systray"
	"golang.org/x/sys/windows"
)

//go:embed icon.ico
var iconICO []byte

const (
	createNoWindow = 0x08000000
	swShownormal   = 1
)

// Set at build time: go build -ldflags "-X main.version=<package.json version>".
var version = "dev"

var (
	user32               = windows.NewLazySystemDLL("user32.dll")
	kernel32             = windows.NewLazySystemDLL("kernel32.dll")
	procOpenClipboard    = user32.NewProc("OpenClipboard")
	procEmptyClipboard   = user32.NewProc("EmptyClipboard")
	procSetClipboardData = user32.NewProc("SetClipboardData")
	procCloseClipboard   = user32.NewProc("CloseClipboard")
	procGlobalAlloc      = kernel32.NewProc("GlobalAlloc")
	procGlobalLock       = kernel32.NewProc("GlobalLock")
	procGlobalUnlock     = kernel32.NewProc("GlobalUnlock")
	procGlobalFree       = kernel32.NewProc("GlobalFree")
	procRtlMoveMemory    = kernel32.NewProc("RtlMoveMemory")
)

const (
	cfUnicodeText = 13
	gmemMoveable  = 0x0002
)

type launcher struct {
	mu        sync.Mutex
	server    *exec.Cmd
	url       string
	dataDir   string
	startedAt time.Time
	opened    bool
	logFile   *os.File

	statusItem *systray.MenuItem
	openItem   *systray.MenuItem
	copyItem   *systray.MenuItem
}

func main() {
	systray.Run(onReady, onExit)
}

func onReady() {
	systray.SetIcon(iconICO)
	systray.SetTooltip("Better Herdr " + version)
	systray.SetTitle("Better Herdr")

	l := &launcher{}
	activeLauncher = l
	l.statusItem = systray.AddMenuItem("启动中…", "")
	l.statusItem.Disable()
	versionItem := systray.AddMenuItem("版本 "+version, "")
	versionItem.Disable()
	systray.AddSeparator()
	l.openItem = systray.AddMenuItem("打开工作台", "在默认浏览器中打开工作台")
	l.copyItem = systray.AddMenuItem("复制访问地址", "复制带令牌的访问地址")
	l.openItem.Disable()
	l.copyItem.Disable()
	openData := systray.AddMenuItem("打开数据目录", "")
	systray.AddSeparator()
	quit := systray.AddMenuItem("退出 Better Herdr", "")

	go l.handleOpen(l.openItem)
	go l.handleCopy(l.copyItem)
	go l.handleOpenData(openData)
	go func() {
		<-quit.ClickedCh
		systray.Quit()
	}()
	go l.startServer()
}

func onExit() {
	// systray.Quit() already stopped the menu; the server must not outlive it.
	if active := activeLauncher; active != nil {
		active.stopServer()
	}
}

// activeLauncher is set once onReady builds the menu so onExit can find it.
var activeLauncher *launcher

func (l *launcher) startServer() {
	executable, err := os.Executable()
	if err != nil {
		l.setStatus("无法定位程序：" + err.Error())
		return
	}
	serverPath := filepath.Join(filepath.Dir(executable), "better-herdr-server.exe")
	if !fileExists(serverPath) {
		l.setStatus("缺少 better-herdr-server.exe")
		l.appendLog(fmt.Sprintf("缺少 %s\n", serverPath))
		return
	}

	home, err := os.UserHomeDir()
	if err != nil {
		l.setStatus("无法定位用户目录")
		return
	}
	dataDir := resolveDataDir(os.Getenv, home)
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		l.setStatus("无法创建数据目录：" + err.Error())
		return
	}
	// A stale port file would make the menu open the previous instance.
	_ = os.Remove(filepath.Join(dataDir, "port"))
	l.startedAt = time.Now()

	command := exec.Command(serverPath)
	command.Dir = home
	command.Env = append(os.Environ(), "BETTER_HERDR_NO_OPEN=1")
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
	if logFile := openLogFile(dataDir); logFile != nil {
		l.logFile = logFile
		command.Stdout = logFile
		command.Stderr = logFile
	}
	if err := command.Start(); err != nil {
		l.setStatus("启动失败：" + err.Error())
		l.appendLog(fmt.Sprintf("启动失败：%v\n", err))
		return
	}

	l.mu.Lock()
	l.server = command
	l.dataDir = dataDir
	l.mu.Unlock()

	go func() {
		err := command.Wait()
		code := 0
		if exit, ok := err.(*exec.ExitError); ok {
			code = exit.ExitCode()
		}
		l.mu.Lock()
		if l.server == command {
			l.server = nil
			l.url = ""
		}
		l.mu.Unlock()
		l.openItem.Disable()
		l.copyItem.Disable()
		l.setStatus(fmt.Sprintf("已停止（退出码 %d）", code))
		systray.SetTooltip("Better Herdr " + version + " · 已停止")
	}()

	l.poll(dataDir)
}

// poll watches the files the server writes instead of its stdout: a GUI child
// has no console, and the port may walk past an occupied 5525.
func (l *launcher) poll(dataDir string) {
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for range ticker.C {
		l.mu.Lock()
		running := l.server != nil
		l.mu.Unlock()
		if !running {
			return
		}
		url, ok := accessURL(dataDir, l.startedAt)
		if !ok {
			continue
		}
		l.mu.Lock()
		changed := l.url != url
		l.url = url
		shouldOpen := !l.opened
		l.opened = true
		l.mu.Unlock()
		if changed {
			base := url
			if index := strings.Index(base, "/#"); index >= 0 {
				base = base[:index]
			}
			l.openItem.Enable()
			l.copyItem.Enable()
			l.setStatus("运行中（" + base + "）")
			systray.SetTooltip("Better Herdr " + version + " · " + base)
		}
		if shouldOpen && os.Getenv("BETTER_HERDR_NO_OPEN") == "" {
			_ = shellOpen(url)
		}
	}
}

func (l *launcher) handleOpen(item *systray.MenuItem) {
	for range item.ClickedCh {
		l.mu.Lock()
		url := l.url
		l.mu.Unlock()
		if url != "" {
			_ = shellOpen(url)
		}
	}
}

func (l *launcher) handleCopy(item *systray.MenuItem) {
	for range item.ClickedCh {
		l.mu.Lock()
		url := l.url
		l.mu.Unlock()
		if url != "" {
			_ = copyToClipboard(url)
		}
	}
}

func (l *launcher) handleOpenData(item *systray.MenuItem) {
	for range item.ClickedCh {
		l.mu.Lock()
		dir := l.dataDir
		l.mu.Unlock()
		if dir != "" {
			_ = shellOpen(dir)
		}
	}
}

func (l *launcher) setStatus(text string) {
	l.statusItem.SetTitle(text)
}

func (l *launcher) stopServer() {
	l.mu.Lock()
	command := l.server
	l.server = nil
	l.mu.Unlock()
	if command != nil && command.Process != nil {
		_ = command.Process.Kill()
	}
	if l.logFile != nil {
		_ = l.logFile.Close()
		l.logFile = nil
	}
}

func openLogFile(dataDir string) *os.File {
	dir := os.Getenv("LOCALAPPDATA")
	if dir == "" {
		dir = dataDir
	} else {
		dir = filepath.Join(dir, "Better Herdr")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil
	}
	file, err := os.OpenFile(filepath.Join(dir, "launcher.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil
	}
	return file
}

func (l *launcher) appendLog(text string) {
	if l.logFile == nil {
		return
	}
	_, _ = l.logFile.WriteString(time.Now().Format(time.RFC3339) + " " + text)
}

func shellOpen(target string) error {
	verb, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	file, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, verb, file, nil, nil, swShownormal)
}

func copyToClipboard(text string) error {
	utf16, err := windows.UTF16FromString(text)
	if err != nil {
		return err
	}
	handle, _, _ := procGlobalAlloc.Call(gmemMoveable, uintptr(len(utf16)*2))
	if handle == 0 {
		return fmt.Errorf("GlobalAlloc failed")
	}
	pointer, _, _ := procGlobalLock.Call(handle)
	if pointer == 0 {
		procGlobalFree.Call(handle)
		return fmt.Errorf("GlobalLock failed")
	}
	// Copy through the Win32 memory API: converting the uintptr that
	// GlobalLock returns into an unsafe.Pointer would be unchecked Go memory.
	procRtlMoveMemory.Call(pointer, uintptr(unsafe.Pointer(&utf16[0])), uintptr(len(utf16))*2)
	procGlobalUnlock.Call(handle)

	opened, _, openErr := procOpenClipboard.Call(0)
	if opened == 0 {
		procGlobalFree.Call(handle)
		return openErr
	}
	defer procCloseClipboard.Call()
	procEmptyClipboard.Call()
	if stored, _, setErr := procSetClipboardData.Call(cfUnicodeText, handle); stored == 0 {
		procGlobalFree.Call(handle)
		return setErr
	}
	// The clipboard owns the block now; freeing it would corrupt the data.
	return nil
}
