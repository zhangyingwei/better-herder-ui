# Better Herdr

Herdr 的 Web 工作台。项目、会话、Agent 和运行状态直接来自 Herdr，工作台不再建立独立的会话数据库或消息副本。原有 HTML 原型仅作为设计参考。

## 启动

需要正在运行的 Herdr，以及至少一种已在本机配置好的 Agent CLI。

### 开发

```sh
npm install
npm run dev        # API 服务，监听 4310
npm run dev:web    # Vite 前端，代理到 API
```

### 生产（Node）

```sh
npm install
npm run build
npm start
```

`npm start` 运行 `build/server.mjs`，不依赖 `tsx`，也不再从源码树加载模块。

### 单二进制

```sh
npm install
npm run build:binary
./release/better-herdr
```

二进制内嵌前端和 Playwright Node 端，数据目录默认 `~/.better-herdr`。首次从已有 `.better-herdr` 的项目目录启动时，会迁移访问令牌、TLS 证书、界面偏好与推送密钥；备份、QA 项目与日志留在原目录。

```sh
./release/better-herdr url              # 打印访问地址
./release/better-herdr --version
./release/better-herdr --help
```

需要独立使用的裸二进制（例如无图形环境或 CLI 场景）时运行：

```sh
npm run build:binary:all
```

会在 `release/` 下生成 `better-herdr-darwin-arm64`、`better-herdr-darwin-x64`、`better-herdr-linux-x64`、`better-herdr-linux-arm64`、两个 `-musl` 变体和两个 Windows `.exe`。这些裸二进制不经过桌面壳，也不随桌面 Release 发布。Bun 没有 32 位运行时，因此不提供 ia32/x86 32 位产物。Windows 版本默认连接 `%APPDATA%\herdr\herdr.sock` 对应的命名管道；命名会话或自定义 socket 时用 `BETTER_HERDR_SOCKET` 指向 `herdr status` 输出的 `socket`（裸路径会自动补 `\\.\pipe\` 前缀）。

桌面端（macOS、Windows、Linux）统一使用 Go + [mygo](https://github.com/egoist/mygo) 实现。`desktop/` 是一个无窗口的菜单栏/托盘应用，负责拉起同包发布的 Bun 服务端 `bin/better-herdr-server`、发现访问地址并打开默认浏览器，以及通过菜单在线更新。服务端二进制作为 mygo 平台资源（`desktop/resources/<platform>/bin/`）随壳一起打包、签名和更新；同一套桌面代码在 macOS 提供菜单栏应用，在 Windows 和 Linux 提供托盘应用，菜单项与旧版一致，并新增「检查更新…」。

桌面构建需要 Bun、Go 1.27+（模块固定使用 `go tool mygo` 1.0.0-beta.15）、macOS 的 `ditto`，以及生成 Windows 安装包用的 NSIS（`makensis`，macOS 可通过 `brew install makensis` 安装）。

macOS 打包成双击即用的应用：

```sh
npm run build:app
open "release/Better Herdr.app"
```

生成 Universal（Apple Silicon + Intel）的 `release/Better Herdr.app` 与 `release/Better-Herdr-<version>-universal.zip`。这是纯菜单栏应用（`LSUIElement`），不会出现在 Dock；启动后会打开默认浏览器，菜单栏图标里可以查看运行状态、版本号、打开工作台、复制访问地址、检查更新…和退出。应用默认只做 ad-hoc 签名，本机可直接运行；对外分发需要配置 mygo 的 `macos.signingIdentity` 和 Apple 公证。应用位于 `release/` 时，首次启动仍会自动迁移项目内 `.better-herdr`（兼容旧的 `Contents/MacOS` 布局与新的 `Contents/Resources/bin` 布局）；如果把 `.app` 移到其他位置，请先在项目目录运行一次命令行版本完成迁移。首次启动会在数据目录自动生成本机 CA 和 HTTPS 证书；其他设备通过设置页「文件与访问 → HTTPS 证书」下载根证书。私钥只在数据目录，不随安装包分发。

Windows 打包托盘应用与安装包：

```sh
npm run build:windows
```

会在 `release/` 下生成当前用户安装包 `better-herdr-setup-<version>-amd64.exe`、`better-herdr-setup-<version>-arm64.exe`，以及更新清单/归档。普通 Intel/AMD 电脑用 `amd64` 安装包，Windows ARM64 设备用 `arm64` 安装包；运行后会自动打开浏览器，托盘菜单可以重新打开工作台、复制访问地址、打开数据目录、检查更新…和退出，退出托盘会一并停止服务。安装包会安装到 `%LOCALAPPDATA%\Programs\Better Herdr`，无需管理员权限。数据目录与命令行版本相同（`%USERPROFILE%\.better-herdr`，可用 `BETTER_HERDR_DATA` 覆盖）。Windows 上服务端会从数据目录的版本化运行时副本 `bin\<version>\better-herdr-server.exe` 启动，避免应用更新替换文件时运行中的 Bun 可执行文件被占用。首次启动会在数据目录自动生成本机证书，不需要另外准备 `server.crt` / `server.key`；其他设备访问时，在工作台设置页下载根证书并安装。

Linux 托盘应用需要 GTK 4.14+，通过 mygo 的 StatusNotifierItem 托管托盘图标（GNOME 需要 AppIndicator 扩展）。桌面端菜单与 Windows 一致，另提供 `install.sh` 安装到用户目录；无图形环境的服务器可单独运行 `npm run build:binary:all` 构建裸二进制。

一次产出全部桌面发行包（5 个平台的更新清单与归档、macOS Universal zip、Windows 两个安装包与 `install.sh`，共 14 个资产；不含裸二进制。预计数分钟；带更新私钥构建时可能访问 GitHub 计算增量更新）：

```sh
npm run build:all
```

单独构建 Linux 桌面端可用 `node scripts/build-desktop.mjs --platforms linux/amd64,linux/arm64`。

### 在线更新

应用菜单里的「检查更新…」会打开 mygo 自带的中文原生更新窗口：检查 GitHub Release 中对应平台的最新清单 `update-<target>.json`（`darwin-universal`、`windows-amd64`、`windows-arm64`、`linux-amd64`、`linux-arm64`），发现新版本后显示版本与发布说明，点击安装即可下载、校验 Ed25519 签名并替换整个应用（壳与服务端一起更新），随后提示重启。只在点击菜单时检查，不做后台自动检查或自动安装。更新归档为 `better-herdr-<version>-<target>.tar.gz`；已发布历史版本的归档保留在同一仓库的 Release 中，供后续构建生成 `.delta` 增量更新。

更新签名密钥对用 `go tool mygo keygen`（在 `desktop/` 下）生成；公钥写在 `desktop/mygo.json` 的 `updates.publicKey`，私钥必须保存在仓库外：构建脚本优先读取环境变量 `MYGO_UPDATER_PRIVATE_KEY`，否则读取 `~/.config/better-herdr/mygo-update.key`。丢失私钥会让已安装应用无法再更新；不要提交私钥。没有私钥时仍可构建应用，但不会生成 `update-*.json` 与签名更新归档，`npm run release` 会拒绝发布。更新窗口的发布说明来自 `CHANGELOG.md` 中 `## <version>` 章节。

