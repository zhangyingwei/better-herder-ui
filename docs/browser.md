# 远程交互浏览器

右栏「浏览器」是一个跑在服务端的真实浏览器：`server/browser.ts` 用 Playwright 启动隔离的 headless Chromium，通过 WebSocket 把 JPEG 帧推到前端 canvas；前端的鼠标、滚轮、键盘、触摸和导航命令再转发回 Chromium 执行。它不是 iframe，也不是只读截图。

设计细节和协议见 [`docs/implementation/remote-browser.md`](implementation/remote-browser.md)，消息类型在 `shared/browser.ts`。

## 当前状态：直连模式（临时）

为了让预览“能先跑起来”，当前版本暂时关闭了地址限制：

- 启动的是**完整 Chromium 的新无头模式**（`channel: 'chromium'`），不是 headless shell。只有前者会渲染浏览器自己的 `ERR_CONNECTION_REFUSED`、证书警告（含「高级 → 继续前往」）等页面；headless shell 对同样的错误只给白屏。
- 不再挂 `GuardedProxy`，Chromium 直接联网。运行时的 origin 白名单、私网/metadata 地址拦截、工作台端口（4310）拦截都**不生效**；只保留 http/https 协议校验。Basic Auth 可以直接写 `http://user:pass@host`，面板持久化时会去掉密码。
- 导航失败不再替换画布，Chromium 的错误页就是画布内容；应用只在画布上方显示一条窄提示，保证「高级 / 继续前往 / 重新加载」点得到。
- 地址栏只接受并保存 http/https，`chrome-error://` 不会写入面板状态。
- 设置页的「浏览器预览」白名单入口已随直连模式下线：白名单不生效时它只会误导。`browserOrigins` 的存储和 `/api/settings` 字段仍保留，恢复受限模式时把设置入口和 `browserErrorMessage` 的引导文案一起恢复。
- 浏览器功能全部放开：
  - `alert/confirm/prompt/beforeunload` 由客户端渲染成应用内弹窗，确认后把结果回传页面；
  - `window.open` / `target=_blank` 打开的新页面保留在同一个 context，工具栏出现「窗口」切换器，可切换或关闭；
  - 文件选择通过 `POST /api/browser/:id/files` 上传，再由服务端交给 Playwright 的 `filechooser`；
  - 摄像头、麦克风、定位、剪贴板、通知等权限在 context 中直接授予；
  - 下载完成后暂存，通过 `GET /api/browser/:id/downloads/:id` 取回并保存到本地。
- 唯一仍然看不到的是 `<select>` 下拉和日期选择器：它们由浏览器 chrome 绘制，不属于网页像素；键盘仍可操作，但选项列表不会出现在画布上。

风险：预览页可以访问本机任意端口和任意 http(s) 站点，包括工作台 API。只应在单用户、本机或 VPN 内使用。恢复限制的方法是去掉 `server/app.ts` 里 `new BrowserService(...)` 的 `passthrough: true`。

安装：`npx playwright install chromium` 现在会同时安装完整 Chromium（约 150–200 MB）和 headless shell；直连模式使用完整版。

## 接入

```ts
import { BrowserService } from './browser.js';

const browsers = new BrowserService({
  passthrough: true, // 临时直连：跳过地址白名单与代理
  blockedPorts: [Number(process.env.PORT ?? 4310)], // 受限模式下生效
  allowedOrigins: [], // 受限模式下额外允许的 origin
});

// app.ts 在 WS upgrade 时把 socket 交给服务；一个 panel 复用一个页面。
server.on('connection', socket => browsers.attach(panelId, socket));

await browsers.closeSession(panelId); // 关闭 panel 时释放
await browsers.close();               // 应用退出时释放
```

客户端先 `POST /api/browser/:panelId/ticket` 换取一次性票据，再连接 `/api/browser/:panelId/live?ticket=…`。票据 30 秒有效、只能使用一次，并且绑定 panel。

## 会话

