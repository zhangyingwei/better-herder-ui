//go:build windows

package main

import (
	"os/exec"
	"syscall"
)

const (
	createNoWindow = 0x08000000
)

func configureServerCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
}

// stopServerProcess ends the server and waits a bounded time for it to exit,
// so the port and files are released before an update relaunch.
func stopServerProcess(cmd *exec.Cmd, done <-chan struct{}) {
	if cmd == nil || cmd.Process == nil || processDone(done) {
		return
	}
	_ = cmd.Process.Kill()
	waitDone(done, shutdownGrace)
}