发布到 GitHub Release：

```sh
npm run release
```

脚本先确认工作区干净（有未提交改动会拒绝，`--allow-dirty` 可跳过，但包会和 tag 对不上），再检查更新签名私钥并运行 `build:all`，按 `package.json` 的版本号创建或更新 `v<version>` Release，上传 `release/` 下 5 组更新清单与归档、macOS `Better-Herdr-<version>-universal.zip`、Windows 两个 NSIS 安装包和 `install.sh`（共 14 个资产），并生成带平台、大小和 SHA-256 的说明。构建时会把 `package.json` 的版本通过 `mygo build -version` 传给应用，更新清单中的下载地址必须与 `v<version>` tag 和资产名一致。常用参数：

- `npm run release -- --skip-build`：不重新打包，直接校验并上传 `release/` 里已有的产物；
- `npm run release -- --draft`：建草稿，确认后再手动发布；
- `npm run release -- --version 0.2.0` 或 `--version 0.2.0 --tag v0.2.0`：覆盖版本号或 tag（构建与资产校验使用同一版本，tag 需与 `v<version>` 一致）；
- `npm run release -- --notes-file notes.md`：用自己的发布说明；
- `npm run release -- --dry-run`：只打印将执行的命令和资产清单。

已存在的 Release 只替换同名资产（`--clobber`），不会删除多余资产，也不会覆盖原有发布说明；需要改说明用 `gh release edit`。发版前先提升版本：`npm version patch`（会自动提交并打 tag），同步更新 `CHANGELOG.md` 中对应 `## <version>` 章节，再推送。

