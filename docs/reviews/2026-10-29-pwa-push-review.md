# Better Herdr PWA / Web Push 独立审查

审查日期：2026-10-29。审查期间有并行源码更新，以下按最终复核快照列出仍存在的问题；已修复的 waiting worker 和重复点击问题不计入发现。基准为未提交工作区；`public/sw.js` 为 `CACHE_VERSION = 'v2'`，已包含 `cacheEntryAssets` 和 `CACHE_URLS`。行号对应本次读取的文件。

范围：指定的 SW、注册与提示组件、推送服务、推送路由、静态响应头、`publish` 接线和测试；为核对完整调用链，补读 `push-client.ts`、通知设置、App、Herdr 状态来源及 TLS/Vite 配置。未修改源码，未访问真实订阅端点、密钥文件或运行中的服务。仅执行无网络、无文件写入的内存隔离断言；没有运行会写入临时文件的项目测试、构建或真机验收。以下测试说明是覆盖审查，不代表测试已通过。

## P0

未发现有充分证据支持的 P0。

## P1

### R1：一次不结束的推送请求会堵住全部后续通知，并保留后续完整快照

- 位置：`server/push.ts:178,239–242,273–275,291–294`；`server/app.ts:1003`。
- 场景：某订阅的推送服务建立连接后长期不结束响应。默认 `sendNotification` 没有 timeout，`Promise.allSettled` 一直等待它；当前快照后续 Agent 的通知及所有后续快照都停在同一 `observeChain` 后面。其他设备可能收到当前这一条，但之后的通知也停止。
- 影响：WebSocket 不会同步阻塞，但闭包持续持有传入的整个 `Snapshot`，包括消息；持续发布时形成无界排队和内存压力。
- 证据：本地依赖 `node_modules/web-push/src/web-push-lib.js:116,317–318,356–357,395–398` 只有显式传入 timeout 才配置超时。`server/push.test.ts:332–349` 只验证 observe 立即返回，随后主动释放 gate，没有验证后续发送能恢复。
- 修复：配置实际可终止请求的网络超时，并限定排队数量；入队只保存通知需要的 Agent 标识、名称和序列，避免保留完整快照。保持顺序与去重。
- 验收：一个发送永不自然完成，另一个健康设备、另一个 Agent 和后续快照仍应在明确时限内继续处理；超时后不重复发送已经处理的序列。

### R2：订阅 endpoint 只要求 HTTPS，缺少推送目的地边界

- 位置：`server/push.ts:57–72,178,291–294`；`server/app.ts:382–386`。
- 场景：持有工作台令牌及 CSRF 值的调用者登记了推送服务之外的 HTTPS 地址；后续 Agent 状态变化会触发服务端向该地址发送请求。当前没有推送提供商限制，也没有私网、回环、非预期端口或 DNS 解析地址检查。
- 边界：推送路由已有认证和 CSRF 校验，不能据此声称未认证攻击成立。实际可达范围取决于出站网络及 TLS 信任；未进行网络探测。这仍使一个订阅登记接口具备了不必要的服务端请求能力。
- 修复：限制到支持的推送服务域名及端口；若必须允许自定义提供商，对解析结果和实际连接实施私网限制，避免仅校验字符串。拒绝含 userinfo 的 URL。
- 验收：使用离线解析/传输桩，确认非推送目的地在存储和发送之前被拒绝；正规浏览器生成的订阅继续可用。现有 `server/push.test.ts:87–102` 只覆盖协议和形状。

## P2

### R3：服务端已禁用推送，已有订阅的设备仍显示「已开启」

- 位置：`server/push.ts:185–196`；`server/app.ts:379–381`；`src/push-client.ts:101–117,156–165`；`src/components/NotificationSettings.tsx:33–38,85–89`。
- 场景：设备曾成功订阅，随后密钥文件损坏，或 `BETTER_HERDR_VAPID_SUBJECT` 配置无效后重启。服务端明确返回 `available: false`，但设置页仅凭浏览器存在 PushSubscription 显示「已开启」。静默同步失败被吞掉，设置页初始化没有读取 `/api/push/key`，所以既不显示降级原因，也不提示修复。
- 同类恢复问题：订阅文件缺失、不可读或损坏时服务端按空列表运行，只写日志；浏览器本地订阅仍存在。重新打开页面且静默上传成功可以恢复记录，上传失败时界面无法反映实际失效。
- 修复：将浏览器权限、本地订阅和服务端可用/同步状态分别读取；显示已有 reason 和可重试入口。不要把本地订阅等同于可投递状态。
- 验收：保留浏览器订阅，分别模拟损坏密钥、无效 subject、损坏订阅文件及上传失败。`server/app.test.ts:1261–1281` 已检查禁用接口的中文错误，但缺少已有订阅时的界面验证；subject 配置分支也没有专门测试。

