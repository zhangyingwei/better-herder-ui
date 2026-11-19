# 启动 Agent 时注入 MCP 实测

- 日期：2026-11-20
- 范围：在 Herdr 中新建会话后启动 Claude Code / Codex / Pi / OMP，并在启动时注入一个 MCP server
- 结论：四类都能注入；Claude、Codex、Pi 走 `agent.start` 的 `args`，OMP 没有启动参数，走项目级 `.claude/mcp.json` 自动发现

## 结论

`agent.start` 的 `args` 是唯一需要使用的启动通道，不需要改 Herdr。工作台当前没有 MCP 入口：`POST /api/panels/:id/agents` 只拼接权限模式、模型和思考强度（`server/app.ts:1996-2001`），最终 `agent.start` 只带这些参数（`server/app.ts:2023`）。

| Agent | 启动注入方式 | 实测结果 | 隔离性 |
| --- | --- | --- | --- |
| Claude Code | `--mcp-config <json>` | `/mcp` 显示 `Built-in MCPs ✔ demo 1 tool`；日志 `initialize client=claude-code`、`tools/list` | 每次启动独立文件，天然按会话隔离 |
| Codex | `-c mcp_servers.<name>.command=...`、`-c mcp_servers.<name>.args=[...]` | `agent_started.argv` 含完整参数；`codex mcp get demo` 显示 enabled；日志 `initialize client=codex-mcp-client`、`tools/list` | 每次启动独立覆盖，按会话隔离 |
| Pi | `-e <extension.ts>`，扩展内 `pi.registerMcpServer()` | `/mcp` 显示 `demo connected · 1 tool · direct · extension`；日志 `initialize client=pi` | 每次启动独立扩展，按会话隔离 |
| OMP | 无启动参数；读取 `<cwd>/.claude/mcp.json`（发现逻辑还包含 `.claude.json`，未单独实测） | `/mcp list` 显示 `Claude Code (<cwd>/.claude/mcp.json): demo ● connected`；日志 `initialize client=omp-coding-agent` | 项目级，不是按会话隔离 |

## 测试方法

使用独立 Herdr 命名会话 `mcp-four-test`，创建 workspace `w1` 和四个 Tab（`w1:t1` 到 `w1:t4`），每个 Agent 独占一个 Pane。测试 cwd 为 `/tmp/herdr-mcp-test`。

MCP server 是一个最小的 Node stdio 服务，实现 `initialize`、`tools/list`、`tools/call`，并在每次握手时写入 `/tmp/herdr-mcp-test/mcp.log`。日志里的 `initialize client=...` 和 `tools/list` 是“CLI 真的启动并连接了 MCP server”的直接证据，不依赖界面文案。

### Claude Code

```bash
herdr --session mcp-four-test agent start test-claude --kind claude --pane w1:p1 \
  -- --mcp-config /tmp/herdr-mcp-test/claude-mcp.json
```

`claude-mcp.json`：

```json
{"mcpServers":{"demo":{"command":"node","args":["/tmp/herdr-mcp-test/server.mjs"]}}}
```

首次进入新目录会出现 Claude 自己的目录信任提示；选择 “Yes, I trust this folder” 后连接成功。`/mcp` 面板把注入项显示在 `Built-in MCPs (always available)` 下，用户已有的 `~/.claude.json` MCP 仍然保留。这证明 `--mcp-config` 是追加，不是替换。

### Codex

```bash
herdr --session mcp-four-test agent start test-codex --kind codex --pane w1:p2 \
  -- -c 'mcp_servers.demo.command="node"' \
     -c 'mcp_servers.demo.args=["/tmp/herdr-mcp-test/server.mjs"]'
```

`agent_started.argv` 实际为：

```json
["codex", "-c", "mcp_servers.demo.command=\"node\"", "-c", "mcp_servers.demo.args=[\"/tmp/herdr-mcp-test/server.mjs\"]"]
```

`codex mcp get demo -c ...` 显示 `enabled: true`。当前机器上直接跑 Codex TUI 时，`/mcp` 触发了 `account/read failed: workspace routing discovery timed out`，这是本机 Codex provider 路由不可用，不是 MCP 注入失败。为了单独验证注入，使用 `codex exec` + 本地假 provider：模型调用失败前，MCP 日志已经出现 `initialize client=codex-mcp-client` 和 `tools/list`。因此 Codex 的 MCP 在会话创建阶段就会启动，注入通道本身正常。

### Pi

扩展文件：

