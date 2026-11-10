# 会话/对话/分屏原型

> 状态：用户已确认（2026-11-10）。静态 HTML，不连接后端；直接浏览器打开即可。
> 设计文档：[../../session-workspace/plan.md](../../session-workspace/plan.md)

## 文件

| 文件 | 用途 | 状态 |
| --- | --- | --- |
| [tab-panes.html](tab-panes.html) | 桌面 A–D 的 tab 内 pane 展示方式；早期手机 mock | 桌面部分参考；手机部分已被取代 |
| [mobile-switcher.html](mobile-switcher.html) | N1 横向状态轨（已选）；N2 纵向总览（备选） | N1 已选 |
| [create-tab-split.html](create-tab-split.html) | 桌面/iPad 横屏两层 tab 行；iPad 竖屏与手机状态轨；新建对话/分屏；分屏列表 | 已确认 |

## 已确认的关键交互

- **N1 状态轨**：导航栏下方常驻；每张对话卡一行标题 + 聚合状态/未读，第二行是分屏 facepile。
- **Facepile**：当前 pane 在最前、压在最上层；其他 pane 向右叠，重叠 8pt；每个 pane 保留右下状态点；最多 4 个，超出显示 `+N`。
- **点堆叠**：打开该对话的分屏列表；iPad popover，手机底部 sheet；列表项 44pt，显示图标、名称、状态点，点一项切到该对话和分屏。
- **点卡片标题**：切对话。
- **卡内 `+`**：给该对话新建分屏；手机底部 sheet，iPad popover。
- **顶栏 `+` / 轨道末尾「＋ 新建对话」卡**：新建对话。
- **分屏方向**：固定左右并排（垂直分隔线），不提供方向选择。
- **创建菜单**：Claude/Codex/Pi、新建终端；浏览器置灰，提示由 Agent 打开 terminal-browser。
- **手机端**：`create-tab-split.html` 的 M 段有 P1 状态轨、P2 分屏列表 sheet、P3 新建分屏 sheet。
- **实现约束**：卡片不能是整体 `<button>`；卡片容器 + 标题切对话按钮 + 堆叠开列表按钮，避免嵌套 button。

## 未画/未定的部分

- `+N` 只在规则中定义，原型没有 5 个 pane 的示例。
- 终端分屏的服务端路径尚未实现，菜单可先隐藏。
- 旧 split tab 不做兼容 UI；原型不覆盖。
- 深色模式未单独出图；实现按现有 token 体系适配。
