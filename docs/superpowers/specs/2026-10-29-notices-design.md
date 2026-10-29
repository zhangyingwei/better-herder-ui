# 统一消息提示系统设计

日期：2026-10-29
状态：已确认

## 背景

全站原本只有一个 `toast: string` 状态，18 处调用复用同一个通道；Herdr 离线条、工具面板加载/错误、设置保存反馈各自为政。由此带来：

- 后到的提示直接覆盖前一条，`正在启动…` 会被成功消息顶掉；
- 成功、进行中、错误共用同一外观与 4.5s 时长，错误容易被错过；
- 手机端底部 toast 压住输入框，键盘弹起时不可见，关闭按钮远小于 44pt；
- 无统一的读屏播报区域，内容就地更新时可能不重新播报。

## 目标

一套带语义的消息提示系统：桌面端右上角堆叠，手机端 iPhone 风格的顶部横幅，内嵌提示共用同一套视觉语言。

## 非目标

- 不引入提示内的“重试”动作按钮；重试仍走各自面板已有的入口。
- 不改对话内的消息列表、运行状态与文件预览错误。

## 数据模型

```ts
type NoticeTone = 'success' | 'info' | 'progress' | 'error';
type NoticeInput = { key?: string; tone: NoticeTone; message: string };
type Notice = { id: string; key: string; tone: NoticeTone; message: string; updatedAt: number; revision: number };
```

`key` 缺省为 `${tone}:${message}`，因此相同文案天然去重。`id` 与 `key` 相同；同 key 再次出现时就地更新并递增 `revision`，卡片重新挂载以触发读屏播报。

纯函数放在 `src/notifications.ts`：

- `addNotice(list, input, now)`：同 key 更新，否则插到最前；存储上限 5 条，超出时先淘汰最旧的自动消失类（success/info），再淘汰 progress，最后才是 error。
- `dismissNotice(list, id)`：移除单条。
- `resolveKey(list, key)`：移除指定 key，用于“草稿同步成功”清掉之前的失败提示。
- `visibleNotices(list, mobile)`：桌面取最新 3 条；手机取 2 条，且优先保留错误，剩余名额给最新的自动消失类，最终仍按时间倒序展示。
- `noticeLifetime(tone)`：`success/info = 3500ms`；`progress/error = null`。

## 呈现

### 桌面端

- `position: fixed`，`top: 76px`，`right: calc(16px + var(--notice-inset, 0px))`，宽 340px，纵向 gap 8px，`z-index: 200`。
- 右栏工具面板展开时由 `App` 把 `--notice-inset` 设为面板宽度，提示整体左移避让。
- 卡片：暖白底、1px 边框、12px 圆角、语义色圆形图标，12px 正文，32px 关闭点按区。
- 进场：`opacity + y(6→0)`，临界阻尼弹簧（`damping 1.0, response 0.35`）；无手势动量，不弹跳。

### 手机端

- `top: calc(env(safe-area-inset-top) + 8px)`，左右 12px，浮在顶栏之上，避开输入框、键盘与 Home Indicator。
- 材质：半透明暖白 + `backdrop-filter: blur(20px) saturate(180%)`，16px 圆角，顶部高光边，30px 语义色图标，15px / 500 字重正文，最多 3 行。
- 进场：从 `y: -100%`、`scale: .96` 弹入，临界阻尼。
- 关闭：整卡上滑 1:1 跟手，松手把速度交给弹簧，用动量投影（`0.998`）判断归位还是飞出；点按收起；右上角 44×44 关闭点按区。

### 内嵌提示

`Tools` / `LiveBrowser` 的 `.tools-notice` 改为共享的 `<InlineNotice>`，位置仍留在工具面板内，采用同一套 tone 令牌与图标。Herdr 离线条保持内嵌常驻，套用同一套颜色；连接恢复时补发一条 success「Herdr 已重新连接」。

## 行为

- `success/info` 3.5s 后消失；悬停、聚焦、手指按住、页面切到后台时暂停计时，恢复后按剩余时间继续。
- `progress/error` 不自动消失；错误手动关闭，同 key 的后续结果会替换它。
- 动画在 `prefers-reduced-motion` 下退化为短交叉淡出；`prefers-reduced-transparency` 下改为不透明底。

## 无障碍

- 成功/信息/进行中使用 `role="status"`，错误使用 `role="alert"`；卡片按 `revision` 重新挂载。
- 关闭按钮 `aria-label="关闭提示"`，桌面 32px、手机 44pt。
- 长文本最多 3 行，完整内容通过 `title` 与读屏可获取。

## 迁移

| 现有调用 | 迁移 |
| --- | --- |
| 启动 Agent（进行中 → 成功/失败） | `progress` + `success`/`error`，共用 key `agent-launch` |
| 关闭项目/Panel/Agent、复制路径、重新检测、设置保存 | `success` |
| 复制失败、非法路径、历史加载失败、实时事件失败、UI 同步失败 | `error` |
| 草稿同步失败（3 处） | `error`，key `draft-sync`；下一次同步成功时 `resolveKey` |
| 设置组件 `onToast` | 改名 `onNotify`，接收 `NoticeInput` |

## 文件

- 新增：`src/notifications.ts`、`src/components/Notices.tsx`、`src/components/notices.css`、`tests/notifications.test.ts`
- 修改：`src/App.tsx`、`src/components/BrowserOriginsSettings.tsx`、`src/components/PreviewScopeSettings.tsx`、`src/components/Tools.tsx`、`src/components/LiveBrowser.tsx`、`src/styles.css`

## 验证

- `tests/notifications.test.ts` 覆盖：同 key 去重与 revision、容量与淘汰顺序、错误不被成功提示挤出、手机端可见集合优先保留错误、各 tone 的存活时长。
- `npm test`、`npm run check`（`tsc --noEmit`）。
- 手动：桌面与 959px 以下各走一遍复制路径、启动 Agent、制造一次草稿同步失败。