### R4：删除 VAPID 密钥后，「重新开启」不能直接修复旧浏览器订阅

- 位置：`server/push.ts:99–107`；`src/push-client.ts:130–137,156–164`；`README.md:36`。
- 场景：按照密钥损坏时的错误提示删除 `push-vapid.json`，重启生成新密钥。旧设备仍持有绑定旧 applicationServerKey 的订阅，静默同步只上传旧记录；显式开启又直接用新 key 调用 subscribe，没有先比较、取消旧订阅。浏览器通常会拒绝不同 applicationServerKey 下重复订阅。
- 影响：服务端可显示 available，设备可显示已开启，但旧订阅不能靠重新上传变成新密钥订阅。手动先关闭再开启可能恢复，当前提示没有说明这一必要步骤。
- 修复：比较现有订阅的 applicationServerKey；变化时在用户操作下取消旧订阅并重新订阅，清理服务端旧 endpoint。同步阶段检测到变化时给出明确恢复入口。
- 验收：用新旧两组密钥及已有订阅桩验证恢复流程；在 Android Chromium、iOS 主屏幕应用验证具体错误与恢复结果。浏览器差异需要真机验证。

### R5：使用墙钟判断订阅版本，时钟回拨时仍可能误删新订阅

- 位置：`server/push.ts:221–224,290,309–315`。
- 场景：发送开始于 T，期间系统时间回拨；用户重新订阅时 updatedAt 小于 T。旧请求随后返回 410，`updatedAt >= startedAt` 仍判定新记录失效并删除。相反，如果原始记录恰好在发送开始的同一毫秒写入，即使从未更新也会被保留，至少推迟本次失效清理。
- 复核：当前代码已由 `>` 改成 `>=`，并新增 `server/push.test.ts:304–329` 的同毫秒重新订阅用例；原先同毫秒误删场景已经修复，不再列为现存问题。残余问题是用时间戳代替记录版本。最终内存断言将发送时钟设为 T、重新订阅时设为 T−1，确认新记录仍被旧 410 删除。
- 修复：比较发送时捕获的记录身份或单调递增版本；只删除发送时的那一版。
- 验收：时钟回拨期间更新 keys、未更新的同毫秒失效记录，以及已有同毫秒重新订阅用例。

### R6：无效加密 keys 被当成有效订阅持久化，且不会被失效清理移除

- 位置：`server/push.ts:69–72,298–305`；`server/push.test.ts:88–91`；`server/app.test.ts:1231`。
- 场景：记录包含非空但不是有效 P-256 公钥/认证密钥的字符串，登记成功；每次发送都会在本地加密阶段失败。失败没有 HTTP 404/410 状态，因此记录持续占用最多 20 条的配额并持续报错。
- 证据：测试明确把 `p256dh: 'p', auth: 'a'` 当成有效输入；真实依赖在 `node_modules/web-push/src/encryption-helper.js:15–28` 检查解码长度，后续加密还要求有效曲线公钥。当前测试的 send 桩绕过了这些校验。
- 修复：在登记和载入时检查 base64url 编码、解码长度和公钥有效性；使用真实生成的订阅 key fixture。确定为本地无效的记录应拒绝登记或隔离，不能作为瞬时服务故障无限保留。
- 验收：畸形编码、错误长度、无效曲线点、合法 keys；非法输入应在登记时得到 400。

### R7：读取已有文件时没有完整落实 0600/0700 权限约定