### 发版步骤与注意事项

1. 在 `CHANGELOG.md` 增加 `## <version>` 章节。`desktop/mygo.json` 的 `updates.changelog` 指向它；该章节会写入 `update-*.json` 的 `notes` 并显示在更新窗口。带签名私钥构建时缺少对应章节会直接报错。
2. 同步版本到 `package.json`、`package-lock.json` 和 `desktop/mygo.json`（例如 `npm version <version> --no-git-tag-version` 后手改 `desktop/mygo.json`）。实际构建版本来自 `package.json`，并通过 `mygo build -version` 传入；两处不一致时会告警，建议保持一致。
3. 确认更新私钥可读且已妥善备份（`MYGO_UPDATER_PRIVATE_KEY` 优先，否则 `~/.config/better-herdr/mygo-update.key`，权限 0600）。公钥编译在已安装应用中，**不要随意更换密钥**，否则旧安装无法验证后续更新签名。
4. 提交并推送 `main` 后再发布；`gh release create --target HEAD` 依赖远端存在该提交。
5. 运行 `npm run release`（可先加 `--dry-run`）。全平台构建约 4–10 分钟，其中 Windows NSIS 安装包每个架构约 1 分钟；带私钥构建会尝试读取已发布清单生成 `.delta` 增量更新，网络异常时只打印警告并跳过 delta，不影响发布。可用 `node scripts/build-desktop.mjs --all --skip-bun` 复用 `desktop/resources` 已有服务端二进制加速重建。
6. 发布后核对：`gh release view v<version> --json assets` 应为 14 个资产；`gh api repos/zhangyingwei/better-herder-ui/releases/latest` 指向该版本；下载 `releases/latest/download/update-darwin-universal.json` 确认 `version`、`notes`、`size` 与 `signature`/`signature2` 非空。
7. 同一版本重新发布或删减资产时：已有 Release 的 `--clobber` 不会删除旧资产/更新说明。可单独执行 `gh release delete-asset v<ver> <文件名> --yes`，再用 `gh release edit v<ver> --notes-file notes.md` 更新说明；或整体重发：`gh release delete v<ver> --yes --cleanup-tag` 后，在干净且已推送的 `main` 上运行 `node scripts/release.mjs --skip-build`（会用 `release/` 现有资产重建同名 tag/Release 与说明）。

### 发布后真机验收（macOS）

1. 安装上一个 mygo 版本并运行，确认菜单显示旧版本号、`5525` 正常。
2. 点击菜单栏 `检查更新…`：窗口应显示新版本号与 `CHANGELOG.md` 对应章节说明。
3. 点击「安装更新」，等待下载与签名校验后点击「立即重新启动」。
4. 核对菜单版本号、`Info.plist`、`Contents/Resources/bin/better-herdr-server --version`、`/api/diagnostics` 均为新版本；`codesign --verify --deep --strict` 通过；端口、`access-token`、`tls/server.crt`、`settings.json` 保持不变。
5. 确认安装目录无 `.Better Herdr.app.previous` 残留、`~/Library/Application Support/Better Herdr/` 下无 `mygo-rolled-back`；再次点击 `检查更新…` 应显示已是最新版本（GitHub 请求偶发较慢，等待 10–30 秒属正常）。
6. 注意签名边界：macOS 当前为 ad-hoc 签名（跨机器分发需配置 Developer ID 与公证），Windows 安装包未做代码签名（SmartScreen 会提示未知发布者）；Windows/Linux 的首次真实在线更新仍需在对应系统各跑一次验收。

生产/二进制默认访问 `https://127.0.0.1:5525/`（开发服务固定 4310）。首次启动会自动在数据目录生成根证书和服务器证书，不需要手工准备；证书的 SAN 自动包含本机所有 IP、`127.0.0.1`、`::1` 和 `localhost`。如果 5525 被占用，会依次尝试后续端口；实际端口可以用 `./release/better-herdr url` 查询。证书、手机安装和续期说明见 [HTTPS](docs/https.md)。登录使用 `~/.better-herdr/access-token` 中的令牌，令牌保存在当前来源的浏览器 localStorage 中，不使用跨端口认证 Cookie；共享设备上建议用完退出或清除站点数据。

## 使用

