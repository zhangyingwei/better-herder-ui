# 远程交互浏览器

右栏「浏览器」是一个跑在服务端的真实浏览器：`server/browser.ts` 用 Playwright 启动隔离的 headless Chromium，通过 WebSocket 把 JPEG 帧推到前端 canvas；前端的鼠标、滚轮、键盘、触摸和导航命令再转发回 Chromium 执行。它不是 iframe，也不是只读截图。

设计细节和协议见 [`docs/implementation/remote-browser.md`](implementation/remote-browser.md)，消息类型在 `shared/browser.ts`。

## 接入

```ts
import { BrowserService } from './browser.js';

const browsers = new BrowserService({
  blockedPorts: [Number(process.env.PORT ?? 4310)], // 再加代理自身端口（服务内部自动加入）
  allowedOrigins: [], // 默认仅允许 loopback；按需列出完整 origin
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
| 弹窗与下载 | 额外窗口自动关闭，下载禁用，`dialog` 自动 dismiss。 |

## 网络边界

- 默认只允许 `localhost`、IPv4 `127.0.0.0/8`、IPv6 `::1`。其他主机（包括公网和局域网）必须逐条配置完整 `allowedOrigins`，不支持通配符、路径或凭据。
- 拒绝 `file:`、非 HTTP/HTTPS 协议、userinfo、控制字符、反斜线、metadata 主机和已知 metadata IP、链路本地地址、未指定地址、组播和 IPv4 映射 IPv6 地址。配置 origin 也不能放行这些地址。
- 每次网络连接都经过服务独立创建的本机代理。代理重新验证目标、解析 DNS 并连接已验证的 IP，避免校验后重新解析；域名解析到 loopback 或私网地址会被拒绝（直接填写 IP 的局域网地址需要在白名单中）。
- HTTP、HTTPS（CONNECT 隧道）和 WebSocket（代理 `upgrade`）都走同一套校验。GET/HEAD 之外的请求、Worker、WebSocket 允许通过，这是交互式浏览和 dev server HMR 所必需的。
- 工作台 API 端口和代理端口固定拒绝，防止预览页读取工作台 API、令牌或递归代理。Vite 前端端口 5173 刻意放行，便于预览自己的 dev server。
- 只使用 Chromium 自己的临时配置，不读取用户浏览器的 Cookie、登录数据或扩展。

交互式浏览器会在目标页面执行脚本并可以提交表单。只把你信任的服务加入白名单；默认的 loopback 范围意味着它能够访问这台机器上的其他本地服务。被允许的外部站点同样可以向本机服务发起请求（即使响应受同源策略限制，无 CORS 请求仍可发出），不要把不可信站点和敏感本地服务同时打开。

## 错误处理

服务端把导航失败映射成可操作的中文提示：端口无服务、DNS 失败、连接超时、证书无效、HTTP 状态、策略拦截。客户端在画布上显示错误浮层并保留最后一次画面，可点击重试。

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
