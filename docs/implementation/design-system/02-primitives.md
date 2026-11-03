# 阶段 2：UI 原语层详细方案

> 状态：草案，可直接据此建文件。
> 范围：只新增 `src/ui/` 与测试/验收脚本，不改任何现有业务组件。
> 行号核对时间：2026-11-03 13:10 左右。**注意：本次运行期间观察到 `src/App.tsx` 在工作区的两个版本间切换（1487 行与 1384 行，mtime 13:09:12 / 13:09:23；`git diff --stat` 显示 App.tsx 仍有 7 行未提交改动）**。本文件的 `App.tsx` 行号统一采用 **1487 行版本**（与共享上下文的 84-193、486、1242、1412 等引用一致）；实施前请用 `grep -n` 复核一次。其余文件未观察到变化。

---

## 0. 结论与范围

### 0.1 交付结论

1. 新建 `src/ui/`，分三层：`tokens.css`（阶段 1 产物）→ `primitives/`（本阶段）→ `src/components/`（阶段 3 才迁移）。
2. 本阶段只做**加法**：新原语、新 CSS、新测试、dev-only 画廊；现有 `Modal`、`PermissionPicker`、`ConfigPicker`、`SubagentSwitcher`、项目菜单、工具抽屉全部保持原样。
3. 固定 13 个原语全部给出可落地的 props、DOM/ARIA、token、默认值、现有实现对应关系和测试断言。
4. 最高风险的 `Overlay` 单独设计：用一套 `presentation` 解析 + 一个全局 overlay 栈，组合现有 `useScrimDismiss`、`useHistoryDismiss`、`useIsMobile`、`usePaneBackDrag`、拖拽与焦点陷阱，不重写已有 hook。
5. 一次性解决现有 Esc 冲突：`App.tsx` 的全局 Esc 用 `aria-modal` 做代理判断（当前 436 行），而手机工具抽屉自己带 `aria-modal`（1310 行）却没有 Esc 监听（`Tools.tsx` 只在 100-103 行提供「完成」按钮）——结果 Esc 在工具抽屉里失效。新方案让原语栈独占 Esc，只关闭栈顶。

### 0.2 不在本阶段做

- 不迁移任何业务组件；不改 `src/App.tsx`、`src/components/*`、任何旧 CSS。
- 不引入 Tailwind、CSS-in-JS、新的 UI 框架；不新增运行时依赖。
- 不发布 npm 包。
- 不处理深色模式（当前 `color-scheme: light`，见 `src/styles.css:1`）。
- 不改 959px 断点（阶段 4 才统一重复定义）。

### 0.3 实施前置门

- **阶段 1 的 `src/ui/tokens.css` 与 `src/ui/motion.ts` 必须先存在**（`drafts/01-tokens.md` 已给出草案）。如果尚未合入，本阶段 CSS 一律写成 `var(--token, 现有值)`，动效常量先在 `overlay-motion.ts` 里用同值字面量，保证可独立构建；token 合入后用一个机械 PR 删除 fallback 并改为从 `../motion` 导入。
- 基线命令必须先绿：`npm run check && npm test && npm run build`。

---

## 1. 目录与分层

### 1.1 完整文件树

```text
src/ui/
├── index.ts                           # 唯一公共入口；先 import tokens.css，再导出原语
├── tokens.css                         # 阶段 1 产物，本阶段只消费，不创建
├── motion.ts                          # 阶段 1 产物：MOTION_EASE / MOTION_DURATION / cssEase / PANE_SETTLE_MS
├── gallery.tsx                        # dev-only 原语画廊（Playwright 的稳定靶子）
├── gallery-main.tsx                   # dev-only 入口，挂载 UiGallery
├── internal/
│   └── cx.ts                          # className 拼接，不导出
└── primitives/
    ├── icon.tsx                       # 统一图标注册表
    ├── icon.css
    ├── button.tsx                     # primary/secondary/danger/ghost/plain
    ├── button.css
    ├── icon-button.tsx
    ├── icon-button.css
    ├── switch.tsx                     # row / controlOnly 两种形态
    ├── switch.css
    ├── segmented-control.tsx          # 原生 radio + 滑动 thumb
    ├── segmented-control.css
    ├── list-row.tsx
    ├── list-row.css
    ├── field.tsx                      # label + control + hint + error + action
    ├── field.css
    ├── state-view.tsx                 # empty/loading/error/blank/unsupported
    ├── state-view.css
    │
    ├── overlay-presentation.ts        # 纯函数：presentation → surface/关闭语义/尺寸
    ├── overlay-stack.ts               # 纯函数 + 全局栈：Esc、depth、topTrap
    ├── overlay-focus.ts               # 纯函数 + hook：初始焦点 / Tab 循环 / 焦点归还
    ├── overlay-drag.ts                # 纯函数 + hook：90px/600px/s 下拉关闭
    ├── overlay-motion.ts              # 纯函数：入场/退场 preset + reduced motion
    ├── overlay-surface.tsx            # surface 的纯展示层（role/aria/header/body/footer），SSR 可测；scrim 与 motion 在 overlay.tsx
    ├── overlay.tsx                    # Overlay 引擎：portal + 栈 + 历史 + 焦点 + 拖拽
    ├── overlay.css                    # 五套 surface 的全部样式，唯一来源
    ├── sheet.tsx                      # Overlay 的 sheet 门面
    ├── alert-dialog.tsx               # Overlay 的 alert 门面 + actions API
    ├── fullscreen-page.tsx            # Overlay 的 fullscreen 门面
    └── popover.tsx                    # 锚定定位 + Overlay 的 popover 门面
```

`ui-gallery.html` 放仓库根目录（dev-only，不进入 `vite build` 的默认入口，见 6.4）。

### 1.2 依赖方向

```text
阶段 1 tokens.css
        ↓
internal/cx.ts
        ↓
基础原语（icon → button/icon-button/switch/segmented/list-row/field/state-view）
        ↓
Overlay 纯函数（presentation/stack/focus/drag/motion）
        ↓
overlay-surface.tsx → overlay.tsx → sheet / alert-dialog / fullscreen-page / popover
        ↓
src/ui/index.ts
        ↓
src/components/*、src/App.tsx（阶段 3 才接入）
```

**硬规则（用 grep 验收）**

- `src/ui/**` 不得 import `src/api.ts`、`src/state.ts`、`src/components/*`、`shared/*`、`server/*`。
- 唯一允许的 `src/` 根目录依赖是三个 UI 级 hook：
  - `useScrimDismiss`：`src/scrim.ts:17-29`
  - `useHistoryDismiss`：`src/use-history-dismiss.ts:49-86`
  - `useIsMobile` / `MOBILE_QUERY`：`src/modal.ts:3,18-20`
- 业务组件只从 `src/ui` 导入，不直接引用 `src/ui/primitives/<file>`。
- 阶段 4 可以把这三个 hook 搬进 `src/ui/hooks/` 并在原路径保留 re-export；本阶段不做，避免动现有测试。

### 1.3 `src/ui/index.ts`

```ts
import './tokens.css';

export { Icon, ICON_NAMES, type IconName, type IconProps } from './primitives/icon';
export { Button, type ButtonProps, type ButtonSize, type ButtonVariant } from './primitives/button';
export { IconButton, type IconButtonProps } from './primitives/icon-button';
export { Switch, type SwitchProps } from './primitives/switch';
export { SegmentedControl, segmentIndex, type SegmentedOption, type SegmentedControlProps } from './primitives/segmented-control';
export { ListRow, type ListRowProps, type ListRowSize } from './primitives/list-row';
export { Field, type FieldProps } from './primitives/field';
export { StateView, type StateKind, type StateViewProps } from './primitives/state-view';

export { Overlay, type OverlayProps, type OverlayPresentation, type OverlaySize } from './primitives/overlay';
export { Sheet, type SheetProps } from './primitives/sheet';
export { AlertDialog, type AlertDialogProps, type AlertAction } from './primitives/alert-dialog';
export { FullscreenPage, type FullscreenPageProps } from './primitives/fullscreen-page';
export { Popover, placePopover, type PopoverProps, type PopoverAnchor, type PopoverPosition } from './primitives/popover';

// 阶段 3 的 App.tsx 用它替代手写的 overlayOpen 布尔值。
export { useOverlayOpen } from './primitives/overlay-stack';
```

不导出 `overlay-surface`、`overlay-stack` 的 push/pop、focus/drag 内部 hook；测试直接按文件路径加载。

### 1.4 逐文件改动表

| 文件 | 动作 | 内容 | 依赖 |
|---|---|---|---|
| `src/ui/index.ts` | 新增 | 公共入口；`import './tokens.css'` | 全部原语 |
| `src/ui/internal/cx.ts` | 新增 | `cx(...parts)` 过滤 false/null | 无 |
| `src/ui/primitives/icon.tsx` / `.css` | 新增 | 统一图标注册表 | React |
| `src/ui/primitives/button.tsx` / `.css` | 新增 | 5 variant × 3 size | Icon（loading spinner 也可不用） |
| `src/ui/primitives/icon-button.tsx` / `.css` | 新增 | 图标按钮 | Icon |
| `src/ui/primitives/switch.tsx` / `.css` | 新增 | row / controlOnly | 无 |
| `src/ui/primitives/segmented-control.tsx` / `.css` | 新增 | 原生 radio + thumb | 无 |
| `src/ui/primitives/list-row.tsx` / `.css` | 新增 | 行布局 | 无 |
| `src/ui/primitives/field.tsx` / `.css` | 新增 | 表单字段包装 | 无 |
| `src/ui/primitives/state-view.tsx` / `.css` | 新增 | 空/加载/错误态 | Icon |
| `src/ui/primitives/overlay-presentation.ts` | 新增 | 纯解析 | 无 |
| `src/ui/primitives/overlay-stack.ts` | 新增 | 纯栈 + 全局 Esc + hooks | React |
| `src/ui/primitives/overlay-focus.ts` | 新增 | 焦点纯函数 + hook | 无 |
| `src/ui/primitives/overlay-drag.ts` | 新增 | 下拉阈值 + hook | motion/react |
| `src/ui/primitives/overlay-motion.ts` | 新增 | 动效 preset | motion/react 类型 |
| `src/ui/primitives/overlay-surface.tsx` | 新增 | 纯 DOM/ARIA 层 | React |
| `src/ui/primitives/overlay.tsx` | 新增 | 引擎 | 上述全部 + 三个现有 hook |
| `src/ui/primitives/overlay.css` | 新增 | 五套 surface CSS | tokens |
| `src/ui/primitives/sheet.tsx` 等 4 个门面 | 新增 | 薄封装 | Overlay |
| `src/ui/gallery.tsx` / `gallery-main.tsx` | 新增 | dev-only 画廊 | 全部原语 |
| `ui-gallery.html` | 新增 | dev-only HTML 入口 | gallery-main |
| `tests/helpers/load-ui.tsx` | 新增 | esbuild + SSR 加载器 | 无运行时影响 |
| `tests/ui-*.test.ts`（约 15 个） | 新增 | 见第 6 节 | 无 |
| `scripts/ui-overlay-check.mjs` | 新增 | Playwright 双端检查 | playwright（已有） |

**本阶段不改任何现有文件。** 这是回滚成本最低的关键：删掉 `src/ui/`、`ui-gallery.html`、新测试与新脚本即回到原状。

### 1.5 与阶段 1 token 的对齐（已核对 `01-tokens.md`）

阶段 1 已在 `/private/tmp/bh-design-plan/drafts/01-tokens.md` 产出 `src/ui/tokens.css` 草案和 `src/ui/motion.ts` 方案。本节把本文件早期使用的临时 token 名替换为阶段 1 的实际名称；**实施时以 01 为准**。

| 本文件旧写法 | 阶段 1 实际 token / 值 | 处理 |
|---|---|---|
| `--color-action` | 无；`#33352e` 属于 B 批「保留」 | Button primary 用局部 `--ui-action: #33352e`，B 批再升全局 |
| `--color-icon` / `--color-icon-active` | `--color-muted` `#8c8c83` / `--color-muted-mid` `#96968d` / `--color-ink-soft` `#44443d` | IconButton 默认 `--color-muted`；`#929287` 是 B 批变体，先局部 |
| `--color-text` | `--color-ink` `#262622` | 直接替换 |
| `--color-row-hover` / `--color-row-selected` / `--color-row-selected-ink` | 01 未建（B 批） | ListRow 局部 `--ui-row-hover/selected/selected-ink`，值沿用现状 `#f5f5f1`/`#f0f4ec`/`#2f4a37` |
| `--color-switch-off/on` | 01 未建（B 批） | Switch 局部 `--ui-switch-off:#d8d8d0`、`--ui-switch-on:#5e886c` |
| `--color-segment-track/thumb` | 01 未建（B 批） | SegmentedControl 局部变量；track `rgba(118,118,128,.12)`、thumb `#fff` |
| `--color-state-plate/icon` / `--color-error-soft` | B 批 → `--color-fill`/`--color-muted-mid`；`--color-danger-soft` 存在 | StateView 先用局部值，错误浅底用 `--color-danger-soft` |
| `--control-h-sm/md/lg` | 01 只有 `--row-control:44px` | 44 用 `--row-control`；30/36/50 用局部 `--ui-control-sm/md/lg` |
| `--row-h-sm/md/lg` | 01 有 `--row-compact:36` / `--row-control:44` / `--row-list:52` / `--row-list-lg:56` | ListRow 的 32/38/48 用局部 `--ui-row-xs/sm/lg`；36/44/52 直接用 01 的 `--row-*` |
| `--shadow-segment` / `--shadow-dialog` | `--shadow-raised` / `--shadow-modal` 存在 | 直接替换；Segment 的 `0 1px 3px rgba(32,32,24,.14)` 是 B 批，先局部 |
| `--ease-ios` | `--ease-pane: cubic-bezier(.32,.72,0,1)` | 直接替换 |
| `--z-prompt` | `--z-pwa-prompt:69` | PWA 提示继续用 01 的 token，不进入 overlay 栈 |
| `--z-notice` | 01 为 200；本文件也保持 200 | 不变；depth 上限 4，最高 184 < 200，错误横幅仍在最上 |
| `--z-raised` / `--z-sticky` | 01 明确把 1–7 的局部层级保留为字面量 | 原语内部用字面量或 `--ui-z-*` 局部变量，不升全局 |
| `--text-sm/md/...` | `--text-sm:10`、`--text-md:11`、`--text-base:12`、`--text-lg:13`、`--text-xl:14`、`--text-2xl:15`、`--text-3xl:16`、`--text-4xl:17`（均含 `--text-scale`） | 下文按语义写具体阶；不要假设 `--text-md` 是 12px |
| `--space-*` | `--space-2xs:2`、`--space-xs:4`、`--space-sm:6`、`--space-md:8`、`--space-lg:10`、`--space-xl:12`、`--space-2xl:14`、`--space-3xl:16`… | 原语 CSS 用实际名称 |

