# Agent 适配器与统一问答设计

## 1. 背景

工作台目前把三类 Agent（Claude Code、Codex、Pi）的解析混在同一组通用启发式里：

- `server/transcripts.ts` 负责原生日志，但 Codex 子代理、`exec` 原始 JS 工具输入、`request_user_input_async` 都只有零散处理；
- `server/herdr-service.ts` 里散布 `kind === 'codex'` 的终端特判（队列提示、信任、blocked）；
- `server/app.ts` 的问答流程同时依赖原生 interaction 和终端 `agent.read source: visible`；
- `server/question-menu.ts` 用一套通用规则解析所有终端菜单；
- `src/components/Conversation.tsx` 的问答卡片无法区分“真正的提问”“命令审批”“终端状态提示”。

已经暴露的问题：

1. Codex 的 `Action Required` 命令审批被整屏塞进问答卡片，`Reason`、命令、`1/2/3` 选项和 `(y)/(p)/(esc)` 快捷键混在正文里；
2. Codex 的 `Queued follow-up inputs / ? 1 question / ⇧← to answer` 被误判为待答问题；
3. Codex `exec` 工具行曾经只剩一个裸 `exec`，因为输入是原始 JS 而不是 JSON；
4. 分屏变小后终端 TUI 重排，`agent.read visible` 读到的提示被换行/截断，识别不稳定。

同时确认了两个关键事实：

- Codex 的结构化提问 **已经写入 rollout**：`response_item / custom_tool_call / name=request_user_input_async`，包含 `questions[].title/options`；
- Codex 的命令审批（`Yes, proceed`、`Press enter to confirm`）**不在 rollout 里**，只存在于 TUI / app-server 的 live 通道。

因此目标不是“用某一种来源替代所有来源”，而是：**按能力选择最可靠的数据源，并用每类 Agent 自己的适配器解释它。**

## 2. 目标与非目标

### 目标

- 引入内部 Agent 适配器注册表：`claude` / `codex` / `pi` / `generic` 各自负责本类 Agent 的全部解析：消息、工具调用、子代理、问答、审批、信任、配置和命令。
- 问答默认优先使用原生结构化数据，渲染成 Claude Code 式问答卡片；终端画面只在原生数据缺失时使用，整屏终端卡片是最后兜底。
- 把“读什么”和“怎么答”拆开：原生记录负责读，Herdr 终端（未来可选 Codex app-server）负责写。
- 引入固定尺寸的服务端终端镜像，作为终端识别与回答确认的稳定读面；是否常驻、常驻多少由策略控制。
- 每个阶段保持现有 1338 项测试通过，Claude/Pi 不回退。

### 非目标

- 不做可安装的第三方插件运行时；先做内部注册表。
- 不替换 Herdr 的会话/终端模型，不把 Agent 改成 SDK/headless 会话。
- 不在第一阶段接入 Codex app-server；只在设计上预留可选的 `controlChannel`。

## 3. 设计原则

1. **Native-first，按能力降级**：消息、工具、子代理、结构化提问优先原生记录；原生缺失时才用终端。
2. **读面与写面分离**：`AgentTranscript` 是只读来源；回答必须走 live 通道，不能靠写日志。
3. **适配器只做纯解析**：适配器接收普通输入（JSONL 行、屏幕文本、旧状态），返回归一化模型；不直接依赖 Herdr/Axum/Fastify。
4. **UI 只认归一化模型**：前端不再出现 `kind === 'codex'` 的问答分支；所有卡片由统一 `AgentPrompt` 渲染。
5. **不猜**：来源冲突、多个候选、无法确认时降级为终端兜底卡片，不把“可能”当“确定”。
6. **渐进迁移**：注册表先包住现有实现，再逐能力搬移；每一步可独立测试、可回滚。

## 4. 总体架构

```
Herdr panes / status
        │
        ▼
  AgentSnapshotService
        │
        ├── NativeTranscriptSource ──► adapter.transcript.read()
        │        （JSONL + 缓存）
        │
        ├── TerminalMirror ─────────► adapter.terminal.detectPrompt()
        │        （observe + 固定 VT）
        │
        └── PromptCoordinator
                 │  合并 native / terminal / fallback
                 ▼
          Normalized Snapshot
                 │
                 ▼
        Generic Prompt Cards (React)
                 │
          AnswerDispatcher
                 │  adapter.answer.begin()
                 ▼
     Herdr keys / 未来 Codex app-server
```

模块职责：

