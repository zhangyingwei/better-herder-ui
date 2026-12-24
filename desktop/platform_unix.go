//go:build !windows

package main

import (
	"os/exec"
	"syscall"
)

func configureServerCommand(cmd *exec.Cmd) {}

// stopServerProcess asks the server to exit with SIGTERM, then kills it when
// it has not exited within shutdownGrace, waiting a bounded time after the
// kill so the port and files are released before an update relaunch.
func stopServerProcess(cmd *exec.Cmd, done <-chan struct{}) {
	if cmd == nil || cmd.Process == nil || processDone(done) {
		return
	}
	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		_ = cmd.Process.Kill()
		waitDone(done, killWait)
		return
	}
	if waitDone(done, shutdownGrace) {
		return
	}
	_ = cmd.Process.Kill()
	waitDone(done, killWait)
}