另外，阶段 1 推荐的 `src/ui/motion.ts`（`MOTION_EASE` / `MOTION_DURATION` / `cssEase` / `PANE_SETTLE_MS`）是动效唯一作者入口；本文件的 `overlay-motion.ts` 必须从它导入，而不是复制曲线与时长（见 3.6）。

---

## 2. 每个原语的完整规格

所有 CSS 类名统一 `ui-` 前缀，状态用 `is-*`，与仓库现有写法一致。所有尺寸单位 px；手机端断点只写 `@media (max-width: 959px)`。

### 2.1 Icon

#### props

```tsx
import type { ReactNode } from 'react';
import './icon.css';

export const ICON_NAMES = [
  'alert', 'alert-circle', 'arrow', 'back', 'bell', 'brain', 'branch', 'browser',
  'camera', 'check', 'chevron', 'chevron-down', 'clock', 'close', 'diff', 'down',
  'file', 'fit', 'folder', 'folder-open', 'folder-plus', 'forward', 'gear', 'globe',
  'go', 'image', 'install', 'link', 'lock', 'menu', 'more', 'panel', 'plus',
  'preview', 'refresh', 'reload', 'retry', 'search', 'send', 'source', 'spark',
  'stop', 'task', 'terminal', 'tool', 'type', 'up', 'upload', 'window', 'agents',
] as const;

export type IconName = (typeof ICON_NAMES)[number];

export interface IconProps {
  name: IconName;
  /** 默认 16。常用档位：11/12（状态点）、13（行内）、15/16（按钮）、18/20（导航）、23/26/30（空态）。 */
  size?: number;
  /** 默认 1.55；现有 1.5/1.6/1.7/1.8/2.2/2.3 都通过该 prop 保留。 */
  strokeWidth?: number;
  /** 只在图标是唯一语义时传，例如只显示图标的按钮内部不传，由按钮提供 aria-label。 */
  label?: string;
  className?: string;
}

export function Icon({ name, size = 16, strokeWidth = 1.55, label, className }: IconProps): ReactNode;
```

#### DOM

```html
<svg class="ui-icon" width="16" height="16" viewBox="0 0 24 24" fill="none"
     stroke="currentColor" stroke-width="1.55" stroke-linecap="round"
     stroke-linejoin="round" aria-hidden="true" focusable="false">
  <!-- paths[name] -->
</svg>
```

`label` 存在时：`role="img" aria-label="..."`，并去掉 `aria-hidden`。

#### ARIA / 键盘

- 默认 `aria-hidden="true"`，不进入 tab 序。
- 装饰性图标永远不单独承担语义；需要语义时由父按钮的 `aria-label` 或 `Icon.label` 提供。
- `focusable="false"` 避免旧 WebKit 把 SVG 放进 tab 序。

#### token

- 只消费 `currentColor`，不直接引用颜色 token。
- 尺寸是显式数字，不走 token；阶段 4 可加 `--icon-size-*`，本阶段不引入。

#### 默认值与尺寸档位

- 默认 16 / 1.55。
- 与现有实现的对应：优先采用 `App.tsx:51-63` 的 `Glyph`（18 默认、1.55 线宽）作为规范几何；其余 13 套按第 4.4 节逐条映射。

#### 与现有实现的对应

`Glyph`（`src/App.tsx:51-63`）、`SettingsGlyph`（`SettingsPage.tsx:13-28`）、`ToolIcon`（`ToolIcon.tsx:5-21`）、`ProjectPicker.Icon`（`ProjectPicker.tsx:10`）、`Conversation.Icon`（`Conversation.tsx:89`）、`ConfigPicker` 的 Check/Chevron/Close（54-62）、`PermissionPicker.Check`（7-9）、`EmptyState` 的 glyphs（6-14）、`ViewerNotice` 的 glyphs（5-11）、`Notices` 的 Glyph/CloseGlyph（19-31）、`SubagentSwitcher` 的 BackIcon/ChevronIcon（11-21）、`PwaPrompts` 的三个 glyph（71-90）、`FileViewer` 四个 glyph（42-57）、`LiveBrowser.BrowserIcon`（20-31）。

#### 最小测试（`tests/ui-icon.test.ts`，SSR）

- 每个 `ICON_NAMES` 都能渲染出非空 `<path|circle|rect>`，且 `assert.equal(html.includes('viewBox="0 0 24 24"'), true, '图标必须共用 24 网格')`。
- 默认 `aria-hidden="true"`、`width="16"`、`stroke-width="1.55"`。
- `label="关闭"` 时出现 `role="img"` 和 `aria-label="关闭"`，且不再 `aria-hidden`。
- `strokeWidth={2.3}` 原样出现在属性上。

### 2.2 Button

#### props

```tsx
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import './button.css';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'plain';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 默认 primary。secondary=白底描边；ghost=无底色（列表/工具行）；plain=纯文字链接色。 */
  variant?: ButtonVariant;
  /** sm=30/32、md=36（桌面默认）、lg=44（手机触控）/50（sheet 底部动作）。默认 md。 */
  size?: ButtonSize;
  /** 占满父宽；手机 sheet 底部动作默认 true。 */
  block?: boolean;
  /** 显示 spinner、aria-busy，并禁用点击。 */
  loading?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** React 19 的 ref-as-prop；AlertDialog 用它把初始焦点放到取消按钮。 */
  ref?: Ref<HTMLButtonElement>;
}
```

#### DOM

```html
<button type="button" class="ui-button ui-button--primary ui-button--md" aria-busy="true" disabled>
  <span class="ui-spinner" aria-hidden="true"></span>
  <span class="ui-button-label">保存中…</span>
</button>
```

- `block` 追加 `is-block`。
- `leading` 在 label 前，`trailing` 在 label 后；loading 时用 spinner 替换 leading（不新增节点层级）。
- 实现用 React 19 的 ref-as-prop：`function Button({ ref, ...rest }: ButtonProps) { return <button ref={ref} {...rest} /> }`；AlertDialog 依赖这一点把 `cancelRef` 放到取消按钮。

#### ARIA / 键盘

- 原生 `<button>`：Enter/Space 激活。
- **默认 `type="button"`**，避免在 `<form>` 里误提交；提交按钮必须显式 `type="submit"`。这是有意的安全性改进，迁移时逐处检查。
- `disabled || loading` 时禁用，`loading` 同时 `aria-busy="true"`；标签文字由调用方改成「保存中…」等（保留现有文案）。
- 焦点环走全局 `:focus-visible`（`src/styles.css:1`）。

#### token

`--ui-action`（局部 `#33352e`；阶段 1 把它列为 B 批「保留」，未建全局 token）、`--color-danger`、`--color-line`、`--radius-md`、`--row-control`（44）/局部 `--ui-control-sm/md/lg`（30/36/50）、`--text-base`（12）/`--text-md`（11）、`--space-*`。

#### 尺寸与默认值

| size | 高度 | 字号 | 用途 |
|---|---|---|---|
| sm | 30 | 11–12 | 设置页行内动作、重试 |
| md | 36 | 12 | 桌面默认（现有 `.primary-button`） |
| lg | 44 / 50 | 15–17 | 手机触控；sheet 底部动作 50 |

#### 与现有实现的对应

`.primary-button` / `.secondary-button` / `.danger-button`（`src/styles.css:1`；手机 44 见同文件 `@media(max-width:959px)`），`.cv-text-button`、`.tools-text-button`、`.settings-refresh`、`.modal-nav-action`、`.picker-quiet-button` 等在阶段 3 分别映射到 `plain` / `ghost` / `secondary`。

#### 最小测试（`tests/ui-button.test.ts`，SSR）

- 默认输出 `type="button"`、`ui-button--primary`、`ui-button--md`。
- `variant="danger"`、`size="lg"`、`block` 同时生效。
- `loading` → `disabled`、`aria-busy="true"`、含 `.ui-spinner`。
- `type="submit"` 原样透传。
- `disabled` 时不覆盖 `aria-busy`。

### 2.3 IconButton

#### props

```tsx
import type { ButtonHTMLAttributes } from 'react';
import { type IconName } from './icon';
import './icon-button.css';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  icon: IconName;
  /** 必填：图标按钮没有可见文字。 */
  label: string;
  /** sm=28（设置页头部）、md=32（桌面顶栏）、lg=40（手机导航）。默认 md。 */
  size?: 'sm' | 'md' | 'lg';
  tone?: 'default' | 'muted' | 'accent' | 'danger';
  /** 切换类按钮（工具面板、收藏）用 aria-pressed。 */
  active?: boolean;
  /** 视觉上是图标按钮，但命中区要 44px；默认 true。 */
  expandedHitArea?: boolean;
}
```

#### DOM

```html
<button type="button" class="ui-icon-button ui-icon-button--md is-expanded-hit"
        aria-label="关闭工具面板" aria-pressed="true" title="关闭工具面板">
  <svg class="ui-icon" aria-hidden="true">…</svg>
</button>
```

#### ARIA / 键盘

- `aria-label` 必填，禁止只有 SVG 没有名字的按钮。
- `active` → `aria-pressed`；不要用 `aria-expanded` 替代（展开状态属于触发器的业务语义，由调用方传 `aria-expanded`，本组件透传）。
- 命中区用 `::after { inset: -6px }`（现有 `.settings-switch::after` 同样做法，`settings.css:230`），不放大视觉尺寸。

#### token

`--color-muted`（`#929287` 是 B 批变体，先用局部 `--ui-icon: #929287`）、`--color-ink-soft`、`--radius-sm`、`--row-control`（44）/局部控制高度。

#### 与现有实现的对应

`.icon-button`（`styles.css:1`，32px）、`.subagent-sheet > header .icon-button`（40px，`subagents.css:23`）、`.settings-row-action`（44px，`settings.css` 手机段）、`.tools-icon-button`、`.picker-icon-button`。

#### 最小测试（`tests/ui-icon-button.test.ts`，SSR）

- 输出 `aria-label`，无可见文字节点。
- `active` → `aria-pressed="true"`；不传时没有 `aria-pressed`。
- 默认 `type="button"`。
- `size="lg"` → `ui-icon-button--lg`。
- 未传 `label` 时 TypeScript 编译失败（用 `// @ts-expect-error` 断言）。

### 2.4 Switch

#### props

```tsx
import type { ReactNode } from 'react';
import './switch.css';

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** row 形态必填；controlOnly 形态作为 aria-label。 */
  label?: string;
  /** 第二行说明；row 形态显示，controlOnly 形态忽略。 */
  description?: ReactNode;
  disabled?: boolean;
  /** md=40×24（桌面设置）、lg=48×28（iOS 行）。默认 md。 */
  size?: 'md' | 'lg';
  /** danger 用于不可逆操作（删除 Worktree 目录）。 */
  tone?: 'accent' | 'danger';
  /** 只渲染轨道，由父行提供布局与文字；用于 NotificationSettings 那种「行 + 独立按钮」结构。 */
  controlOnly?: boolean;
  id?: string;
  className?: string;
}
```

#### DOM

row 形态：

```html
<button type="button" role="switch" aria-checked="true" aria-labelledby="sw-label"
        class="ui-switch-row is-on" data-size="md">
  <span class="ui-switch-copy">
    <strong id="sw-label">允许通知</strong>
    <small>已开启，Agent 等待或完成时提醒</small>
  </span>
  <span class="ui-switch" aria-hidden="true"><i /></span>
</button>
```

controlOnly 形态：

```html
<button type="button" role="switch" aria-checked="false" aria-label="允许通知"
        class="ui-switch" data-size="md"><i aria-hidden="true" /></button>
```

#### ARIA / 键盘

- 原生 button + `role="switch"` + `aria-checked`；Space/Enter 由浏览器触发 click。
- row 形态用 `aria-labelledby` 指向标题；controlOnly 必须给 `label`，否则 TS 报错（`label` 在 controlOnly 时必填，用联合类型表达）。
- `disabled` 时不可聚焦、不可切换；行文字降低透明度（对齐 `settings.css:109-110`）。

#### token

局部 `--ui-switch-off: #d8d8d0`、`--ui-switch-on: #5e886c`、`--ui-switch-danger: #b05045`（阶段 1 B 批未 token 化；`--color-danger` 是 #a64f44，不能直接替换这个开关）、`--radius-pill`、`--dur-fast`、`--ease-pane`。

#### 与现有实现的对应

- `WakeLockSettings.tsx:35-38`（row + 内置 track）
- `InputSettings.tsx:11-23`（row + 内置 track）
- `NotificationSettings.tsx:214-220`（row 外壳 + 独立 `settings-switch` 按钮 → `controlOnly` 放进 `ListRow.trailing`）
- `App.tsx:1424-1427` 的 `.ios-option-row` 原生 checkbox（`styles.css:478-486`）→ `Switch size="lg" tone="danger"`，保留「整行可点」。
- CSS 来源：`settings.css:218-244`、`styles.css:478-486`。

#### 最小测试（`tests/ui-switch.test.ts`，SSR）

- checked → `aria-checked="true"` + `is-on`；unchecked → `false`。
- controlOnly 不渲染 `.ui-switch-copy`，且 `aria-label` 等于 label。
- `disabled` 透传。
- row 形态标题/说明都出现，`aria-labelledby` 指向标题 id。
- `tone="danger"` → `ui-switch--danger`。

### 2.5 SegmentedControl

#### props

```tsx
import type { CSSProperties, ReactNode } from 'react';
import './segmented-control.css';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  value: T | null;
  onChange: (value: T) => void;
  options: readonly SegmentedOption<T>[];
  /** radiogroup 的可访问名称，例如「思考强度」。 */
  label: string;
  /** 表单 name；不传时用 useId，确保同页多组互不干扰。 */
  name?: string;
  /** sm=26、md=28–32。默认 md。 */
  size?: 'sm' | 'md';
  disabled?: boolean;
  className?: string;
}

/** 纯函数：value 不在 options 里时返回 -1，thumb 隐藏。 */
export function segmentIndex<T>(options: readonly { value: T }[], value: T | null): number;
```

#### DOM

```html
<div class="ui-segmented" role="radiogroup" aria-label="思考强度" data-size="md"
     style="--ui-seg-count:5;--ui-seg-index:2">
  <span class="ui-segmented-thumb" aria-hidden="true"></span>
  <label class="ui-segment is-selected">
    <input type="radio" name="ui-seg-:r3:" value="high" checked />
    <span>high</span>
  </label>
  <label class="ui-segment">…</label>
</div>
```

