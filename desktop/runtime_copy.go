package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// prepareServerExecutable chooses the bundled server executable to run.
//
// On Unix it is the resource path itself. On Windows an updater cannot
// replace a running Bun executable, so the server is copied to
// <dataDir>/bin/<version>/better-herdr-server.exe and run from there. A copy
// is reused only when it has the same size and modification time as the
// source; otherwise it is replaced atomically through a temporary file and
// rename, and the source modification time is copied to the target. Older
// version directories are removed on a best-effort basis. Any failure returns
// the resource path so the caller can log the error and still start the
// server.
func prepareServerExecutable(goos, resourcesDir, dataDir, version string, copyFile func(src, dst string) error) (string, error) {
	resourceExe := serverResourcePath(goos, resourcesDir)
	if goos != "windows" {
		return resourceExe, nil
	}
	if strings.TrimSpace(version) == "" {
		return resourceExe, errors.New("缺少版本号，无法准备运行时副本")
	}
	sourceInfo, err := os.Stat(resourceExe)
	if err != nil {
		return resourceExe, err
	}
	if sourceInfo.IsDir() {
		return resourceExe, fmt.Errorf("%s 是目录", resourceExe)
	}

	binDir := filepath.Join(dataDir, "bin")
	versionDir := filepath.Join(binDir, version)
	if err := os.MkdirAll(versionDir, 0o755); err != nil {
		return resourceExe, err
	}
	target := filepath.Join(versionDir, "better-herdr-server.exe")

	reuse := false
	if info, err := os.Stat(target); err == nil && !info.IsDir() &&
		info.Size() == sourceInfo.Size() && info.ModTime().Equal(sourceInfo.ModTime()) {
		reuse = true
	}
	if !reuse {
		if copyFile == nil {
			copyFile = atomicCopyFile
		}
		if err := copyFile(resourceExe, target); err != nil {
			return resourceExe, err
		}
		// The size can match a rebuilt binary; the source modification time
		// tells a stale copy apart on the next launch. Apply it even when a
		// test or caller injects its own copier.
		if err := os.Chtimes(target, sourceInfo.ModTime(), sourceInfo.ModTime()); err != nil {
			return resourceExe, fmt.Errorf("同步运行时副本时间失败：%w", err)
		}
	}
	cleanupOldVersions(binDir, version)
	return target, nil
}

func atomicCopyFile(src, dst string) (err error) {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	tmp, err := os.CreateTemp(filepath.Dir(dst), ".better-herdr-server-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer func() {
		if err != nil {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err = io.Copy(tmp, in); err != nil {
		_ = tmp.Close()
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	if err = os.Rename(tmpName, dst); err != nil {
		return err
	}
	return nil
}

func cleanupOldVersions(binDir, current string) {
	entries, err := os.ReadDir(binDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() || entry.Name() == current {
			continue
		}
		_ = os.RemoveAll(filepath.Join(binDir, entry.Name()))
	}
}