- 位置：`server/push.ts:113,117–140,182–183`；`server/push.test.ts:45–65,104–109`。
- 场景：从备份恢复的 `push-subscriptions.json` 权限为 0644，启动只读入它，既不 chmod 也不检查模式；没有后续增删时会一直保留该模式。密钥和目录的 chmod 失败则直接吞掉，服务仍报告 available。
- 影响边界：如果父目录已成功收紧为 0700，其他本地用户通常无法遍历目录，不能仅凭文件 0644 声称发生泄漏。但在共享目录、所有者不匹配且 chmod 失败的部署中，两层限制可能同时不成立，且没有可见告警。
- 修复：对已有订阅文件也收紧权限；不要静默忽略安全权限操作失败。无法满足权限要求时禁用推送并报告可操作原因；按部署平台处理不支持 POSIX mode 的情况。
- 验收：已有 0644 订阅文件、宽权限目录、chmod 失败；当前测试只检查新建文件/正常权限路径。

### R8：多标签页会留下失效的 reload 按钮

- 位置：`src/pwa.ts:163–183`；`src/components/PwaPrompts.tsx:156–158,174–182`。
- 场景：A、B 都显示 waiting worker 提示，A 更新后 B 的 controller 也改变，但 B 不清除 updateWorker。B 稍后点击时该 worker 已 active，`SKIP_WAITING` 不产生新的 controllerchange，因此按钮可能没有效果，并留下监听器；WeakSet 还会阻止 B 再次尝试同一 worker。
- 复核：当前新增 WeakSet 已修复同一页面重复点击造成多个 reload 回调的问题，`tests/pwa.test.ts:179–197` 也已补充第二次调用；这一部分不再列为发现。多标签页先后更新仍缺少状态协调。
- 修复：主动点击时检查 worker 是否已 active、controller 是否已切换，必要时直接 reload。其他标签页控制器切换时更新提示状态，不自动重载它们。
- 验收：A 更新后 B 再点击、worker 被替代；B 的按钮完成一次主动 reload，且不影响未操作标签页。需要浏览器验证实际生命周期。

### R9：一个标签页激活新 SW，会立即删除其他旧标签页仍需的资源缓存

- 位置：`public/sw.js:61–67,130–145`；`server/app.ts:909`；`src/App.tsx:32–34`；`src/components/FileViewer.tsx:17`。
- 场景：B 仍运行旧前端，旧版 FileViewer/Tools/PDF chunk 已缓存；A 同意激活 V2。activate 删除所有旧版本缓存并 claim 全部页面。B 没有刷新，但下一次首次使用某个 lazy 组件时，新 SW 不再查询旧缓存；若已离线，或服务器部署清理了旧 hash 文件，就无法加载旧 chunk。
- 影响：B 即使没有同意更新，也可能在正常操作中进入加载错误；「不自动 reload」并不等于保留旧页面的可用性。
- 修复：在旧页面存活期间保留仍需的版本资源，或采用明确的旧页面兼容缓存读取策略，再在安全时机清理。部署侧若保留旧 hash 资产，也应明确保留期。
- 验收：两个版本的标签页，旧 lazy chunk 已缓存，A 更新后 B 离线打开该组件；再验证服务器只保留新 hash 资源的情况。浏览器端实际失败路径需要验证。

### R10：底部提示会覆盖手机输入操作区，缺少避让状态

- 位置：`src/components/pwa-prompts.css:2–16,112–125`；`src/components/PwaPrompts.tsx:164–195`；`src/main.tsx:15`。
- 场景：手机首次打开 Safari，安装提示立即出现；或输入消息时安装/更新提示出现。提示以 fixed 定位在安全区上方 10px，z-index 为 90，整张卡片启用 pointer events，未给输入区预留高度，也未读取输入焦点、键盘或会话发送状态。两张提示还能叠加。
- 结论边界：覆盖底部区域可由布局确认；具体是否压住发送/停止按钮、软键盘弹出后的实际位置，需要 iOS/Android 真机验证，不能凭源码宣称已发生点击事故。
- 修复：输入聚焦时延后低优先级安装提示，或在布局中预留提示空间；更新提示也需要避让主要输入操作。保留现有关闭入口。
- 验收：窄屏、横屏、键盘打开、两张提示同时存在、正在发送；发送/停止和关闭提示均可操作。

### R11：Vite 代理没有读取新增的 TLS/数据目录配置