- thumb 用 `translateX(calc(var(--ui-seg-index) * 100%))`；`index < 0` 时加 `is-hidden`（`opacity:0`），对齐 `conversation.css:289`。
- 只有一个 thumb，按钮本身始终透明（`conversation.css:287-294` 的既有做法）。

#### ARIA / 键盘

- 原生 radio：方向键在组内移动、Home/End 可用，无需自写 keydown。
- radio 视觉隐藏（`position:absolute; width:1px; height:1px; opacity:0`），但保留 focus；`:has(input:focus-visible)` 给整个 segment 焦点环（`settings.css:308` 的写法）。
- `role="radiogroup"` + `aria-label` 给组命名；不要同时给每个 label 加 `role="radio"`（原生 radio 已有语义）。

#### token

局部 `--ui-segment-track: rgba(118,118,128,.12)`、`--ui-segment-thumb: #fff`（阶段 1 B 批未 token 化）、`--color-ink`、`--radius-md`、`--shadow-raised`（B 批前用局部 `0 1px 3px rgba(32,32,24,.14)`）、`--dur-fast`、`--ease-pane`、`--text-base`/`--text-sm`。

#### 与现有实现的对应

- `TextSizeSettings.tsx:25-39`（`.settings-segmented` / `.settings-segment`，`settings.css:286-313`）
- `ConfigPicker.tsx:182-190`（`.cv-config-level-track` / `.cv-config-level` / `.cv-config-level-thumb`，`conversation.css:287-295`；手机覆盖见 `conversation.css:593`）

#### 最小测试（`tests/ui-segmented-control.test.ts`，纯函数 + SSR）

- `segmentIndex`：命中、未命中 `-1`、空数组 `-1`。
- SSR：每个 option 一个 `input[type=radio]`，selected 的 `checked` 存在，其余没有。
- 未命中时 `.ui-segmented-thumb` 带 `is-hidden`。
- `disabled` 同时禁用所有 radio；单个 option 的 `disabled` 只禁用该项。
- 两组同页时 `name` 不同（渲染两个组件，断言 name 不同）。

### 2.6 ListRow

#### props

```tsx
import type { ReactNode } from 'react';
import './list-row.css';

export type ListRowSize = 'sm' | 'md' | 'lg';

export interface ListRowProps {
  title: ReactNode;
  detail?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** sm=32、md=44、lg=52。默认 md。 */
  size?: ListRowSize;
  /** 语义角色：radio 用于权限/模型选项；option 用于 listbox；menuitem 用于菜单。 */
  role?: 'radio' | 'option' | 'menuitem';
  'aria-checked'?: boolean;
  /** 覆盖最小高度，用于 38/48/54 这类现有特例；不要长期使用。 */
  minHeight?: number;
  /** button（默认）或 label（内部放隐藏 radio，用于设置页单选卡）。 */
  as?: 'button' | 'label' | 'div';
  onClick?: () => void;
  className?: string;
  /** as="label" 时放隐藏 input；其他情况忽略。 */
  children?: ReactNode;
}
```

#### DOM

```html
<button type="button" class="ui-row ui-row--md is-selected" role="radio" aria-checked="true">
  <span class="ui-row-leading">…</span>
  <span class="ui-row-copy">
    <span class="ui-row-title">权限模式</span>
    <span class="ui-row-detail">完整权限，危险操作会询问</span>
  </span>
  <span class="ui-row-trailing"><svg …/></span>
</button>
```

- `as="label"`：`<label class="ui-row …">…{children}</label>`，不输出 `type`；调用方把 `<input type="radio" class="ui-row-input" />` 放进 children。
- `role` 存在时输出对应 role 与 `aria-checked`；`selected` 只负责视觉类。
- `danger` → `is-danger`（文字用 `--color-danger`）。

#### ARIA / 键盘

- button：Enter/Space 触发；`role="radio"` 时方向键导航是**调用方职责**（当前 `PermissionPicker` 也没有实现，见 `PermissionPicker.tsx:63-67`，属于既有缺口，不在本阶段补）。
- `as="label"` + 原生 radio：方向键天然可用，是后续把权限/范围选项升级过去的最低成本路径。
- 行内有独立按钮（如会话关闭按钮）时不要把整行做成 button；用 `as="div"` + 内部 button，或继续保留现有 `.panel-item` 结构。

#### token

`--row-compact`（36）/`--row-control`（44）/`--row-list`（52）/`--row-list-lg`（56）+ 局部 `--ui-row-xs:32`、`--ui-row-sm:38`、`--ui-row-lg:48`；局部 `--ui-row-hover: #f5f5f1`、`--ui-row-selected: #f0f4ec`、`--ui-row-selected-ink: #2f4a37`（阶段 1 B 批未 token 化）；`--color-danger`、`--radius-sm`、`--text-base`/`--text-lg`、`--text-sm`/`--text-md`。

#### 与现有实现的对应

| 现有 | 高度 | 映射 |
|---|---|---|
| `.cv-config-option` `conversation.css:271`（手机 46，`conversation.css:580`） | 32/46 | `ListRow size="sm" role="radio"`，手机用 CSS 覆盖 46 |
| `.permission-row` `styles.css:401` | 38 | `ListRow size="sm" minHeight={38} role="radio"` |
| `.settings-row` `settings.css:93-104` | 44/48 | `ListRow size="md"` + `trailing` |
| `.panel-row` `styles.css:1` | 35/44 | `ListRow size="md"`，leading 放状态点，trailing 放时间 |
| `.project-heading` `styles.css:1` | 36/44 | `ListRow size="md"`，detail 放状态句 |
| `.subagent-sheet-row` `subagents.css:29` | 48 | `ListRow size="lg" minHeight={48}` |
| `.picker-row` / `.picker-folder-row` `project-picker.css:280,439` | 44/48 | `ListRow size="md"` / `size="lg"` |
| `.ios-option-row` `styles.css:478` | 60 | `ListRow size="lg" minHeight={60}` + `Switch controlOnly` |

#### 最小测试（`tests/ui-list-row.test.ts`，SSR）

- title/detail/leading/trailing 都在正确槽位。
- `selected` → `is-selected`；`danger` → `is-danger`。
- `role="radio"` + `aria-checked` 同时输出。
- `as="label"` 输出 `<label>` 且没有 `type="button"`。
- 默认 `type="button"`。
- `minHeight={38}` 输出内联 `--ui-row-min:38px`。

### 2.7 Field

#### props

```tsx
import { type ReactElement, type ReactNode } from 'react';
import './field.css';

type ControlProps = {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
};

export interface FieldProps {
  label?: ReactNode;
  /** 标签后的灰色注记，例如「可修改」。 */
  optional?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** 输入框内右侧的图标按钮（文件夹、换一个建议）。 */
  action?: ReactNode;
  /** 不传时自动生成；会同时写进 label[for] 和 control.id。 */
  id?: string;
  /** 单个 input / select / textarea 元素；Field 会 clone 以注入 id 与 aria-*。 */
  children: ReactElement<ControlProps>;
  className?: string;
}
```

#### DOM

```html
<div class="ui-field">
  <label class="ui-field-label" for="worktree-branch">分支 <span class="ui-field-optional">可修改</span></label>
  <div class="ui-field-control has-action">
    <input id="worktree-branch" aria-describedby="worktree-branch-hint" />
    <span class="ui-field-action"><button …>…</button></span>
  </div>
  <p class="ui-field-hint" id="worktree-branch-hint">已根据当前会话建议一个名字…</p>
  <p class="ui-field-error" id="worktree-branch-error" role="alert">名称不能为空</p>
</div>
```

#### ARIA / 键盘

- `cloneElement` 注入 `id`、`aria-describedby`（hint + error 用空格连接）、`aria-invalid={error ? true : undefined}`。
- error 用 `role="alert"`，与现有 `.inline-error` 一致。
- 输入框键盘行为完全由原生控件负责；Field 不加 keydown。
- 手机输入字号必须 ≥16px，避免 iOS 自动缩放：沿用 `styles.css:60` 的 `max(16px, calc(16px * var(--ui-text-scale)))`。

#### token

`--row-control`（44）/局部 `--ui-control-md`（39）/`--ui-control-lg`（48/52）；`--radius-sm/md`、`--color-line`、`--color-focus`、`--color-focus-accent`、`--color-danger-soft`、`--text-md`/`--text-lg`、`--text-3xl`（16px 防缩放）。

#### 与现有实现的对应

- `.modal label` / `.modal input` / `.field-hint` / `.inline-error`（`styles.css:1`；手机覆盖 `styles.css:57-63`）
- `.field-with-action` / `.field-action`（`styles.css:469-472`；手机 522）
- `.settings-add-row`（`settings.css:315-319`）
- ProjectPicker 的 `.picker-inline-bar` 是「无标签的工具条」，阶段 5 再决定是否并入 `Field variant="inline"`；本阶段不覆盖。

#### 最小测试（`tests/ui-field.test.ts`，SSR）

- label 的 `for` 等于 control 的 `id`。
- 同时有 hint 和 error 时，`aria-describedby` 包含两个 id。
- error 时 `aria-invalid="true"`，无 error 时属性不存在。
- error 节点 `role="alert"`。
- `action` 渲染在 `.ui-field-control.has-action` 内。
- 传入已有 `id` 时不覆盖。

### 2.8 StateView

#### props

```tsx
import type { ReactNode } from 'react';
import { type IconName } from './icon';
import './state-view.css';

export type StateKind = 'empty' | 'loading' | 'error' | 'blank' | 'unsupported';

export interface StateViewProps {
  kind?: StateKind;
  /** 不传时按 kind 取默认图标。 */
  icon?: IconName;
  title?: ReactNode;
  detail?: ReactNode;
  /** 一个动作，通常是 Button/ViewerRetry。 */
  action?: ReactNode;
  /** panel=居中板块；inline=窄列表/设置行。 */
  variant?: 'panel' | 'inline';
  compact?: boolean;
  /** 默认：error/unsupported → alert，其余 status。 */
  role?: 'status' | 'alert';
  className?: string;
}
```

#### DOM

```html
<div class="ui-state is-panel is-neutral" role="alert">
  <span class="ui-state-icon" aria-hidden="true">
    <svg class="ui-icon">…</svg>
    <!-- kind=loading 时改为 <span class="ui-state-spinner" /> -->
  </span>
  <span class="ui-state-copy">
    <strong>没有找到可添加的文件。</strong>
    <span class="ui-state-detail">…</span>
  </span>
  <span class="ui-state-action"><button …>…</button></span>
</div>
```

#### ARIA / 键盘

- 默认 `role="status"`；error/unsupported 默认 `role="alert"`。
- loading 的 `role="status"` + spinner `aria-hidden="true"`，文字负责播报（与 `PanelLoading` 的 `role="status"` 一致，`EmptyState.tsx:50`）。
- 图标 `aria-hidden`；标题是 `<strong>`，不是 heading（现有空态不是 section 标题）。

#### token

局部 `--ui-state-plate: #f3f3ed`、`--ui-state-icon: #96968b`（阶段 1 B 批未 token 化）、`--color-danger-soft`、`--radius-lg`/`--radius-2xl`/`--radius-3xl`、`--text-lg`、`--text-md`、`--space-*`。

#### 与现有实现的对应

- `EmptyState`（`EmptyState.tsx:21-46`；CSS `empty-state.css:2-52`）→ `kind="empty"`。
- `PanelLoading`（`EmptyState.tsx:49-51`；`empty-state.css:31-32`）→ `kind="loading" variant="inline" compact`。
- `ViewerNotice`（`ViewerNotice.tsx:19-33`）→ `kind="blank" | "unsupported" | "error" | "loading"`。
- 设置页的 `settings-loading` / `settings-load-error`（`PreviewScopeSettings.tsx:47-49`）→ `StateView variant="inline"`。
- `Notices.InlineNotice` 是带重试按钮的状态条，不用 StateView，留待后续 Notice 原语。

#### 最小测试（`tests/ui-state-view.test.ts`，SSR）

- `kind="empty"` → 默认 folder 图标、`role="status"`、`is-neutral`。
- `kind="error"` → `role="alert"`、`is-error`。
- `kind="loading"` → 输出 `.ui-state-spinner`，不输出 svg。
- `variant="inline"` + `compact` 同时生效。
- 显式 `role` 覆盖默认值。
- `action` 渲染在 `.ui-state-action`。

### 2.9 Overlay（引擎）

> 行为与层级见第 3 节；这里只给 API。

```tsx
import type { CSSProperties, ReactNode, RefObject } from 'react';

export type OverlayPresentation = 'dialog' | 'sheet' | 'fullscreen' | 'alert' | 'popover';
export type OverlaySize = 'default' | 'wide' | 'picker' | 'settings';

export interface OverlayProps {
  /** 由父组件持有；Overlay 内部用 AnimatePresence 播退场。 */
  open: boolean;
  /** 默认 dialog：桌面居中卡片、手机底部 sheet。 */
  presentation?: OverlayPresentation;
  /** dialog 的尺寸档；fullscreen 默认 wide。 */
  size?: OverlaySize;
  title: string;
  /** alert 的正文；其他 presentation 用 children。 */
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;

  onClose: () => void;
  /** false = 遮罩/Esc/返回/下拉都不关闭，只允许显式按钮。默认 true。 */
  dismissible?: boolean;
  closeOnScrim?: boolean;
  closeOnEscape?: boolean;
  closeOnBack?: boolean;
  /** sheet 默认 true；其他 false。reduced motion 时强制 false。 */
  draggable?: boolean;
  header?: boolean;
  /** auto 按 presentation 决定；也可强制 none。 */
  navAction?: 'auto' | 'none' | 'close' | 'cancel' | 'done';
  navLeading?: ReactNode;
  navTrailing?: ReactNode;
  /** auto：手机=容器自身；桌面 alert=取消按钮；桌面其他=首个 input，否则首个可聚焦。 */
  initialFocus?: 'auto' | 'input' | 'first' | 'self' | 'none';
  /** 比 initialFocus 优先；AlertDialog 用它把焦点放到取消按钮。 */
  initialFocusRef?: RefObject<HTMLElement | null>;
  restoreFocus?: boolean;

  /** 仅 popover 桌面用；传元素、DOMRect 或已算好的坐标。 */
  anchor?: HTMLElement | DOMRect | { top?: number; bottom?: number; left?: number; right?: number; width?: number } | null;
  align?: 'start' | 'end';
  placement?: 'auto' | 'below' | 'above';
  width?: number;
  gap?: number;
  minSpace?: number;

  className?: string;
  contentClassName?: string;
  scrimClassName?: string;
  /** 覆盖 surface 的内联样式（Popover 定位用）。 */
  style?: CSSProperties;
  /** 默认 portal 到 document.body；false 时原地渲染（SSR 测试用）。 */
  portal?: boolean;
  mount?: HTMLElement;
  /** 测试/画廊覆盖 959px 判定。 */
  mobile?: boolean;
  /** 极端情况覆盖层级计算。 */
  zIndex?: number;
}
```

