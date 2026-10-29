# 手机与 PWA

工作台在 HTTPS 下是一个可安装的 PWA。目标不是把网页“套个壳”，而是让手机上打开、切换、返回、收提醒的动作接近原生 App。

## 已实现

### 安装与离线壳

- `public/manifest.webmanifest`：`standalone`、192/512/maskable 图标、`id`、`lang`、`display_override`。
- `public/sw.js`：
  - 安装时预缓存应用壳、manifest 和图标。
  - 导航请求 network-first，离线回退缓存的 `/` 或 `/index.html`。
  - 静态资源 stale-while-revalidate。
  - 明确跳过 `/api`、`/sw.js` 和带 `Authorization` 的请求，避免把实时状态或用户内容写进共享缓存。
  - 激活新版本时立即替换应用壳缓存，但保留最近两个版本的静态资源缓存；未刷新的旧标签页仍能加载旧的 lazy chunk。
  - 新版本由用户点「重新加载」后才 `skipWaiting`，不自动打断正在运行的对话；其他标签页已激活同一版本时，本页只清除过期提示，不自动重载。
- `src/components/PwaPrompts.tsx`：
  - 新版本提示。
  - iOS Safari 的「分享 → 添加到主屏幕」引导（30 天冷却）。
  - Android/Chromium 的 `beforeinstallprompt` 安装按钮。
  - 接收 Service Worker 的 `better-herdr:open-agent` 消息，转交给 `App.tsx` 的深链处理。
  - 安装和更新提示在输入框获得焦点时暂时隐藏，避免软键盘和底部操作区被覆盖。

### 通知

- 服务端 `server/push.ts`：
  - 首次启动生成 VAPID 密钥，保存到 `.better-herdr/push-vapid.json`（0600）。
  - 浏览器订阅保存到 `.better-herdr/push-subscriptions.json`（0600），按 endpoint 去重，最多 20 条。
  - 监听 Agent 的 `attentionSeq` / `completedSeq`：等待处理或完成时推送；首次快照只建立 baseline，不补发历史通知。
  - 单次发送 10 秒绝对超时，超时会销毁底层请求；通知队列最多 32 条，一个无响应的推送服务不会永久堵住后续通知，超时也不会删除订阅。
  - 只接受常见浏览器推送主机（FCM、Mozilla、Apple、Windows、Samsung）和 `BETTER_HERDR_PUSH_HOSTS` 追加的域名；拒绝 userinfo、非 443 端口、非 HTTPS 和畸形的 p256dh/auth 密钥。
  - 404/410 的失效订阅自动移除；其他发送失败保留订阅，等待恢复。清理按订阅记录的 revision 判断，投递期间重新订阅不会被旧响应删除。
  - payload 只包含 Agent 名称、tag、agentId、panelId 和站内深链，不包含消息正文。
  - VAPID subject 默认使用 `mailto:better-herdr@example.com`。Apple 会拒绝 `@localhost` 地址并返回 `403 BadJwtToken`；生产环境应通过 `BETTER_HERDR_VAPID_SUBJECT` 配置真实可联系地址。发送失败时日志会带上推送服务返回的原因。
- 客户端 `src/push-client.ts`：
  - 能力检测、VAPID 公钥转字节、订阅/退订、启动时修复服务端订阅。
  - 服务端 VAPID 密钥变化时，设置页显示「通知密钥已更新」；重新开启会先取消绑定旧密钥的订阅，再按新密钥登记。
  - 设置页会先核对订阅密钥并修复服务端记录，再显示「已开启」；核对失败、同步失败或服务器状态未知都有独立的提示和重试入口。
  - iOS 未安装到主屏幕时只显示安装说明，不请求通知权限。
- 设置页「通知」：开启/关闭、权限被系统关闭时的提示。
- 通知点击：
  - 已有窗口：`postMessage` 给页面，页面切换到目标项目、会话和 Agent 标签，并关闭设置、文件预览、工具面板等遮挡层。
  - 没有窗口：打开 `/?agent=<id>`，首帧快照中没有目标 Agent 时保留目标，后续快照解析到后直达。
  - Agent 已关闭或不是顶层 Agent 时回到普通工作台。
- 通知角标：用等待处理数优先、未读数其次，调用 `navigator.setAppBadge`，不支持时静默跳过。

### 返回手势