- 位置：`vite.config.ts:5–6`；`server/index.ts:7,13–19`；`README.md:70,74–75`。
- 场景：设置 `BETTER_HERDR_DATA` 到其他目录，或使用 `BETTER_HERDR_TLS_CERT` / `BETTER_HERDR_TLS_KEY` 指向自定义证书，后端正确启用 HTTPS；Vite 仍只看工作目录下固定的 `.better-herdr/tls/*`，可能以 HTTP 连接 HTTPS 后端。反向情况下，旧固定路径证书也可能让代理误判后端协议。
- 影响：文档支持的配置组合导致开发页面 API/WebSocket 连接失败，用户看到的是代理连接问题，而不是明确的配置原因。
- 修复：前后端采用相同的数据目录、证书路径和 TLS 启用条件；证书显式配置但缺失时明确报错，避免静默降到 HTTP。
- 验收：默认无证书、默认完整证书、自定义数据目录、显式证书路径、只有单个证书/私钥、证书损坏；当前推送/PWA 测试未覆盖这些配置组合。

## 已核对的边界与额外验证项

- **缓存与敏感数据**：当前 fetch 分支在 respondWith 之前排除了 `/api`、`/api/*`、跨源、非 GET、`/sw.js` 和含 Authorization 的请求（`public/sw.js:85–103`）。内存断言确认 `/api`、`/api/state` 和带 Authorization 的静态请求不进入缓存路由。服务端 API 另设 no-store（`server/app.ts:320–324`）。`CACHE_URLS` 也过滤 API/跨源，但会重新发起无 Authorization 的请求，并非保存原认证响应。当前 API 依赖 Bearer、静态根目录为 dist，未发现把消息快照写进 SW Cache Storage 的路径。
- **离线旧状态**：离线回退只返回 HTML 壳，App 再通过 API 取快照；`src/App.tsx:183–185` 未从本地缓存恢复消息。已打开页面失联时继续显示内存里的旧数据属于现有连接行为，不能等同于 SW 泄漏。SW 对非 API HTML/静态响应没有额外检查 private/no-store，且任何 HTML 导航都可覆盖 `/`（`public/sw.js:113–118,137–138`）；当前没有相应敏感路由，未将未来路由风险列为已发生缺陷。若新增 Cookie 认证或非 API 私有页面，必须收紧缓存白名单。
- **SW 静态头**：`server/app.ts:908,916–918` 正确使 `/sw.js`、manifest 和 HTML revalidate，worker 缺失返回 404；`server/app.test.ts:269–284` 有对应断言。查询字符串仍映射同一 worker 文件。源码可确认此处配置，不代表部署代理已经保留响应头。
- **首次安装与离线资源**：当前 V2 已解析 HTML 中 `/assets/` 的入口引用，并接收页面已加载资源列表，不能再把「完全没有预缓存 JS/CSS」当作现存发现。仍需离线冷启动验收；入口资源下载全部失败也不会让 install 失败。另有 `staleWhileRevalidate` 的后台更新 Promise 没有传入 `event.waitUntil`（`public/sw.js:136–143`），缓存命中后 worker 若被回收，刷新写入可能不能完成；需要验证 worker 生命周期，现有正则测试不能证明后台更新完成。
- **payload 与深链**：`server/push.ts:275–282` 仅组装 Agent 名称、状态文案、标识及编码后的相对 URL，没有读取消息正文。名称本身仍会出现在锁屏，这是当前明确的产品行为。新窗口 URL 经同源校验（`public/sw.js:261–271`）；已有窗口只接收 Agent 标识，App 再在真实快照中解析（`src/deep-link.ts:19–26`），没有直接执行 payload URL 的路径。需要补充真正调用 click handler 的同源/跨源/畸形 URL 测试，不能仅凭源码含有函数名判断通过。
- **baseline、重复与重启**：首快照和新发现 Agent 静默建立 baseline；同一快照 attention 优先，序列不变不再发；子 Agent 不通知。单进程 observeChain 保序，404/410 清理与其他失败保留有测试覆盖。baseline 不落盘，服务器重启会重新建立，因此不会补发停机期间事件；这是当前明确边界。`publish` 在 `source.start()` 之前接好，且在广播之后调用 observe（`server/app.ts:988–1005,1022`），未发现必须先有浏览器连接才观察状态的问题。缺少完整的 publish → push 事件集成测试以及带已有订阅的重启验收。
- **配置降级**：VAPID subject 环境变量确实被读取；未指定时用默认值。密钥缺失生成新文件、语法损坏禁用并给出中文 reason，已有测试；R3/R4 是降级呈现与恢复链路缺口。TLS 配置完全不存在时启动 HTTP；任何一侧文件存在或显式配置时会尝试读取两侧，缺失/损坏会启动失败（`server/index.ts:15–19`），并非文档所称「否则使用 HTTP」（`docs/https.md:106`）。应修正文档并给出指向缺失/损坏文件的配置错误；显式 TLS 错误不宜自动回退明文。
- **iOS / Android 与关闭行为**：iOS Safari 采用分享安装说明；Android 仅捕获 beforeinstallprompt 后显示安装按钮。独立窗口不显示安装提示；关闭安装提示有 30 天冷却，关闭更新提示只清组件状态。没有自动调用 applyUpdate 的路径，其他标签页 controllerchange 也不会自动 reload。桌面宽屏不显示自定义安装卡片，与 README 中「桌面 Chromium 会显示安装提示」的表述有差异。`isIosSafari` 仅排除几个浏览器标记（`src/pwa.ts:27–31`），没有排除所有 App 内嵌 WebView；需要用微信等实际 UA 验证，避免显示不可完成的 Safari 分享步骤。
- **更新入口复核**：`src/pwa.ts:121–125` 已同时检查 installing 和 waiting，`tests/pwa.test.ts:145–159` 已加入跨页面 waiting 场景。初次读取时发现的入口缺失已在并行更新中修复。
- **StrictMode**：提示组件为媒体查询、window 事件和 message 事件提供了清理；注册 effect 的 active 标记阻止旧回调更新状态。开发构建不注册 SW，因此不能声称普通开发 StrictMode 会重复注册。注册帮助函数自身没有解除 updatefound/statechange 的途径；生产模式组件重挂载或用生产条件做 StrictMode 验收时，旧闭包仍可能保留，应补充重挂载检查。没有证据表明当前代码因此会自动 reload。
- **平台验证**：push 在任意同源可见窗口存在时直接返回（`public/sw.js:219–220`），未要求窗口已经登录、实时连接健康或正在查看目标 Agent；需要验证断线页/登录页可见时是否应继续系统提醒。该分支也不调用 showNotification，而 subscribe 声明 userVisibleOnly；iOS/Android 对这种行为的实际策略后果需要真机验证，本次未将平台撤销权限等后果认定为事实。所有窗口关闭时的 pushsubscriptionchange 只会遍历空窗口列表，没有恢复动作；下次启动可尝试恢复，不保证关闭期间持续投递。