`overlay-surface.tsx` 的内部 props（不导出到公共入口，测试直接按路径加载）：

```tsx
import type { MotionProps } from 'motion/react';

export interface OverlaySurfaceProps {
  resolved: ResolvedOverlay;
  title: string;
  titleId: string;
  descriptionId?: string;
  role: 'dialog' | 'alertdialog';
  modal: boolean;
  header: boolean;
  draggable: boolean;
  navLeading?: ReactNode;
  navTrailing?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  contentClassName?: string;
  surfaceRef?: Ref<HTMLDivElement>;
  dragHandleProps?: { onPointerDown: (event: React.PointerEvent<HTMLElement>) => void };
  /** 真实渲染时传 motion 的 initial/animate/exit/transition/drag；SSR 测试不传，根节点退化为普通 div。 */
  motionProps?: MotionProps;
  style?: CSSProperties;
}
```

DOM 骨架（scrim 由 `overlay.tsx` 输出，surface 由 `overlay-surface.tsx` 输出，SSR 测试后者）：

```html
<div class="ui-overlay-scrim is-dim" data-kind="sheet" data-presentation="dialog">
  <div class="ui-overlay ui-overlay--sheet" data-size="default"
       role="dialog" aria-modal="true" aria-labelledby="ui-overlay-title-:r1:" tabindex="-1">
    <header class="ui-overlay-head" data-nav="cancel">
      <span class="ui-overlay-grabber" aria-hidden="true"></span>
      <h2 class="ui-overlay-title" id="ui-overlay-title-:r1:">新建项目</h2>
      <div class="ui-overlay-nav is-leading"><button …>取消</button></div>
    </header>
    <div class="ui-overlay-body">{children}</div>
    <footer class="ui-overlay-foot">{footer}</footer>
  </div>
</div>
```

- 桌面 dialog 的导航在 `is-trailing`，内容为关闭 IconButton；手机 sheet 的「取消」在 `is-leading`；fullscreen 的「完成」在 `is-trailing`（对齐 `docs/mobile.md`「导航按钮」段和 `App.tsx:138-142`）。
- alert 无 grabber、无导航按钮；`role="alertdialog"`，`aria-describedby` 指向 `description`。

### 2.10 Sheet

```tsx
export interface SheetProps extends Omit<OverlayProps, 'presentation'> {
  /** 默认 true；只把拖拽绑在 grabber 上，正文滚动不会误关。 */
  draggable?: boolean;
}

export function Sheet(props: SheetProps) {
  return <Overlay {...props} presentation="sheet" />;
}
```

- 桌面没有现有 sheet 调用点；桌面呈现为底部贴边的卡片（宽度 `min(560px, 100vw - 44px)`，`margin-bottom: 22px`），手机为底部 sheet。标记为**待视觉确认**。
- 拖拽阈值沿用现有：`offset.y > 90 || velocity.y > 600`（`App.tsx:128-130`、`SubagentSwitcher.tsx:81-83`）。

### 2.11 AlertDialog

```tsx
import { useRef } from 'react';

export interface AlertAction {
  label: string;
  tone?: 'default' | 'cancel' | 'destructive';
  onSelect: () => void;
  disabled?: boolean;
  busy?: boolean;
}

export interface AlertDialogProps {
  open: boolean;
  title: string;
  message: ReactNode;
  /** 按 DOM 顺序传：[取消, 危险]；手机 CSS 用 column-reverse，危险在上、取消在下。 */
  actions: readonly AlertAction[];
  onClose: () => void;
  dismissible?: boolean;
  mobile?: boolean;
}

export function AlertDialog(props: AlertDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Overlay
      open={props.open}
      presentation="alert"
      title={props.title}
      description={props.message}
      onClose={props.onClose}
      dismissible={props.dismissible}
      navAction="none"
      initialFocus="auto"
      initialFocusRef={cancelRef}
      footer={
        <div className="ui-overlay-actions">
          {props.actions.map(action => (
            <Button
              key={action.label}
              ref={action.tone === 'cancel' ? cancelRef : undefined}
              variant={action.tone === 'destructive' ? 'danger' : action.tone === 'cancel' ? 'secondary' : 'primary'}
              size="lg"
              block
              loading={action.busy}
              disabled={action.disabled}
            >{action.label}</Button>
          ))}
        </div>
      }
    />
  );
}
```

- 图标/圆角/宽度对齐 `styles.css:77-88`（手机 alert）和 `styles.css:390-425` 的 permission alert。
- 桌面仍是一张居中卡片，`role="alertdialog"`；手机是 iOS 风格小卡片，无关闭 X（现有 `.modal-alert>header .icon-button{display:none}`，`styles.css:80`）。
- `initialFocus="auto"` 在 alert 上优先取消按钮，其次首个可聚焦元素；比现有「桌面焦点落在容器/取消、手机焦点落在容器」更稳（`App.tsx:105-106`、`PermissionPicker.tsx:61`）。此项列为**有意行为改进**，真机确认 VoiceOver。

### 2.12 FullscreenPage

```tsx
export interface FullscreenPageProps extends Omit<OverlayProps, 'presentation'> {
  /** desktop：wide=模态宽卡片（1080×820）；settings=设置卡片（880×660）。 */
  size?: 'wide' | 'settings';
}

export function FullscreenPage({ size = 'wide', ...props }: FullscreenPageProps) {
  return <Overlay {...props} presentation="fullscreen" size={size} />;
}
```

- 桌面渲染大卡片（`styles.css:7-8` / `settings.css:9-16`），手机渲染全屏页（`styles.css:34-41`）。
- 手机导航：默认右上角「完成」；`navLeading` / `navTrailing` 可覆盖（项目文件选择器的「取消 / 添加」，`Conversation.tsx:983-987`）。
- 安全区：`padding-top: var(--safe-top)`、`padding-bottom: var(--safe-bottom)`；标题栏高度 `calc(50px + var(--safe-top))`（对齐 `styles.css:36-41`）。

### 2.13 Popover

```tsx
export interface PopoverAnchor {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  width?: number;
}

export interface PopoverPosition {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  width: number;
  side: 'below' | 'above';
}

export interface PopoverProps extends Omit<OverlayProps, 'presentation' | 'anchor' | 'align' | 'placement' | 'width' | 'gap' | 'minSpace' | 'style'> {
  anchor: HTMLElement | DOMRect | PopoverAnchor | null;
  align?: 'start' | 'end';
  placement?: 'auto' | 'below' | 'above';
  width?: number;      // 默认 280
  gap?: number;        // 默认 8
  minSpace?: number;   // 默认 320，对齐 PermissionPicker.tsx:29-31
}

export function placePopover(input: {
  trigger: PopoverAnchor;
  viewport: { width: number; height: number };
  width: number;
  gap?: number;
  edge?: number;
  minSpace?: number;
  align?: 'start' | 'end';
  placement?: 'auto' | 'below' | 'above';
}): PopoverPosition;
```

#### 定位规则（纯函数）

1. `width = min(width, viewport.width - 24)`；`edge = 12`。
2. `start`：`left = clamp(trigger.left ?? 0, 12, viewport.width - width - 12)`。
3. `end`：`right = clamp(viewport.width - (trigger.right ?? trigger.left + trigger.width), 12, viewport.width - width - 12)`。
4. `belowRoom = viewport.height - trigger.bottom - gap - 12`；`placement='auto'` 时 `belowRoom >= minSpace ? 'below' : 'above'`。
5. below：`top = trigger.bottom + gap`；above：`bottom = viewport.height - trigger.top + gap`。
6. 结果写进 surface 的 `style`；首次测量前 `visibility:hidden`，避免闪到左上角。

#### 与现有实现的对应

- `PermissionPicker.tsx:24-35`（宽 280、左右 12 边距、下方 >=320 则向下，否则向上）。
- `ConfigPicker.tsx:200-205` 的桌内 absolute popover（`conversation.css:260`）→ 迁移时改为 `Popover` + trigger anchor，避免被 composer 的 `overflow:hidden` 裁切。
- 项目菜单 `App.tsx:1229-1237`（右对齐、空间不足向上）→ `align="end"`。
- 手机端 `Popover` 解析为 sheet（见 3.1），不再有浮动层。
- `Popover` 的 `initialFocus` 默认 `"self"`（对齐 `PermissionPicker` 打开时不把焦点送进列表）；`ConfigPicker` 迁移时显式传 `initialFocus="input"`，保留搜索框自动聚焦（`ConfigPicker.tsx:145-149`）。

---

## 3. Overlay 专项设计（最高风险）

### 3.1 presentation 映射表

`resolveOverlay({ presentation, mobile, size, draggable })` 是纯函数，输出 `ResolvedOverlay`：

```ts
export interface ResolvedOverlay {
  requested: OverlayPresentation;
  kind: 'dialog' | 'sheet' | 'fullscreen' | 'alert' | 'popover';
  size: OverlaySize;
  modal: boolean;
  scrim: 'dim' | 'clear';
  navAction: 'none' | 'close' | 'cancel' | 'done';
  draggable: boolean;
  className: string; // ui-overlay ui-overlay--<kind> [ui-overlay--<size>]
}
```

| 输入 presentation | 桌面 | 手机 | 桌面关闭按钮 | 手机导航 | 桌面可拖 | 手机可拖 | 遮罩 |
|---|---|---|---|---|---|---|---|
| `dialog`（默认） | 居中卡片 | 底部 sheet | 右上 X | 左上「取消」 | 否 | 是 | 暗色 |
| `sheet` | 底部贴边卡片（新，待确认） | 底部 sheet | 右上 X | 右上「完成」 | 是 | 是 | 暗色 |
| `fullscreen` | 宽卡片（1080×820）或设置卡（880×660） | 全屏页 | 右上 X | 右上「完成」 | 否 | 否 | 暗色 |
| `alert` | 居中 alert 卡片 | 居中 iOS alert | 无 | 无 | 否 | 否 | 暗色 |
| `popover` | 锚定浮层 | 底部 sheet | 右上 X | 右上「完成」 | 否 | 否（与现状一致） | 透明 / 暗色 |

附加规则：

- `size`：`fullscreen` 桌面默认 `wide`；`settings` → `settings`；`picker` 仅 `dialog` 有意义（760×600，`project-picker.css:2-10`）。
- `modal`：除桌面 `popover` 外都为 true。只有 `modal` 才是 `aria-modal` + 焦点陷阱。
- `navAction` 可被 `navLeading/navTrailing` 覆盖；`alert` 强制 `none`。
- `draggable` 默认：sheet=true，其余 false；reduced motion 或 `draggable={false}` 时关闭。

### 3.2 如何组合现有能力（不重写）

| 能力 | 现有实现 | 新原语怎么用 |
|---|---|---|
| 遮罩点击关闭 | `isScrimDismiss` / `useScrimDismiss`，`src/scrim.ts:5-7,17-29` | 原样把返回的 `onPointerDown/onClick` 挂到 scrim；不改实现 |
| 系统返回关闭 | `useHistoryDismiss`，`src/use-history-dismiss.ts:49-86` | 每个打开的 Overlay 调一次；`active = open && closeOnBack`；`cleanupDelayMs` 透传 |
| 手机判定 | `useIsMobile` / `MOBILE_QUERY`，`src/modal.ts:3,18-20` | 唯一断点来源；`mobile` prop 只用于测试/画廊 |
| 页面左缘返回手势 | `usePaneBackDrag`，`src/use-pane-back-drag.ts:29-117`；启用条件 `App.tsx:1220-1223` | **不由 Overlay 调用**；Overlay 只在栈里登记，阶段 3 把 `overlayOpen` 布尔换成 `useOverlayOpen()` |
| Esc | 目前分散：`App.tsx:486`（全局代理判断）、`App.tsx:107-108`（Modal）、`SubagentSwitcher.tsx:92`、`PermissionPicker.tsx:50-59`、`ConfigPicker.tsx:139-144` | 只在 `overlay-stack.ts` 装一个 window capture 监听；原语内部不再监听 Esc |
| 焦点陷阱 | 三份：`App.tsx:100-117`（Modal）、`App.tsx:1022-1030`（手机工具抽屉）、`SubagentSwitcher.tsx:85-101` | 抽成 `overlay-focus.ts`；新原语用 `topTrap` 保证同一时刻只有一个陷阱（popover 也接管 Tab，但不写 `aria-modal`） |
| sheet 下拉 | Modal `App.tsx:121-131`、Subagent `SubagentSwitcher.tsx:74-84` | `overlay-drag.ts` 复用同样的 `useDragControls` 配置与 90/600 阈值 |
| 入场动效 | `App.tsx:84-88,121-147`、`SubagentSwitcher.tsx:71,110-111`、4 套 keyframes | `overlay-motion.ts` 统一 preset；阶段 3 删旧 keyframes |
| 历史栈去 stale | `use-history-dismiss.ts:14-41` 已处理 | 直接复用，不复制 |

**明确不重写**：scrim 判定、history token 栈、stale entry 跳过、`shouldPopPane`、`usesEdgeBackGesture`、`usePaneBackDrag`。

### 3.3 关闭语义矩阵

`✓` = 默认支持；`—` = 默认不支持；`可选` = 通过 prop 开启。

| presentation | 遮罩点击 | Esc | 系统返回 | 下拉 | 导航按钮 | 触发按钮再点 |
|---|---|---|---|---|---|---|
| dialog（桌面） | ✓ | ✓ | ✓ | — | 右上 X | 调用方处理 |
| dialog（手机→sheet） | ✓ | ✓ | ✓ | ✓ | 左上取消 | 调用方处理 |
| sheet | ✓ | ✓ | ✓ | ✓ | 右上完成 | 调用方处理 |
| fullscreen（桌面） | ✓（卡片外） | ✓ | ✓ | — | 右上 X | — |
| fullscreen（手机） | —（全屏无外区） | ✓ | ✓ | — | 右上完成 | — |
| alert（桌面/手机） | ✓ | ✓ | ✓ | — | 无 | — |
| popover（桌面） | ✓（透明遮罩） | ✓ | ✓ | — | 右上 X | 由调用方 toggle |
| popover（手机→sheet） | ✓ | ✓ | ✓ | —（保持现状） | 右上完成 | 调用方处理 |

覆盖项：

