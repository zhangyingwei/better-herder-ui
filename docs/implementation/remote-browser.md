# 可交互远程浏览器（方案 B）

右栏「浏览器」不再是截图查看器，而是一个真正的远程浏览器：Chromium 跑在服务端，`throttle` 帧通过 WebSocket 推到客户端 canvas，鼠标、滚轮、键盘、触摸和导航命令回传服务端执行。

> **当前为直连模式（临时）**：`server/app.ts` 以 `passthrough: true` 创建 `BrowserService`。Chromium 不经过 `GuardedProxy` 直接联网，运行时白名单/私网/端口限制不生效；同时使用完整 Chromium 的 `channel: 'chromium'` 新无头模式，以便渲染浏览器自己的错误页和证书警告。恢复限制只需去掉该 flag。设置页的「浏览器预览」白名单入口已下线，见 [`docs/browser.md`](../browser.md)。

## 目标

- 像浏览器一样使用：点击链接、填表单、滚动、前进/后退/刷新、地址栏导航。
- 能访问工作台所在这台机器上的项目（`localhost` / `127.0.0.1`），也能访问设置中允许的外部 origin。
- 保持现有的 SSRF 防护：目标地址逐跳校验、DNS 固定、禁止 metadata/链路本地地址、禁止工作台 API 端口。
- 移动端可用：触摸滚动、点按、软键盘输入（IME）。

## 架构

```
手机 / 桌面工作台
  │  POST /api/browser/:panelId/ticket        （Bearer + CSRF，一次性票据）
  │  WS   /api/browser/:panelId/live?ticket=… （JSON 控制 + 二进制 JPEG 帧）
  ▼
server/app.ts ── attach(panelId, socket) ──▶ server/browser.ts (BrowserService)
                                                   │
                                                   ├─ 每个 panel 一个 BrowserContext + Page
                                                   ├─ CDP Page.startScreencast → JPEG 帧
                                                   ├─ CDP Input.dispatch* ← 输入命令
                                                   └─ GuardedProxy（逐请求校验 + DNS 固定）
                                                         │
                                                         ▼
                                              目标站点（localhost / 允许的 origin）
```

## 协议

定义在 `shared/browser.ts`。

- 客户端首条消息 `open`：带初始 URL 和视口。服务端创建或复用一个 panel 的 page，开始推流。
- 导航：`navigate`、`history`（back/forward/reload/stop）。
- 视口：`resize`。服务端重启 screencast 并回 `meta`。
- 输入：`pointer`、`wheel`、`key`、`text`、`touch`。
- 弹窗：`dialog`（accept/dismiss，prompt 带文本）。
- 窗口：`page`（switch/close）；`window.open` 与 `target=_blank` 的页面保留在同一 context。
- 文件选择：`files`（引用上传接口返回的 staged id）。
- 服务端事件：`ready`、`meta`、`state`、`error`、`pages`、`dialog`、`filechooser`、`download`。
- 帧：二进制 JPEG（不是 JSON），客户端 `binaryType = 'arraybuffer'`。

## 服务端

### 会话

- `Map<panelId, Session>`，每个 Session 有独立 `BrowserContext`（Cookie、storage 隔离）和至少一个 `Page`。
- 同一 context 内的 `window.open` 页面保留；客户端在「窗口」选择器里切换，服务端切换 CDP screencast 的目标。
- 最多 4 个会话；LRU 回收。
- WebSocket 断开后保留页面 2 分钟，方便切标签页回来；超时关闭 context。
- 重新连接直接复用页面当前状态，不需要重新导航。
- Chromium 冷启动期间的输入先排队，等 `open` 完成首屏导航后按序重放，不会因为会话尚未建立而断线重连；重放期间到达的新输入继续排队，避免旧输入覆盖新意图。
- 没有客户端时停止 screencast，避免空闲会话继续编码画面。
- 权限在 context 创建时授予；下载保存到 Chromium 临时目录并在会话关闭时清理；文件选择先由客户端上传到 `/api/browser/:id/files` 暂存。

### 帧

