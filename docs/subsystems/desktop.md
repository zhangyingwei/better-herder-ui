# 桌面壳与在线更新

## 职责与边界

`desktop/` 是 Better Herdr 的桌面外壳：一个无窗口的 Go + [mygo](https://github.com/egoist/mygo) 后台应用，在 macOS 上显示菜单栏图标，在 Windows 和 Linux 上显示托盘图标；负责启动随包发布的服务端 `bin/better-herdr-server`、发现本机访问地址并打开默认浏览器、在退出时停止服务端，以及通过 mygo 的更新插件在线更新整个应用。

不负责工作台 UI、Herdr 数据投影或服务端的 HTTP/WebSocket 业务；那些仍由 Bun 服务端（`server/`）提供。裸二进制（`better-herdr-*`，可通过 `npm run build:binary:all` 单独构建）和 Node/源码运行方式不经过桌面壳，也不支持应用内更新，不随桌面 Release 发布。

## 核心文件

- 桌面壳入口：`desktop/main.go`（mygo 生命周期与插件接入、`buildMenu`）。
- 启动器逻辑：`desktop/launcher.go`（`resolveDataDir`、`accessURL`、`menuSpec`、`tooltipText`、`loginShellPath`、`launcherLogPath`、`startServer`、`launcher`）。
- 平台进程控制：`desktop/platform_unix.go`、`desktop/platform_windows.go`（隐藏窗口与退出/停止等待）。
- Windows 运行时副本：`desktop/runtime_copy.go`（`prepareServerExecutable`、`atomicCopyFile`、`cleanupOldVersions`）。
- 配置与资源：`desktop/mygo.json`、`desktop/resources/icon.png`、`desktop/resources/tray.png`；平台服务端二进制由构建脚本生成到 `desktop/resources/<platform>/bin/`（不提交）。
- 构建与发布：`scripts/build-desktop.mjs`、`scripts/release.mjs`、`scripts/build-binary.mjs`。
- 服务端 `.app` 布局适配：`server/app-bundle.ts`（`appMigrationSource`、`isAppBundleExecutable`、`shouldOpenBrowser`）、`server/bin.ts`。

## 应用生命周期

- 模块 `better-herdr/desktop`（Go 1.27.3），固定 `github.com/egoist/mygo v1.0.0-beta.15`，通过 `go tool mygo` 构建（`desktop/go.mod` 的 `tool` 指令）。
- `mygo.json` 配置：`name`/`slug` 为 `Better Herdr`/`better-herdr`，`identifier` 为 `dev.better-herdr.app`，`macos.infoPlist.LSUIElement=true`，`linux.webview=false`、`linux.formats=[]`；更新源为 `updates.github="zhangyingwei/better-herder-ui"`、`updates.changelog="../CHANGELOG.md"`（相对 `desktop/` 指向仓库根）与编译进应用的 `updates.publicKey`。
- 启动顺序：`RequestSingleInstanceLock`（第二实例通过 `OnSecondInstance` 打开已有工作台）→ `mygo.Use(updater.New(updater.Options{Language:"zh-Hans", DisableAutomaticChecks:true}))` → 注册空 `OnWindowAllClosed`（关闭更新窗口不退出托盘应用）→ macOS `SetActivationPolicy(ActivationPolicyAccessory)` → `OnWillQuit`/`OnQuit` 停止服务端 → `WhenReady` 创建托盘并启动服务端，随后调用 `mygo.Updater.ConfirmStart()`。
- `ConfirmStart()` 是无窗口托盘应用确认“更新后首次启动成功”的必要调用：否则 mygo 会一直保留上一版本备份，并在强杀/崩溃/断电后的下次启动时静默回滚且永久跳过该版本（`mygo-rolled-back`）。
- 版本号取 `mygo.App.Version()`（构建时由 `-version` 注入），用于菜单「版本 <version>」与 Windows/Linux tooltip；不在源码硬编码。
- 更新只通过菜单「检查更新…」触发 `updater.CheckForUpdates()`，不做后台自动检查；更新窗口为 mygo 原生中文界面，由插件负责检查、显示发布说明、下载、Ed25519 签名校验、替换和重启提示。插件窗口仍显示自动下载勾选框（mygo 插件行为），但后台检查已禁用，不会自动安装。

## 数据目录、服务端与日志

- `resolveDataDir`：`BETTER_HERDR_DATA` 去首尾空白；绝对路径直接使用，相对路径相对用户主目录；未设置或空白时为 `<home>/.better-herdr`；启动时以 0700 创建。启动服务端时通过 `buildServerEnv` 把规范化后的绝对数据目录写回子进程的 `BETTER_HERDR_DATA`，保证壳与服务端使用同一目录（避免空白/相对路径解析差异）。
- 服务端资源路径：`mygo.App.Path(mygo.PathResources)/bin/better-herdr-server`（Windows 为 `.exe`）。
- Windows 使用 `prepareServerExecutable` 的运行时副本：把资源中的 `bin/better-herdr-server.exe` 复制到 `<dataDir>/bin/<version>/better-herdr-server.exe`，并把源文件 ModTime 同步到副本；仅当大小与 ModTime 都一致时复用，否则经临时文件 + rename 原子替换；清理其他版本目录（尽力而为），并从该副本启动。复制失败时记录日志并回退到资源路径。这样 mygo 更新替换应用目录文件时不会与运行中的 Bun 可执行文件冲突；Unix 直接运行资源路径。
- 启动服务端：工作目录为用户主目录；继承当前环境并覆盖 `BETTER_HERDR_NO_OPEN=1`；macOS 通过登录 shell（`SHELL` 或 `/bin/zsh`，`-ilc env`，6 秒超时，取第一条非空 `PATH=`，任何失败保留原 `PATH`）补充 PATH；Windows/Linux 继承原 PATH。
- 日志文件（追加写入，服务端 stdout/stderr 写入同一文件）：macOS `~/Library/Logs/Better Herdr.log`；Windows `%LOCALAPPDATA%\Better Herdr\launcher.log`（`LOCALAPPDATA` 为空时回退数据目录）；Linux `$XDG_STATE_HOME/better-herdr/launcher.log`（为空或相对路径时回退 `~/.local/state/better-herdr/launcher.log`）。
- 启动前删除旧 `dataDir/port`，之后记录 `startedAt`；`port` 文件 mtime 早于 `startedAt` 时视为过期。
- 缺失/失败状态：macOS/Linux 缺少资源可执行文件显示「缺少服务程序」，Windows 显示「缺少 better-herdr-server.exe」；启动失败显示「启动失败：<error>」；数据目录/主目录异常显示对应中文状态并尽量写日志。

## 访问地址与自动打开

- `accessURL` 每 500ms 轮询：读取 `dataDir/port`（mtime 不早于 `startedAt`、1..65535 整数）与 `access-token`（去空白非空）；`tls/server.crt` 与 `tls/server.key` 都存在时用 `https`，否则 `http`；生成 `scheme://127.0.0.1:<port>/#token=<token>`。
- 地址变化时更新状态「运行中（<scheme>://127.0.0.1:<port>）」、tooltip 与菜单；每次启动只在首次拿到有效地址时尝试打开浏览器一次，且仅当自身环境 `BETTER_HERDR_NO_OPEN` 为空（非空即视为禁用）。打开失败不崩溃。
- 服务端退出后清空地址并禁用「打开工作台」「复制访问地址」，状态变为「已停止（退出码 N）」。
- tooltip：macOS 固定 `Better Herdr`；Windows/Linux 初始 `Better Herdr <version>`，运行中 `Better Herdr <version> · <base>`，停止 `Better Herdr <version> · 已停止`（`base` 去掉 `/#...`）。

## 菜单

`menuSpec(goos, state)` 是平台无关的菜单规格，状态变化后通过 `Tray.SetMenu` 重建（mygo beta.15 没有 `OnMenuWillOpen`），各项使用稳定 ID。

- macOS：状态行（禁用）→「版本 <version>」（禁用）→ 分隔 →「打开工作台」（`CmdOrCtrl+O`，无地址时禁用）→「复制访问地址」（`CmdOrCtrl+C`，无地址时禁用）→ 分隔 →「检查更新…」（始终启用）→ 分隔 →「退出 Better Herdr」（`CmdOrCtrl+Q`）。
- Windows 与 Linux：状态行 →「版本 <version>」→ 分隔 →「打开工作台」→「复制访问地址」→「打开数据目录」→ 分隔 →「检查更新…」→ 分隔 →「退出 Better Herdr」；不显示快捷键。
- 回调：工作台用 `mygo.Shell.OpenExternal(url)` 打开带令牌地址；复制用 `mygo.Clipboard.WriteText(url)`；打开数据目录用 `mygo.Shell.OpenPath(dataDir)`；退出用 `mygo.App.Quit()`；检查更新调用 `updater.CheckForUpdates()`。检查更新在服务端未运行或异常时仍可用。

## 退出与更新替换

- `OnWillQuit` 与 `OnQuit` 都会停止服务端（幂等）：Unix 先发 `SIGTERM`，等待 3 秒后 `Kill` 再最多等 2 秒；Windows 直接 `Kill` 并最多等 3 秒。等待保证端口释放后再进入更新重启，不会留下孤儿服务端进程。
- 更新文件由 `mygo build` 按平台生成：`update-<target>.json`（Ed25519 签名清单，含版本、发布说明、归档 URL/大小/签名与可选 `deltas`）和 `better-herdr-<version>-<target>.tar.gz`（macOS 更新归档内是整个 `.app`；Windows/Linux 是应用目录文件）。归档包含壳与 `bin/better-herdr-server`，因此一次更新同时替换壳和服务端。
- macOS 上 mygo 在应用退出后替换整个应用包；Windows/Linux 替换应用目录文件并用 `.mygo-files` 清理旧版本文件。更新后旧服务端退出，新壳从更新后的资源启动新服务端；`update-<target>.json` 的 `notes` 来自 `updates.changelog` 指向的 `CHANGELOG.md` 中 `## <version>` 章节。
- 更新源是公开仓库 `zhangyingwei/better-herder-ui` 的 `v<version>` Release；清单与归档必须随每个 Release 一起发布并保留历史版本（供后续生成 `.delta`）。从终端带自定义 `BETTER_HERDR_DATA`/`PORT` 环境变量启动并在线更新时，macOS 由 LaunchServices 重启不会继承这些终端环境变量（正常从 Finder 或应用入口启动不受影响）。

## 构建、签名与发布

- `scripts/build-desktop.mjs`：先 `npm run build`（把解析出的完整版本通过 `BETTER_HERDR_BUILD_VERSION` 传给 `scripts/build-server.mjs`，使 `--version` 覆盖同时作用于服务端 `__BH_VERSION__`）并用 `scripts/build-binary.mjs` 编译所需 Bun 服务端二进制，复制到 `desktop/resources/<mygo-target>/bin/`（`darwin-x64 → darwin-amd64` 等命名映射）；随后在 `desktop/` 执行 `go tool mygo build -platform ... -version <version>`（默认取 `package.json` 版本，`--version` 可覆盖）`-o build -skip-build-command`。macOS 加 `-skip-dmg`（继续以 zip 分发），Windows 生成 NSIS 安装包，Linux 只生成 tar.gz。
- mygo 平台与产物：`darwin/universal` → `Better Herdr.app`、`better-herdr-<ver>-darwin-universal.tar.gz`、`update-darwin-universal.json`、`install.sh`；`windows/amd64|arm64` → 应用目录、`better-herdr-setup-<ver>-amd64|arm64.exe`、tar.gz、清单；`linux/amd64|arm64` → 应用文件、tar.gz、清单、`install.sh`。macOS 通用应用由 mygo 把 `darwin-arm64`/`darwin-amd64` 下的 Bun 服务端合并为通用 Mach-O。
- `build-desktop.mjs` 把产物收集到 `release/`：macOS 复制 `Better Herdr.app` 并 `ditto --norsrc --noextattr` 打 `Better-Herdr-<version>-universal.zip`；Windows 保留 NSIS 安装包（不再打便携 zip）；Linux 收集 tar.gz；三者统一收集清单、归档、delta 与 `install.sh`。`build:app`/`build:windows` 构建对应平台；`build:all`（`--all`）构建全部桌面平台；构建中间产物通过 `scripts/build-binary.mjs --out-dir` 放在 `desktop/build/.bun-binaries` 并清理，不进入 `release/`。`build-binary.mjs` 的默认输出目录仍是 `release/`，保留给显式构建裸二进制的 `build:binary`/`build:binary:all` 使用。
- 更新签名私钥：`MYGO_UPDATER_PRIVATE_KEY` 优先，否则读取 `~/.config/better-herdr/mygo-update.key`（权限应为 0600，位于仓库外）。无密钥可构建应用但不产生更新文件并给出警告；`scripts/release.mjs` 非 `--skip-build` 时强制要求密钥，并在上传前用 `desktop/mygo.json` 的公钥对 5 份清单对应的归档与 delta 做真实 Ed25519 验签：`signature`（v1，SHA-256 摘要）与 `signature2`（v2 statement，包含 `app`、`kind`、`target`、`version`、`from`、`sha256` 字段）必须同时存在并校验通过，同时校验清单版本、归档 URL（`https://github.com/<owner>/<repo>/releases/download/v<version>/<archive>`）、大小与 delta 签名/存在性。
- `scripts/release.mjs` 保留 `--dry-run`、`--skip-build`、`--draft`、`--allow-dirty`、`--version`、`--tag`、`--notes-file`；构建时把 `--version` 透传给 `build-desktop.mjs`，`--tag` 必须与 `v<version>` 一致；发布资产固定为 14 个：5 组 `update-<target>.json` + `better-herdr-<version>-<target>.tar.gz`、macOS `Better-Herdr-<version>-universal.zip`、Windows 两个 NSIS 安装包与 `install.sh`（不再发布 8 个裸二进制、Windows 便携 zip、`install.ps1` 和 `SHA256SUMS`；`build-desktop` 清理 `release/` 中这些旧类别资产）。

## macOS 应用包迁移布局

- `server/app-bundle.ts` 的 `appMigrationSource` 仅在 macOS 把 `.app` 内可执行文件映射到项目根 `.better-herdr`：旧布局 `Contents/MacOS/<exe>` 向上 4 级，新 mygo 布局 `Contents/Resources/bin/<exe>` 向上 5 级；两者在 `release/` 下都解析为仓库根 `.better-herdr`。非绝对路径、非 `.app`、根目录 bundle、`..` 穿越与结果落在 bundle 内均返回 `undefined`。
- `shouldOpenBrowser` 在 macOS 识别两种 `.app` 布局并保留裸二进制 `--open` 行为；桌面壳总是给服务端设置 `BETTER_HERDR_NO_OPEN=1`，由桌面壳负责打开浏览器一次。

## 验证

```sh
cd desktop && go vet ./... && go test -count=1 ./...
GOOS=windows go build ./...
GOOS=linux go build ./...
npm run check && npm run lint && npm test && npm run build
npm run build:app
node scripts/release.mjs --dry-run --skip-build --allow-dirty
```

`desktop/main_test.go`、`desktop/launcher_test.go`、`desktop/login_shell_test.go`、`desktop/runtime_copy_test.go` 覆盖启动顺序与更新确认、数据目录、访问地址、三平台菜单规格、tooltip/状态、登录 shell PATH 与 Windows 运行时复制；`server/app-bundle.test.ts` 覆盖新旧 `.app` 布局迁移与浏览器打开判定。