1. 左栏显示 Herdr 的真实 Workspace 和 Tab。打开会话后，只显示这个 Tab 中实际运行的 Agent。
2. 「新建项目」是系统风格的文件夹选择器：桌面为 Finder 式双栏，手机为文件 App 式分组列表。最近使用和已打开项目点一下即接入；文件夹单击进入，选择器可以浏览任意目录；可在选择器内直接新建文件夹。点选是默认方式，顶部「输入路径」是兜底模式，支持粘贴复杂路径，也可以随时切回浏览。已有目录已关联 Workspace 时，直接切换到原工作区，不要求目录信任；新目录会通过 Herdr 创建 Workspace，首次在未信任目录创建时会进入独立的信任确认步骤，确认后该目录加入信任列表并继续创建。在未信任目录新建文件夹时同样先确认。信任目录和文件预览目录可在设置页「文件与访问」中查看、添加和移除。项目名称在 Herdr 中修改后，Web 端会同步显示。
3. 「新建会话」在 Herdr 中创建 Tab。「添加 Agent」在当前 Tab 的可用 Pane 中启动 Agent；需要时由 Herdr 新建 Pane。操作不切换 Herdr 原生界面的焦点。桌面端项目 `⋯` 菜单提供「新建会话」「新建 Worktree」「复制路径」「重命名项目」「关闭项目」和「彻底删除项目」；重命名会调用 Herdr 的 `workspace.rename`，Herdr TUI 和其他客户端同步显示新名称，文件夹、路径和 Git 分支不变。「新建 Worktree」预填一个分支名（可改），通过 Herdr 建独立检出并自动打开；桌面端入口只在 `⋯` 菜单里，手机端仍是 `WORKTREES` 列表末尾的「新建 Worktree」整行（没有 Worktree 时也保留）。同一个仓库的 Worktree 在侧栏归到主项目下的 `WORKTREES` 分组（桌面端有 Worktree 时才显示），每个 Worktree 显示真实分支名和自己的会话；关闭主项目时会一并关闭已打开的 Worktree 工作区（磁盘文件和分支保留）。关闭单个 Worktree 时，可在确认框里打开「同时删除磁盘目录」；目录里未提交的改动会一起删除，Git 分支保留。「彻底删除项目」会在关闭项目后删除主目录及已打开 Worktree 的目录；确认框列出完整路径，勾选确认后才能执行，目录内容、未提交改动和本地 Git 数据都会丢失。
4. 发送消息通过 `agent.prompt` 提交，停止通过 Herdr 的 Agent 按键接口执行。输入框的模型/思考强度选择会转换成原生 Agent 的 `/model`、`/effort`、`/thinking` 命令；Agent 忙碌时先排队，空闲后自动执行，选项只来自本机 CLI 的本地声明。Claude 的原生命令会同时写入其默认配置，Codex 只影响当前会话。输入 `/` 会按当前项目和 Agent 读取本地命令：Claude 的内置安全命令、`.claude/commands`、skills 和已启用插件；Pi 的 prompt templates 和 skills。只在对话内可完成的命令会进入补全；需要终端或对话框才能继续的命令保留给 Herdr。命令不能附带文件上下文，`/clear` 等危险命令发送前会确认。Codex 的命令目录尚未接入。审批与信任仍由原生 Agent 管理。普通消息会要求 Herdr 确认 Agent 已进入 `working`/`blocked` 状态；若 Herdr 报告 `agent_prompt_stalled`，工作台会复核一次实际状态和原生会话，仍未送达就明确提示「结果未确认」，不会把气泡当成已发送。若读到 Claude 输入框里仍是这条消息的原文，工作台只补按一次 Enter（不重复输入文本），再以原生会话确认；失败才提示「补发/清空」。提交超时后先检查 Herdr，工作台不会自动重发；失败结果不进入幂等缓存，再次点击发送会真正重新提交。输入框左侧的「+」可以浏览当前项目目录，把文件加入参考上下文；也可以从设备上传图片或任意文件。上传内容保存在项目的 `.herdr-attachments/` 下，消息中以 `@路径` 引用，单个附件上限 20 MB。对话顶栏的终端按钮可以把当前 Agent 切到真实 CLI/TUI，直接输入命令和操作原生菜单；再次点击返回结构化对话，手机端入口在顶栏 `⋯` 的「切换到命令行」，CLI 左上角的「返回对话」可以直接切回。CLI 视图通过 Herdr 的 `terminal session control` 接管终端输入与尺寸，返回后释放控制；期间不要同时在 Herdr 客户端里操作同一个 pane。CLI 和普通终端都支持桌面滚轮、手机上下滑动；小幅位移按实际行高累计，不再等待半屏。普通终端移动 Herdr 的历史视口；没有原生历史的全屏应用通过现有控制通道的 `terminal.scroll` 滚动，由 Herdr 根据真实终端模式处理，速度沿用应用自身的滚轮行为。手机滑动抬手不会弹出键盘，点击终端仍可输入；惯性在取消、切换面板或隐藏页面时停止。手机端终端上方常驻按键条：Esc、Tab、Ctrl、方向键和空格；展开后还有 Alt/Shift、PageUp/PageDown、Home/End、退格/回车和 `^C`、`^D`、`^L` 等组合键。Ctrl/Alt/Shift 会暂存到下一个按键，方向键和翻页键长按可连续发送；按键条只出现在手机布局，桌面仍用物理键盘。终端西文使用内置的 Maple Mono 子集（OFL，拉丁/制表符号），中文与对话正文使用同一字体（桌面 MiSans，手机 PingFang），中文按两格宽由终端网格排布；MiSans 在 Canvas 里按 250/450 字重渲染，终端的 CJK 单元格改用单 family 的 MiSans 绘制，避免 WebKit 在混合字体栈里回退到 PingFang，也避免 14px 下 700 的合成粗体（对话正文仍是 400/600）。1x 屏幕上终端 Canvas 以 2x 渲染再由合成器缩放，减少细笔画锯齿；Retina 屏幕不变。输入法的候选面板会跟随终端光标：隐藏的 textarea 会被移动到当前光标单元格。子集外的西文回退到系统等宽字体，子集外的中文回退到 PingFang/系统中文字体。终端主题沿用工作台的暖纸底，ANSI 语义色采用 GitHub Light 的红、绿、蓝，正文对比度 15.1:1，最弱色对仍有 4.7:1。
5. 对话中的文件路径可点击，用弹窗预览。右栏支持文件和 Claude 子代理记录（读取同一会话目录下的真实 `subagents/agent-*.jsonl`）；手机端的子代理入口是顶栏头像簇，只显示当前选中 Agent/标签页的子代理。手机输入区「+」还提供「拍照」，直接调用后置相机上传。
6. 手机端首屏是项目 / 会话列表，点会话把对话页从右侧推入。iOS 主屏幕 PWA 可从屏幕左缘向右滑返回列表；Safari 和 Android 使用左上角返回箭头与系统返回，边缘仍归系统。系统返回会逐层关闭弹窗、工具面板和输入区 sheet，而不是直接退出工作台。列表行左滑可关闭会话，底部 sheet 可从把手向下拖动关闭。设置页「外观」可以分别调整对话与工作台的文字大小，手机端的对话与输入区可单独放大；字号按设备保存，不影响其他设备。设置页可以开启「保持屏幕常亮」，只在工作台可见时生效。

