import Cocoa

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var server: Process?
    private var serverURL: URL?
    private var status = "启动中…"
    private var pollTimer: Timer?
    private var startedAt = Date()
    private var opened = false
    // The app bundle owns the version; a bare executable has no Info.plist.
    private let appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "未知"
    private let logURL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Logs/Better Herdr.log")

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            button.image = statusBarImage()
            button.toolTip = "Better Herdr"
        }
        let menu = NSMenu()
        menu.delegate = self
        statusItem.menu = menu
        startServer()
    }

    /**
     * Use the app's own artwork so the status item is recognisable instead of a
     * generic system symbol. AppKit picks the right representation from the
     * multi-size icns; the colour version is intentional, not a template.
     */
    private func statusBarImage() -> NSImage? {
        if let url = Bundle.main.url(forResource: "AppIcon", withExtension: "icns"),
           let image = NSImage(contentsOf: url) {
            image.size = NSSize(width: 18, height: 18)
            image.isTemplate = false
            return image
        }
        let fallback = NSImage(systemSymbolName: "rectangle.on.rectangle", accessibilityDescription: "Better Herdr")
        fallback?.isTemplate = true
        return fallback
    }

    func applicationWillTerminate(_ notification: Notification) {
        pollTimer?.invalidate()
        stopServer()
    }

    private func startServer() {
        guard let executable = Bundle.main.url(forAuxiliaryExecutable: "better-herdr-server") else {
            status = "缺少服务程序"
            appendLog(Data("缺少 Contents/MacOS/better-herdr-server\n".utf8))
            return
        }
        let dataDir = resolvedDataDir()
        try? FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
        // A stale port file would make the menu open the previous instance.
        try? FileManager.default.removeItem(at: dataDir.appendingPathComponent("port"))
        startedAt = Date()

        let process = Process()
        process.executableURL = executable
        var environment = ProcessInfo.processInfo.environment
        environment["BETTER_HERDR_NO_OPEN"] = "1"
        if let path = loginShellPath() {
            environment["PATH"] = path
        }
        process.environment = environment
        process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        let stdout = Pipe()
        let stderr = Pipe()
        process.standardOutput = stdout
        process.standardError = stderr
        stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if !data.isEmpty { self?.appendLog(data) }
        }
        stderr.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if !data.isEmpty { self?.appendLog(data) }
        }
        process.terminationHandler = { [weak self] process in
            DispatchQueue.main.async {
                guard let self else { return }
                self.pollTimer?.invalidate()
                self.pollTimer = nil
                self.status = "已停止（退出码 \(process.terminationStatus)）"
                self.serverURL = nil
                self.server = nil
            }
        }
        do {
            try process.run()
            server = process
            startPolling()
        } catch {
            status = "启动失败：\(error.localizedDescription)"
            appendLog(Data("启动失败：\(error)\n".utf8))
        }
    }

    private func startPolling() {
        pollTimer?.invalidate()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            self?.refreshURL()
        }
    }

    /**
     * Finder launches a bundle with launchd's minimal PATH. Ask the user's
     * login shell for its environment so nvm, Homebrew and ~/.local/bin resolve
     * exactly as they do in a terminal. A stuck shell must not block the menu.
     */
    private func loginShellPath() -> String? {
        let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
        guard FileManager.default.isExecutableFile(atPath: shell) else { return nil }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: shell)
        // `env` works in zsh, bash and fish; reading $PATH directly is not portable.
        process.arguments = ["-ilc", "env"]
        process.standardError = FileHandle.nullDevice
        let pipe = Pipe()
        process.standardOutput = pipe
        do { try process.run() } catch { return nil }

        let semaphore = DispatchSemaphore(value: 0)
        var output = ""
        DispatchQueue.global().async {
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            output = String(data: data, encoding: .utf8) ?? ""
            semaphore.signal()
        }
        if semaphore.wait(timeout: .now() + 6) == .timedOut {
            process.terminate()
            _ = process.waitUntilExit()
            return nil
        }
        _ = process.waitUntilExit()
        for line in output.split(separator: "\n") where line.hasPrefix("PATH=") {
            let value = String(line.dropFirst("PATH=".count))
            if !value.isEmpty { return value }
        }
        return nil
    }

    private func resolvedDataDir() -> URL {
        let home = FileManager.default.homeDirectoryForCurrentUser
        if let value = ProcessInfo.processInfo.environment["BETTER_HERDR_DATA"], !value.isEmpty {
            return URL(fileURLWithPath: value, relativeTo: home).standardizedFileURL
        }
        return home.appendingPathComponent(".better-herdr")
    }

    /**
     * The service records the port it actually bound, which may be past an
     * occupied 5525. Reading the files here avoids depending on how the child
     * process buffers stdout when it is not attached to a terminal.
     */
    private func refreshURL() {
        guard server?.isRunning == true else { return }
        let dataDir = resolvedDataDir()
        let portFile = dataDir.appendingPathComponent("port")
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: portFile.path),
              let modified = attributes[.modificationDate] as? Date,
              modified >= startedAt,
              let text = try? String(contentsOf: portFile, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
              let port = Int(text), port >= 1, port <= 65_535 else { return }
        let tokenFile = dataDir.appendingPathComponent("access-token")
        guard let token = try? String(contentsOf: tokenFile, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
              !token.isEmpty else { return }
        let tls = FileManager.default.fileExists(atPath: dataDir.appendingPathComponent("tls/server.crt").path)
            && FileManager.default.fileExists(atPath: dataDir.appendingPathComponent("tls/server.key").path)
        let scheme = tls ? "https" : "http"
        guard let url = URL(string: "\(scheme)://127.0.0.1:\(port)/#token=\(token)") else { return }
        if serverURL?.absoluteString != url.absoluteString {
            serverURL = url
            status = "运行中（\(scheme)://127.0.0.1:\(port)）"
        }
        if !opened {
            opened = true
            if ProcessInfo.processInfo.environment["BETTER_HERDR_NO_OPEN"] == nil {
                NSWorkspace.shared.open(url)
            }
        }
    }

    private func appendLog(_ data: Data) {
        let directory = logURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        if let handle = try? FileHandle(forWritingTo: logURL) {
            handle.seekToEndOfFile()
            handle.write(data)
            try? handle.close()
        } else {
            try? data.write(to: logURL)
        }
    }

    private func stopServer() {
        guard let process = server, process.isRunning else { return }
        process.terminate()
        server = nil
    }

    @objc private func openWorkbench() {
        if let url = serverURL { NSWorkspace.shared.open(url) }
    }

    @objc private func copyAddress() {
        guard let url = serverURL else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.absoluteString, forType: .string)
    }

    @objc private func quitApp() {
        NSApp.terminate(nil)
    }
}

extension AppDelegate: NSMenuDelegate {
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let state = NSMenuItem(title: status, action: nil, keyEquivalent: "")
        state.isEnabled = false
        menu.addItem(state)
        let version = NSMenuItem(title: "版本 \(appVersion)", action: nil, keyEquivalent: "")
        version.isEnabled = false
        menu.addItem(version)
        menu.addItem(.separator())
        let open = NSMenuItem(title: "打开工作台", action: #selector(openWorkbench), keyEquivalent: "o")
        open.target = self
        open.isEnabled = serverURL != nil
        menu.addItem(open)
        let copy = NSMenuItem(title: "复制访问地址", action: #selector(copyAddress), keyEquivalent: "c")
        copy.target = self
        copy.isEnabled = serverURL != nil
        menu.addItem(copy)
        menu.addItem(.separator())
        let quit = NSMenuItem(title: "退出 Better Herdr", action: #selector(quitApp), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
