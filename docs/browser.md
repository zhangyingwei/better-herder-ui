# Chromium 只读预览服务

`server/browser.ts` 导出 `BrowserService`，使用 Playwright 启动独立的 headless Chromium，返回 `shared/types.ts` 的 `BrowserPreview`。服务不连接、不关闭、不读取现有用户浏览器，也不使用用户浏览器的登录数据。

## 接入

```ts
import { BrowserService } from './browser.js';

const appPort = Number(process.env.PORT ?? 4310);
const browsers = new BrowserService({
  blockedPorts: [appPort], // 追加到固定禁用的 4310、5173。
  allowedOrigins: [], // 默认仅允许 loopback；按需列出完整 origin。
});

const preview = await browsers.preview('panel-id', {
  url: 'http://127.0.0.1:3000/',
  viewport: { width: 375, height: 812 },
  scrollY: 0,
});

// 关闭面板时释放会话；服务退出时释放全部会话、Chromium 和代理。
await browsers.closeSession('panel-id');
await browsers.close();
```

同一应用共用一个服务实例。主会话负责在整体接入时验收 HTTP 入口、错误处理、面板关闭和应用退出流程。应用端口发生变化时，必须将实际端口加入 `blockedPorts`。不要把工作台令牌、Cookie、Authorization 或其他用户请求头传给浏览器。

### 输入和结果

| 字段 | 规则 |
| --- | --- |
| `sessionId` | 非空字符串，最多 256 个字符。不同会话拥有独立 Cookie、localStorage 和页面上下文。 |
| `input.url` | 完整的 HTTP/HTTPS URL，必须通过下述网络规则。 |
| `input.viewport.width` | 240–2560 的整数，单位为 CSS 像素。 |
| `input.viewport.height` | 240–2160 的整数，单位为 CSS 像素。 |
| `input.scrollY` | 默认 `0`，范围为 0–10000000 的有限数值；浏览器将超出文档的滚动量限制到实际底部。 |
| `preview.image` | 真实 Chromium PNG 截图，格式为 `data:image/png;base64,...`，只截取当前视口，设备像素比为 1。 |
| `preview.url`、`preview.title` | 截图页面的最终 URL 和标题。 |
| `preview.viewport` | 实际使用的宽高。 |
| `preview.scrollY`、`preview.scrollHeight` | 实际滚动位置和文档高度，单位为 CSS 像素。 |

UI 提供 `375×812`、`768×1024`、`1280×800`、`1440×900` 四档，服务接受范围内的整数尺寸。每次预览重新加载目标页面后滚动和截图，因此相同 URL 的刷新也会读取最新内容。服务不提供点击、输入、表单提交或浏览器脚本执行 API。

最多保留 4 个内存会话。第 5 个会话回收最近最少使用的会话；被回收会话的 Cookie 和存储随上下文一起销毁。调用串行执行，防止同一页面的并发截图和会话回收相互干扰。`closeSession` 与 `close` 可重复调用；`close` 后不能再次预览。单次导航和截图各自最多等待 15 秒，DNS 解析最多等待 5 秒。

## 网络边界

- 默认只允许 `localhost`、IPv4 `127.0.0.0/8`、IPv6 `::1` 的 HTTP/HTTPS 请求。其他主机，包括公网和局域网地址，必须逐一配置完整 `allowedOrigins`，例如 `https://preview.example.com:8443`；不支持通配符、路径或凭据。
- 固定拒绝端口 `4310` 和 `5173`；`blockedPorts` 只能追加，`allowedOrigins` 不能覆盖。规则适用于任意主机上的对应端口，也适用于页面的 fetch、iframe、图片、脚本和重定向，防止读取工作台页面、令牌和 API。
- 拒绝 `file:`、其他非 HTTP/HTTPS 协议、userinfo、控制字符、反斜线、metadata 主机和已知 metadata IP、链路本地地址、未指定地址、组播和 IPv4 映射 IPv6 地址。配置 origin 也不能放行这些地址。
- 每次网络连接都经过服务独立创建的本机代理。代理重新验证目标并解析 DNS，再连接已经验证的 IP，避免在校验后重新解析主机名。`localhost` 的全部 DNS 结果必须为 loopback；任何主机的 DNS 结果包含禁止地址时都会拒绝连接。HTTPS 使用目标 IP 建立 CONNECT 隧道，TLS 证书仍由 Chromium 验证，不自动忽略自签名证书错误。
- Chromium 的普通路由回调只覆盖重定向链的第一跳，因此服务同时使用 CDP `Fetch` 检查每次请求和重定向响应的 `Location`。HTTP 代理也检查重定向目标。拒绝的顶层导航返回错误；拒绝的子资源保持不可用，允许主页面继续截图。
- 网络方法只允许 GET/HEAD。关闭 WebSocket、Service Worker、下载和额外弹窗；对文档增加 `worker-src 'none'` 内容安全策略，禁止 Worker 和 SharedWorker 建立独立网络目标。关闭 QUIC，并限制 WebRTC 使用非代理 UDP。

页面 JavaScript 仍会运行，以便渲染项目应用。依赖 Worker、Service Worker、WebSocket 或外部 CDN 的功能可能不可用；只放行可信且确有需要的 origin。只读限制不能改变目标服务器的行为：若目标服务器把写操作放在 GET 接口，加载页面仍可能触发该接口。不要把具有这类行为的服务纳入预览范围。

## 错误处理和 Chromium 安装

服务抛出标准 `Error`，附带 `statusCode` 和 `expose: true`，可直接交给主 app 的错误处理器。

| `statusCode` | 情况 | 处理 |
| --- | --- | --- |
| `400` | URL、origin 配置、禁用端口、session、viewport 或 scrollY 无效。 | 显示错误消息，修正输入或服务配置。 |
| `502` | 页面连接、证书、HTTP 状态、加载或截图失败，包括加载期间被拒绝的重定向。 | 显示错误消息，检查项目服务和依赖资源，然后重试。 |
| `503` | Chromium 无法启动或服务已关闭。 | 安装 Chromium，或为已关闭的服务创建新实例。 |

未安装兼容 Chromium 时，错误消息为「Chromium 浏览器不可用」，并给出以下恢复命令。在项目目录执行：

```sh
npx playwright install chromium
```

服务使用 Playwright 缓存中的 headless 浏览器。已验证当前缓存可启动 Chromium `156.0.8078.4`，不需要下载安装。浏览器升级后应重新运行模块测试。

## 模块验收

```sh
node --import tsx --test server/browser.test.ts

node_modules/.bin/tsc --noEmit --target ES2023 --module ESNext \
  --moduleResolution Bundler --strict --esModuleInterop --skipLibCheck \
  server/browser.ts server/browser.test.ts shared/types.ts
```

测试使用临时本机 HTTP fixture，不连接真实工作台或公网服务。覆盖 URL 和配置拒绝规则、400/502/503 错误契约、浏览器缺失、四档真实 PNG 尺寸、滚动、Cookie 隔离、会话关闭与 LRU 回收、并发调用、显式 origin、正常及被禁重定向、fetch/iframe/图片子资源、POST、WebSocket 和 Worker 禁用。被禁资源指向第二个本机 fixture，并断言服务实际收到的请求数为 0。

Chromium 不可用时，仅跳过真实浏览器测试，并在测试结果中说明原因；输入校验和浏览器缺失测试仍会执行。模块测试不替代主会话的前后端集成验收。

实现依据：[Playwright 网络拦截与代理](https://playwright.dev/docs/network)、[BrowserContext 路由与会话隔离](https://playwright.dev/docs/api/class-browsercontext)。