**关闭项目会关闭 Herdr 对应的 Workspace 和终端进程。** 工作台服务退出只关闭自身连接，不停止 Herdr 或其中的 Agent。

## 手机与通知

工作台通过 HTTPS 访问时是一个可安装的 PWA：

- iPhone/iPad 用 Safari 打开，点「分享 → 添加到主屏幕」，再从主屏幕启动。iOS 16.4+ 只有安装后的工作台才能开启 Web Push。
- Android Chromium 会显示安装提示；桌面浏览器不弹出工作台提示，可从浏览器菜单安装。
- 开发服务（4310）安装后使用右下角带橙色终端徽章的研发图标，正式服务（5525 起）保持原山羊图标；研发版清单里的名称是「Better Herdr 研发」。已经添加到主屏的旧图标不会自动更新，更换环境后需要先删除旧图标，再重新「添加到主屏幕」。
- 安装后从设置页「通知」开启提醒。通知只包含 Agent 名称（例如「等待你的处理」或「已完成」），不包含消息正文；点击通知会打开对应项目、会话和 Agent，并关闭挡在会话前的浮层。已开启时可用「发送测试通知」检查所有设备的推送链路。
- 断网时仍可点发送：草稿保留，网络恢复后自动发出，重试不会产生重复消息；如果期间改过草稿，则取消这一条自动发送，不会把旧文本发出去。
- 设置页「应用」显示当前是主屏幕应用还是浏览器标签页，并可手动检查更新；更新仍由「重新加载」决定，不会自动打断对话。
- 通知权限由设备逐台管理。关闭通知不会删除对话；服务端的订阅记录保存在 `.better-herdr/push-subscriptions.json`（0600），VAPID 密钥保存在 `.better-herdr/push-vapid.json`（0600）。删除 VAPID 密钥会让所有现有订阅失效，需要重新开启通知。
- Service Worker 只缓存应用壳和静态资源，不缓存 `/api`、实时事件或带 `Authorization` 的响应。新版本只在用户点「重新加载」后生效，避免打断正在运行的对话。`npm run dev:web` 的 Vite 开发模式不会注册 Service Worker；请用 `npm run build && npm start` 验收安装态。

