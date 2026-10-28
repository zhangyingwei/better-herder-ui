# Better Herdr

Herdr 的 Web 工作台。项目、会话、Agent 和运行状态直接来自 Herdr，工作台不再建立独立的会话数据库或消息副本。原有 HTML 原型仅作为设计参考。

## 启动

需要 Node.js 24、npm、正在运行的 Herdr，以及至少一种已在本机配置好的 Agent CLI。

```sh
npm install
npx playwright install chromium
npm run build
npm start
```

默认访问 `http://127.0.0.1:4310/`，使用 `.better-herdr/access-token` 中的令牌登录。令牌仅保存在当前来源的浏览器会话存储中，不使用跨端口认证 Cookie。

## 使用

1. 左栏显示 Herdr 的真实 Workspace 和 Tab。打开会话后，只显示这个 Tab 中实际运行的 Agent。
2. 新建项目可输入目录、浏览真实文件夹，或选择已有 Workspace。已有目录已关联 Workspace 时，直接切换到原工作区；新目录会通过 Herdr 创建 Workspace。
3. 「新建会话」在 Herdr 中创建 Tab。「添加 Agent」在当前 Tab 的可用 Pane 中启动 Agent；需要时由 Herdr 新建 Pane。操作不切换 Herdr 原生界面的焦点。
4. 发送消息通过 `agent.prompt` 提交，停止通过 Herdr 的 Agent 按键接口执行。模型、推理设置与审批由原生 Agent 管理。提交超时后先检查 Herdr，工作台不会自动重发。
5. 对话中的文件路径可点击，用弹窗预览。右栏支持文件、项目页面截图和可获取的子代理内容。

**关闭项目会关闭 Herdr 对应的 Workspace 和终端进程。** 工作台服务退出只关闭自身连接，不停止 Herdr 或其中的 Agent。

## 数据来源

| 界面对象 | 来源 |
| --- | --- |
| 项目与名称 | Herdr Workspace |
| 会话 | Herdr Tab |
| Agent | Herdr 当前识别的 Pane occupant |
| 消息 | 按 Herdr 提供的精确 session ID/path，只读关联的原生记录 |
| 无法读取结构化记录的 Agent | Herdr 实时终端输出，明确标注来源 |
| 状态 | Herdr 实时快照 |
| 布局、右栏、阅读偏好 | 工作台界面偏好 |

快照和消息仅在进程内存中用于显示。界面偏好保存到 `.better-herdr/ui-preferences.json`，不包含消息、会话或草稿内容。应用设置（浏览器预览允许地址等）保存到 `.better-herdr/settings.json`（0600）。早期版本的本地 SQLite 数据已封存到 `backups`，新服务不读取或写入它。

Herdr 当前 API 主要提供终端与生命周期信息。Claude、Codex、Pi 的原生记录按明确关联读取；记录缺失、格式未知、超限或无法验证关联时，使用带来源标记的实时终端内容。不会据此伪造 user/assistant 消息或子代理。

## 预览与限制

文件只读，支持文本/代码、Markdown、静态 HTML、图片/SVG、PDF、音频和视频。PDF 使用本地 PDF.js 绘制。文本上限 2 MiB，媒体上限 25 MiB；音视频编码取决于浏览器，Office/压缩包等未支持格式会提示。静态 HTML 禁用脚本和外部资源。设置页可调整文件预览范围：默认只能打开当前项目内的文件；「允许目录」放开 `BETTER_HERDR_ROOTS` 内的绝对路径但仍拦截隐藏文件和依赖目录；「任意文件」会放开到服务器账号能读取的所有文件（含隐藏文件），仅应在完全可信的环境使用。

原生记录最多读取 64 MiB 和 10,000 条原始记录；超限时明确回退终端。历史虚拟化、消息与切换动效支持减少动态效果设置。审批或提问需要在 Herdr 原生界面处理，工作台不会代答。

## 配置

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `PORT` | `4310` | 服务监听端口 |
| `BETTER_HERDR_SOCKET` | `~/.config/herdr/herdr.sock` | Herdr Unix API socket；命名会话可指定其实际 socket |
| `BETTER_HERDR_DATA` | `.better-herdr` | 访问令牌与界面偏好目录 |
| `BETTER_HERDR_ROOTS` | `~/Developer,~/projects,启动目录` | 文件浏览与项目接入允许根目录，逗号分隔 |
| `BETTER_HERDR_ORIGINS` | Vite 本机开发来源 | 工作台额外允许的来源 |
| `BETTER_HERDR_BROWSER_ORIGINS` | 空 | 浏览器预览白名单的首次启动初始值；之后以设置页保存的列表为准 |

默认监听 `0.0.0.0:4310`。本机可访问 `http://127.0.0.1:4310/`，其他设备通过 `http://<本机 IP>:4310/` 访问。浏览器预览是隔离 Chromium 的只读截图，默认只允许本机地址；其他网站需要在侧边栏底部的「设置 → 浏览器预览」中逐条添加完整 origin。预览仍会拒绝私网、云 metadata、工作台自身和保留端口，未提供点击和输入转发。`BETTER_HERDR_BROWSER_ORIGINS` 只作为首次启动的初始列表，设置页保存后以 `.better-herdr/settings.json` 为准。

## 验证

```sh
npm run check
npm test
npm run build
```

自动测试默认使用临时目录和 Herdr 协议 fixtures，不控制现有用户会话。真实操作在独立命名的 Herdr 测试会话中验收。记录见 [Herdr 数据来源验收](docs/implementation/herdr-source.md) 与 [界面改进验收](docs/implementation/refinements.md)。