- **NativeTranscriptSource**：定位会话文件、读取/缓存/分页、把行交给适配器；不再包含任何 Agent 专属语义。
- **TerminalMirror**：只读 observe 流 + 固定尺寸无头 VT；按需 attach，提供稳定屏幕文本、scrollback 和前后帧指纹。
- **AgentAdapter**：每类 Agent 的纯解析与回答策略。
- **PromptCoordinator**：决定当前是否待答、用哪个来源、如何生成 promptId/contentKey、回答后如何确认。
- **AnswerDispatcher**：驱动适配器给出的 `AnswerExecution`，每一轮重新读屏后再决定下一步，并执行验证。

## 5. 归一化模型

```ts
export type PromptKind = 'question' | 'approval' | 'trust' | 'queue' | 'plan' | 'unknown';
export type PromptSource = 'native' | 'terminal' | 'synthetic';
export type PromptConfidence = 'exact' | 'parsed' | 'fallback';

export interface AgentPromptOption {
  label: string;
  description?: string;
  /** Direct key Codex/Claude accepts, e.g. "y", "p", "esc". */
  key?: string;
}

export interface AgentPromptQuestion {
  header?: string;
  question: string;
  options: AgentPromptOption[];
  multiSelect?: boolean;
  /** False when this question allows only its options; absent means free text is available. */
  custom?: boolean;
}

export interface AgentPrompt {
  /** Stable identity: native call id, or a screen fingerprint. */
  id: string;
  kind: PromptKind;
  title: string;
  /** Approval context: why, and which command. */
  context?: { reason?: string; command?: string; text?: string };
  questions: AgentPromptQuestion[];
  allowCancel: boolean;
  source: PromptSource;
  confidence: PromptConfidence;
  /** Server-verified identity used by the client when answering. */
  promptId?: string;
  contentKey?: string;
  questionIndex?: number;
}

/**
 * A prompt read from a transcript is history until it is proven to be the
 * interaction the Agent is waiting on right now. The coordinator keeps this
 * lifecycle separately from the message itself.
 */
export interface PromptRecord {
  prompt: AgentPrompt;
  /** Where the interaction came from: a native call id or a terminal fingerprint. */
  identity: string;
  createdAt: string;
  lastSeenAt: string;
  status: 'pending' | 'answered' | 'expired' | 'cancelled';
  /** What currently proves it is live: blocked status, terminal presence, or both. */
  evidence: { agentStatus?: Status; terminalSeenAt?: string; nativeResultSeen?: boolean };
}
```

兼容策略：

- 第一阶段保留现有 `PendingInput` / `MessageBlock.interaction` 不变，新增 `AgentPrompt`，由协调层把两者映射到统一卡片。
- 稳定后把 `PendingInput` 收敛为 `{ prompt: AgentPrompt; ... }`，`MessageBlock` 新增 `{ type: 'prompt'; prompt: AgentPrompt; answered?: boolean }`，再删除旧的 `interaction` 分支。
- 客户端只依赖 `AgentPrompt`，不感知来源；来源只用于展示“终端兜底”时的降级说明。

回答模型：

```ts
export type AnswerChoice =
  | { option: number; question?: number }
  | { toggle: number; question?: number }
  | { submit: true; question?: number }
  | { keys: string[] }
  | { text: string; question?: number }
  | { cancel: true };

export interface AnswerStep {
  kind: 'key' | 'text' | 'wait';
  value?: string;
  ms?: number;
}

/** The adapter plans one step at a time; the dispatcher loops read → plan → send → re-read. */
export interface AnswerExecutionState {
  before: string;
  sent: AnswerStep[];
  attempt: number;
  /** The current fixed-screen text, refreshed every iteration. */
  current: string;
}

export interface AnswerExecution {
  /** Next action, or undefined when the dispatcher should wait and verify. Never a static full script. */
  next(state: AnswerExecutionState): AnswerStep | undefined;
  verify(before: string, after: string): 'applied' | 'pending' | 'stale';
  maxSteps: number;
  timeoutMs: number;
  expect: VerificationRule;
}

export interface VerificationRule {
  kind: 'prompt-gone' | 'option-selected' | 'native-appended';
  fingerprint?: string;
}

/** The wire request keeps the existing idempotency contract; the new fields ride on it. */
export interface AnswerRequestV2 {
  choice: AnswerChoice;
  requestId: string;
  promptId: string;
  contentKey: string;
  questionIndex?: number;
}
```

回答执行约束：

- 不允许把整个回答过程预设成固定按键序列。Claude 多选会进入复核页，自由输入后提交位置又取决于菜单实际状态，必须每一轮重新读屏再决定下一步；
- 每一轮都由 `PromptCoordinator` 重新确认 prompt 的 `promptId` / `contentKey`；不匹配时返回 `stale`，不发送按键；
- `requestId` 必须由客户端生成并在重试时复用；服务端保留请求摘要与回执，同一 `requestId` 返回 `replayed`，不重复输入；
- 每个 Agent 的回答串行执行，避免两个客户端同时按方向键；
- 发送结果不确定时返回 `unknown`，保留题目可重试，不把未确认当成成功。
```

## 6. AgentAdapter 接口

```ts
export interface AgentAdapter {
  readonly kind: AgentKind;