## 数据来源

| 界面对象 | 来源 |
| --- | --- |
| 项目与名称 | Herdr Workspace |
| 会话 | Herdr Tab |
| Agent | Herdr 当前识别的 Pane occupant |
| 消息 | 按 Herdr 提供的精确 session ID/path，只读关联的原生记录 |
| 子代理 | 同一 Claude 会话目录下的 `subagents/agent-*.jsonl` 与 `.meta.json`，只显示解析出真实消息的记录 |
| 无法读取结构化记录且需要终端交互的 Agent | Herdr 实时终端输出，明确标注来源 |
| 状态 | Herdr 实时快照 |
| 布局、右栏、阅读偏好 | 工作台界面偏好 |

快照和消息仅在进程内存中用于显示。已受理但尚未完成投递的消息和 `requestId` 回执保存到 `.better-herdr/outbox.json`（0600），用于服务重启后续投和幂等重试；送达或失败的消息会从队列移除。正常关闭会先落盘；若进程被强杀或断电打断最后一次写入，重启后重投有极小概率重复，这是终端投递无法完全消除的边界。界面偏好保存到 `.better-herdr/ui-preferences.json`，不包含消息、会话或草稿内容。应用设置（文件预览范围、信任目录 `trustedRoots` 和预览允许目录 `previewRoots` 等）保存到 `.better-herdr/settings.json`（0600）。早期版本的本地 SQLite 数据已封存到 `backups`，新服务不读取或写入它。

Herdr 当前 API 主要提供终端与生命周期信息。Claude、Codex、Pi 的原生记录按明确关联读取；新建 Claude/Codex 尚未生成原生记录且不在等待终端交互时保持空对话，不展示启动画面；其余记录缺失、格式未知、超限或无法验证关联时，使用带来源标记的实时终端内容。不会据此伪造 user/assistant 消息或子代理；Claude 子代理只展示真实原生记录，读不到时不显示内容。

## 预览与限制

文件只读，支持文本/代码、Markdown、HTML、图片/SVG、PDF、音频和视频。PDF 使用本地 PDF.js 绘制。文本超过 2 MiB 时按 256 KiB 分块加载，滚动到底部自动继续加载并显示进度；媒体上限 25 MiB；音视频编码取决于浏览器，Office/压缩包等未支持格式会提示。HTML 在隔离沙箱中预览，脚本可以运行，页面内的相对脚本、样式和图片会按项目路径加载；沙箱页面拿不到工作台的数据与接口。设置页可调整文件预览范围：默认只能打开当前项目内的文件；「允许目录」使用独立的预览允许目录列表，在设置页「文件与访问 → 访问目录」中的文件预览目录里添加和移除，与创建新项目的信任目录分开管理；「任意文件」会放开到服务器账号能读取的所有文件，仅应在完全可信的环境使用。项目内的隐藏文件、`node_modules`、`dist` 等路径在范围内均可预览、列出和搜索。

信任确认只是防止误操作的界面护栏，不是沙箱或强隔离。持有访问令牌的客户端仍可以直接调用 `/api/trusted-roots` 添加信任目录；已有 Herdr 项目始终可以读取，不要求目录信任，信任只限制新建 Workspace、新建文件夹和显式指定 Worktree 目标目录。

原生记录最多读取 64 MiB 和 10,000 条原始记录；超限时明确回退终端。历史虚拟化、消息与切换动效支持减少动态效果设置。审批和信任决定仍由原生 Agent 管理；提问可以在输入区上方选择选项、发送按键或文字，提问菜单仍显示在终端时也可以用「取消提问」发送 Esc 取消。