## 总结

当前实现没有显示出把 API、Bearer 认证响应或消息正文持久化进 SW 缓存的路径；推送 payload 与新窗口深链也有明确边界。优先修复 R1 的发送超时/队列上界和 R2 的推送目的地校验，再补齐服务端降级状态、密钥轮换及并发清理。其余 P2 主要影响多标签页可用性、已有文件权限、设备恢复和手机操作连续性。现有测试覆盖基础分支，但 SW 多为源码正则断言，尚不能作为离线、多版本更新或 iOS/Android 通知策略的验收证据。

## 最终复核快照

以下为本次实际读取源码的 SHA-256 前 16 位，用于辨别后续并行改动；不代表提交版本。复核期间这些文件保持一致。

| 文件 | 摘要 |
| --- | --- |
| `public/sw.js` | `605e3548f041bfb9` |
| `src/pwa.ts` | `58fcbb20ad9bf46d` |
| `src/components/PwaPrompts.tsx` | `ef8f76cfa9914598` |
| `src/components/pwa-prompts.css` | `beadd0ed814f17b4` |
| `server/push.ts` | `c5be4e71bb1a0451` |
| `server/app.ts` | `7a5ec32be2970109` |
| `tests/pwa.test.ts` | `fc4727aa1a8206c2` |
| `server/push.test.ts` | `f4e204af11e4a32b` |
| `src/push-client.ts` | `33509826d0a1430f` |
| `src/components/NotificationSettings.tsx` | `896192344b1958b6` |
| `src/App.tsx` | `51e47cb69ddd230c` |
| `server/index.ts` | `77cefd9c190d6d20` |
| `vite.config.ts` | `d6cab2e1a67b31bb` |
