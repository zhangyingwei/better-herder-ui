# PWA / Push 复核问题处理记录

日期：2026-10-29。对应 [原审查](2026-10-29-pwa-push-review.md) 与 [复核补充](2026-10-29-pwa-push-review-addendum.md)。补充报告中的 A1、A2 已在复核后修复，以下是处理方式与验收证据。

## A1 · 推送超时现在会取消底层请求

- 原因：只对返回的 Promise 做 `Promise.race` 只能停止等待；底层 socket 若持续有字节到达，`https` 的空闲超时不会触发，请求仍会存活。
- 修复：默认发送改用 `webpush.generateRequestDetails()` 生成加密请求，再由 `sendPushRequest()` 持有 `ClientRequest`；绝对截止时间到达时调用 `req.destroy(error)`，同时监听 response 的 `end`、`error`、`aborted` 和未完成的 `close`。
- 保留：10 秒默认截止时间、32 个通知批次的队列上界、超时后保留订阅、健康设备继续接收后续通知。
- 测试：
  - `sendPushRequest cancels a request at an absolute deadline even while bytes arrive`：响应持续发送数据但永不结束，30 ms 后仍拒绝，并确认 `destroy` 收到错误。
  - `sendPushRequest writes the encrypted body and accepts a 2xx response`：确认 method、path、body、end。
  - `sendPushRequest preserves the push service status for expired subscriptions`：410 仍带 `statusCode`，可触发订阅清理。
  - `web-push request details work with the cancellable sender`：用真实 VAPID 详情验证 Authorization、Content-Encoding 和 body。

## A2 · 密钥检查有独立的检查和失败状态

- 原因：`keyMatches === null` 同时表示「还没检查」和「检查失败」，渲染会落入正常状态行，把第一次读取到的订阅显示成「已开启」。
- 修复：`NotificationSettings` 增加 `keyChecking`、`keyCheckFailed`，检查期间显示「正在检查通知订阅…」；异常显示「无法确认通知订阅状态」并提供重试。只有密钥匹配且服务端同步完成后才显示正常状态。
- 验收（浏览器注入桩）：
  - 订阅绑定旧密钥 → 显示「通知密钥已更新 / 重新开启通知」。
  - 订阅密钥匹配但上传失败 → 显示「无法同步通知订阅 / 重试同步」。
  - 第二次读取订阅抛错 → 显示「无法确认通知订阅状态 / 重试检查」，不再显示「已开启」。

## 当前验证结果

```sh
npm run check   # 通过
npm test        # 468 项，466 通过，0 失败，2 跳过
npm run build   # 通过
```

浏览器验收（Playwright + 本地 CA 测试浏览器）：Service Worker 为 `better-herdr-shell-v3` / `better-herdr-assets-v3`，缓存入口 JS/CSS 且不含 `/api`；系统返回关闭侧栏和设置；输入框聚焦时安装/更新提示隐藏，失焦恢复；旧 asset cache 可被 `matchPreviousAsset` 读取。真实 iOS/Android 通知权限、锁屏投递和真实推送服务仍需真机验收。