```ts
export default function (pi: any) {
  pi.registerMcpServer('demo', {
    command: process.execPath,
    args: ['/tmp/herdr-mcp-test/server.mjs'],
    description: 'Injected demo MCP for the Herdr launch test',
    exposure: 'direct',
  });
}
```

```bash
herdr --session mcp-four-test agent start test-pi --kind pi --pane w1:p4 \
  -- -e /tmp/herdr-mcp-test/mcp-ext.ts
```

`/mcp` 面板显示 `demo connected · 1 tool · direct · extension`。`pi.registerMcpServer()` 是 Pi 官方的“仅当前会话注册”API，注册不会写入 `~/.pi/agent/mcp.json`，因此适合按会话注入。Pi 也支持全局 `~/.pi/agent/mcp.json` 和受信任项目的 `.pi/mcp.json`，但那是项目/用户级配置。

### OMP

OMP 的 `omp --help` 没有 MCP 或 `--mcp-config` 参数。它在启动时自动发现项目级 `<cwd>/.claude/mcp.json`：

```json
{"mcpServers":{"demo":{"command":"node","args":["/tmp/herdr-mcp-test/server.mjs"]}}}
```

```bash
herdr --session mcp-four-test agent start test-omp --kind omp --pane w1:p3
```

`/mcp list` 面板显示：

```text
Claude Code (/tmp/herdr-mcp-test/.claude/mcp.json):
  demo ● connected
```

OMP 同时支持运行时 `/mcp add <name> [--scope project|user] [-- <command...>]`。但它没有“本次启动只带这些 MCP”的启动参数，所以要和 Claude/Codex/Pi 一样做到会话级隔离，需要额外方案。

## 对工作台的实现建议

在 `POST /api/panels/:id/agents` 的请求体增加结构化的 `mcpServers`，服务端校验后按 Agent 类型生成参数，不接受客户端原始 argv：

```ts
claude: ['--mcp-config', configFile]
codex:  ['-c', `mcp_servers.${name}.command=${JSON.stringify(command)}`,
         '-c', `mcp_servers.${name}.args=${JSON.stringify(args)}`]
pi:     ['-e', generatedExtension]
omp:    [] // 启动前写 <cwd>/.claude/mcp.json；或改为用户级 /mcp add
```

建议：

1. Claude / Pi 的配置写到数据目录（0600），不要写进项目目录；Codex 用 `-c` 覆盖，不创建临时 `CODEX_HOME`，否则会丢用户认证。
2. 服务端只接受结构化的 `command` / `args` / `env` / `url` / `headers`，并做白名单长度和字符校验。
3. Claude 不要把 `--strict-mcp-config` 设为默认；它会忽略用户已有 MCP，属于另一种产品语义。
4. Codex 的 `-c` 值按 TOML 解析，字符串和数组必须正确加引号；不要在参数里塞换行。
5. OMP 若要按会话隔离，需要先决定是否允许写项目 `.claude/mcp.json`。不允许写用户仓库时，目前只能走用户级配置（影响所有 OMP 会话），或等 OMP 提供启动级覆盖。
6. MCP server 本质是执行任意命令；UI 必须展示 command/URL 并要求用户确认，项目来源的配置要按不受信任内容处理。

## 已知坑

- Herdr 会校验参数能否安全编码到目标 shell，非法参数返回 `invalid_agent_argument`。包含换行或复杂嵌套引号的 MCP JSON 不要直接作为命令行字符串，优先写文件。
- Claude 项目 `.mcp.json` 需要用户在 Claude 内批准；`--mcp-config` 注入项不需要走项目批准。
- Pi 的项目 `.pi/mcp.json` 只在受信任项目生效；`--no-mcp` 会完全禁用 MCP。
- Codex 的 MCP 启动发生在模型调用之前；因此即使用假 provider 让模型失败，也能通过 MCP 日志验证注入。
- OMP 读取 `.claude/mcp.json` 属于项目级发现；同一项目下的所有 OMP 会话都会看到同一组 server。

## 清理

测试结束后已执行：关闭 workspace `w1`、停止并删除 Herdr 会话 `mcp-four-test`、停止本地假 API 服务、删除 `/tmp/herdr-mcp-test`。没有残留的测试 Agent 或 MCP 进程。

## 相关代码

- Agent 启动参数与 `agent.start`：`server/app.ts:1996-2023`
- 新建会话（`tab.create`）：`server/app.ts:1706`、`server/app.ts:1721`
- 权限模式先例：`shared/permission-modes.ts`
- 生产路径说明：`docs/runtime.md`
- Native fallback 对 Pi 的 `--no-mcp`：`server/runtime.ts:189`、`server/runtime.ts:277`