- `dismissible={false}`：遮罩/Esc/返回/下拉全部无效，导航按钮仍可关闭（显式动作）。
- `closeOnScrim` / `closeOnEscape` / `closeOnBack` / `draggable` 单独关闭。
- **`closeOnBack={false}` 表示不建 history entry**，系统返回会离开页面/应用；只用于「必须显式处理」的阻断层，默认不要用。
- 现有不一致顺手修：发送失败 action sheet（`Conversation.tsx:1703-1711`）只挂了 `useScrimDismiss`（`Conversation.tsx:1142`），没有 `useHistoryDismiss`；迁移到 `Sheet` 后自动具备系统返回关闭。

### 3.4 z-index 层级方案

#### 新 token

```css
:root {
  /* 阶段 1 已把旧 50/69/80/90/100/109/129/200 等逐值 token 化；
     原语迁移完成后，这些逐层 token 只服务未迁移组件，最终删除。 */
  --z-overlay-base: 100;   /* 第一层弹层 */
  --z-overlay-step: 20;    /* 每嵌套一层 +20；depth 上限 4，最高 184 < --z-notice:200 */
  --z-notice: 200;         /* 阶段 1 原值，保持不变 */
}
/* PWA 提示继续用阶段 1 的 --z-pwa-prompt: 69，不进入 overlay 栈。
   页面内部 1–7 的层级按阶段 1 的决定保留字面量，不升全局 token。 */
```

#### 与阶段 1 逐层 token 的关系

| 阶段 1 token | 值 | 迁移前 | 迁移后 |
|---|---:|---|---|
| `--z-menu-scrim` / `--z-menu` | 50/51 | 桌面项目菜单 | 由 popover 栈接管（depth 0 + RANK 2） |
| `--z-mobile-tools` | 80 | 手机工具抽屉 | 由 fullscreen 栈接管（depth 0 + RANK 0） |
| `--z-sheet-scrim` / `--z-sheet` | 90/91 | 子代理/项目菜单 | 由 sheet/popover 栈接管 |
| `--z-conversation-sheet-scrim` / `--z-conversation-sheet` | 95/96 | 对话 action sheet / 全屏选择器 | 由 sheet/fullscreen 栈接管 |
| `--z-modal-scrim` | 100 | 共享 Modal | 由 dialog 栈接管 |
| `--z-permission-scrim` / `--z-permission` | 109/110 | 权限 popover/sheet | 由 depth 1 接管 |
| `--z-alert-scrim` / `--z-alert` | 129/130 | bypass 确认 | 由 depth 2 + RANK 4 接管 |
| `--z-pwa-prompt` | 69 | PWA 提示 | 保持不变 |
| `--z-notice` | 200 | 错误横幅 | 保持不变；depth 上限 4，最高 184 < 200 |

#### 计算

```tsx
const RANK = { fullscreen: 0, sheet: 1, popover: 2, dialog: 3, alert: 4 } as const;
const depth = Math.min(useOverlayState({ id, active: open, trap: true, dismissible: dismissible && closeOnEscape, close: requestClose }).depth, 4); // 上限 4 层；现有最深嵌套是 3 层
style = {
  zIndex: `calc(var(--z-overlay-base) + ${depth} * var(--z-overlay-step) + ${RANK[kind]})`,
  '--ui-overlay-depth': depth,
  '--ui-overlay-rank': RANK[kind],
};
```

- 同一时刻只有一个遮罩根节点承担 z-index；surface 是 scrim 的子节点，不再像旧代码那样 scrim/surface 各写一个值（旧 50/51、90/91、109/110、129/130 成对出现）。
- 嵌套时 depth 来自全局栈下标，不靠调用方传数字。
- 同一次 commit 内同时打开两层时，初始渲染可能同 depth；注册在 `useLayoutEffect` 中完成，第二层的 depth 状态更新会在浏览器绘制前刷新，再用 RANK 做确定性排序。

#### 旧值 → 新层级对照

| 旧值 | 位置 | 用途 | 新归属 |
|---|---|---|---|
| 50 / 51 | `styles.css:1` `.menu-scrim` / `.project-menu` | 桌面项目菜单 | 同一 Overlay 根：depth 0、rank 2 |
| 69 | `pwa-prompts.css:6` | PWA 提示 | `--z-pwa-prompt`（阶段 1，保持 69） |
| 80 | `styles.css:1` 手机 `.right-tools` | 手机工具抽屉 | fullscreen 层（depth 0、rank 0） |
| 90 / 91 | `styles.css:171-172` | 手机项目/Agent action sheet | sheet/dialog 层 |
| 90 | `subagents.css:17` | 子代理 sheet | sheet 层 |
| 95 / 96 | `conversation.css:524-525` | 附件 action sheet / 项目文件全屏页 | sheet / fullscreen 层 |
| 100 | `styles.css:1` `.modal-scrim` | 共享 Modal | dialog 层 |
| 109 / 110 | `styles.css:390,392,425` | 权限选择遮罩 / popover / sheet | 嵌套层（depth 1） |
| 129 / 130 | `styles.css:413-414` | bypass 确认 | 嵌套 alert（depth 2） |
| 200 | `notices.css:21` | 错误横幅 | `--z-notice` |
| 6 | `tools.css:109` | 浏览器页内弹窗 | 页面内局部 `z-index:6`，保持在 `.right-tools` 的 stacking context 里 |
| 3–20 | `conversation.css:192-236,335-356`、`styles.css:109-320` | 对话列内吸顶/浮条 | 不变；阶段 1 明确把 1–7 的局部层级保留为字面量，阶段 5 再决定 |

#### 层级正确性检查（必须在 Playwright 断言）

1. 工具抽屉（fullscreen, depth 0）打开后，从抽屉里打开子代理 sheet（depth 1）→ sheet 在抽屉之上。
2. 共享 Modal（dialog, depth 0）里打开权限 popover（depth 1）→ popover 在 Modal 之上。
3. bypass alert（depth 2）在权限 popover 之上。
4. 错误横幅（`--z-notice:200`）在所有弹层之上；PWA 提示（`--z-pwa-prompt:69`）在所有弹层之下。
5. 旧值 51 < 100 的关系保留：桌面项目菜单（rank 2）低于共享 Modal（rank 3），同 depth 时仍如此。

### 3.5 焦点管理与 `aria-modal`（含 Esc 失效问题）

#### 现有问题（有代码路径证据）

1. `App.tsx:486`：
   ```tsx
   if (event.key === 'Escape' && !document.querySelector('[aria-modal="true"]')) { … if (mobile) patchPanelUi({ toolOpen: false }); }
   ```
   只要页面上存在任何 `aria-modal="true"` 的元素，全局 Esc 就完全不处理。
2. `App.tsx:1412`：手机工具抽屉本身是 `role="dialog"` + `aria-modal={mobile || undefined}`。
3. `Tools.tsx` 没有任何 Esc keydown（100-103 行只有「完成」按钮）；抽屉的关闭入口是 `App.tsx:616-625` 的 `closeTools`，系统返回由 `App.tsx:1143` 的 `useHistoryDismiss` 接管。
4. 结果：手机工具抽屉打开时，Esc 命中 `aria-modal` → 全局处理器直接 return → 没有任何监听关闭抽屉 → **Esc 死键**。桌面 `aria-modal` 为 undefined，全局处理器会运行，但 `if (mobile)` 让桌面也不关闭工具轨道。
5. 额外冲突（同节点监听）：`Modal` 在 `App.tsx:107-108` 给 `document` 加 Esc 监听；嵌套的 `PermissionPicker` 在 `PermissionPicker.tsx:50-59` 也加了一个，`event.stopPropagation()` **不会阻止同一 document 节点上的其他监听**（需要 `stopImmediatePropagation`）。因此在「添加 Agent」弹窗里打开权限选择器时按 Esc，可能同时关闭选择器和整个弹窗。此条建议在浏览器里复现确认，但代码路径成立。
6. 焦点陷阱也有三份：Modal（`App.tsx:100-117`）、手机工具抽屉（`App.tsx:1022-1030`）、子代理 sheet（`SubagentSwitcher.tsx:85-101`）。抽屉的陷阱只排除了 `createOpen || closingProject || settingsOpen || agentPickerOpen || preview`，不知道子代理/权限/发送菜单的存在，可能出现双陷阱。

#### 新设计

- **Esc 的唯一归属**：`overlay-stack.ts` 在 window capture 阶段监听一次；只取栈顶；`preventDefault + stopPropagation`；栈顶 `dismissible=false` 时吞掉 Esc 但不关闭。原语内部不再注册 Esc。
- **`aria-modal` 只表达「是否模态」**，不再兼职「谁处理 Esc」。桌面 popover 是 `modal:false`，不写 `aria-modal`，但仍可 Esc/点外关闭；它是否接管 Tab 见下一条。
- **焦点陷阱唯一**：`topTrap` 判断，栈中最上层、需要接管键盘的弹层安装 Tab 循环。桌面 popover 虽然不写 `aria-modal`，但它是 `role="dialog"` 的浮层，也要接管 Tab，否则父级 Modal 的陷阱会把焦点从 popover 拉回父级。`aria-modal` 和「谁接管 Tab」是两个独立事实。
- **焦点归还**：打开时记录 `document.activeElement`，卸载时若仍连接则 `.focus()`；调用方也可用 `restoreFocus={false}` 自行处理（如子代理详情从行跳转到返回按钮，`SubagentSwitcher.tsx:103-106`）。
- **初始焦点**：`auto` = 手机落在容器自身（避免 iOS 弹出键盘/焦点环，沿用 `App.tsx:105-106` 与 `SubagentSwitcher.tsx:88-90` 的注释）；桌面 alert 落在 `initialFocusRef`（`AlertDialog` 的取消按钮），否则首个可聚焦；桌面其他落在首个 input，否则首个可聚焦元素。
- **`aria-labelledby`**：标题渲染成 `<h2 id>`，surface 用 `aria-labelledby` 指向它（替代现有 `aria-label`，语义等价且更利于本地化）；alert 额外 `aria-describedby` 指向正文。
- **phase 3 收口**：删掉 `App.tsx:486` 的代理判断与各处 Esc 监听；`App.tsx:1033` 的 `overlayOpen` 布尔换成 `useOverlayOpen()`（`App.tsx:1222` 的启用条件随之简化）；删除两份手写焦点陷阱。

### 3.6 入口动画收敛与 `prefers-reduced-motion`

#### 统一 preset（`overlay-motion.ts`）

```ts
import type { Transition } from 'motion/react';
// 阶段 1 的 src/ui/motion.ts 是唯一作者入口；阶段 2 在它上面补齐 overlay 需要的档位。
import { MOTION_EASE, MOTION_DURATION } from '../motion';

// 阶段 1 的 MOTION_DURATION 草案已有 pane/sheet；阶段 2 追加：
// base=0.16、slow=0.18、fast=0.12，与 tokens.css 的 --dur-base/slow/fast 一一对应。
export const IOS_EASE = MOTION_EASE.pane;
export const SCRIM: Transition = { duration: MOTION_DURATION.base };
export const SHEET_TWEEN: Transition = { duration: MOTION_DURATION.sheet, ease: MOTION_EASE.pane };
export const SHEET_SPRING: Transition = { type: 'spring', stiffness: 330, damping: 36 };
export const DIALOG_SPRING: Transition = { type: 'spring', stiffness: 420, damping: 34 };
export const PAGE_PUSH: Transition = { duration: MOTION_DURATION.pane, ease: MOTION_EASE.pane };
export const POPOVER_TWEEN: Transition = { duration: MOTION_DURATION.slow, ease: MOTION_EASE.pop };
export const ALERT_SPRING: Transition = { type: 'spring', stiffness: 420, damping: 34 };
export const REDUCED: Transition = { duration: MOTION_DURATION.fast };

export const ENTER = {
  scrim: { opacity: 0 },
  sheet: { opacity: 0, y: '100%' },
  dialog: { opacity: 0, scale: 0.97, y: 10 },
  fullscreen: { opacity: 0, y: '100%' }, // 手机与现有 Modal wide 一致：底部上滑，PAGE_PUSH 时长
  alert: { opacity: 0, scale: 0.94 },
  popover: { opacity: 0, scale: 0.97, y: -4 },
} as const;

export const EXIT = {
  scrim: { opacity: 0 },
  sheet: { opacity: 0, y: '100%' },
  dialog: { opacity: 0, scale: 0.98, y: 6 },
  fullscreen: { opacity: 0, y: '100%' },
  alert: { opacity: 0, scale: 0.98 },
  popover: { opacity: 0, scale: 0.98, y: -4 },
} as const;

const TRANSITION: Record<keyof typeof ENTER, Transition> = {
  scrim: SCRIM, sheet: SHEET_TWEEN, dialog: DIALOG_SPRING,
  fullscreen: PAGE_PUSH, alert: ALERT_SPRING, popover: POPOVER_TWEEN,
};

/** reduced motion：只留淡入淡出，不位移、不缩放；拖拽关闭由 useSheetDrag 的 enabled 关闭。 */
export function motionFor(kind: keyof typeof ENTER, reduced: boolean) {
  if (reduced) return { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: REDUCED };
  return { initial: ENTER[kind], animate: { opacity: 1, x: 0, y: 0, scale: 1 }, exit: EXIT[kind], transition: TRANSITION[kind] };
}
```

#### 4 套 keyframes 的收敛

| 旧 keyframe | 位置 | 现用于 | 新 preset | 视觉变化 |
|---|---|---|---|---|
| `action-sheet-in` | `styles.css:187` | 手机项目/Agent action sheet | `sheet`（y:100%，SHEET_TWEEN） | 从 28px 轻抬改为整屏上滑；归入「视觉统一」批次 |
| `permission-sheet-up` | `styles.css:440` | 权限 sheet | `sheet`（SHEET_TWEEN） | 距离/时长不变，改由 motion 驱动 |
| `cv-sheet-up` | `conversation.css:600` | 附件/发送失败 action sheet | `sheet`（SHEET_TWEEN） | 距离/时长不变 |
| `cv-sheet-rise` | `conversation.css:601` | 项目文件全屏选择器 | `fullscreen`（PAGE_PUSH，手机 y:100%） | 从 26px 上浮改为整屏上滑；归入「视觉统一」批次 |
| `sheet-scrim-in` | `styles.css:188` | 手机项目菜单遮罩 | `scrim`（0.16s） | 0.22s → 0.16s |
| `permission-fade` | `styles.css:410` | 权限遮罩 | `scrim` | 时长微调 |
| `cv-sheet-scrim-in` | `conversation.css:602` | cv sheet 遮罩 | `scrim` | 时长微调 |
| `permission-pop-in` | `styles.css:411` | 权限 popover | `popover`（POPOVER_TWEEN） | 基本一致 |
| `permission-alert-in` | `styles.css:423` | bypass 确认 | `alert`（ALERT_SPRING） | 基本一致 |
| Modal 的 spring / `IOS_PAGE_PUSH` | `App.tsx:121-147`、`80-84` | 共享 Modal | `SHEET_SPRING` / `DIALOG_SPRING` / `PAGE_PUSH` | 数值原样保留 |

