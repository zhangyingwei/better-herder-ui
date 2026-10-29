# PWA / Push 修复复核补充报告

日期：2026-10-29。对照原报告 R1–R11，复核当前工作区源码及指定测试。未修改源码，未连接真实推送端点，未运行真机验收。

结论：未发现 P0/P1；仍有 2 项 P2 缺口，分别属于 R1、R3 的残余分支。因此不能将 R1–R11 全部标为修复完成。

## 逐项结论

| 原编号 | 结论 | 本次核对依据 |
| --- | --- | --- |
| R1 | 部分修复，见 A1 | `server/push.ts:249–251,318–327,375–386`：发送等待有时限，最多排队 32 个通知批次，不再保留完整 Snapshot；底层请求取消仍有缺口。 |
| R2 | 已修复 | `server/push.ts:51–75,125–128`：默认提供商域名白名单及子域名边界，拒绝非 HTTPS、userinfo 和非 443 端口；额外主机由服务端配置追加。 |
| R3 | 部分修复，见 A2 | `src/components/NotificationSettings.tsx:40–61,106–139`：已呈现服务器禁用、读取失败、密钥变化和同步返回 false；密钥检查异常仍被吞掉。 |
| R4 | 已修复 | `src/push-client.ts:126–175,203–209`：比较 applicationServerKey，显式开启时取消旧订阅并重新登记；静默同步不会上传旧密钥订阅。 |
| R5 | 已修复 | `server/push.ts:240,301,402–414`：以单调递增 revision 标识发送记录，清理不再依赖墙钟。 |
| R6 | 已修复 | `server/push.ts:82–107,134–136`：检查 base64url 字符、解码长度、未压缩公钥前缀及 P-256 曲线点；测试改为真实生成的公钥。 |
| R7 | 已修复 | `server/push.ts:152,178,256–267`：目录收紧到 0700，已有密钥和订阅文件收紧到 0600；权限操作失败进入推送禁用分支。 |
| R8 | 已修复 | `src/pwa.ts:179–205`、`src/components/PwaPrompts.tsx:144–152`：重复操作去重，已 activated 的 worker 支持主动 reload，其他标签页控制器切换后撤下旧提示，不自动 reload。 |
| R9 | 已修复，存在已记录的保留期限 | `public/sw.js:69–86,149–180`：保留两个历史 asset cache，matchPreviousAsset 查询旧资源；后台刷新同步注册 event.waitUntil。跨越两代以上仍未刷新的页面不在保留范围内，`docs/mobile.md:105` 已说明该限制。 |
| R10 | 已修复输入聚焦避让 | `src/pwa.ts:60–73`、`src/components/PwaPrompts.tsx:95–113,204–206`：原生输入框、select 和 contenteditable 聚焦时隐藏提示，监听器与动画帧有清理。键盘与布局的真实设备效果未验收。 |
| R11 | 已修复 | `server/runtime-config.ts:20–43`、`server/index.ts:7–8,15–29`、`vite.config.ts:8–15`：共用数据目录、TLS 路径、启用条件及 PORT；端口非法报错，显式/残缺 TLS 不静默降级。 |

## 仍成立的问题

### A1 · P2 · 超时只终止等待，没有取消尚未结束的底层发送（R1 残余）

- 位置：`server/push.ts:251,375–386`；依赖实现 `node_modules/web-push/src/web-push-lib.js:356–357,369–397`。
- 失败场景：推送服务持续缓慢返回响应数据，连接一直有活动但没有结束。web-push 设置的 socket timeout 不能提供覆盖整次响应的绝对截止时间；外层 Promise.race 在 10 秒后释放队列，却没有销毁底层请求。后续通知继续发送时，前面的请求仍可能存活，底层连接及响应缓冲不受通知排队上界约束。
- 已解决的部分：健康设备和后续通知不再无限等待；队列上界、超时报错和失效订阅保留测试均通过。本项不重复原先的「队列永远堵住」结论。
- 建议：让绝对截止时间同时取消实际传输，例如让发送适配器持有并销毁请求，或采用支持取消信号的实现；socket 空闲超时可以保留。
- 验证缺口：现有 `server/push.test.ts:415–445` 使用不结束的 Promise 桩，验证等待结束和后续投递，没有验证真实请求被取消。本次没有向真实端点验证慢响应行为。

### A2 · P2 · 密钥检查异常被解释为成功状态，仍可能误报「已开启」（R3 残余）

- 位置：`src/components/NotificationSettings.tsx:20–22,48–61,123–139`；`src/push-client.ts:140–144`。
- 失败场景：初次 readPushState 成功，服务器 key 接口也返回 available；随后 pushSubscriptionMatchesKey 内再次读取 registration 或 getSubscription 时失败。catch 只将 keyMatches 置为 null，没有记录错误或设置 syncFailed，也不会执行后续订阅上传。
- 结果：渲染只将 keyMatches === false 和 syncFailed === true 视为异常。null 与初始 false 会落入正常状态行，使用第一次读取的 subscribed=true 显示「已开启」，没有提示本次未完成校验/同步。服务器记录丢失时，用户尤其容易把未修复的本地订阅当成可投递状态。检查尚未完成时也会暂时走同一正常状态分支。
- 建议：明确区分检查中、检查失败和已同步；异常进入可见告警及重试入口，完成校验与必要同步后再显示正常开启状态。
- 验证缺口：`tests/push-client.test.ts:16–24` 仅覆盖密钥字节比较，没有覆盖浏览器 API 第二次读取失败及 NotificationSettings 的异常渲染。

## 测试命令与结果

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 退出码 0，TypeScript 检查通过。npm 输出了用户配置项的兼容性警告，没有类型错误。 |
| `npx tsx --test server/push.test.ts server/runtime-config.test.ts tests/pwa.test.ts tests/push-client.test.ts` | 已执行；退出码 1。tsx CLI 创建临时 IPC 管道时遭沙箱 `listen EPERM` 拒绝，测试未启动。属于执行环境限制。 |
| `node --import tsx --test server/push.test.ts server/runtime-config.test.ts tests/pwa.test.ts tests/push-client.test.ts` | 用不启动 tsx CLI IPC 服务的方式执行同一组测试文件；退出码 0，44 项通过、0 失败、0 跳过。 |

通过用例覆盖了发送超时后的后续通知、队列满时丢弃、投递期间重新订阅的 revision 清理、订阅主机与曲线校验、权限收紧、TLS/PORT 解析、多标签页已激活 worker 的主动更新和输入元素识别。SW 缓存保留、matchPreviousAsset 与 waitUntil 在该测试组中主要通过源码断言检查；VAPID 轮换主要测试密钥比较，不能替代完整浏览器订阅及界面异常流程。

## 总结

本轮修复已经解决原报告的大部分问题，指定类型检查及同组 44 项测试通过。剩余 A1、A2 均为有具体失败路径的 P2；建议补上请求取消和密钥检查错误状态后再关闭 R1、R3。未进行 iOS/Android 真机、真实推送服务或多版本浏览器缓存验收，不将这些验证项计作已通过。
