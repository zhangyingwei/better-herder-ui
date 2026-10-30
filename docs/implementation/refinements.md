# Workspace、预览与交互改进

> 数据来源后来按用户要求切换为 Herdr；本文的早期 SQLite／独立 CLI 描述为历史记录。当前数据归属和最终验收以 [Herdr 实时数据方案](herdr-source.md) 为准。

## 主会话验收（子代理结果接入前执行）

1. 名称来自匹配的真实 Herdr Workspace；未绑定的目录使用真实目录名。旧记录保留消息、运行、草稿，不重置数据。
2. 空 Panel 不再预置三种 Agent；用户选择实际可用的 CLI 后才注册，历史中实际使用过的 Agent 保留，多 Agent 会话仍可并行。
3. 新建项目支持手动输入路径、浏览服务机器的真实目录和选择已存在 Workspace。验证选中路径及创建结果一致。
4. 对话 Markdown、行内路径、工具目标和文件卡点击打开预览弹窗；弹窗可关闭、键盘焦点正常。
5. 文件管理器实际打开文本、Markdown、HTML、图片/SVG、PDF、音视频；不支持的格式和超限文件有清晰结果，路径边界不变。
6. 消息进入、思考/运行反馈、会话切换、项目折叠、菜单、列表/对话页转场、工具栏和弹窗都有过渡；流式输出不重放动画，尊重 reduced-motion。
7. 类型检查、相关安全负例、构建通过后，由主会话 Computer use 验收正常流程并保留截图。

## 实施分工

- 主会话：数据/API 集成、按需 Agent 注册、目录选择 UI、项目名称与旧记录迁移、全局过渡和最终验收。
- 文件后端子代理：安全的多格式预览元数据与资源读取。
- 工具 UI 子代理：通用多格式预览组件与文件管理器。
- 对话子代理：可点击路径、消息动效与运行反馈，保留长会话虚拟化。
- Workspace 子代理：只读 Workspace 元数据与受限真实目录枚举。

## 主会话集成验证进度

- 目录与 Workspace 服务、预览文件服务：主会话定向重跑 87 项，通过。
- API 集成、对话链接与虚拟化、运行时和安全回归：主会话重跑 151 项，149 通过，2 项显式开启的真实 CLI 测试跳过。
- Computer use 已实际完成：浏览 `tests` → `fixtures` → 选择并接入，名称只读为 `fixtures`；空会话选择 Claude 后无标签栏，添加 Codex 后只有两个标签；实际 Claude 回复的文件链接可打开弹窗，图片缩放、Markdown 内相对链接、静态 HTML、代码行号定位和文件管理器 SVG 已通过。
- 已点击音频/视频播放，确认原生媒体控件与 `currentTime` 推进。此项是客观播放验收，不代表人工听感评价。
- PDF 内置 iframe 实测为空白，补充 PDF.js 渲染后再验收。

## 最终验收

2026-10-28，主会话完成以下验收：

- PDF.js 使用本地 worker 直接绘制，不依赖内置浏览器 PDF 插件；390px 下显示成功，实际由第 1 页翻至第 2 页。单页画布限制 4096px 边长、800 万像素，翻页与关闭清理任务。
- 图片按内容签名识别 MIME，旧 JPEG 编码的 `.png` 截图也可读取；SVG 以图片显示。伪装 HTML 的媒体文件仍拒绝。
- 静态 HTML 正常显示，测试脚本没有执行；未知二进制明确提示。Markdown 支持表格及相对文件链接。
- 实际 Claude 会话完成两次只读回复；运行期间显示处理反馈与停止按钮，结束后恢复输入状态。会话只有实际选择的 Claude、Codex 两个标签，Pi 没有成为预置标签。
- 一万条历史实际保持 10–17 个虚拟行；向上阅读后离底部 1017px，输入草稿仍保留此位置，点击「回到最新」后离底部 0px，历史行重挂载没有入场动画。
- 390 × 844px 的预览弹窗 `scrollWidth === clientWidth`；1440 × 900px 的三栏均可用。临时视口验收后恢复默认。
- 主会话最终全量测试：151 项，149 通过，2 项需手动开启的真实 CLI 自动测试跳过；实际 Claude 调用另经 UI 完成。API 定向 16 项全部通过。生产构建通过。

### 截图

- [真实目录选择](../evidence/refinement-directory.jpg)
- [桌面三栏与图片预览](../evidence/refinement-desktop.jpg)
- [图片弹窗与缩放](../evidence/refinement-image.jpg)
- [390px 文件弹窗](../evidence/refinement-mobile.jpg)
- [PDF 翻至第二页](../evidence/refinement-pdf.jpg)
- [一万条历史](../evidence/refinement-history.jpg)

文件只读；文本上限 2 MiB、媒体上限 25 MiB。音视频的实际可播放编码取决于浏览器，Office/压缩包等暂不解析，加密 PDF 会提示。没有接管或控制现有 Herdr Agent；仅只读发现 Workspace 名称和目录。迁移前 SQLite 备份位于 `.better-herdr/backups/before-ui-refinements-20261028.sqlite`。
