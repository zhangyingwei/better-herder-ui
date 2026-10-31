package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// resolveDataDir mirrors the production layout of the server: an explicit
// BETTER_HERDR_DATA wins, otherwise state lives in the home directory. The
// launcher always runs with the home directory as its working directory, so a
// relative value resolves the same way it would in a terminal.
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
// The port file must be newer than startedAt so a file left behind by a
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
