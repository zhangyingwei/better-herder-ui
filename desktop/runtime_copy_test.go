package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPrepareServerExecutableUnixUsesResources(t *testing.T) {
	for _, goos := range []string{"darwin", "linux"} {
		t.Run(goos, func(t *testing.T) {
			resources := t.TempDir()
			resourceExe := serverResourcePath(goos, resources)
			writeTestFile(t, resourceExe, "resource-server")
			dataDir := t.TempDir()

			got, err := prepareServerExecutable(goos, resources, dataDir, "1.0.20", nil)
			if err != nil {
				t.Fatalf("prepareServerExecutable() error = %v, want nil", err)
			}
			want := filepath.Join(resources, "bin", "better-herdr-server")
			if got != want {
				t.Fatalf("prepareServerExecutable() = %q, want %q", got, want)
			}
			if _, err := os.Stat(filepath.Join(dataDir, "bin")); !os.IsNotExist(err) {
				t.Fatalf("unix copy should not create dataDir/bin, stat err = %v", err)
			}
		})
	}
}

func TestPrepareServerExecutableWindowsFirstCopy(t *testing.T) {
	resources := t.TempDir()
	resourceExe := serverResourcePath("windows", resources)
	writeTestFile(t, resourceExe, "new-server-binary")
	sourceTime := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	if err := os.Chtimes(resourceExe, sourceTime, sourceTime); err != nil {
		t.Fatalf("set source modtime: %v", err)
	}
	dataDir := t.TempDir()

	got, err := prepareServerExecutable("windows", resources, dataDir, "1.0.20", nil)
	if err != nil {
		t.Fatalf("prepareServerExecutable() error = %v, want nil", err)
	}
	want := filepath.Join(dataDir, "bin", "1.0.20", "better-herdr-server.exe")
	if got != want {
		t.Fatalf("prepareServerExecutable() = %q, want %q", got, want)
	}
	content, err := os.ReadFile(got)
	if err != nil {
		t.Fatalf("read runtime copy: %v", err)
	}
	if string(content) != "new-server-binary" {
		t.Fatalf("runtime copy = %q, want %q", content, "new-server-binary")
	}
	entries, err := os.ReadDir(filepath.Dir(got))
	if err != nil {
		t.Fatalf("read version dir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "better-herdr-server.exe" {
		t.Fatalf("version dir entries = %v, want only the executable", entryNames(entries))
	}
	info, err := os.Stat(got)
	if err != nil {
		t.Fatalf("stat runtime copy: %v", err)
	}
	if !info.ModTime().Equal(sourceTime) {
		t.Fatalf("runtime copy modtime = %v, want source modtime %v", info.ModTime(), sourceTime)
	}
}

func TestPrepareServerExecutableWindowsReusesSameSizeAndModTime(t *testing.T) {
	resources := t.TempDir()
	resourceExe := serverResourcePath("windows", resources)
	writeTestFile(t, resourceExe, "new-server-binary")
	sourceTime := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	if err := os.Chtimes(resourceExe, sourceTime, sourceTime); err != nil {
		t.Fatalf("set source modtime: %v", err)
	}
	dataDir := t.TempDir()
	target := filepath.Join(dataDir, "bin", "1.0.20", "better-herdr-server.exe")
	writeTestFile(t, target, "old-server-binary")
	if err := os.Chtimes(target, sourceTime, sourceTime); err != nil {
		t.Fatalf("set target modtime: %v", err)
	}

	copyCalls := 0
	got, err := prepareServerExecutable("windows", resources, dataDir, "1.0.20", func(src, dst string) error {
		copyCalls++
		return errors.New("should reuse matching runtime copy")
	})
	if err != nil {
		t.Fatalf("prepareServerExecutable() error = %v, want nil", err)
	}
	if copyCalls != 0 {
		t.Fatalf("copy calls = %d, want 0 for matching size and modtime", copyCalls)
	}
	if got != target {
		t.Fatalf("prepareServerExecutable() = %q, want %q", got, target)
	}
	content, err := os.ReadFile(target)
	if err != nil {
		t.Fatalf("read existing runtime copy: %v", err)
	}
	if string(content) != "old-server-binary" {
		t.Fatalf("runtime copy = %q, want existing same-size copy reused", content)
	}
}

func TestPrepareServerExecutableWindowsReplacesSameSizeWithDifferentModTime(t *testing.T) {
	resources := t.TempDir()
	resourceExe := serverResourcePath("windows", resources)
	writeTestFile(t, resourceExe, "new-server-binary")
	sourceTime := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	if err := os.Chtimes(resourceExe, sourceTime, sourceTime); err != nil {
		t.Fatalf("set source modtime: %v", err)
	}
	dataDir := t.TempDir()
	target := filepath.Join(dataDir, "bin", "1.0.20", "better-herdr-server.exe")
	writeTestFile(t, target, "old-server-binary")
	if err := os.Chtimes(target, sourceTime.Add(time.Minute), sourceTime.Add(time.Minute)); err != nil {
		t.Fatalf("set target modtime: %v", err)
	}

	got, err := prepareServerExecutable("windows", resources, dataDir, "1.0.20", nil)
	if err != nil {
		t.Fatalf("prepareServerExecutable() error = %v, want nil", err)
	}
	if got != target {
		t.Fatalf("prepareServerExecutable() = %q, want %q", got, target)
	}
	content, err := os.ReadFile(target)
	if err != nil {
		t.Fatalf("read replaced runtime copy: %v", err)
	}
	if string(content) != "new-server-binary" {
		t.Fatalf("runtime copy = %q, want replacement for newer source", content)
	}
	info, err := os.Stat(target)
	if err != nil {
		t.Fatalf("stat replaced runtime copy: %v", err)
	}
	if !info.ModTime().Equal(sourceTime) {
		t.Fatalf("runtime copy modtime = %v, want source modtime %v", info.ModTime(), sourceTime)
	}
}

func TestPrepareServerExecutableWindowsSyncsModTimeWithInjectedCopier(t *testing.T) {
	resources := t.TempDir()
	resourceExe := serverResourcePath("windows", resources)
	writeTestFile(t, resourceExe, "new-server-binary")
	sourceTime := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	if err := os.Chtimes(resourceExe, sourceTime, sourceTime); err != nil {
		t.Fatalf("set source modtime: %v", err)
	}
	dataDir := t.TempDir()
	target := filepath.Join(dataDir, "bin", "1.0.20", "better-herdr-server.exe")

	copyCalls := 0
	copier := func(src, dst string) error {
		copyCalls++
		data, err := os.ReadFile(src)
		if err != nil {
			return err
		}
		return os.WriteFile(dst, data, 0o644)
	}
	if _, err := prepareServerExecutable("windows", resources, dataDir, "1.0.20", copier); err != nil {
		t.Fatalf("first prepareServerExecutable() error = %v, want nil", err)
	}
	if copyCalls != 1 {
		t.Fatalf("copy calls = %d, want 1", copyCalls)
	}
	info, err := os.Stat(target)
	if err != nil {
		t.Fatalf("stat runtime copy: %v", err)
	}
	if !info.ModTime().Equal(sourceTime) {
		t.Fatalf("runtime copy modtime = %v, want source modtime %v after injected copy", info.ModTime(), sourceTime)
	}

	if _, err := prepareServerExecutable("windows", resources, dataDir, "1.0.20", copier); err != nil {
		t.Fatalf("second prepareServerExecutable() error = %v, want nil", err)
	}
	if copyCalls != 1 {
		t.Fatalf("copy calls after second launch = %d, want reused copy", copyCalls)
	}
}

func TestPrepareServerExecutableWindowsReplacesDifferentContent(t *testing.T) {
	resources := t.TempDir()
	writeTestFile(t, serverResourcePath("windows", resources), "new-server-binary")
	dataDir := t.TempDir()
	target := filepath.Join(dataDir, "bin", "1.0.20", "better-herdr-server.exe")
	writeTestFile(t, target, "short")

	got, err := prepareServerExecutable("windows", resources, dataDir, "1.0.20", nil)
	if err != nil {
		t.Fatalf("prepareServerExecutable() error = %v, want nil", err)
	}
	if got != target {
		t.Fatalf("prepareServerExecutable() = %q, want %q", got, target)
	}
	content, err := os.ReadFile(target)
	if err != nil {
		t.Fatalf("read replaced runtime copy: %v", err)
	}
	if string(content) != "new-server-binary" {
		t.Fatalf("runtime copy = %q, want %q", content, "new-server-binary")
	}
	entries, err := os.ReadDir(filepath.Dir(target))
	if err != nil {
		t.Fatalf("read version dir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "better-herdr-server.exe" {
		t.Fatalf("version dir entries = %v, want no temporary files left", entryNames(entries))
	}
}

func TestPrepareServerExecutableWindowsCleansOldVersions(t *testing.T) {
	resources := t.TempDir()
	writeTestFile(t, serverResourcePath("windows", resources), "new-server-binary")
	dataDir := t.TempDir()
	binDir := filepath.Join(dataDir, "bin")
	writeTestFile(t, filepath.Join(binDir, "1.0.19", "better-herdr-server.exe"), "old")
	writeTestFile(t, filepath.Join(binDir, "1.0.18", "keep.txt"), "older")
	writeTestFile(t, filepath.Join(binDir, "not-a-version.txt"), "keep me")

	got, err := prepareServerExecutable("windows", resources, dataDir, "1.0.20", nil)
	if err != nil {
		t.Fatalf("prepareServerExecutable() error = %v, want nil", err)
	}
	if _, err := os.Stat(got); err != nil {
		t.Fatalf("current runtime copy missing: %v", err)
	}
	for _, old := range []string{"1.0.19", "1.0.18"} {
		if _, err := os.Stat(filepath.Join(binDir, old)); !os.IsNotExist(err) {
			t.Fatalf("old version dir %s still exists, stat err = %v", old, err)
		}
	}
	if _, err := os.Stat(filepath.Join(binDir, "not-a-version.txt")); err != nil {
		t.Fatalf("non-directory entry in bin dir should be preserved: %v", err)
	}
}

func TestPrepareServerExecutableWindowsFallsBackOnCopyFailure(t *testing.T) {
	resources := t.TempDir()
	resourceExe := serverResourcePath("windows", resources)
	writeTestFile(t, resourceExe, "new-server-binary")
	dataDir := t.TempDir()

	copyErr := errors.New("disk full")
	got, err := prepareServerExecutable("windows", resources, dataDir, "1.0.20", func(src, dst string) error {
		return copyErr
	})
	if !errors.Is(err, copyErr) {
		t.Fatalf("prepareServerExecutable() error = %v, want %v", err, copyErr)
	}
	if got != resourceExe {
		t.Fatalf("prepareServerExecutable() = %q, want fallback %q", got, resourceExe)
	}
	target := filepath.Join(dataDir, "bin", "1.0.20", "better-herdr-server.exe")
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatalf("failed copy should not leave target, stat err = %v", err)
	}
	if _, err := os.Stat(resourceExe); err != nil {
		t.Fatalf("resource executable missing after fallback: %v", err)
	}
}

func TestPrepareServerExecutableWindowsMissingSourceFallsBack(t *testing.T) {
	resources := t.TempDir()
	resourceExe := serverResourcePath("windows", resources)
	dataDir := t.TempDir()

	got, err := prepareServerExecutable("windows", resources, dataDir, "1.0.20", nil)
	if err == nil {
		t.Fatalf("prepareServerExecutable() error = nil, want error for missing source")
	}
	if got != resourceExe {
		t.Fatalf("prepareServerExecutable() = %q, want fallback %q", got, resourceExe)
	}
}

func entryNames(entries []os.DirEntry) string {
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return strings.Join(names, ", ")
}
