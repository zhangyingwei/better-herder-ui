# 会话 Markdown 子系统

## 职责与边界

负责会话区（`Conversation.tsx`）里助手消息、思考过程与同事报告的 Markdown 渲染，包括 GFM、文件链接与 Mermaid 图表；不负责文件预览（`FileViewer.tsx`）和子代理独立视图（`SubagentView.tsx`）的 Markdown。

## 核心文件与唯一真源

- 渲染入口：`src/components/Conversation.tsx`（`Markdown`、`Block`、`MessageView`、`Activity`、`Thinking`）。
- Mermaid 渲染模块：`src/mermaid-render.ts`（`isMermaidLanguage`、`renderMermaid`、`mermaidErrorText`、`MERMAID_CONFIG`）。
- Mermaid 代码块视图：`src/components/MermaidBlock.tsx`（`MermaidBlock`）、`src/components/MermaidPreview.tsx`（`MermaidPreview`）。
- 代码块复制控件：`src/components/CopyCodeButton.tsx`（`CopyCodeButton`）。
- 样式：`src/components/conversation.css`（`.cv-code-block`、`.cv-mermaid-body`、`.cv-code-toggle`）。

## 渲染契约

- `Markdown` 使用 `react-markdown`、`remark-gfm`、`rehypeFileLinks` 与 `rehype-sanitize` 渲染；围栏代码块统一由自定义 `pre` 组件处理，语言标签取自 `language-*` class。
- 只有代码块语言满足 `isMermaidLanguage`（忽略大小写与首尾空白）时进入 `MermaidBlock`，其他语言仍是普通代码块。
- 流式回答运行中，`MessageView` 通过 `streaming` 把状态传到末尾内容块（`Activity` 继续透传 `live`），`MermaidBlock` 显示源码、不解析；运行结束后才渲染图表。
- `MermaidBlock` 先以 `IntersectionObserver`（`rootMargin: 320px`）判断进入视口附近，再动态 `import('mermaid')` 懒加载运行时；初始与加载中显示「正在渲染图表…」。
- 图表默认显示，提供「源码/图表」切换与复制源码；复制内容始终是原始 Mermaid 文本。
- 图表本身是可点击按钮（`cv-mermaid-open`，标题栏提示「点击放大」），点击打开 `MermaidPreview` 全屏预览：使用 `FullscreenPage`（手机全屏页右上「完成」，桌面大卡片右上关闭），初始「适应」窗口完整显示；底部悬浮缩放条提供缩小、百分比、放大与「适应窗口」（25%–400%）。预览副本通过 `cloneMermaidSvg` 使用独立 SVG id，关闭后焦点回到原图表。
- 预览舞台不使用原生滚动或网格居中，而是按舞台尺寸与 `pan` 偏移绝对定位画布（`.cv-mermaid-preview-canvas` 直接含 SVG，缩放时显式计算中心锚点），避免不同移动浏览器对溢出网格/SVG 百分比尺寸的处理差异；配合 `touch-action: none` 与原生非 passive 触摸监听（不依赖 React 合成触摸），双指捏合按中点锚定缩放、双指拖动、单指平移；桌面支持滚轮按指针锚定缩放与鼠标拖拽平移。
- 解析失败时隐藏切换按钮，显示 `无法渲染图表：<错误>` 与原始源码；`mermaidErrorText` 将 `on line N` 错误归一为「语法有误（第 N 行）」，其他错误压缩为单行并截断。
- 图表容器 `.cv-mermaid-body` 限制在消息块宽度内：Mermaid 使用默认 `useMaxWidth: true`（`width="100%"`、上限为自然宽度），CSS 约束 `svg { max-width: 100%; height: auto }`，宽图等比缩小到容器宽度，小图保持自然宽度不拉伸；主题使用 `theme: 'base'` 与暖色 `themeVariables`。
- 手机端（959px 断点）沿用同一套缩放约束，图表完整落在消息块与视口内且不产生横向滚动；「源码/图表」与复制按钮保持 44px 最小热区，折叠在 `<details>` 内的图表只在展开可见时触发渲染。

## 安全与运行时

- Mermaid 配置固定 `securityLevel: 'strict'`、`suppressErrorRendering: true`、`startOnLoad: false`；SVG 输出经 Mermaid 内置 DOMPurify 清理，不注入原始 HTML。
- `renderMermaid` 串行执行渲染（`serialize`），相同源码去重排队并按源码缓存最近 `CACHE_LIMIT`（24）个结果；每次返回都给 SVG 分配新的 `bh-mermaid-N` id 并替换结果中旧 id，避免重复图表共享 SVG id、样式或 marker。
- 渲染结束（含异常）后通过 `removeTemporaryNodes` 移除 Mermaid 在 `document.body` 留下的 `d<id>`、`<id>`、`i<id>` 临时节点。
- 图表异步渲染改变行高时，依赖现有 `ResizeObserver`（内容区自适应与虚拟行 `measureElement`）重新测量并保持跟随底部。