原则：

- **等价批次**（阶段 2/3 迁移时）先保留每个 presentation 当前的时长与曲线；**统一批次**（阶段 3 末尾）再把 action sheet 改成整屏上滑、把 0.22s 遮罩改成 0.16s。两批分开提交，截图对比。
- 组件 CSS 不再定义 keyframes；`overlay.css` 也不定义，全部由 motion 内联。
- `MotionConfig reducedMotion="user"` 已在 `App.tsx:1267`；画廊也必须包一层。原语仍显式 `useReducedMotion()`，因为 motion 的 reducedMotion 只影响 transform/layout 动画，不能替代「关闭拖拽」。
- 全局 CSS 已有 `@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`（`styles.css:1` 末尾、`styles.css:18`），不要依赖它处理 motion。

### 3.7 关键实现骨架

#### `overlay-stack.ts`（纯函数 + 全局监听）

```ts
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

export interface OverlayEntry {
  id: string;
  close: () => void;
  dismissible: boolean;
  /** 是否需要接管 Tab（modal 与 popover 都为 true；aria-modal 另由 resolved.modal 决定）。 */
  trap: boolean;
}

export function pushOverlayEntry(stack: OverlayEntry[], entry: OverlayEntry): OverlayEntry[] {
  return [...stack.filter(item => item.id !== entry.id), entry];
}
export function popOverlayEntry(stack: OverlayEntry[], id: string): OverlayEntry[] {
  return stack.filter(item => item.id !== id);
}
export function overlayIndex(stack: OverlayEntry[], id: string): number {
  const index = stack.findIndex(item => item.id === id);
  return index < 0 ? stack.length : index;
}
export function topOverlayEntry(stack: OverlayEntry[]): OverlayEntry | undefined {
  return stack[stack.length - 1];
}
export function topTrapEntry(stack: OverlayEntry[]): OverlayEntry | undefined {
  for (let index = stack.length - 1; index >= 0; index -= 1) if (stack[index].trap) return stack[index];
  return undefined;
}
export function escapeTarget(stack: OverlayEntry[]): OverlayEntry | undefined {
  return topOverlayEntry(stack);
}

let stack: OverlayEntry[] = [];
const listeners = new Set<() => void>();
function emit() { for (const listener of listeners) listener(); }
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

export function registerOverlay(entry: OverlayEntry): () => void {
  stack = pushOverlayEntry(stack, entry);
  emit();
  return () => { stack = popOverlayEntry(stack, entry.id); emit(); };
}

const ESCAPE_KEY = Symbol.for('better-herdr.overlay-escape');
if (typeof window !== 'undefined' && !(window as unknown as Record<symbol, unknown>)[ESCAPE_KEY]) {
  (window as unknown as Record<symbol, unknown>)[ESCAPE_KEY] = true;
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
    const top = escapeTarget(stack);
    if (!top) return; // 没有弹层时把 Esc 留给页面（项目菜单、左滑行等旧逻辑）
    event.preventDefault();
    event.stopPropagation();
    if (top.dismissible) top.close();
  }, true);
}

export function useOverlayState(input: {
  id: string;
  active: boolean;
  trap: boolean;
  dismissible: boolean;
  close: () => void;
}) {
  const { id, active, trap, dismissible, close } = input;
  const closeRef = useRef(close);
  closeRef.current = close;
  useLayoutEffect(() => {
    if (!active) return;
    return registerOverlay({ id, trap, dismissible, close: () => closeRef.current() });
  }, [active, id, trap, dismissible]);
  const depth = useSyncExternalStore(subscribe, () => overlayIndex(stack, id), () => 0);
  const isTopTrap = useSyncExternalStore(subscribe, () => topTrapEntry(stack)?.id === id, () => false);
  return { depth, isTopTrap };
}

export function useOverlayOpen(): boolean {
  return useSyncExternalStore(subscribe, () => stack.length > 0, () => false);
}
```

要点：

- `depth` 用「自己在栈中的下标」而不是栈长度，否则自己注册后会把自身层级再抬一层。
- capture 阶段 `stopPropagation()` 阻止 `App.tsx:486` 的 document 冒泡监听；没有弹层时不拦截，旧行为不变。
- `dismissible=false` 的栈顶也会吞掉 Esc，避免事件穿透去关闭下面的层。

#### `overlay-focus.ts`

```ts
export type FocusMode = 'auto' | 'input' | 'first' | 'self' | 'none';
export const FOCUSABLE = 'a[href],button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex]:not([tabindex="-1"])';

export function focusableElements(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(element => element.getClientRects().length > 0);
}
export function resolveInitialFocus(container: HTMLElement, mode: FocusMode, options: { mobile: boolean; alert: boolean; preferred?: HTMLElement | null }): HTMLElement | null {
  if (options.preferred?.isConnected) return options.preferred;
  if (mode === 'none') return null;
  if (mode === 'self') return container;
  const items = focusableElements(container);
  if (mode === 'input') return items.find(item => item.tagName === 'INPUT' || item.tagName === 'TEXTAREA') ?? items[0] ?? container;
  if (mode === 'first') return items[0] ?? container;
  if (options.alert) return items[0] ?? container;
  if (options.mobile) return container;
  return items.find(item => item.tagName === 'INPUT' || item.tagName === 'TEXTAREA') ?? items[0] ?? container;
}
export function nextTabTarget(items: HTMLElement[], active: Element | null, direction: 'forward' | 'backward', container: HTMLElement): HTMLElement | null {
  if (!items.length) return null;
  const first = items[0], last = items[items.length - 1];
  if (!container.contains(active) || active === container) return direction === 'backward' ? last : first;
  if (direction === 'forward' && active === last) return first;
  if (direction === 'backward' && active === first) return last;
  return null;
}

export function useOverlayFocus(options: {
  active: boolean;
  trap: boolean;
  containerRef: RefObject<HTMLElement | null>;
  mode: FocusMode;
  /** 传 ref 而不是 ref.current：首次打开时 current 还没挂上。 */
  preferredRef?: RefObject<HTMLElement | null>;
  mobile: boolean;
  alert: boolean;
  restoreFocus: boolean;
}) {
  const { active, trap, containerRef, mode, preferredRef, mobile, alert, restoreFocus } = options;
  useEffect(() => {
    if (!active || !containerRef.current) return;
    const container = containerRef.current;
    const previous = document.activeElement as HTMLElement | null;
    const target = resolveInitialFocus(container, mode, { mobile, alert, preferred: preferredRef?.current });
    target?.focus({ preventScroll: true });
    return () => { if (restoreFocus && previous?.isConnected) previous.focus(); };
  }, [active]);
  useEffect(() => {
    if (!active || !trap || !containerRef.current) return;
    const container = containerRef.current;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const next = nextTabTarget(focusableElements(container), document.activeElement, event.shiftKey ? 'backward' : 'forward', container);
      if (next) { event.preventDefault(); next.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, trap]);
}
```

`useOverlayFocus({ active, trap, containerRef, mode, mobile, alert, restoreFocus })`：

- 第一个 effect（`[active]`）：记录 previous、执行初始焦点；cleanup 归还焦点。
- 第二个 effect（`[active, trap]`）：trap 为真时监听 Tab，用 `nextTabTarget` 循环。
- `active` = `open`；`trap` = `open && isTopTrap`。

#### `overlay-drag.ts`

```ts
import { useDragControls, type PanInfo } from 'motion/react';

export const SHEET_DISMISS_DISTANCE = 90;
export const SHEET_DISMISS_VELOCITY = 600;

export function shouldDismissSheet(offsetY: number, velocityY: number): boolean {
  return offsetY > SHEET_DISMISS_DISTANCE || velocityY > SHEET_DISMISS_VELOCITY;
}

export function useSheetDrag(options: { enabled: boolean; onDismiss: () => void }) {
  const controls = useDragControls();
  const dragProps = options.enabled ? {
    drag: 'y' as const,
    dragControls: controls,
    dragListener: false as const,
    dragSnapToOrigin: true,
    dragConstraints: { top: 0, bottom: 0 },
    dragElastic: { top: 0, bottom: 0.35 },
    onDragEnd: (_event: unknown, info: PanInfo) => { if (shouldDismissSheet(info.offset.y, info.velocity.y)) options.onDismiss(); },
  } : {};
  return { controls, dragProps };
}
```

#### `overlay.tsx` 的关键顺序

```tsx
const resolved = resolveOverlay({ presentation, mobile, size, draggable });
const reduced = useReducedMotion();
const draggableResolved = !reduced && (draggable ?? resolved.draggable);
const { depth, isTopTrap } = useOverlayState({ id, active: open, trap: true, dismissible: dismissible && closeOnEscape, close: requestClose });
const { controls, dragProps } = useSheetDrag({ enabled: draggableResolved, onDismiss: requestClose });
const scrimDismiss = useScrimDismiss(() => { if (dismissible && closeOnScrim) onClose(); });
useHistoryDismiss(open && closeOnBack, onClose, cleanupDelay);
useOverlayFocus({ active: open, trap: open && isTopTrap, containerRef, mode: initialFocus, preferredRef: initialFocusRef, mobile, alert: presentation === 'alert', restoreFocus });
```

- `requestClose` 只做「非显式关闭」的 `dismissible` 判断；导航按钮直接 `onClose`。
- 渲染：`createPortal(<AnimatePresence>{open && <motion.div className="ui-overlay-scrim" {...scrimMotion} {...(closeOnScrim ? scrimDismiss : {})}><OverlaySurface surfaceRef={containerRef} motionProps={{ ...surfaceMotion, ...dragProps }} {...surfaceProps} /></motion.div>}</AnimatePresence>, mount)`。`OverlaySurface` 在收到 `motionProps` 时根节点用 `motion.div`，否则用普通 `div`；因此 SSR 测试不需要 DOM 环境就能断言 role/aria/header/body/footer。
- `portal=false` 时去掉 `createPortal`，供 SSR/画廊内联。

---

## 4. 组件替换矩阵

> 本阶段不执行替换；以下给阶段 3 的归属，用于证明原语 API 能覆盖现有实现。

### 4.1 弹层（7 套 + 额外发现）

| # | 现有实现 | 证据 | 目标原语 | 保留的兼容层 |
|---|---|---|---|---|
| 1 | 共享 `Modal` 默认/picker/settings | `App.tsx:90-148`；`modal.ts:29-38`；调用点 `App.tsx:1417-1433` | `Overlay presentation="dialog"`；picker/settings 用 `size` | 先把 `Modal` 内部换成 `Overlay`，调用点不动；`modalClassNames` 保留到最后一并处删除 |
| 1a | 共享 `Modal wide`（文件预览、设置手机） | `App.tsx:1420,1433`；`styles.css:7-8,34-41` | `FullscreenPage size="wide" / "settings"` | 同上 |
| 1b | 共享 `Modal alert`（关闭项目/会话/Agent） | `App.tsx:1422,1431,1432`；`styles.css:77-88` | `AlertDialog`（逐个改调用点） | 不通过 `Modal` 兼容层，避免解析 children |
| 2 | PermissionPicker：桌面 popover / 手机 sheet / bypass alert | `PermissionPicker.tsx:77-110`；锚点 24-35；Esc 50-59 | `Popover`（手机自动 sheet）+ `AlertDialog` | 保留触发按钮与文案；`useHistoryDismiss` 由原语接管 |
| 3 | ConfigPicker：桌面 popover / 手机 sheet | `ConfigPicker.tsx:200-218`；Esc/外点 139-157 | `Popover`（桌面）+ `Popover` 手机解析 sheet | 保留搜索框、draft/commit 逻辑 |
| 4 | 子代理 sheet | `SubagentSwitcher.tsx:59-131`；焦点 85-101；拖拽 74-84 | `Sheet` | 保留详情/返回按钮，用 `navLeading` |
| 5 | Composer：添加附件 action sheet | `Conversation.tsx:1038-1046`；`conversation.css:524-529` | `Sheet` | 保留 `role=menu` 的内部 group |
| 5a | Composer：发送失败 action sheet | `Conversation.tsx:1703-1711`；`useScrimDismiss` 1142 | `Sheet` | 顺带补 `useHistoryDismiss` |
| 5b | Composer：项目文件全屏页 | `Conversation.tsx:980-999` | `FullscreenPage` | `navLeading`=取消，`navTrailing`=添加 |
| 6 | 项目菜单（桌面）/ Agent 菜单（手机） | `App.tsx:1238-1253`；`AgentSwitcher.tsx:120-129`；`styles.css:171-186` | 桌面 `Popover align="end"`；手机 `Sheet`（action 变体） | 保留 `menu-scrim` 的旧 CSS 直到迁移完 |
| 7 | 工具抽屉（手机弹层） | `App.tsx:1412-1414`；`Tools.tsx:100-105` | `FullscreenPage` | 桌面仍是内联 aside，不套 Overlay；只把手机形态换掉 |
| 8 | LiveBrowser 页内 dialog | `LiveBrowser.tsx:683-699` | `AlertDialog`（`portal={false}` 或局部 absolute） | 页面内局部 `z-index:6`，不参与全局栈 |

### 4.2 开关（4 处，不是 3 处）

| 现有 | 证据 | 目标 |
|---|---|---|
| WakeLockSettings | `WakeLockSettings.tsx:35-38`；`settings.css:218-244` | `<Switch checked={enabled} … label description />` |
| InputSettings | `InputSettings.tsx:11-23` | 同上 |
| NotificationSettings | `NotificationSettings.tsx:214-220` | `<ListRow trailing={<Switch controlOnly label="允许通知" … />} />` |
| 关闭 Worktree 时删除目录 | `App.tsx:1424-1427`；`styles.css:478-486` | `<Switch size="lg" tone="danger" … />` 放在 alert 的选项行 |

### 4.3 分段（2 套）

| 现有 | 证据 | 目标 |
|---|---|---|
| 字号 | `TextSizeSettings.tsx:25-39`；`settings.css:286-313` | `<SegmentedControl size="md" />` |
| 思考强度 | `ConfigPicker.tsx:182-190`；`conversation.css:287-295,593` | `<SegmentedControl size="sm" />` |

权限模式（`PermissionPicker.tsx:63-67`）和文件预览范围（`PreviewScopeSettings.tsx:50-55`）是**单选列表/卡片**，不是分段控件：映射到 `ListRow role="radio"` 或 `ListRow as="label"` + 原生 radio。

### 4.4 图标（至少 14 套，其中 8 套存在几何冲突）