- CDP `Page.startScreencast`：`format: 'jpeg'`, `quality: 72`, `maxWidth/maxHeight = viewport`, `everyNthFrame: 1`。
- 每帧 `Page.screencastFrameAck`；socket `bufferedAmount` 超过 2 MB 时丢帧但不阻塞。
- 面板 WebSocket 的 `maxPayload` 为 1 MiB。输入文本按 128K UTF-16 字符截断，CJK 转成 UTF-8 后仍能留在帧上限内。
- 视口变化时 `setViewportSize` → 重启 screencast → 发 `meta`。

### 输入

- 鼠标：CDP `Input.dispatchMouseEvent`，保留 `clickCount`（双击）、按键位掩码 `buttons`（拖动、文本选择）和 modifier；滚轮同样携带 modifier。
- 键盘：CDP `Input.dispatchKeyEvent`。可打印字符用 `keyDown + text`，其余用 `rawKeyDown`；IME/粘贴/软键盘用 `Input.insertText`。
- 触摸：CDP `Input.dispatchTouchEvent`，context 开启 `hasTouch: true`。
- 所有坐标限制在视口内，文本最多 `BROWSER_LIMITS.maxText`。

### 导航与状态

- `page.goto(url, { waitUntil: 'domcontentloaded' })`；`load` 后回 `state: idle`。
- 主 frame 导航会更新地址栏；通过 CDP `Page.getNavigationHistory` 计算前进/后退可用性。
- 导航失败映射成可读中文（连接被拒、DNS 失败、超时、证书、HTTP 状态、策略拦截），不再统一成「页面无法打开」。
- 弹窗保留给客户端回答；`window.open` 页面保留并可切换；下载暂存后由客户端取回。

### 网络策略（相对旧版的变化）

保留：

- 默认只允许 loopback；其他 origin 必须加入设置白名单。
- metadata/链路本地/组播/未指定地址禁止。
- 逐请求经过本机代理；DNS 解析后连接已验证的 IP。
- 工作台 API 端口、代理自身端口禁止。
- 不使用用户浏览器的 Cookie/配置。

新增/放宽（交互式浏览必需）：

- 允许 GET/HEAD 以外的方法（表单、登录、API）。
- 允许 WebSocket（dev server HMR、实时页面）——代理实现 `upgrade`，仍逐请求校验目标。
- 允许 Worker（不再注入 `worker-src 'none'`）。
- 移除 CDP Fetch 层，统一由代理校验每一跳；减少对页面的干扰。

## 客户端

`src/components/LiveBrowser.tsx`：

- 地址栏 + 后退/前进/刷新/停止 + 状态。
- 视口和缩放沿用现有下拉框。
- `<canvas>` 渲染 JPEG 帧；`<textarea>` 透明覆盖捕获键盘/IME。
- 指针映射：CSS 显示尺寸 → 页面 CSS 坐标。
- `pointerType === 'touch'` 走触摸命令，鼠标/触控板走鼠标命令。
- 滚轮事件 `preventDefault` 后转发。
- 键盘：可打印键转发 keyDown + text 并阻止本地默认行为；IME/软键盘 229/Unidentified 走 `text`；blur 时释放按下的 modifier。
- 断线自动重连（指数退避），保留最后一次画面并显示状态。
- 首次连接、导航、resize 都有明确的 loading / error 状态。

## 文件

| 文件 | 作用 |
| --- | --- |
| `shared/browser.ts` | 前后端协议类型 |
| `server/browser.ts` | UrlPolicy、GuardedProxy、BrowserService 实时会话 |
| `server/app.ts` | 票据接口、WS upgrade、面板关闭清理 |
| `src/components/LiveBrowser.tsx` | 画布、输入捕获、地址栏、连接管理 |
| `src/components/Tools.tsx` | 用 LiveBrowser 替换旧的 Browser/Screenshot |
| `src/components/tools.css` | 画布、工具栏、状态样式 |
| `server/browser.test.ts` | 策略、实时会话、输入、导航、安全回归 |
| `tests/live-browser.test.ts` | 输入映射等纯函数 + 组件冒烟 |

## 验收

- 本地起一个 dev server（例如 `http://127.0.0.1:3000`），在右栏能打开、点击、输入、滚动、前进/后退。
- 白名单外地址给出明确错误；metadata、工作台 API 端口、禁止端口仍被拦截。
- 断线后恢复，页面状态保留。
- 手机端触摸滚动、软键盘输入可用。
- `npx tsc --noEmit`、`npm test`、`npm run build` 通过。