| 项目 | 规则 |
| --- | --- |
| 页面隔离 | 每个 panel 一个独立 `BrowserContext`，Cookie、localStorage 互不共享。 |
| 上限 | 最多 4 个页面；第 5 个回收最久未使用的，并通知其客户端。 |
| 断线 | WebSocket 断开后页面保留 2 分钟，重连直接复用；超时关闭上下文。 |
| 视口 | 240–2560 × 240–2160 的整数 CSS 像素，设备像素比为 1。 |
| 帧 | CDP `Page.startScreencast`，JPEG quality 72，只推变化帧；发送缓冲超过 2 MB 时丢帧。 |
| 输入 | CDP `Input.dispatchMouseEvent` / `dispatchKeyEvent` / `insertText` / `dispatchTouchEvent`。 |
| 导航 | `page.goto(..., waitUntil: 'domcontentloaded')`；`load` 后回 idle；前进/后退通过 `Page.getNavigationHistory` 计算。 |
| 弹窗与下载 | JS 对话框由客户端渲染并回传；`window.open` 页面保留为可切换窗口；文件选择走上传接口；下载暂存后由客户端取回。 |

## 网络边界

> 注意：下方规则描述的是**受限模式**。当前 `server/app.ts` 以 `passthrough: true` 启动，这些运行时检查暂时不生效，见「当前状态：直连模式」。

- 默认只允许 `localhost`、IPv4 `127.0.0.0/8`、IPv6 `::1`。其他主机（包括公网和局域网）必须逐条配置完整 `allowedOrigins`，不支持通配符、路径或凭据。
- 拒绝 `file:`、非 HTTP/HTTPS 协议、userinfo、控制字符、反斜线、metadata 主机和已知 metadata IP、链路本地地址、未指定地址、组播和 IPv4 映射 IPv6 地址。配置 origin 也不能放行这些地址。
- 每次网络连接都经过服务独立创建的本机代理。代理重新验证目标、解析 DNS 并连接已验证的 IP，避免校验后重新解析；域名解析到 loopback 或私网地址会被拒绝（直接填写 IP 的局域网地址需要在白名单中）。
- HTTP、HTTPS（CONNECT 隧道）和 WebSocket（代理 `upgrade`）都走同一套校验。GET/HEAD 之外的请求、Worker、WebSocket 允许通过，这是交互式浏览和 dev server HMR 所必需的。
- 工作台 API 端口和代理端口固定拒绝，防止预览页读取工作台 API、令牌或递归代理。Vite 前端端口 5173 刻意放行，便于预览自己的 dev server。
- 只使用 Chromium 自己的临时配置，不读取用户浏览器的 Cookie、登录数据或扩展。

交互式浏览器会在目标页面执行脚本并可以提交表单。只把你信任的服务加入白名单；默认的 loopback 范围意味着它能够访问这台机器上的其他本地服务。被允许的外部站点同样可以向本机服务发起请求（即使响应受同源策略限制，无 CORS 请求仍可发出），不要把不可信站点和敏感本地服务同时打开。

## 错误处理

直连模式下，连接失败、DNS 失败、证书错误等由 Chromium 自己渲染成页面（`ERROR_CONNECTION_REFUSED`、`您的连接不是私密连接` 等），画布原样显示，用户可以直接点浏览器页面上的「高级 → 继续前往」「重新加载」。应用只在画布上方显示一条窄提示说明原因并提供重试，不遮挡页面。

受限模式下（代理开启时），服务端会把代理失败映射成中文提示。

Chromium 不可用时返回 `页面预览组件不可用`。在项目目录执行：

```sh
npx playwright install chromium
```

## 验收

```sh
node --import tsx --test server/browser.test.ts
node --import tsx --test tests/live-browser.test.ts
npx tsc --noEmit
npm run build
```

服务端测试使用本机 fixture 验证：URL/端口/metadata 拒绝、真实 JPEG 帧、点击、键盘、滚轮、触摸、WebSocket 代理、Worker、视口切换、导航与历史、重连复用页面、禁止端口重定向不被访问。客户端测试覆盖坐标映射、滚轮归一化、键盘命令、SSR 状态和 mock WebSocket 操作。真机 iOS 软键盘与不同 Android 输入法仍建议手工验收。