| 现有集合 | 证据 | 新归属 |
|---|---|---|
| App `Glyph`（18/1.55） | `App.tsx:51-63` | `Icon` 规范几何 |
| SettingsPage `SettingsGlyph`（16/1.5） | `SettingsPage.tsx:13-28` | `Icon size={16} strokeWidth={1.5}` |
| ToolIcon（15/1.5） | `ToolIcon.tsx:5-21` | `Icon`；`refresh` 几何与 App 不同，视觉确认 |
| ProjectPicker `Icon`（17/1.7 等） | `ProjectPicker.tsx:10` | 增补 `folder-plus` / `clock` / `go` |
| Conversation `Icon`（15/16/18，多线宽） | `Conversation.tsx:89` | 增补 `send/stop/down/up/spark/brain/image/upload/camera/retry` |
| ConfigPicker Check/Chevron/Close | `ConfigPicker.tsx:54-62` | `check/chevron/close` |
| PermissionPicker Check | `PermissionPicker.tsx:7-9` | `check`（几何不同，需视觉确认） |
| EmptyState glyphs | `EmptyState.tsx:6-14` | `file/folder/search/agents/browser/task/alert`，其中 alert 用 `alert-circle` |
| ViewerNotice glyphs | `ViewerNotice.tsx:5-11` | `folder/file/alert-circle/file`（unsupported 用 `file` + 视觉区分） |
| Notices Glyph/CloseGlyph | `Notices.tsx:19-31` | `check/alert-circle/close` |
| SubagentSwitcher Back/Chevron | `SubagentSwitcher.tsx:11-21` | `back/chevron` |
| PwaPrompts | `PwaPrompts.tsx:71-90` | `refresh/install/close` |
| FileViewer | `FileViewer.tsx:42-57` | `fit/preview/source/diff` |
| LiveBrowser BrowserIcon | `LiveBrowser.tsx:20-31` | `back/forward/reload/stop/go/globe/lock/chevron` |

**不并入**：`AgentMark`（品牌 mark，`AgentMark.tsx`）、`ModelIcon`（模型品牌，`ModelIcon.tsx`）、`Wordmark`（字标）。品牌图形不是通用图标。

几何取舍规则：

- 同名不同路径时，以 App `Glyph` 为准；差异集合在 PR 描述里逐一截图。
- 方向不是同一图标：`chevron`（右）与 `chevron-down`（下）分开命名。
- `alert`（裸感叹号）与 `alert-circle`（圆圈感叹号）分开命名——App 与 EmptyState/Notices 就是两种语义。
- 线宽不统一进 registry，由 `strokeWidth` prop 保留；迁移后阶段 5 再统一。

### 4.5 列表行（至少 8 类）

见 2.6 的对应表。额外规则：

- `.panel-item` 的「整行 + 右侧关闭按钮」结构不要强行塞进 `ListRow`；`ListRow` 只负责行内容，外层容器由业务保留。
- `.project-heading` 的两行信息（名称/状态句）用 `title` + `detail`，分支不再放回项目行（符合 `project-row-status-sentence` 记忆）。
- 手机会话行高度：`docs/mobile.md` 写 52pt，但 `styles.css:1` 的 959px 段是 `.panel-row{min-height:44px}`。**文档与实现不一致，以 CSS 为准，迁移时同步文档**。

### 4.6 兼容层策略

1. **先并存**：新原语用 `ui-*` 类，旧组件用旧类；两边不共享样式，避免特异性冲突。
2. **`Modal` 适配器**：阶段 3 第一步只改 `App.tsx` 里 `Modal` 函数的内部实现，保持 props 不变；所有调用点零改动即可吃上 Overlay 的 Esc/焦点/层级修复。
3. **不解析 children**：alerts 的 actions 仍写在 children 里，所以 alert 调用点逐个迁到 `AlertDialog`，不通过适配器猜结构。
4. **旧类保留**：`.modal*`、`.cv-sheet-*`、`.permission-*`、`.project-menu`、`.subagent-sheet*` 等在原组件迁移前一律不删；最后单独一个 PR 用 grep 证明零引用后删除。
5. **入口 API 不暴露旧概念**：业务只从 `src/ui` 导入；`modalClassNames` 只保留为旧测试的临时导出，阶段 3 末删除。

---

## 5. 执行顺序与依赖

### 5.1 批次（风险从低到高）

| 批次 | 内容 | 依赖 | 可并行 | 验收 |
|---|---|---|---|---|
| P0 | 基线：`npm run check && npm test && npm run build`；确认阶段 1 `tokens.css` | 无 | — | 三条命令全绿 |
| P1 | `internal/cx` + `Icon` + `Button` + `IconButton` | tokens | 是（3 个文件组） | `tests/ui-icon/button/icon-button` + `npm run check` |
| P2 | `Switch` + `SegmentedControl` + `ListRow` + `Field` + `StateView` | P1（Icon） | 五者可并行 | 各自测试 + 画廊单页 |
| P3 | Overlay 纯函数：`overlay-presentation` / `overlay-stack` / `overlay-focus` / `overlay-drag` / `overlay-motion` | 无 UI 依赖 | 5 个文件可并行 | 纯函数测试，全部有断言消息 |
| P4 | `overlay-surface` → `overlay.tsx` → `overlay.css` | P3 | 串行 | SSR surface 测试 + 引擎骨架 |
| P5 | `Sheet` / `AlertDialog` / `FullscreenPage` / `Popover` | P4 | 四个门面可并行 | 门面测试 + 定位纯函数 |
| P6 | `index.ts` 收口、画廊、Playwright 脚本 | P1–P5 | — | 双端矩阵通过 |
| P7 | 文档与阶段 3 交接清单 | P6 | — | 本文件更新为「已完成」并附截图路径 |

### 5.2 每个原语依赖的 token

| 原语 | 必需 token |
|---|---|
| Icon | 无（currentColor） |
| Button / IconButton | 局部 `--ui-action`、`--color-muted`/`--color-ink-soft`、`--color-danger`、`--color-line`、`--radius-sm/md`、`--row-control`（44）/局部 `--ui-control-sm/md/lg`、`--text-base`/`--text-md` |
| Switch | 局部 `--ui-switch-off/on/danger`、`--radius-pill`、`--dur-fast`、`--ease-pane` |
| SegmentedControl | 局部 `--ui-segment-track/thumb`、`--color-ink`、`--radius-md`、`--shadow-raised`、`--dur-fast`、`--ease-pane`、`--text-base`/`--text-sm` |
| ListRow | `--row-compact`/`--row-control`/`--row-list`/`--row-list-lg` + 局部 `--ui-row-xs/sm/lg`、局部 `--ui-row-hover/selected/selected-ink`、`--color-danger`、`--radius-sm`、`--text-base`/`--text-lg`/`--text-sm`/`--text-md` |
| Field | `--row-control`/局部 `--ui-control-md/lg`、`--color-line`、`--color-focus`、`--color-focus-accent`、`--color-danger-soft`、`--text-md`/`--text-lg`/`--text-3xl` |
| StateView | 局部 `--ui-state-plate/icon`、`--color-danger-soft`、`--radius-lg/2xl/3xl`、`--text-lg`/`--text-md` |
| Overlay | `--z-overlay-base/step`、`--z-notice`、`--radius-lg/xl/2xl`、`--shadow-sheet`/`--shadow-modal`、`--dur-base/sheet/pane/slow/fast`、`--ease-pane`/`--ease-pop`、`--safe-top/bottom`、`--color-surface-raised`；遮罩：sheet/fullscreen 用 `--color-scrim`（阶段 1 `rgba(0,0,0,.32)`），dialog 的 `#29292144` 未 token 化，用局部 `--ui-scrim-dialog`（B 批再统一） |
| Sheet | Overlay + `--row-list` |
| AlertDialog | Overlay + `--radius-lg/xl`、`--color-danger`、`--color-ios-red`、`--row-control`/`--row-list` |
| FullscreenPage | Overlay + `--safe-top/bottom` |
| Popover | Overlay + `--shadow-popover`、`--radius-lg` |

**并行建议**：P3 可完全脱离 token/CSS 先写纯函数；P1/P2 只依赖少量颜色 token，可在阶段 1 合入前用 fallback 值开工。Overlay 是唯一必须串行的关键路径。

---

## 6. 测试与验收

### 6.1 单元/SSR 测试文件与断言点

沿用现有范式：`node:test` + esbuild 打包 + `renderToStaticMarkup`（参考 `tests/modal.test.ts`、`tests/subagent-switcher.test.ts`）。不新增 jsdom。

> **项目既有坑**：`tsx` 下 `assert.ok` 失败且不带消息时会挂起而不是报错。所有断言必须带消息，`assert.equal` 的第三个参数也要写。

| 文件 | 类型 | 关键断言 |
|---|---|---|
| `tests/helpers/load-ui.tsx` | 工具 | 统一 esbuild 加载；`external: ['react','react/jsx-runtime','motion/react']`，CSS loader empty |
| `tests/ui-icon.test.ts` | SSR | 所有名字非空；默认 16/1.55/aria-hidden；label 语义 |
| `tests/ui-button.test.ts` | SSR | 默认 type=button；variant/size/block/loading；submit 透传 |
| `tests/ui-icon-button.test.ts` | SSR | aria-label 必填；active→aria-pressed；尺寸 |
| `tests/ui-switch.test.ts` | SSR | aria-checked；row/controlOnly；disabled；danger |
| `tests/ui-segmented-control.test.ts` | 纯函数 + SSR | `segmentIndex`；radio checked；thumb 隐藏；name 唯一 |
| `tests/ui-list-row.test.ts` | SSR | 槽位；selected/danger；role+aria-checked；as=label |
| `tests/ui-field.test.ts` | SSR | label for/id；aria-describedby 合并；aria-invalid；error role |
| `tests/ui-state-view.test.ts` | SSR | kind→tone/role/icon；loading spinner；inline/compact |
| `tests/ui-overlay-presentation.test.ts` | 纯函数 | 桌面/手机 × 5 presentation 的 kind/size/nav/draggable/modal/scrim |
| `tests/ui-overlay-stack.test.ts` | 纯函数 | push/pop 不突变；top；topTrap；escapeTarget；index |
| `tests/ui-overlay-focus.test.ts` | 纯函数 | nextTabTarget 首尾循环/容器外拉回/空列表 |
| `tests/ui-overlay-drag.test.ts` | 纯函数 | 90px/600px/s 边界；负值不关闭 |
| `tests/ui-overlay-motion.test.ts` | 纯函数 | reduced → 仅 opacity、无 drag；各 kind 的 preset |
| `tests/ui-overlay-surface.test.ts` | SSR | role/alertdialog；aria-modal 仅 modal；labelledby/describedby；导航位置；grabber |
| `tests/ui-sheet.test.ts` | SSR | 手机/桌面 surface；draggable grabber；导航完成 |
| `tests/ui-alert-dialog.test.ts` | SSR | actions 顺序；取消/危险 tone；aria-describedby；无关闭 X |
| `tests/ui-fullscreen-page.test.ts` | SSR | 桌面 wide/settings 尺寸类；手机 fullscreen；navTrailing 覆盖 |
| `tests/ui-popover.test.ts` | 纯函数 + SSR | below/above 翻转；左右 clamp；end 对齐；宽度上限；手机解析 sheet |

**不做的事**：不要在 node:test 里模拟 document（没有 jsdom）；焦点/Esc/拖拽/历史栈的行为断言全部放 Playwright。

### 6.2 命令

```bash
npm run check        # tsc --noEmit，包含 src/ui 与新测试
npm test             # node --import tsx --test server/*.test.ts tests/*.test.ts
npm run build        # 确保新代码不破坏生产构建；画廊不应进入 dist
```

依赖方向检查：

```bash
# 必须无输出
grep -rnE "from '[^']*(api|state|components/|shared/)" src/ui || true
# 原语只能从三个现有 hook 取能力
grep -rn "useScrimDismiss\|useHistoryDismiss\|useIsMobile" src/ui
# 画廊不应进入构建产物
grep -r "ui-gallery\|UiGallery" dist 2>/dev/null || true
```

### 6.3 Playwright 双端检查项

新增 `scripts/ui-overlay-check.mjs`，针对 dev 画廊（无需登录、不碰真实会话）。桌面 1180×760，手机 390×844。

| 检查 | 桌面 | 手机 | 断言 |
|---|---|---|---|
| dialog 打开/关闭 | ✓ | ✓ | `role=dialog`、`aria-modal=true`、Esc 关闭、遮罩点击关闭、焦点回到触发按钮 |
| dialog 焦点陷阱 | ✓ | ✓ | Tab 从最后一个回到第一个；Shift+Tab 反向；焦点不跑到背景 |
| sheet 下拉 | — | ✓ | 拖 grabber 120px 关闭；拖正文滚动不关闭 |
| sheet 导航 | — | ✓ | 左上「取消」/右上「完成」分别关闭 |
| fullscreen | ✓ | ✓ | 桌面是宽卡片（非全屏）；手机占满视口；「完成」关闭；正文可滚 |
| alert | ✓ | ✓ | 无关闭 X；取消/危险按钮顺序；`aria-labelledby/describedby`；Esc 关闭 |
| popover 定位 | ✓ | — | 靠近底部时向上翻转；左右不越界（12px）；trigger 保持可见 |
| popover 手机形态 | — | ✓ | 呈现为 sheet，不再是浮层 |
| 嵌套 Esc | ✓ | ✓ | dialog→popover→alert 三层，Esc 依次只关一层 |
| 嵌套返回 | ✓ | ✓ | `page.goBack()` 依次只关栈顶；刷新后 stale entry 不空退 |
| z-order | ✓ | ✓ | 用 `boundingBox`/`elementFromPoint` 断言子层覆盖父层；notice 在最上、PWA 提示在最下 |
| reduced motion | ✓ | ✓ | `emulateMedia({ reducedMotion: 'reduce' })` 后无位移/缩放、拖拽不关闭、仍可 Esc/按钮关闭 |
| 工具抽屉 Esc | — | ✓ | 迁移后打开抽屉按 Esc 关闭（当前是回归缺陷） |
| 键盘 | ✓ | ✓ | 输入框在 sheet 里获得焦点后，底部动作仍可见（真机再验 visualViewport） |
| 安全区 | — | ✓ | 真机：底部按钮不被 Home Indicator 遮挡；顶部标题在刘海下 |
| 控制台 | ✓ | ✓ | 无 `pageerror`、无 React 警告 |

注意事项：

- 画廊是独立页面，不连接 API，不触发真实发送。若后续在真实工作台跑 Playwright，**不要按 Enter 发送消息**（项目既有坑），用 Shift+Enter 或隔离 fixture（`tests/fixtures/history-server.ts`，端口 4311）。
- iPhone 真机额外验证：左缘返回手势与系统返回叠加、iOS PWA 动画冻结恢复（`src/animation-resume.ts`）、VoiceOver 焦点顺序、键盘弹起时 sheet 高度（`--app-height` / `--app-top`）。