Claude 会话按尾部窗口分页读取，向上滚动会继续加载更早的消息（约 4 MiB / 3,000 条一页），新消息仍通过实时事件更新。Codex 和 Pi 尚未适配分页，仍受上面的整文件上限约束，超限时回退终端输出。

## 配置

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `PORT` | 开发 `4310`；生产/二进制 `5525`，占用时顺延 | 服务监听端口；显式设置时优先，生产模式仍会在冲突时顺延 |
| `BETTER_HERDR_SOCKET` | Unix：`~/.config/herdr/herdr.sock`；Windows：`%APPDATA%\herdr\herdr.sock` 对应的命名管道 | Herdr API socket；通常无需设置，命名会话或非默认位置时可指定 `herdr status` 的 `socket`（Windows 裸路径会自动补 `\\.\pipe\` 前缀） |
| `BETTER_HERDR_DATA` | 开发：启动目录/.better-herdr；生产/二进制：`~/.better-herdr` | 访问令牌、界面偏好、推送密钥、TLS 证书目录；显式设置时优先 |
| `BETTER_HERDR_PATH` | 空 | 额外的 CLI 搜索目录（按系统 PATH 分隔符分隔），放在 PATH 最前；用于 Claude/Codex/Pi/Herdr 装在非标准位置时覆盖自动发现 |
| `BETTER_HERDR_ORIGINS` | Vite 本机开发来源 | 工作台额外允许的来源 |
| `BETTER_HERDR_TLS_CERT` | 数据目录下 `tls/server.crt` | 替换自动生成的服务器证书；显式路径缺失或只配一侧时启动失败 |
| `BETTER_HERDR_TLS_KEY` | 数据目录下 `tls/server.key` | 替换自动生成的服务器私钥；与证书需成对提供 |
| `BETTER_HERDR_VAPID_SUBJECT` | `mailto:better-herdr@example.com` | Web Push VAPID 联系地址；必须是 `mailto:` 或 `https:` URL。Apple 会拒绝 `@localhost` 地址，生产环境应配置真实可联系地址 |
| `BETTER_HERDR_PUSH_HOSTS` | 空 | 追加允许的 Web Push 提供商域名（逗号分隔）；默认只允许 FCM、Mozilla、Apple、Windows 和 Samsung 的推送主机 |
| `BETTER_HERDR_PUSH_PROXY` | 空 | 推送发送专用的 HTTP 代理（如 `http://127.0.0.1:6152`），走 CONNECT 隧道；不设置时回退到 `HTTPS_PROXY`。只影响推送，其他出站请求不受影响。设置页「通知 → 推送代理」保存的值优先于此变量，并在进程内立即生效 |

本文中的 `.better-herdr` 指数据目录：开发默认是启动目录下的 `.better-herdr`，生产/二进制默认是 `~/.better-herdr`；设置 `BETTER_HERDR_DATA` 时以该变量为准。

旧环境变量 `BETTER_HERDR_ROOTS` 已弃用。首次启动时，对设置文件里尚未保存的 `trustedRoots` / `previewRoots` 字段分别按逗号一次性导入，并打印弃用提示；某个字段一旦保存，就不再被环境变量覆盖。

Windows 上项目路径、文件树、预览和消息里的文件链接都接受盘符与 UNC 路径（`C:\...`、`\\server\share`）；Windows 路径大小写不敏感，项目去重和根目录包含判断按不敏感处理。

默认监听 `0.0.0.0`：开发服务使用 4310，生产/二进制从 5525 开始，端口被占用时顺延到下一个，直到找到可用端口。首次启动会自动生成 HTTPS 证书，使用 `https://<本机 IP>:<端口>/` 访问；只配置证书或私钥中的一侧、显式路径指向不存在的文件，都会让服务启动失败并指明缺失路径，不会静默降级为 HTTP；自动生成失败时会打印原因并以 HTTP 启动。手动删除数据目录下的 `tls/` 会在下次启动时重新生成证书，已安装根证书的设备需要重新安装。

## 验证

```sh
npm run check
npm run lint
npm test
npm run build
npm run build:binary
```

自动测试默认使用临时目录和 Herdr 协议 fixtures，不控制现有用户会话。真实操作在独立命名的 Herdr 测试会话中验收。记录见 [Herdr 数据来源验收](docs/implementation/herdr-source.md)、[界面改进验收](docs/implementation/refinements.md) 与 [MCP 注入实测](docs/implementation/mcp-injection.md)。
