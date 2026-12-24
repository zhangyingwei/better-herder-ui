# 子系统现状文档

本目录按运行职责记录已落地的核心子系统契约，采用增量维护原则（仅在改动涉及对应模块时补建或更新）。既有项目文档（如 `docs/runtime.md`、`docs/mobile.md`、`docs/https.md`、`docs/weeco-team.md`）保留在原路径。

## 目录

| 子系统 | 文档 | 覆盖范围 |
| --- | --- | --- |
| 终端 | [terminal.md](terminal.md) | Worker WebGL2 渲染、字体加载、WASM/SW 缓存、滚动管线与 IME 定位 |
| 会话 Markdown | [conversation.md](conversation.md) | react-markdown 渲染契约、Mermaid 懒加载/安全/缓存与流式回退 |
| 桌面壳与在线更新 | [desktop.md](desktop.md) | mygo 托盘/菜单栏壳、服务端资源与运行时副本、菜单/更新签名/发布资产、.app 迁移布局 |

## 维护约定

- 只写已落地的当前事实，不混入提案、计划或待办。
- 引用源码使用相对路径与具名符号（类、函数、类型、常量），不写易失效的行号。
- 保持文档自洽，不引用临时任务书、回合报告或仓库外路径。
- 单份子系统文档保持在 250 行以内；触及职责、接口、状态流转、缓存或失败行为时同步更新。
