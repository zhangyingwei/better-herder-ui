# Better Herdr

Herdr 的 Web 工作台。项目、会话、Agent 和运行状态直接来自 Herdr，工作台不建立独立会话数据库或消息副本。

## 常用命令

```sh
npm run dev        # 开发 API 服务（tsx watch server/main.ts，监听 4310）
npm run dev:web    # Vite 前端开发服务（代理到 API）
npm run check      # TypeScript 类型检查（tsc --noEmit）
npm run lint       # ESLint（eslint .）
npm test           # 单元测试（node --import tsx --test "server/**/*.test.ts" "tests/**/*.test.ts"）
npm run build      # 类型检查 + Vite 前端构建 + server 打包（build/server.mjs）
npm start          # 运行已打包的 build/server.mjs
```

## 文档路由

| 任务类型 | 先读文档 |
| --- | --- |
| 启动、打包、发布与单二进制 | [README.md](README.md) |
| 工程硬规范、发版流程与发布验收标准 | [docs/code-standards.md](docs/code-standards.md) |
| 桌面壳（mygo 托盘/菜单栏）、在线更新与发布链路 | [docs/subsystems/desktop.md](docs/subsystems/desktop.md) |
| Herdr 实时数据适配与服务端入口 | [docs/runtime.md](docs/runtime.md) |
| 手机端交互与 PWA | [docs/mobile.md](docs/mobile.md) |
| 本地 CA 与 HTTPS 证书 | [docs/https.md](docs/https.md) |
| weeco 团队胶囊与右栏成员会话 | [docs/weeco-team.md](docs/weeco-team.md) |
| 子系统现状目录与维护约定 | [docs/subsystems/README.md](docs/subsystems/README.md) |
| 终端分屏、Worker WebGL2 渲染、缓存、滚动与 IME | [docs/subsystems/terminal.md](docs/subsystems/terminal.md) |
| 近期真实纠偏教训 | [LESSONS.md](LESSONS.md) |

## 全局红线

- **环境隔离**：开发服务固定端口 `4310`；生产/二进制默认端口 `5525` 与数据目录 `~/.better-herdr`。自动化验证使用独立随机端口与临时数据目录，避免多个不同构建共享同一数据目录导致静态资源冲突。
- **终端引擎**：终端分屏基于 `herdr terminal session control` 与 `@gkoreli/ghostty-vt-js`（Ghostty WASM），不替换为 `xterm.js`。
- **静态产物与样式**：服务端从 `dist/` 或内嵌解压目录提供前端静态资源；验收样式或前端改动前需先执行 `npm run build`。
- **测试断言**：在 `tsx` 下编写测试时，为 `assert.ok` 始终传入第二个错误消息参数。
- **文档维护**：按“改到哪块补哪块”维护 `docs/subsystems/`，只写已落地事实、引用相对路径与具名符号（不写行号与临时路径）。
