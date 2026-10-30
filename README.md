# Better Herdr

Herdr 的 Web 工作台。项目、会话、Agent 和运行状态直接来自 Herdr，工作台不再建立独立的会话数据库或消息副本。原有 HTML 原型仅作为设计参考。

## 启动

需要正在运行的 Herdr，以及至少一种已在本机配置好的 Agent CLI。浏览器预览还需要 Chromium：优先使用二进制同级的 `browsers/` 目录，其次使用 Playwright 缓存，最后退到系统安装的 Google Chrome；三者都没有时只禁用浏览器预览面板。

### 开发

```sh
npm install
npx playwright install chromium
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

需要发布多个平台时运行：

```sh
npm run build:binary:all
```

会在 `release/` 下生成 `better-herdr-darwin-arm64`、`better-herdr-darwin-x64`、`better-herdr-linux-x64`、`better-herdr-linux-arm64`、两个 `-musl` 变体和两个 Windows `.exe`。Bun 没有 32 位运行时，因此不提供 ia32/x86 32 位产物。Windows 版本仍需要 Herdr 提供命名管道，并通过 `BETTER_HERDR_SOCKET` 指向 `\\.\pipe\...`。

默认访问 `http://127.0.0.1:4310/`。如果 `~/.better-herdr/tls/server.crt` 和 `server.key` 同时存在，服务会自动改用 HTTPS；当前环境已配置证书，请使用 `https://<本机 IP>:4310/` 访问。证书、手机安装和续期说明见 [HTTPS](docs/https.md)。登录使用 `~/.better-herdr/access-token` 中的令牌，令牌保存在当前来源的浏览器 localStorage 中，不使用跨端口认证 Cookie；共享设备上建议用完退出或清除站点数据。

## 使用

1. 左栏显示 Herdr 的真实 Workspace 和 Tab。打开会话后，只显示这个 Tab 中实际运行的 Agent。
2. 「新建项目」是系统风格的文件夹选择器：桌面为 Finder 式双栏，手机为文件 App 式分组列表。最近使用和已打开项目点一下即接入；文件夹单击进入；可在选择器内直接新建文件夹（仅限 `BETTER_HERDR_ROOTS` 内），高级路径输入收在「前往文件夹…」。已有目录已关联 Workspace 时，直接切换到原工作区；新目录会通过 Herdr 创建 Workspace。
3. 「新建会话」在 Herdr 中创建 Tab。「添加 Agent」在当前 Tab 的可用 Pane 中启动 Agent；需要时由 Herdr 新建 Pane。操作不切换 Herdr 原生界面的焦点。
4. 发送消息通过 `agent.prompt` 提交，停止通过 Herdr 的 Agent 按键接口执行。输入框的模型/思考强度选择会转换成原生 Agent 的 `/model`、`/effort`、`/thinking` 命令；Agent 忙碌时先排队，空闲后自动执行，选项只来自本机 CLI 的本地声明。Claude 的原生命令会同时写入其默认配置，Codex 只影响当前会话。输入 `/` 会按当前项目和 Agent 读取本地命令：Claude 的内置安全命令、`.claude/commands`、skills 和已启用插件；Pi 的 prompt templates 和 skills。只在对话内可完成的命令会进入补全；需要终端或对话框才能继续的命令保留给 Herdr。命令不能附带文件上下文，`/clear` 等危险命令发送前会确认。Codex 的命令目录尚未接入。审批与信任仍由原生 Agent 管理。提交超时后先检查 Herdr，工作台不会自动重发。输入框左侧的「+」可以浏览当前项目目录，把文件加入参考上下文；也可以从设备上传图片或任意文件。上传内容保存在项目的 `.herdr-attachments/` 下，消息中以 `@路径` 引用，单个附件上限 20 MB。
5. 对话中的文件路径可点击，用弹窗预览。右栏支持文件、可交互的远程浏览器（点击、输入、滚动）和 Claude 子代理记录（读取同一会话目录下的真实 `subagents/agent-*.jsonl`）；手机端的子代理入口是顶栏头像簇，只显示当前选中 Agent/标签页的子代理。手机输入区「+」还提供「拍照」，直接调用后置相机上传。
6. 手机端首屏是项目 / 会话列表，点会话把对话页从右侧推入。iOS 主屏幕 PWA 可从屏幕左缘向右滑返回列表；Safari 和 Android 使用左上角返回箭头与系统返回，边缘仍归系统。系统返回会逐层关闭弹窗、工具面板和输入区 sheet，而不是直接退出工作台。列表行左滑可关闭会话，底部 sheet 可从把手向下拖动关闭。设置页「外观」可以分别调整对话与工作台的文字大小，手机端的对话与输入区可单独放大；字号按设备保存，不影响其他设备。设置页可以开启「保持屏幕常亮」，只在工作台可见时生效。

**关闭项目会关闭 Herdr 对应的 Workspace 和终端进程。** 工作台服务退出只关闭自身连接，不停止 Herdr 或其中的 Agent。

## 手机与通知

工作台通过 HTTPS 访问时是一个可安装的 PWA：

- iPhone/iPad 用 Safari 打开，点「分享 → 添加到主屏幕」，再从主屏幕启动。iOS 16.4+ 只有安装后的工作台才能开启 Web Push。
- Android Chromium 会显示安装提示；桌面浏览器不弹出工作台提示，可从浏览器菜单安装。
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

快照和消息仅在进程内存中用于显示。界面偏好保存到 `.better-herdr/ui-preferences.json`，不包含消息、会话或草稿内容。应用设置（浏览器预览允许地址等）保存到 `.better-herdr/settings.json`（0600）。早期版本的本地 SQLite 数据已封存到 `backups`，新服务不读取或写入它。