### 6.4 dev-only 画廊

`ui-gallery.html`（仓库根）：

```html
<!doctype html>
<html lang="zh-CN">
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>UI primitives</title></head>
  <body><div id="gallery"></div><script type="module" src="/src/ui/gallery-main.tsx"></script></body>
</html>
```

`src/ui/gallery-main.tsx`：

```tsx
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import { UiGallery } from './gallery';
import '../styles.css';
import './tokens.css';

createRoot(document.getElementById('gallery')!).render(
  <MotionConfig reducedMotion="user"><UiGallery /></MotionConfig>,
);
```

`vite build` 默认只打包 `index.html`，因此画廊不进入 `dist`；`npm run check` 仍会类型检查它。画廊用稳定选择器（`data-scenario="dialog"` 等）和按钮逐一打开原语，包含一个三层嵌套场景。

### 6.5 通过标准

1. `npm run check`、`npm test`、`npm run build` 全部通过。
2. 新增测试全部覆盖上表断言，且所有断言带消息。
3. 依赖 grep 无业务引用。
4. Playwright 双端矩阵全过，零 console/page error。
5. 截图：桌面 1180、手机 390 各一套；「等价批次」允许 0 像素差，「视觉统一批次」在 PR 中附前后对比并说明差异。
6. 真机清单（iOS PWA）在阶段 3 首个迁移 PR 前完成一次。

---

## 7. 回滚与风险

### 7.1 回滚

| 阶段 | 回滚方式 | 影响 |
|---|---|---|
| 阶段 2（本阶段） | 删除 `src/ui/`、`ui-gallery.html`、`tests/ui-*.test.ts`、`tests/helpers/load-ui.tsx`、`scripts/ui-overlay-check.mjs` | 现有业务零改动，构建恢复原状 |
| 单个原语 | 删除对应 `primitives/*` 与测试；`index.ts` 去掉导出 | 其他原语不受影响 |
| 阶段 3 单个组件 | 回退该 PR；旧组件与旧 CSS 仍在，兼容层保证独立 | 该组件回到旧弹层 |
| 旧 CSS 清理 | 单独 PR；删除前用 `grep -rn "<旧类名>" src` 证明零引用 | 可单独 revert |
| token 回退 | 原语 CSS 保留 `var(--token, fallback)` 时无需回滚；删除 fallback 的 PR 单独回退 | 无视觉变化 |

### 7.2 风险登记

| # | 风险 | 触发条件 | 影响 | 缓解 | 真机 |
|---|---|---|---|---|---|
| 1 | 行号漂移 | 规划期间 `App.tsx` 已被外部修改（1487→1384） | 实施者按错误行号改文件 | 本文件所有 App 行号实施前 `grep -n` 复核；以选择器/函数名为锚 | 否 |
| 2 | Esc 归属改变 | 新栈接管 Esc | 旧项目菜单/左滑行的 Esc 行为变化 | 栈为空时不拦截；阶段 3 逐组件验证；Playwright 嵌套用例 | 否 |
| 3 | 嵌套 Esc 双关 | Modal + PermissionPicker 同 document 监听 | 一次 Esc 关两层 | 新栈只关栈顶；删除旧监听；补复现用例 | 否 |
| 4 | 焦点环乱入 | iOS Safari 把脚本 focus 当 `:focus-visible` | 打开 sheet 出现白色描边 | 手机初始焦点落容器、落点 `outline:none`（对齐 `SubagentSwitcher.tsx:88-90`） | 是 |
| 5 | 双焦点陷阱 | 旧工具抽屉陷阱未感知新弹层 | Tab 在两套逻辑间跳 | 新栈 `topTrap` 唯一陷阱；阶段 3 删旧陷阱 | 否 |
| 6 | z-index 同 commit 竞争 | 菜单→确认框同一帧打开 | 下层盖住上层 | depth 用栈下标；layout effect 注册；RANK 决定同层顺序；Playwright `elementFromPoint` 断言 | 否 |
| 7 | 历史栈 stale | 两层同时关闭/刷新 | 第一次返回空退 | 复用 `use-history-dismiss.ts:14-41` 的 stale 处理；不要自建 history | 是 |
| 8 | 下拉与滚动冲突 | 手指从正文开始下滑 | 误关 sheet 或内容滚不动 | 只在 grabber 上 `dragListener:false`；正文 `overscroll-behavior:contain` | 是 |
| 9 | 键盘遮挡底部动作 | iOS 输入框聚焦 | 保存/取消不可见 | overlay 使用 `--app-height/--app-top`；移动端 `padding-bottom: max(env(safe-area-inset-bottom), …)`；真机验证 | 是 |
| 10 | 安全区 | 刘海/Home Indicator | 标题或按钮被遮挡 | `--safe-top/bottom`；38 处现有 `env()` 的阶段 1 映射 | 是 |
| 11 | 动画差异 | 统一 action sheet 从 28px 改整屏 | 观感变化 | 分「等价」「统一」两批；每批截图 | 否 |
| 12 | reduced motion 失效 | 只依赖全局 CSS | motion 的 spring 仍在跑 | `useReducedMotion()` + `motionFor` 显式返回 fade；拖拽禁用 | 否 |
| 13 | token 命名未定 | 阶段 1 未合入或改名 | 原语样式大面积返工 | 先写 fallback；token 表作为契约；阶段 1 定稿后机械替换 | 否 |
| 14 | 图标几何争议 | 同名不同路径 | 视觉轻微不一致 | 以 App Glyph 为准；差异清单 + 截图；品牌图标不并入 | 否 |
| 15 | action sheet 的 `role=menu` | 保持现有菜单语义 | 无方向键导航 | 新原语默认 `role=dialog`，内部 group 用 `role=menu`；方向键作为后续改进 | 否 |
| 16 | 测试环境无 DOM | 没有 jsdom | 焦点/历史无法单测 | 纯函数 + Playwright；不新增 jsdom | 否 |
| 17 | App.tsx 并发修改 | 阶段 2/3 期间其他分支改 App | 冲突 | 阶段 2 不碰 App；阶段 3 以组件为单位小 PR | 否 |
| 18 | 旧 CSS 特异性 | 新旧类同时存在 | 样式互相污染 | 新原语只发 `ui-*` 类；最后统一删旧 CSS | 否 |

### 7.3 必须真机验证（不能只靠模拟）

1. iOS 主屏幕 PWA：左缘返回手势 + 系统返回 + 弹层 history 的叠加。
2. sheet 下拉与正文滚动、`touch-action: pan-y`。
3. 输入框聚焦后的 visualViewport 高度、底部动作可见性。
4. 安全区（刘海、Home Indicator）。
5. VoiceOver 的焦点顺序、`aria-modal` 遮挡背景、alert 的取消按钮初始焦点。
6. `prefers-reduced-motion` 与 iOS「减弱动态效果」的联动。
7. 从后台回到前台后的动画冻结恢复（`src/animation-resume.ts`）。
8. iOS 26 右缘「前进」手势会翻出对话页 history entry 的已知平台行为（`docs/mobile.md`），不要误判为原语缺陷。

---

## 8. 工作量

| 模块 | 人天 |
|---|---|
| Icon（registry + 14 套归并 + 测试） | 1.5–2 |
| Button + IconButton | 1–1.5 |
| Switch | 0.5–1 |
| SegmentedControl | 1–1.5 |
| ListRow | 1–1.5 |
| Field | 1–1.5 |
| StateView | 0.75–1 |
| Overlay 纯函数（presentation/stack/focus/drag/motion） | 2–2.5 |
| Overlay 引擎 + OverlaySurface + CSS | 2–2.5 |
| Sheet | 0.5 |
| AlertDialog | 0.5–0.75 |
| FullscreenPage | 0.75–1 |
| Popover（定位 + 翻转/夹取） | 1–1.5 |
| 原语 CSS 统一与视觉校准 | 1.5–2 |
| 单元/SSR 测试 | 2–3 |
| 画廊 + Playwright 双端脚本 | 1.5–2 |
| 文档与交接 | 0.5 |
| **小计** | **19–26** |
| 缓冲（评审、视觉确认、返工） | 2–3 |
| **合计** | **21–29 人天** |

排期建议：

- 单人串行约 4–6 周；两人并行（A：基础原语 + CSS；B：Overlay 纯函数 → 引擎 → 门面）约 2.5–3.5 周。
- 关键路径是 Overlay 引擎；基础原语可与阶段 1 token 并行。
- 如果只做「能支撑阶段 3 的最小集」，可先砍 `StateView` 的 `blank/unsupported` 分支和 `Sheet` 的桌面形态，节省约 2–3 人天。

---

## 附录 A：现有行为证据索引

| 事实 | 证据 |
|---|---|
| Modal 的动效常量 | `src/App.tsx:84-88` |
| Modal 的焦点陷阱 / 初始焦点 | `src/App.tsx:100-117`（手机落容器 101-102，Esc 103-104，Tab 105-109） |
| Modal 的拖拽阈值 | `src/App.tsx:121-131`（90 / 600） |
| Modal 的导航按钮规则 | `src/App.tsx:138-142` |
| Modal 的转场选择 | `src/App.tsx:145-147` |
| Modal 的 role/aria-modal | `src/App.tsx:148` |
| 全局 Esc 的 aria-modal 代理判断 | `src/App.tsx:486` |
| 手机工具抽屉的 aria-modal | `src/App.tsx:1412` |
| 工具抽屉关闭逻辑 | `src/App.tsx:616-625` |
| 工具抽屉的 history | `src/App.tsx:1143` |
| 工具抽屉的 Tab 陷阱 | `src/App.tsx:1022-1030` |
| 工具抽屉的焦点恢复 | `src/App.tsx:1014-1021` |
| `overlayOpen` 手写布尔 | `src/App.tsx:1033` |
| 左缘返回手势启用条件 | `src/App.tsx:1220-1223` |
| 项目菜单定位 / 门户 | `src/App.tsx:1238-1253` |
| 共享 Modal 调用点 | `src/App.tsx:1417-1433` |
| 子代理 sheet 的焦点/拖拽/导航 | `src/components/SubagentSwitcher.tsx:74-84,85-101,108-117` |
| 子代理 sheet 的 history | `src/components/SubagentSwitcher.tsx:41` |
| 权限选择器的锚点算法 | `src/components/PermissionPicker.tsx:24-35` |
| 权限选择器的 Esc | `src/components/PermissionPicker.tsx:50-59` |
| 权限选择器的 alert 焦点 | `src/components/PermissionPicker.tsx:61` |
| 权限选择器的门户/sheet/alert | `src/components/PermissionPicker.tsx:77-110` |
| 配置选择器的 history / Esc / 外点 / 焦点 | `src/components/ConfigPicker.tsx:72,139-157` |
| 配置选择器的桌面 pop / 手机 sheet | `src/components/ConfigPicker.tsx:200-218` |
| 对话项目文件全屏页 | `src/components/Conversation.tsx:980-999` |
| 添加附件 action sheet | `src/components/Conversation.tsx:1038-1046` |
| 发送失败 action sheet | `src/components/Conversation.tsx:1141-1142,1703-1711` |
| Agent 菜单门户 | `src/components/AgentSwitcher.tsx:120-129` |
| scrim 判定与 hook | `src/scrim.ts:5-7,17-29` |
| history token 栈 / stale | `src/history-overlay.ts:5-37`；`src/use-history-dismiss.ts:14-41,49-86` |
| 手机判定 | `src/modal.ts:3,18-20` |
| presentation 旧矩阵 | `src/modal.ts:29-38` |
| 左缘手势 / 阈值 | `src/use-pane-back-drag.ts:29-117`；`src/mobile-pane.ts:58-61` |
| 开关 CSS | `src/components/settings.css:218-244`；`src/styles.css:478-486` |
| 分段 CSS（设置） | `src/components/settings.css:286-313` |
| 分段 CSS（思考强度） | `src/components/conversation.css:287-295,593` |
| 表单字段 CSS | `src/styles.css:1`（`.modal label/input`）、`469-472`、手机 `57-63` |
| 空态 CSS | `src/components/empty-state.css:2-52` |
| z-index 旧值 | `src/styles.css:1`（50/51/100/80）、`171-172`（90/91）、`390-425`（109/110/129/130）；`notices.css:21`（200）；`pwa-prompts.css:6`（69）；`subagents.css:17`（90）；`conversation.css:524-525`（95/96）；`tools.css:109`（6） |
| 入场 keyframes | `src/styles.css:187-188,411,423,440`；`src/components/conversation.css:600-602` |
| 现有测试范式 | `tests/modal.test.ts`、`tests/scrim.test.ts`、`tests/subagent-switcher.test.ts`、`tests/history-overlay.test.ts` |
| 双字号 scale | `src/styles.css:1`（`--cv-text-scale` / `--ui-text-scale`）；`src/components/conversation.css:1-11` |
| 手机导航语言 | `docs/mobile.md`「导航按钮」「手机端导航栈」「返回手势」 |
| 会话行高度文档/实现不一致 | `docs/mobile.md` 写 52pt；`src/styles.css:1` 959px 段 `.panel-row{min-height:44px}` |

## 附录 B：待确认项

1. **阶段 1 token 命名**：本文件按共享上下文的 `--color-* / --radius-* / --space-* / --text-* / --row-* / --shadow-* / --z-* / --ease-* / --dur-* / --safe-*` 约定写；若 `01-tokens.md` 采用不同名字，按表机械替换。
2. **桌面 `Sheet` 的视觉**：当前没有桌面 sheet 调用点，方案给的是「底部贴边卡片」；需要在视觉评审时确认，或直接复用 dialog 卡片。
3. **`FullscreenPage` 桌面尺寸**：`wide` 1080×820（`styles.css:7`）、`settings` 880×660（`settings.css:9-12`）；picker 760×600（`project-picker.css:2-5`）。本方案把 picker 留在 `Overlay size="picker"`，不在 FullscreenPage。
4. **嵌套 Esc 双关**：`Modal` + `PermissionPicker` 的同一 document 监听在代码路径上会双关，建议实施前用浏览器复现一次，作为新栈的回归用例。
5. **action sheet 的 `role=menu`**：当前没有任何菜单方向键实现；新原语默认 `role=dialog`，阶段 3 迁移时决定是保留 `role=menu` 还是升级为 dialog + 菜单组。
6. **会话行 52pt vs 44px**：文档与 CSS 不一致，迁移时以 CSS 为准并同步 `docs/mobile.md`。
7. **`App.tsx` 行号漂移**：本次运行期间工作区在 1487/1384 两个版本间切换；本文件统一用 1487 行版本，实施前复核。
