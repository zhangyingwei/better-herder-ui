# Phase 2 归一化卡片证据

这些截图由 `tests/conversation.test.ts` 在真实 Chromium 中渲染当前 `Conversation` 组件生成，
只用于核对卡片形态，不是设计原型。

重新生成：

```bash
CAPTURE_PROMPT_EVIDENCE=1 node --import tsx --test \
  --test-name-pattern "Claude's safety check|terminal-kind prompt keeps|an approval card answers|question answers distinguish" \
  tests/conversation.test.ts
```

覆盖：

| 文件 | 形态 | 断言 |
| --- | --- | --- |
| `trust-desktop.png` / `trust-mobile.png` | Claude 安全屏信任卡（双选项） | 标题来自 `prompt.title`；`No, exit` 与 `Yes, I trust this folder` 都可见；不渲染原始终端画面；无自由输入；手机选项 ≥44px |
| `approval-desktop.png` / `approval-mobile.png` | Codex 审批卡 | reason、command、快捷键角标；无嵌套按钮；手机选项 ≥44px |
| `question-desktop.png` / `question-mobile.png` | 结构化问题卡 | 选项、回答状态与 V2 身份字段 |
| `terminal-desktop.png` / `terminal-mobile.png` | 未解析终端卡 | 原始终端画面、六个快捷键、无虚构选项；手机快捷键与输入按钮 ≥40px |

`trust-*` 的上一版是 Pi 单选项（早于 Claude 安全屏双选项卡），本目录已替换为当前 Claude 形态；
Pi 信任仍由 `tests/conversation.test.ts` 的静态与双端用例覆盖。
