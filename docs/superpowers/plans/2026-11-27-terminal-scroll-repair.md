# 终端滚动修复 Implementation Plan

> **For agentic workers:** 本轮用户显式选择 `/weeco`。只使用团队 workspace `w50` 中的真实 Herdr 成员；负责人负责整合与最终验收。不得再委派或创建成员。任务按下列复选框执行，不进行未经用户要求的 Git 提交。

**Goal:** 桌面触控板与手机拖动能及时、连续地滚动正确的终端内容，不再等待半屏、不丢小幅位移、不在抬手后弹出键盘。

**Architecture:** Ghostty 继续渲染镜像并处理键盘输入。后端通过 `pane.get`/`pane.scroll` 控制 Herdr 原生历史，对无历史的 CLI 单独验证应用滚动能力。前端将 wheel/touch 统一为带余量的行数，并用单请求并发与待发合并控制调用；每个手势只消费一次。

**Tech Stack:** React 19、TypeScript、Ghostty WASM 0.6、Fastify、Herdr RPC、node:test、Playwright Chromium/WebKit。

**执行结果（2026-11-27，含后续补齐）：** 原生历史与零host历史的全屏Claude滚动均已完成，完整工作台桌面/手机尺寸验收通过，4310已更新。此前未发现安装版Herdr 0.9.3已有terminal.scroll，错误地认为必须新增上游接口；现已由负责人接入并通过1621项全量测试（0失败、4跳过）。两名成员此前的turn 3/report revision 3按原生路径范围验收并正常关闭，后续应用路径由负责人补齐。最新证据见 `.reports/application-scroll-fix.md`；工作区保留、未提交、未合并、未正式发布。

---

## 授权和统一接口

- 工作区：`/Users/zhangyw/.herdr/worktrees/better-herder-ui/weeco-terminal-scroll-repair`，分支 `weeco/terminal-scroll-repair`。
- 用户选择：复制原未提交连接接管修复作为基线，原目录不变；不做原型，直接实现。
- 原始材料与完整协议：`.weeco/materials/terminal-scroll-diagnosis.md`。
- UI 不改布局与样式；保留桌面、959px手机、暖色、按键条。手机抬手不focus，点击可focus。
- 执行上限：以下所有任务，无优先级分级。禁止操作5525/4310，禁止向已有真实会话输入。无提交、合并、删除或发布授权。

统一请求：
```ts
interface TerminalScrollRequest { lines: number; column?: number; row?: number }
interface TerminalScrollState {
  mode: 'history' | 'application' | 'unavailable';
  offsetFromBottom: number;
  maxOffsetFromBottom: number;
  viewportRows: number;
  applicationInput?: 'herdr';
  message?: string;
}
```
GET/POST `/api/panes/:paneId/terminal-scroll`。lines为整数，正数向下/较新输出。history目标为`clamp(offsetFromBottom - lines, 0, maxOffsetFromBottom)`。响应是实际状态。未知能力不得伪装成功。`application` 通过现有控制器发送terminal.scroll，由Herdr选择实时编码；返回的host偏移不代表应用内部位置。

## Task 1: 后端滚动与应用能力（senior成员）

**Files:** 新增 `shared/terminal-scroll.ts`、`server/terminal-scroll.ts`、`server/terminal-scroll.test.ts`；接入 `server/app.ts`。复用已有HerdrClient，并在保留连接接管基线的基础上向 `server/terminal-sessions.ts` 追加逻辑滚动；`server/herdr-service.ts` 未改。

- [x] 建立 fake RPC 驱动的回归：native历史offset=10/max=100，lines=-2后请求pane.scroll的offset为12；没有向PTY发PgUp；上下边界截断；无效输入拒绝；mode未知明确unavailable。
- [ ] 按原计划先观察原生路径的断言RED。实际偏差：首轮RED为模块缺失错误，不能计作断言RED；后续无历史提示补测有28通过/3断言失败的RED，最终31/31 GREEN。保留此偏差，不补写虚构证据。
- [x] 用已有HerdrClient调用pane.get/pane.scroll实现原生历史路径；每个请求不得spawn CLI。
- [x] 只在隔离PTY/可靠CLI实现资料中核实无history CLI滚动。成员初次验证未开启全屏，结论不足；负责人后续用同版本源码、全屏虚构会话和真实Herdr控制器确认terminal.scroll可用。以 `.reports/application-scroll-fix.md` 为准，旧成员报告保留为调查过程。
- [x] 添加GET/POST路由，沿用鉴权、pane查找、错误处理。验证missing pane、RPC失败、历史变零/变大、不可用能力以及0 lines不发应用输入。
- [x] 运行定向测试与`npm run check`，汇报实际输出、未验证边界与CLI能力依据。