  /** Capability discovery stays Agent-specific: models, reasoning, commands, subagents. */
  capabilities(input: CapabilityInput): AgentCapability;

  transcript: {
    /** Parse already-decoded rows. IO/caching stays in NativeTranscriptSource. */
    parse(input: TranscriptParseInput): ParsedTranscript;
    /** Native structured prompts, e.g. AskUserQuestion / request_user_input_async. */
    prompts(parsed: ParsedTranscript): AgentPrompt[];
  };

  terminal: {
    /** Parse the fixed-size screen into a prompt, or null when this is not a prompt. */
    detectPrompt(screen: string, context: TerminalPromptContext): AgentPrompt | null;
    /** Explicitly classify known non-prompts (queued follow-up footer, status line). */
    isNoise(screen: string): boolean;
  };

  answer: {
    /** Start one serialized answer; the dispatcher drives next() by re-reading the screen. */
    begin(prompt: AgentPrompt, choice: AnswerChoice): AnswerExecution;
  };

  /** Optional: Agent-specific tool-card normalization and child discovery. */
  tools?: { toBlocks(call: RawToolCall): MessageBlock[] };
  children?: { parse(files: ChildFile[]): ParsedChild[] };
  config?: {
    parseModelFooter(screen: string): { model?: string; reasoning?: string };
    parseCommands(input: CommandInput): SlashCommand[];
  };
}
```

注册表：

```ts
const adapters: Record<AgentKind, AgentAdapter> = { claude, codex, pi };
const adapterFor = (kind: AgentKind): AgentAdapter => adapters[kind] ?? genericAdapter;
```

目录建议：

```
server/agents/
  types.ts            # AgentAdapter、归一化模型、共享工具
  registry.ts
  generic/            # 现有 question-menu 通用规则的收口
  claude/
    transcript.ts
    prompts.ts
    answers.ts
    index.ts
  codex/
    transcript.ts     # rollout、exec、request_user_input_async、子代理
    terminal.ts       # Action Required、队列提示、noise
    answers.ts        # y/p/esc、方向键、文本
    index.ts
  pi/
    ...
```

约束：

- 适配器不得 import `herdr-service.ts` / `app.ts` / `transcripts.ts` 的 IO 实现；
- 共享的纯函数放在 `server/agents/shared/`（例如 JS 输入提取、markdown 预览、screen 归一化）；
- 每个适配器都必须有 `generic` 兜底，不允许抛异常穿透到快照构建。

## 7. 数据源选择矩阵

| 能力 | Claude | Codex | Pi |
| --- | --- | --- | --- |
| 消息 / 思考 | 原生 JSONL | 原生 rollout | 原生 JSONL |
| 工具调用 / 文件卡 | 原生结构化 | 原生 + exec 原始 JS 归一化 | 原生 |
| 子代理 | `subagents/agent-*.jsonl` | `parent_thread_id` 的 rollout | 不推断 |
| 结构化提问 | `AskUserQuestion` 原生 | `request_user_input_async` 原生 | 暂无，终端兜底 |
| 命令审批 | 终端（权限提示） | 终端（`Action Required`） | 终端 |
| 信任/启动菜单 | 终端 | 终端 | 终端 |
| 队列/状态提示 | 终端 | 终端 | 终端 |
| 回答动作 | Herdr 按键 | Herdr 按键（未来可选 app-server） | Herdr 按键 |
| 回答确认 | 原生追加或终端 | 终端指纹（原生日志滞后） | 终端指纹 |
| 模型/推理 | 原生 + 底栏 | 原生 + 底栏 | 原生 + 底栏 |

规则：

- 原生存在且可解析时，终端只用于**确认**，不用于生成第二份 prompt；
- 原生缺失或不可解析时，才使用 `adapter.terminal.detectPrompt`；
- 终端解析失败时，返回 `kind: 'unknown'`、`confidence: 'fallback'` 的终端画面卡片，保留按键，不再伪装成问题；
- `isNoise` 命中的屏幕（队列提示、状态行、working 行）不生成 pending prompt。

### 7.1 提示生命周期与可操作性

“原生记录里有一条提问”只说明它曾经出现过，不说明现在还能回答。协调层必须把**历史内容**和**当前可操作交互**分开：

- `PromptRecord.status` 只有 `pending` 的提示才能进入 `pendingInput`；`answered` / `expired` / `cancelled` 只作为历史消息渲染，不能回答。
- 原生提示要成为 `pending`，必须同时满足：
  1. 对应工具调用还没有产生完成结果（没有 tool result / 没有 turn 继续推进的证据）；
  2. Agent 当前处于 blocked/queued，或固定 VT 当前屏幕上仍能看到同一提示；
  3. 它是最新的未解决交互，而不是被后续审批、后续提问取代的旧记录。
- 终端审批在可见时是权威的：如果屏幕上出现新的 `Action Required`，即使原生日志里还有旧的异步提问，也以当前审批为准；旧提问标记为 superseded/expired。
- 原生结果已经落地、Agent 已继续运行且屏幕上没有该提示时，提示自动转 `answered`/`expired`，不复活历史问题（保留现有 `herdr-service.ts` 的防复活逻辑）。
- 去重键是 `callId + contentKey`；同一交互的重新渲染不生成新卡，也不重置已答状态。
- 异步提问的完成、取消、超时和断线恢复条件由各适配器定义，不能共用一条“看到就算”的规则。
- 证据不足时不生成 `pendingInput`；如果屏幕明确在等待输入但无法结构化，降级为终端兜底卡片。

## 8. TerminalMirror 与固定 VT

### 8.1 目的

为终端识别和回答确认提供**固定尺寸、持续更新、带 scrollback** 的读面，替代依赖面板大小的 `agent.read source: visible`。

### 8.2 数据流

```
herdr terminal session observe <pane> --cols 120 --rows 40
        │  terminal.frame（base64 ANSI）
        ▼
  createTerminalScreen({ columns: 120, rows: 40 })
        │  write()
        ▼
  render(OutputFormat.PlainText)  ← 适配器在需要时读取
        │
        ├─ detectPrompt(screen)
        ├─ verify(before, after)
        └─ fallback text
