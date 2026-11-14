# 输入框 @ 引用同项目其他对话

- 日期：2026-11-14
- 状态：设计已确认，待实施
- 范围：对话输入框的 `@` 弹窗与消息正文；只做精确引用，不做代发

## 1. 问题

输入框的 `@` 目前只搜索项目文件：`getComposerToken`（`src/components/Conversation.tsx:80`）只产出 `kind: 'file'`，选中后文件路径进入 `drafts.contexts`，发送时以「项目内参考文件」附在消息末尾。

当用户想让当前对话指挥同一项目里的另一个对话时，只能靠标题描述，Agent 无法确定到底指哪一个。Herdr 本身提供 `herdr agent prompt <TARGET> <TEXT>`，只要拿到准确的 pane id 就能精确投递；缺的是让用户和 Agent 都能稳定找到那个对话的入口。

## 2. 目标

- 在 `@` 弹窗里同时列出同项目内可指挥的其他对话，按标题搜索。
- 选中后把 `@查询词` 原地替换成 `@标题（paneId）`，让当前 Agent 直接读到精确坐标。
- 只注入引用，不改变消息投递对象；跨对话的指挥由当前 Agent 自己用 `herdr agent prompt` 完成。

示例：用户在 A 的输入框里写「帮我看下 @打包发布（wY:p8H） 的进度」，A 的 Agent 可以直接执行 `herdr agent prompt wY:p8H "..."`。

非目标：

- 不做代发、转发或以被 @ 的对话为接收者。
- 不改服务端接口、`shared/types.ts`、草稿与消息结构。
- 不做跨项目 @、子 Agent @、正文提及的点击跳转。
- 不自动改写已插入正文里的标题或坐标。

## 3. 交互

- `@` 触发规则不变：行首或空白之后，查询词到下一个空白为止。
- 弹窗分两段：**对话**在上，**文件**在下；同一个查询词同时过滤两段。
- 对话段是客户端即时匹配（标题子串，忽略大小写），文件段沿用现有 160ms 防抖搜索。
- ↑↓ 在合并后的列表里单线移动（先对话后文件），Enter/点击选中，Esc 关闭；手机端沿用现有内联弹窗和返回键关闭。
- 对话行内容：Agent 类型图标（`AgentMark`）+ 标题 + 右侧状态点（`StatusMark`）。标题超长省略，`title` 属性显示全文；标题为空时显示 Agent 名称。
- 弹窗标题改为「引用对话或文件」；两段都无结果时显示一行「没有匹配的对话或文件」。文件段的加载中、搜索失败重试、空态保持现状。
- 输入框 placeholder 改为「向 X 发送消息，@ 引用文件或对话，/ 查看命令」。
- 选中对话后，插入 `@${title}（${paneId}）`，光标停在 `）` 之后；不额外补空格（token 的 `end` 已吃到当前词尾，插入点本身就在词边界）。

## 4. 可选范围与规则

新增纯函数 `buildMentionTargets`（`src/mentions.ts`）：

- 用现有 `groupProjects`（`src/worktree.ts`）找到当前项目所在分组，分组内所有项目都算「同项目」（包含 linked worktree；主 checkout 已关闭时按现有分组规则处理）。
- 每个 `Panel` 通过 `primaryAgent`（`src/conversations.ts`）取主 Agent；没有 Agent 的对话（只有终端或浏览器 pane）不入选。
- 排除当前对话自身，包括它自己的其他分屏。
- 子 Agent 不是任何 panel 的 primary，天然被排除。
- 返回 `{ paneId, panelId, title, kind, status, activeAt }`。`paneId` 即 `agent.id`（Herdr pane id），`kind` 为 `agent.kind`，`status` 为 `agent.status`。
- 排序：`activeAt` 降序，相同则按标题本地化比较。`activeAt` 取该对话最近一条 `run` 的 `startedAt`；没有 run 时回退到 `panel.createdAt`（`panel.updatedAt` 是首次见到的时间，不能代表活跃度）。
- 标题清洗：去首尾空白，内部换行替换成空格。

状态点映射（`StatusMark` 的 tone）：`running` → running，`queued`（Herdr blocked）→ attention，`done` → done，`error` → error，其余 → idle。

## 5. 数据流与改动落点

- 新增 `src/mentions.ts`：`MentionTarget` 类型、`buildMentionTargets`、`mentionText`。
- `src/App.tsx`：用 `useMemo` 计算当前对话可提及的目标，通过新 prop `mentionTargets` 传给 `Conversation`，再传给 `Composer`；默认 `[]`。
- `src/components/Conversation.tsx`：
  - `ComposerToken` 的 `@` 分支由 `kind: 'file'` 改为 `kind: 'mention'`（该 token 同时覆盖对话和文件两类引用），`command` 分支不变。
  - 合并索引：`optionCount = mentions.length + files.length`；`chooseOption(index)` 先看是否落在 mentions 段。
  - 弹窗按 `role="group"` 分两段渲染，选项仍保留线性 `data-option-index`，`aria-activedescendant` 和滚动定位不变。
  - 选中对话走 `mentionText(target)`，选中文件保持原有 `contexts` 行为。
- `src/components/conversation.css`：分组标题与对话行样式；959px 以下按现有移动端密度微调。
- 不新增服务端接口，不改 `drafts` / `PendingMessage` / `Message` 结构。

## 6. 错误与边界

- 对话在插入后被关闭或改名：正文文本保持原样，发送时不校验、不自动改写；它是一段历史引用。
- 标题重名：正文带 pane id，可以区分；标题含空格也能正常选中，因为选择来自弹窗而非手打。
- 对方处于阻塞或只读状态仍可引用，状态点负责提示；能否投递由 Agent 自己调用的 `herdr agent prompt` 决定。
- 当前项目分组里没有其他可提及对话时，对话段不出现，文件段行为不变。
- 文件提及与斜杠命令的现有行为不变。

## 7. 测试与验收

- 单测：
  - `buildMentionTargets`：同组 worktree 包含、跨项目排除、当前对话与分屏排除、无 Agent 对话排除、子 Agent 排除、`activeAt` 排序、标题清洗与空标题回退。
  - `mentionText`：输出 `@标题（paneId）` 的精确格式。
  - `getComposerToken`：`@` 分支返回 `kind: 'mention'`，邮件地址仍不误判。
  - 合并选项索引：mentions 段与 files 段的边界。
- 手动验收（桌面与手机各一遍）：输入 `@` 出现两段 → 键盘/点击选择对话 → 正文变成 `@标题（paneId）` → 发送后消息保留该文本；文件提及、斜杠命令不回退。样式改动先重建 dist 再验收。
- `npm test`、`npm run build` 通过。

## 8. 已知限制

- 引用的是插入时刻的 pane id；对话重启换 pane 后，旧消息里的坐标失效，需要重新 @。
- 正文里的提及只是文本，不可点击跳转到对应对话（后续可单独做）。
- 只有主 Agent 可被引用；同一对话的其他分屏 Agent 不在列表里。