- **屏幕左右边缘留给系统返回**。App 不再用边缘滑动打开侧栏或工具面板；这两个入口分别使用左上角菜单按钮和右上角工具按钮。iOS 的边缘返回、Android 的返回手势都不会和 App 抢手势。
- `src/history-overlay.ts` / `src/use-history-dismiss.ts`：每个顶层覆盖层一个 history entry，返回只关闭栈顶。
- 已接入：所有 Modal、移动端侧栏、工具面板、项目菜单、附件/项目文件 sheet、模型选择 sheet、斜杠菜单、子代理 sheet。
- 页面刷新后残留的 stale entry 会被跳过，避免第一次返回“空退”。
- 关闭覆盖层的动画不受影响；返回手势调用现有的关闭函数。

### 其余手势（按手机原生逻辑）

- 会话行左滑露出「关闭」；这是列表项内的水平手势，不占用屏幕边缘。
- 侧栏标题向左拖动关闭；不会从屏幕边缘开始抢系统返回。
- 通知横幅上滑关闭。
- 底部 sheet 支持从顶部把手向下拖动关闭（项目表单、添加 Agent、子代理面板）；下拉不足会弹回。
- 图片预览和 PDF 支持双指缩放；全局只阻止浏览器页面缩放，自定义缩放仍工作。
- 远程浏览器打开时，触摸用于网页交互；此时系统返回先关闭工具面板，不会误触底层会话手势。

### 手机输入与系统能力

- 输入区「+ → 拍照」：`capture="environment"`，直接调用后置相机；照片沿用现有附件上传。
- 设置页「保持屏幕常亮」：Screen Wake Lock，只在页面可见时持有，切后台自动释放。
- 项目菜单「分享项目路径」：Web Share；不支持时回退到复制路径。

## 验收

### 自动测试

```sh
npm run check
npm test
npm run build
```

重点覆盖：

- `tests/pwa.test.ts`：standalone/iOS Safari 判断、安装引导冷却、SW 注册/更新、多标签页更新提示、输入聚焦避让、manifest、SW 不缓存 API、旧资源缓存保留。
- `tests/history-overlay.test.ts`：单层/多层返回只关栈顶、非栈顶不误关、stale token。
- `tests/push-client.test.ts`：VAPID base64、VAPID 轮换比较、能力检测、iOS 安装前置、角标优先级。
- `server/push.test.ts`：VAPID 持久化/损坏降级、订阅存储/上限/失效清理、推送主机白名单、密钥格式、发送超时与请求销毁、队列上界、baseline 与去重、payload 契约。
- `server/runtime-config.test.ts`：数据目录、显式证书路径、缺失证书、端口校验；确保 Vite 与服务端使用同一配置。
- `server/app.test.ts`：`/api/push/*` 鉴权、公钥不下发私钥、`sw.js`/manifest 的 no-cache 与缺失 404。
- `tests/conversation.test.ts`：手机附件菜单包含「拍照」且桌面仍只有两个文件选择器。

### 手动验收（真机）

1. iPhone Safari 打开 `https://<IP>:4310/`，分享 → 添加到主屏幕；从主屏幕启动，确认没有地址栏。
2. 打开一个项目，分别打开文件预览、设置、侧栏、工具面板，用系统返回手势逐层关闭；确认不会直接退出工作台。
3. 设置 → 通知 → 开启；锁屏后让一个 Agent 等待审批或完成，确认收到通知；点通知确认跳到对应 Agent。
4. 断网后重新打开已安装的工作台，确认能看到应用壳和离线提示；恢复网络后自动重连。
5. 手机输入区「+ → 拍照」拍一张，确认附件上传并出现在消息草稿中。
6. 设置 → 屏幕 → 保持屏幕常亮，确认切到后台后释放、回来重新持有。
7. 发布新构建后重新打开，确认出现「工作台有新版本」，点「重新加载」才更新。

## 已知边界

- iOS 没有 `navigator.vibrate`，触觉反馈需要 Capacitor/原生壳；当前不做。
- Web Push 只能唤醒通知，不能做真正的后台任务或后台同步。
- Passkey/WebAuthn 登录尚未接入；目前仍使用访问令牌。
- View Transitions 未全局启用；现有 Motion 动效已经覆盖主要切换，后续应先用 Safari Web Inspector 做性能剖面，再决定是否引入。
- iOS 启动图未单独生成，首次启动可能短暂白屏；不影响功能。
- 通知内容默认不带消息正文；如果以后需要“显示摘要”，应做成显式设置并提示锁屏泄露风险。
- 旧标签页的静态资源缓存最多保留两个历史版本；跨过两次以上更新仍未刷新的页面，遇到按需加载的旧 chunk 时仍可能失败。