```

### 8.3 生命周期与策略

- **能力前置条件（Phase 0 必须完成）**：先验证 `observe --cols/--rows` 是只读投影还是会改变 PTY；同时验证固定 VT 能否读到被 TUI 因窄屏裁掉/重排的内容。验证通过前，TerminalMirror 不能作为回答正确性的依赖，继续使用现有读屏路径。
- 使用只读 observe，不接管输入和尺寸；
- 仅在以下情况 attach：
  - 面板已打开且 Agent 是 codex/pi 或当前适配器需要终端；
  - Agent 正在运行、blocked，或存在待答提示；
  - 回答验证需要前后帧；
  - 原生来源明确缺少结构化提问。
- 关闭面板、Agent 退出、空闲超过 TTL 后 detach；
- 用有界 LRU（默认 12 个镜像）控制进程和内存；
- 首帧是完整屏幕，晚 attach 也能立即解析；
- 若 `observe --cols/--rows` 被证实会改变 PTY 尺寸，则停止用不同尺寸 observe，改为：
  - 固定 PTY 网格 + 浏览器缩放显示；或
  - 由 Herdr 提供真正的只读固定尺寸读屏接口；
  - 在确定修复前，终端识别继续读当前 PTY 的 visible 屏幕，不引入第二个尺寸来源。
- 固定 VT 只能稳定“读面”，不能恢复 TUI 在窄屏下已经隐藏或硬换行的内容；任何“镜像里看不到”的判断都不能当作 Agent 已不再等待。

**Phase 0 能力验证结果（2026-11-16，隔离 pane `w3R:p6`）**

- `observe --cols 80 --rows 24` 期间，pane 内 `stty size` 仍为 `40 120`：该参数是只读投影，不改变 PTY。
- 投影帧的 `width/height` 为 80×24；把同一组帧回放到 120×40 固定 VT，内容与 80×24 回放一致（短屏样例）。
- 窄投影会裁剪硬行而不是换行：在 120 列 PTY 打印 110 个 `A`，80 列 observe 回放后只剩 80 个。因此镜像投影宽度必须 ≥ PTY 宽度，默认采用 200×60（覆盖 120×40 与超宽窗口）；不能把“镜像里看不到”当作提示已消失。
- 多浏览器尺寸冲突不成立：observe 是独立只读流，投影尺寸不影响 PTY；控制流的尺寸仍由终端会话决定。
- 结论：TerminalMirror 可以用于**识别与前后帧比对**，但回答确认仍以现有 fresh visible read 为准；镜像不得单独作为“已回答”的证据。

### 8.4 性能预算（实测）

- 单个 observe 进程：RSS 约 8.5 MB，CPU 约 0–0.1%；空闲 8 秒 3 帧（约 28 KB），活跃输出 8 秒 21 帧（约 36 KB）。
- 单个 120×40 无头 VT：约 2.5 MB；30 个约 76 MB 增量。
- 30 个 Agent（5 活跃、25 空闲，每 Agent 每秒渲染一次）10 秒 CPU 约 214 ms，约 2% 单核。
- 目标稳态：≤12 个镜像，进程内存约 100 MB，VT 约 30 MB，CPU <5% 单核；超过上限按 LRU 释放。
- 若未来证明需要 30+ 常驻，需重新评估是否改为单进程多 VT、或只在 blocked 时 attach。

## 9. 问答卡片

### 9.1 卡片层级

1. **原生结构化提问**：`source: 'native'`、`confidence: 'exact'`；问题、选项、多选、自由输入、取消都来自原生记录。
2. **终端解析出的提问/审批**：`source: 'terminal'`、`confidence: 'parsed'`；适配器提取标题、原因、命令、选项、快捷键。
3. **终端兜底**：`kind: 'unknown'`、`confidence: 'fallback'`；显示终端画面和可用按键，明确标注“未能解析”，不再冒充问题。

### 9.2 卡片形态

- 问题卡：与 Claude Code 一致：标题、问题、选项按钮（label + description）、多选提交、自由输入、取消、多题导航。
- 审批卡：标题“Codex 请求执行命令”、原因、命令（等宽）、选项（允许一次 / 总是允许 / 拒绝并说明），每个选项带快捷键提示。
- 信任卡：保留 Pi 现有的“信任此目录”单选项，文案统一。
- 兜底卡：终端画面 + 按键；不展示假的选项。

### 9.3 回答流程与安全契约

1. 客户端提交 `AnswerRequestV2`：`choice` + `requestId` + `promptId` + `contentKey`；
2. 协调层重新读取当前 prompt，校验 `promptId` / `contentKey` 仍匹配且状态为 `pending`；不匹配直接返回 `stale`，不发送按键；
3. 同一 `requestId` 的重试返回已保存的回执（`replayed`），不重复输入；服务端保留请求摘要、时间窗和结果；
4. 每个 Agent 一把回答锁，多个客户端同时回答时串行执行；
5. 适配器 `begin()` 创建执行器；调度器循环“读当前屏幕 → `next()` → 发送 → 重新读屏”，直到 `verify()` 判定完成；`y`、`esc`、方向键+Enter、文本都不是一次性预设；
6. `AnswerDispatcher` 通过 Herdr 发送并等待；
7. 适配器 `verify()` 用固定 VT 的前后帧或原生追加确认；
8. 返回 `delivered` / `applied` / `stale` / `not-waiting` / `unknown` / `failed`；`unknown` 时保留题目可重试，不把未确认当成成功。

### 9.4 逐题语义

- `AgentPromptQuestion.custom` 是**每题**的能力，不能用全局开关替代；Claude 同一组题里可能有的题只允许选项、有的题允许自由输入；
- 多选必须显式区分 `option`（单选）、`toggle`（勾选/取消）和 `submit`（提交选择），并带 `question` 索引；
- 不允许用裸按键序列去补多选语义；按键只作为终端兜底或审批快捷键（如 Codex 的 `y`/`p`/`esc`）；
- 题目切页、已回答但未提交、复核页等状态都由 `questionIndex` 和 `PromptRecord` 表达，客户端不自行推断。

## 10. 每类 Agent 的适配重点

### Claude

- 原生：消息、工具、`AskUserQuestion`、子代理、后台任务。
- 终端：权限提示、启动信任、其他对话框。
- 回答：选项/方向键/文本，确认优先看原生 interaction 的 tool result，其次看屏幕。
- 迁移风险：现有 `interaction` 和 PendingInput 行为不能变。
- Claude 2.1.325 的启动信任屏是箭头行（默认 `No, exit`，第二项 `Yes, I trust this folder`），没有编号菜单；本轮适配器能识别，但 answer 路由尚未接 `AnswerExecution`，因此先保持原始终端兜底，不做一键信任。

### Codex

- 原生：消息、工具、`request_user_input_async`、子代理、模型/effort。
- 终端：`Action Required` 审批、启动/权限菜单、队列提示、底栏模型。
- 特殊规则：
  - `exec` 原始 JS：提取 `exec_command`、`apply_patch`、`view_image`、`write_stdin`；这是现有实现，迁入 adapter；
  - `request_user_input_async`：原生转成问题卡，不再显示成工具行；
  - `Action Required`：终端解析成审批卡（reason/command/options/keys）；
  - `Queued follow-up inputs` + `Working`：`isNoise`，不是提问；状态视为 running，输入仍可排队；
  - 没有 `agent_session` 时：先按 cwd 唯一活跃 rollout 关联，失败则终端兜底。
- 回答：优先直接快捷键（`y`/`p`/`esc`），其次选项索引/方向键；确认依赖固定 VT 指纹。
- 未来可选：直连 Codex app-server 获取结构化审批；在设计中保留 `controlChannel`，默认不启用。

### Pi

- 原生：消息、工具、模型/thinking。
- 终端：trust、审批、启动菜单。
- 回答：按键/选项；确认看屏幕。
- 不做子代理推断。

### Generic

- 保留现有 `question-menu.ts` 的通用能力，作为所有未识别 Agent 和适配器失败时的兜底；
- 只负责终端屏幕的菜单/文本识别，不接触原生日志语义。

## 11. 迁移计划

### Phase 0：骨架与能力验证

- 新增 `server/agents/types.ts`、`registry.ts`、`generic`；
- 把现有 `transcripts.ts`、`question-menu.ts` 包一层，行为不变；
- 新增 `AgentPrompt` / `PromptRecord` / `AnswerExecution` 类型与卡片渲染入口（暂不切换）；
- 完成 `observe --cols/--rows` 语义验证（投影 vs resize）、窄屏裁剪能否被固定 VT 读回、以及多浏览器尺寸冲突实验；
- 全量测试必须通过。

### Phase 1：Codex 问答与审批

- `request_user_input_async` → 原生问题卡；
- 真实 rollout 的 `function_call_output {"accepted":true}` 只表示“提问已投递”，**不是用户回答**；liveness 不能以 tool block `done` 判定，必须以当前可见屏身份（`promptId`）或 `answeredInputs` 为准，否则原生提问永远不会显示；
- `Action Required` → 终端审批卡（含 reason/command/options/keys）；
- 实现 `PromptRecord` 生命周期、去重、失效与“旧提问不复活”规则；
- 实现 `AnswerRequestV2`：`requestId` 回执重放、`promptId` / `contentKey` 校验、每 Agent 串行锁、`unknown` 处理；
- 把审批/提问回答接入 `AnswerExecution` 的“读屏 → next → 发送 → 重新读屏”循环；
- 队列提示的 `isNoise` 从 `herdr-service.ts` 移入 Codex adapter；
- 移除 `herdr-service.ts` 里 Codex 专属的 `codexQueueFooter` 特判；
- 旧 `pendingInput.text` 兜底保留，但只在 `confidence: 'fallback'` 时出现。

### Phase 2：Claude / Pi 问答

- 把 `AskUserQuestion`、Pi trust、Claude 权限提示迁入各自 adapter；
- 统一 `AnswerExecution` 与验证；
- `PendingInput` 收敛到 `AgentPrompt`，前端移除 Agent 分支。

### Phase 3：TerminalMirror

- 实现 observe + 固定 VT + LRU；
- 先只用于 Codex/Pi 的审批与验证；
- 加入性能开关和指标；
- 验证 observe 尺寸语义后再决定是否扩展到所有 Agent。

### Phase 4：全量解析迁移

- 消息、工具、子代理、配置、命令逐步迁入 adapter；
- `transcripts.ts` 只保留 IO/缓存/分页；
- `herdr-service.ts` 不再出现 `kind === '...'` 的解析分支；
- 删除重复的通用启发式，只保留 generic fallback。

## 12. 测试策略

- **Adapter 单元测试**：用 JSONL fixture（Claude/Codex/Pi）和终端屏幕 golden text，断言归一化 prompt、tool block、子代理。
- **契约测试**：每个 adapter 对空输入、损坏输入、未知版本、未知屏幕都返回安全的 null/fallback，不抛异常。
- **回答验证测试**：每个 prompt 的 `next()` 状态迁移和 `verify()` 的 before/after 指纹。
- **集成测试**：`herdr-service` 用 fake pane/screen 验证 pendingInput、blocked、队列提示、审批、回答。
- **UI 测试**：统一 PromptCard 的问题/审批/兜底三种形态，桌面与手机。
- **性能测试**：observe 帧率/字节、VT 内存、LRU 上限；记录基线。
- **回归**：现有 1338 项测试；Phase 0/1 完成后 Claude/Pi 行为必须完全一致。

## 13. 风险与待确认

1. `herdr terminal session observe --cols/--rows` 是否只影响投影；若会 resize PTY，需要改为固定 PTY 策略。
2. Codex app-server 是否允许多客户端 attach 并回答审批；若不允许，审批仍走终端。
3. 原生日志 schema 随 Codex/Claude 版本变化；adapter 需要版本探测与 fixture 更新机制。
4. 终端审批文案/键位变化；Codex adapter 需要屏幕 golden 和版本标记。
5. 统一 PromptCard 的迁移风险；Phase 0 先双写、后切换，避免一次性大改。
6. TerminalMirror 的进程/内存成本；LRU 上限和 attach 策略必须可配置、可观测。
7. 不要为了“插件化”过度抽象：接口以当前真实差异为准，新增能力先落入具体 adapter，稳定后再提升为共享接口。

## 14. 验收标准

- Codex 的 `Action Required` 显示为审批卡：原因、命令、三个选项和快捷键清晰可辨，不再以整屏终端作为主卡片。
- Codex 的 `request_user_input_async` 显示为 Claude Code 式问题卡，支持多题、选项、自由输入。
- `Queued follow-up inputs` 不再产生问答卡，状态保持 running，仍可继续排队。
- Claude/Pi 现有问答、审批、信任行为不回退；全量测试通过。
- TerminalMirror 只在需要的 Agent/场景 attach，稳态 ≤12 个镜像，内存/CPU 在预算内。
- 设计通过 Codex 审计，审计意见逐条处理或记录为后续决策。

## 15. 审计记录与修订

- 时间：2026-11-16
- 方式：Herdr 新建隔离工作区 `适配器设计审计-2`（w3Q），在 `w3Q:p1` 启动 Codex，只读审计本设计；未修改任何文件。
- 第一次尝试在同一会话中出现上游 400 错误；换新会话后完成审计。

审计意见与修订：

1. **P1：原生提问存在，不等于当前仍可回答。**
   已新增 `PromptRecord` 与 §7.1：只有同时满足“未产生完成结果、Agent 当前 blocked/queued 或固定屏幕仍可见、且是最新未解决交互”才进入 `pendingInput`；新终端审批优先，旧异步提问标记为 expired/superseded。
2. **P1：回答请求契约遗漏现有幂等保护。**
   已在 §5 与 §9.3 增加 `AnswerRequestV2`、`requestId` 复用、回执重放、`promptId`/`contentKey` 校验、每 Agent 串行锁和 `unknown` 语义。
3. **P1：静态 AnswerPlan 无法表达条件步骤。**
   已把 `AnswerPlan` 改为 `AnswerExecution`：调度器每轮“读屏 → next() → 发送 → 重新读屏”，适配器按当前状态决定下一步；覆盖 Claude 多选复核页和自由输入后的提交位置变化。
4. **P2：统一模型丢失逐题权限与多选动作语义。**
   已把 `custom` 移到 `AgentPromptQuestion`，`AnswerChoice` 显式区分 `option` / `toggle` / `submit` / `text`，并新增 §9.4。
5. **P2：固定终端镜像的能力验证晚于依赖它的迁移。**
   已把 observe 语义与窄屏裁剪验证前移到 Phase 0 和 §8.3 前置条件；验证通过前不把镜像作为回答正确性的保证，继续使用现有读屏路径。

总体结论：建议沿适配器收口方向推进；实施前先补齐交互生命周期、回答安全契约和终端能力验证。

## 16. Phase 1–4 实现状态（2026-11-16 收口）

### Phase 1：回答运行路径

- 新增 `server/agents/answer-dispatch.ts`：每步重新读屏，`next()` 一次只发一步，发送后重新读屏并 `verify()`；`applied/stale/unknown` 不伪造成功，超时与 `next()` 为空时不盲发。
- `server/app.ts` 的 `/api/agents/:id/answer` 新路径在 `PendingInput.prompt` 可用、`promptId/contentKey/questionIndex` 与屏幕身份一致时，使用 `agentAdapter(kind).answer.begin()` + dispatcher；旧客户端/无法规划的选择保留 legacy。
- `AnswerRequestV2` 字段进入生产路由与客户端请求：`requestId` 回执重放、同 id 并发合并、per-Agent 串行锁、`promptId/contentKey/questionIndex` 不匹配时 409 `prompt_changed`。
- `server/agents/prompt-lifecycle.ts` 成为生产 `PromptRecord` 判定：answered / expired / pending 只由已回答、是否最新、屏幕是否仍显示该 prompt 决定；`herdr-service` 已消费。
- Pi trust 与 Claude 2.1.325 safety check 都进入统一信任卡；Claude 通过箭头菜单从默认 `No, exit` 显式移到 `Yes, I trust this folder` 后才 Enter。

### Phase 2：提示契约

- `AgentPrompt` 移入 `shared/types.ts`；`PendingInput.prompt` 始终携带归一化提示，并显式输出 `kind`。
- `Conversation.tsx` 只按 `prompt.kind`/`kind` 选择问题、审批、信任、终端卡；删除了 `callId === 'pi-trust'` 特判与 Agent kind 分支。
- 旧快照无 prompt 时仍按扁平字段兜底一轮。
- 信任卡标题使用 `prompt.title`（Claude 不再显示 Pi 文案），且不渲染原始终端画面；终端卡的六个快捷键在手机上为 44px。
- 双端证据与再生成命令见 `docs/evidence/phase2-prompt-kinds/README.md`。

### Phase 3：固定尺寸镜像

- 新增 `server/agents/terminal-observer.ts`：每个 pane 一个只读 `herdr terminal session observe <pane> --cols 200 --rows 60`，NDJSON 帧回放进 `TerminalMirrorPool`；stdin 永远关闭，绝不 resize。
- 每轮按优先级（blocked/待答 > 有原生提示 > 其它 running）把完整 wanted 集合交给 `sync`：先移除离开集合的流，再只为前 12 个缺失 pane 建立 observe；新高优先级 pane 会替换最低优先级流一次，稳定顺序下不抖动。`detach` 幂等；镜像与 observe 进程共用上限 12，空闲 10 分钟回收；坏 JSON/base64、stderr、非零退出都隔离并 drop。
- 服务层注入 `TerminalMirrorProvider`，`agent.read` 失败时用镜像文本兜底；镜像只用于识别/前后帧，不单独作为“已回答”证据。
- `BETTER_HERDR_MIRROR=0` 可关闭（解析集中在 `mirrorsEnabled`，有单测）；`/api/runtime/mirrors` 暴露 `{panes,max,attached,frames,bytes,failures}`（有注入测试）；server 关闭时 `stopAll()`（有测试）。

### Phase 4：全量解析迁移

- `shared/transcript.ts` 不再按 Agent kind 分支；图片/编辑/命令归一下放到 `{claude,codex,pi}/parse.ts`，generic 终端适配器通过 `agentTerminal(kind)` 进入生产路径，未知 kind 的 blocked 屏幕仍是安全的终端卡。
- Codex 原生 `request_user_input_async` 有明确 answer（`answers/answer/responses/declined/cancelled`）时生成唯一只读 `interaction` 历史块；`{"accepted":true}` 只表示投递，仍是 pending 候选。
- 已回答历史不会复活为待答卡；`herdr-service` 用 PromptRecord 过滤，消息流保留一次只读问题记录。

### 收口决策与剩余边界

- **屏幕是提示状态的权威（P2-1）**：`agentStatus` 不参与 PromptRecord 判定，也不再写进 evidence。Herdr 的 `queued` 可能晚于终端回答，队列提示本身是 noise；若以它为准会让已回答的问题短暂复活。读屏失败时该轮判 `expired`，下一轮恢复。设计 §7.1 的“blocked/queued 或屏幕可见”按此实现决策收窄为“原生完成结果 + 最新未取代 + 屏幕可见”。
- **PromptRecord 覆盖范围（P2-3）**：Codex 原生 `request_user_input_async` 与 Claude interaction 都经 `promptRecords` 判定 pending/answered/expired；终端审批、Pi trust 和未解析终端卡是“当前屏幕检测”，由 adapter 的 `detectPrompt` 直接产生，不套用历史提示生命周期。
- **Phase 4 的解析边界（P2-4）**：`shared/transcript.ts` 与共享 collector 已无 Agent kind 解析分支，generic 终端兜底已进入生产。`herdr-service.ts` 剩余的 kind 比较只用于刷新编排、模型底栏读取、Pi 屏幕优先级和 `pi-trust` wire 兼容，不再解析消息、工具或子代理。
- **Codex 第二套生命周期（P2-2）**：`codexNativePromptStates` / `codexPendingNativePrompts` 已删除，PromptRecord 是唯一实现。
- **镜像兜底（P2-6）**：`agent.read` 失败时的镜像文本只用于识别；镜像帧可能落后于实时屏幕，失败读本身也不能证明提示仍在。回答确认始终读实时屏幕。代码注释已标明该边界。

### 已验证与未验证

- 已验证：适配器/解析/transcript/服务层/app/UI 定向测试；真实 Codex 审批屏、真实 rollout、真实 observe 首帧；桌面 1280×900 + 手机 390×844 的四种卡片形态。最终全量测试与构建结果记录在本次交付报告中。
- 未验证/保留：真实 Claude/Codex/Pi TUI 的回答时序与重绘节奏；`toggle`/纯导航键仍走 legacy；Claude 多选复核页最后 Enter 由 app 既有复核逻辑补发；镜像不承担回答确认；超高/超长审批屏超过解析窗口会退回终端卡；题面被 TUI 截断的极端布局需真实样本。