Herdr 当前 API 主要提供终端与生命周期信息。Claude、Codex、Pi 的原生记录按明确关联读取；新建 Claude/Codex 尚未生成原生记录且不在等待终端交互时保持空对话，不展示启动画面；其余记录缺失、格式未知、超限或无法验证关联时，使用带来源标记的实时终端内容。不会据此伪造 user/assistant 消息或子代理；Claude 子代理只展示真实原生记录，读不到时不显示内容。

## 预览与限制

文件只读，支持文本/代码、Markdown、静态 HTML、图片/SVG、PDF、音频和视频。PDF 使用本地 PDF.js 绘制。文本上限 2 MiB，媒体上限 25 MiB；音视频编码取决于浏览器，Office/压缩包等未支持格式会提示。静态 HTML 禁用脚本和外部资源。设置页可调整文件预览范围：默认只能打开当前项目内的文件；「允许目录」放开 `BETTER_HERDR_ROOTS` 内的绝对路径；「任意文件」会放开到服务器账号能读取的所有文件，仅应在完全可信的环境使用。项目内的隐藏文件、`node_modules`、`dist` 等路径在范围内均可预览、列出和搜索。

原生记录最多读取 64 MiB 和 10,000 条原始记录；超限时明确回退终端。历史虚拟化、消息与切换动效支持减少动态效果设置。审批和信任决定仍由原生 Agent 管理；提问可以在输入区上方选择选项、发送按键或文字，提问菜单仍显示在终端时也可以用「取消提问」发送 Esc 取消。

Claude 会话按尾部窗口分页读取，向上滚动会继续加载更早的消息（约 4 MiB / 3,000 条一页），新消息仍通过实时事件更新。Codex 和 Pi 尚未适配分页，仍受上面的整文件上限约束，超限时回退终端输出。

## 配置

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `PORT` | `4310` | 服务监听端口 |
| `BETTER_HERDR_SOCKET` | `~/.config/herdr/herdr.sock` | Herdr Unix API socket；命名会话可指定其实际 socket |
| `BETTER_HERDR_DATA` | 开发：启动目录/.better-herdr；生产/二进制：`~/.better-herdr` | 访问令牌、界面偏好、推送密钥、TLS 证书目录；显式设置时优先 |
| `BETTER_HERDR_ROOTS` | `~/Developer,~/projects,启动目录` | 文件浏览、项目接入与新建文件夹允许根目录，逗号分隔 |
| `BETTER_HERDR_ORIGINS` | Vite 本机开发来源 | 工作台额外允许的来源 |
| `BETTER_HERDR_BROWSER_ORIGINS` | 空 | 浏览器预览白名单的首次启动初始值；之后以设置页保存的列表为准 |
| `BETTER_HERDR_TLS_CERT` | 数据目录下 `tls/server.crt` | HTTPS 服务器证书路径；与私钥同时存在时启用 HTTPS |
| `BETTER_HERDR_TLS_KEY` | 数据目录下 `tls/server.key` | HTTPS 服务器私钥路径 |
| `BETTER_HERDR_VAPID_SUBJECT` | `mailto:better-herdr@example.com` | Web Push VAPID 联系地址；必须是 `mailto:` 或 `https:` URL。Apple 会拒绝 `@localhost` 地址，生产环境应配置真实可联系地址 |
| `BETTER_HERDR_PUSH_HOSTS` | 空 | 追加允许的 Web Push 提供商域名（逗号分隔）；默认只允许 FCM、Mozilla、Apple、Windows 和 Samsung 的推送主机 |
| `BETTER_HERDR_PUSH_PROXY` | 空 | 推送发送专用的 HTTP 代理（如 `http://127.0.0.1:6152`），走 CONNECT 隧道；不设置时回退到 `HTTPS_PROXY`。只影响推送，其他出站请求不受影响。设置页「通知 → 推送代理」保存的值优先于此变量，并在进程内立即生效 |

本文中的 `.better-herdr` 指数据目录：开发默认是启动目录下的 `.better-herdr`，生产/二进制默认是 `~/.better-herdr`；设置 `BETTER_HERDR_DATA` 时以该变量为准。

默认监听 `0.0.0.0:4310`。未配置证书时，本机可访问 `http://127.0.0.1:4310/`，其他设备通过 `http://<本机 IP>:4310/` 访问；配置证书后使用 `https://<本机 IP>:4310/`，旧的 HTTP 地址不再提供服务。只配置证书或私钥中的一侧、显式路径指向不存在的文件，都会让服务启动失败并指明缺失路径，不会静默降级为 HTTP。右栏浏览器是服务端隔离 Chromium 的实时投屏，点击、输入和滚动都会转发到真实页面。默认只允许本机地址；其他网站需要在侧边栏底部的「设置 → 浏览器预览」中逐条添加完整 origin（跳转和子资源用到的域名也要添加）。服务仍会拒绝私网解析、云 metadata、工作台 API 端口和代理端口（Vite 前端端口 5173 刻意不在其中，便于预览自己的 dev server）。`BETTER_HERDR_BROWSER_ORIGINS` 只作为首次启动的初始列表，设置页保存后以数据目录下的 `settings.json` 为准。

## 验证

```sh
npm run check
npm test
npm run build
npm run build:binary
```

自动测试默认使用临时目录和 Herdr 协议 fixtures，不控制现有用户会话。真实操作在独立命名的 Herdr 测试会话中验收。记录见 [Herdr 数据来源验收](docs/implementation/herdr-source.md) 与 [界面改进验收](docs/implementation/refinements.md)。