## Task 2: 浏览器先补行为回归（mid成员）

**Files:** `tests/terminal-scroll-browser.test.ts`、`tests/helpers/terminal-scroll-harness.ts`。成员未修改生产文件和负责人拥有的旧unit tests。

- [x] 编译真实TerminalPaneView与真实Ghostty WASM，用隔离HTTP和底层WS响应提供屏幕；没有mock React组件或滚动实现。
- [x] RED：height650时wheel -24px必须产生向历史的请求，不能等待325px；20个-2px不能全部丢失。
- [x] 验证line/page deltaMode、原生history不发送PgUp、手机拖动结束activeElement不变为textarea、点击仍可focus。
- [x] 覆盖单请求并发、快速反向、读取/写入失败后不重放、touchcancel、pane切换。
- [x] Chromium桌面和390×844手机、WebKit桌面及手机合成事件代理；assert.ok带消息，测试有timeout和finally释放browser/server。
- [x] 第一轮交付新增RED测试及失败证据；整合后经turn 2/3完成GREEN与独立反例检查。最终成员17项加负责人页网格1项，共18/18通过。

## Task 3: 行距累计和请求合并（负责人）

**Files:** 替换 `src/terminal-scroll.ts` 的整页累计器；新增 `src/terminal-scroll-queue.ts`；更新 `tests/terminal-scroll.test.ts`，新增 `tests/terminal-scroll-queue.test.ts`。

- [x] RED：`40px / 20px行高 => 2行`；`20次2px => 2行`；余量小于一行；line模式直接使用行数；page模式乘可见行数。
- [x] RED：第一请求挂起时后续连续移动合并；请求失败清空pending，不自动重发可能已经执行的应用输入；dispose后忽略旧响应。
- [x] 以实际行高归一化，保留小数余量；不以host半高作为手势阈值。
- [x] 实现single-flight queue，对pending累计整数lines、限制单次请求2000行；按最新生命周期接收状态和错误。
- [x] 运行 `node --import tsx --test tests/terminal-scroll.test.ts tests/terminal-scroll-queue.test.ts`；另经RED/GREEN补齐单位切换与边界定向清理。

## Task 4: 手势接线（负责人）

**Files:** 新增 `src/components/terminal-gestures.ts`、`src/components/terminal-geometry.ts`；调整 `src/components/TerminalPaneView.tsx`、`src/App.tsx`；替换旧 `tests/terminal-touch.test.ts` 正则断言为行为覆盖，新增几何与页网格回归。

- [x] 明确滚动根因：整页键使手势先无响应后跳跃；Ghostty默认wheel在镜像中没有真实历史。修法：stage统一消费并调用已验证后端滚动路径。
- [x] 初次GET能力，wheel/touch产生lines进入queue。保留键盘、IME和快捷键条；移除所有Agent统一scrollWithKeys分支。
- [x] 手势仅在起始做纵向判定；纵向拖动后连续处理；touchend capture抑制focus；touchcancel/切pane/visibilitychange停止惯性。
- [x] 惯性按rAF真实时间计算，触边/失败停止，方向改变及时响应。pinch/horizontal wheel不触发终端输入。
- [x] 错误放终端就地反馈，不让scroll错误冒充连接中断；重试只刷新能力/状态，不重放旧滚动输入。
- [x] 运行负责人unit tests及成员browser tests，记录真实GREEN。页网格回归先验证旧快照90行错误，再确认采用当前30行协商网格。

## Task 5: 最终验收与交付（负责人）

- [x] 检查backend和browser成员产物，按当前版本实测并给各自turn 3/report revision 3写accept报告。
- [x] 在worktree运行 `npm run check`、`npm run lint`、`npm test`、`npm run build`。默认并发1614通过/1失败/4跳过；唯一失败的app测试文件单独206/206通过；四路并发完整复测1615通过/0失败/4跳过。未把首轮失败改写为通过。
- [x] 完成native history和application两条路径验证。后续显式开启隔离Claude全屏模式，使用已有terminal.scroll证明host最大偏移为0时内容仍可双向移动；最终工作台桌面与手机尺寸均通过，原“等待上游接口”的结论已纠正。
- [x] 使用worktree最终构建验桌面1440×900和手机390×844，真实历史偏移分别0→2、0→7；保存无敏感会话文本的截图/记录。未验真实iPhone/PWA。
- [x] 核对原目录baseline哈希、worktree分支和git状态；报告工作区路径/分支/workspace/未提交文件。两份diff及baseline.patch的SHA256一致。
- [x] 两成员在上述明确范围内accept pass并正常close；自建QA Herdr、临时HTTP与浏览器已退出。worktree保留，用户未授权提交或合并。团队原验收不涵盖后来补齐的应用路径，后者已由负责人另行完成验证。
