# 新建项目选择器的跨平台位置模型

- 日期：2026-11-03
- 状态：待实施
- 范围：仅「新建项目」弹窗里的目录选择器；Worktree 目的目录输入、设置页的信任根管理不在本次范围

## 1. 问题

当前选择器把文件系统当成一棵以主目录为起点的树：

- 不传路径时从 `homedir()` 开始（`server/directories.ts` 的 `startPath`）。
- 快捷位置只有 `[homedir(), ...trustedRoots]`（`server/app.ts` 的 `/api/directories`），默认信任根也只有主目录。
- 向上导航只依赖 `parent`；到达盘根后 `parent` 为 `null`，返回按钮被禁用。

macOS / Linux 的 `/` 是单一总根，可以一路向上；Windows 的 `C:\`、`D:\`、`E:\` 是并列的根，没有共同父目录，也不会出现在其他盘的 `readdir` 结果里。因此点击浏览永远到不了其他盘符，只有「输入路径」手动填 `D:\...` 才能进入。接口本身并不限制浏览范围，缺的是盘符/卷这一层入口。

同时 `roots` 把主目录和信任根混在一个列表里，无法表达「常用位置 / 驱动器与卷 / 已信任目录」。

## 2. 目标

- 桌面端固定侧栏，一次点击即可切换常用位置、任意驱动器/卷、已信任目录。
- 手机端位置页按同样分组列出入口；在盘根继续返回时回到位置页，不再出现不可用的返回键。
- macOS、Linux、Windows 共用一套位置模型，各平台只替换来源与命名。
- 浏览仍然不受信任限制；信任只决定能否创建 Workspace / 文件夹。
- 保留现有能力：最近项目、回到上次目录、新建文件夹、手动输入路径、信任步骤。

非目标：

- 不列网络位置（`\\server\share` 仍可手动输入）。
- 不做文件夹搜索。
- 不查询卷标（不调用 PowerShell / diskutil / lsblk）。
- 不显示容量、不监听插拔事件。
- 不改 Worktree 的目的目录输入。
- 不改设置页的信任根增删流程。

## 3. 位置模型

`shared/types.ts`：

```ts
export type DirectoryPlatform = 'win32' | 'darwin' | 'linux' | 'other';
export type LocationGroup = 'places' | 'volumes' | 'trusted';
export type LocationKind =
  | 'home' | 'desktop' | 'documents' | 'downloads'
  | 'root' | 'drive' | 'volume'
  | 'trusted';

export interface PickerLocation {
  name: string;          // 主目录 / 桌面 / C: / Data / data
  path: string;          // 规范化后的绝对路径
  group: LocationGroup;
  kind: LocationKind;
  trusted: boolean;      // 是否落在 trustedRoots 内
}

export interface LocationsResponse {
  platform: DirectoryPlatform;
  locations: PickerLocation[];
}

export interface DirectoryListing {
  path: string;
  parent: string | null;
  entries: { name: string; path: string }[];
}
```

`DirectoryListing.roots` 删除。`trusted` 由服务端用现有的 `isTrusted()` 计算，客户端不自行推断。

## 4. 服务端位置来源

新增 `server/locations.ts`。文件系统探测、平台、主目录、挂载表和 XDG 配置都作为可注入参数，保证在 macOS 上也能测试 Windows / Linux 分支。

### 4.1 常用位置（group: `places`）

| 平台 | 来源 |
| --- | --- |
| Windows | 主目录；`%USERPROFILE%\Desktop`、`Documents`、`Downloads` |
| macOS | 主目录；`~/Desktop`、`~/Documents`、`~/Downloads` |
| Linux | 主目录；读取 `~/.config/user-dirs.dirs` 的 `XDG_DESKTOP_DIR`、`XDG_DOCUMENTS_DIR`、`XDG_DOWNLOAD_DIR`，缺失时回退 `~/Desktop`、`~/Documents`、`~/Downloads` |

- 只返回存在、可读、是目录的路径；读不到就静默跳过。
- 名称固定为「主目录 / 桌面 / 文档 / 下载」，不采用文件系统里的本地化目录名。
- Windows 被 OneDrive 等重定向的 Known Folder 可能不在候选路径上；此时可用手动路径，属于已知限制。

### 4.2 驱动器与卷（group: `volumes`）

| 平台 | 来源 | 名称 |
| --- | --- | --- |
| Windows | `A:`–`Z:` 中可读的盘符根，并行探测，每个 400ms 超时 | `C:`、`D:` |
| macOS | `/`，以及 `/Volumes/*` 下可读的真实目录 | `/` 为「启动磁盘」，其余取卷目录名 |
| Linux | `/`，以及 `/proc/self/mounts` 中的真实挂载点 | `/` 为「根目录」，其余取挂载点末级 |

Linux 挂载过滤规则：

- 总是包含 `/`。
- 挂载点在 `/mnt/`、`/media/`、`/run/media/` 下的条目一律包含（覆盖 WSL 的 `/mnt/c` 和常见可移动介质），不受下面的系统目录排除影响。
- 其余条目在设备以 `/dev/` 开头、且挂载点不在 `/boot`、`/proc`、`/sys`、`/dev`、`/run`、`/var`、`/usr`、`/etc`、`/tmp`、`/snap` 及其子目录下时包含。
- `/proc/self/mounts` 读取失败时，退回 `/`、`/mnt/*`、`/media/*`、`/run/media/*`。
- 按真实路径去重。

Windows 探测使用 `Promise.race` 加超时；断开的网络映射盘不会阻塞列表。未超时的探测即使稍后返回也直接丢弃。Windows 的 `fs.realpath` 会把盘根 `D:\` 返回成 `D:`，服务端在返回前统一补回尾部分隔符，保证路径仍是绝对路径。

### 4.3 已信任目录（group: `trusted`）

- 取 `trustedRoots` 的规范化路径，只保留可读目录。
- 排除已经出现在 `places` / `volumes` 里的路径，避免重复。
- 名称取目录名；`trusted` 恒为 `true`。

### 4.4 分组与排序

- 顺序：常用位置（主目录 → 桌面 → 文档 → 下载）→ 驱动器与卷（系统根在前，其余按名称 `localeCompare('zh')`）→ 已信任目录（按名称）。
- 「系统根」：Windows 取 `process.env.SystemDrive`（通常 `C:`），缺失时取主目录所在盘；macOS / Linux 取 `/`。
- 同一真实路径只出现一次，先到先得；`trusted` 仍按该路径是否位于信任根内计算。
- 每次请求位置列表时重新计算。

## 5. 接口

### `GET /api/locations`

返回 `LocationsResponse`。不传参数，不缓存到磁盘。

### `GET /api/directories?path=`

只返回 `{ path, parent, entries }`。不传路径时仍从主目录开始；`parent` 语义不变，盘根为 `null`。浏览不受位置列表限制。

### 信任接口

`POST /api/trusted-roots`、`DELETE /api/trusted-roots` 不发生形状变化。选择器在 `POST` 成功后重新请求 `/api/locations`；若重新请求失败，保留旧列表并就地提示，创建动作仍按原流程继续。

### 客户端加载

- 打开选择器：并行请求 `/api/locations` 和上次目录（`/api/directories?path=last`）。
- 上次目录读取失败：静默回退 `/api/directories`（主目录），不闪错误。
- 位置列表读取失败：仍可使用手动路径和浏览；在位置区域显示错误与「重试」。
- 浏览文件夹不再携带或刷新位置列表。

## 6. 界面

### 6.1 桌面端

弹窗保持现有形态：左侧侧栏 + 右侧浏览区。

侧栏固定分组，空组不渲染：

1. 位置：主目录、桌面、文档、下载。
2. 驱动器与卷：`C:`、`D:`、`E:` 或对应平台名称，副标题为完整根路径。
3. 已信任目录。
4. 最近项目：沿用现有「当前 / 打开 / 接入」行与直接接入行为。

- 打开时回到上次浏览目录；不可用时退回主目录。
- 当前目录所在的位置在侧栏高亮。
- 盘根处「上一级」禁用；换盘通过侧栏完成。
- 盘符使用新的硬盘图标，与文件夹区分。
- 浏览区、面包屑、新建文件夹、底部「取消 / 选择此文件夹」保持现有结构。

### 6.2 手机端

保持底部升起的 sheet：拖动条、标题「新建项目」、左上角「取消」。

**位置页（首屏）**

分段控件「浏览 / 输入路径」保留。分组顺序为手机专用：

1. 最近使用（沿用现有最近项目行）。
2. 位置。
3. 驱动器与卷。
4. 已信任目录。

- 行高 54px 的卡片式 inset 列表，名称在上、完整路径在下，右侧 chevron。
- 位置页没有底部主按钮。
- 点击任意位置进入该文件夹的浏览页。

**浏览页**

- 导航栏：返回 / 当前文件夹名 + 「N 个文件夹」/ 新建文件夹。
- 分段控件保留，随时可切到输入路径。
- 列表 52px 行高；底部固定路径行 + 全宽 50px 主按钮。
- 主按钮文案：`打开「x」`、`接入「x」`、`选择此文件夹`（沿用应用既有的「」引号）。
- 盘根处返回按钮显示为「‹ 位置」，点击回到位置页；其他目录为普通返回。
- 新建文件夹、信任步骤沿用现有交互。

### 6.3 信任步骤

- 未信任目录：显示完整路径、授予范围、主按钮「信任并接入」。
- 在未信任目录里新建文件夹：「信任并创建文件夹」。
- 选中整个驱动器/卷根时，增加提示「这是整个驱动器，信任后其中任何目录都可以创建 Workspace。」
- 信任失败停留在当前步骤，可就地重试。

### 6.4 视觉与可访问性

- 沿用现有暖色、圆角、分隔线与 959px 断点；不新增动画。
- 触控目标不小于 44px；位置分组使用可访问的分组标题。
- 盘根返回按钮的可访问名称为「返回位置」。
- 右侧面板与列表在窄屏下不产生横向滚动。

## 7. 错误处理

| 场景 | 行为 |
| --- | --- |
| 常用位置不存在/不可读 | 静默跳过 |
| 盘符探测超时 | 跳过该盘，不阻塞其他盘 |
| Linux 挂载表不可读 | 退回标准挂载目录 |
| 上次目录已删除/拔盘 | 静默退回主目录 |
| 浏览目录失败 | 保留上一次成功列表，错误条 + 「重试」；手机端额外提供「返回位置」 |
| 目录为空 | 「没有子文件夹」，提示可选中当前文件夹 |
| 新建文件夹失败 | 沿用现有：重名、非法名称、无权限、未信任分别提示 |
| 信任请求失败 | 停留在信任步骤，显示错误，不丢失选择 |
| 手动路径无效 | 沿用现有错误文案；`D:` 提示写成 `D:\` |

服务端错误仍通过 `safeError` 映射，不泄露路径、errno 或 cause。

## 8. 测试

- `server/locations.test.ts`（新增）：
  - Windows 盘符枚举、不可读盘跳过、探测超时跳过。
  - macOS `/` 与 `/Volumes/*`、真实路径去重。
  - Linux XDG 读取与回退、挂载表过滤、`/mnt` 与 `/run/media` 覆盖、读取失败回退。
  - 通用：常用位置缺失跳过、已信任目录去重、排序、`trusted` 标记。
- `server/directories.test.ts`：移除 `roots` 断言；盘根 `parent === null` 保持。
- `server/app.test.ts`：`GET /api/locations` 形状；`/api/directories` 不再含 `locations`；信任增删后位置重新分组。
- `tests/project-picker.test.ts`：侧栏三组渲染、最近项目顺序、盘根返回位置页、主按钮三种文案。
- 真机验收：
  - macOS：`/Volumes` 外接卷可见并可进入。
  - Windows：隔离实例确认 `C:` 之外的盘符出现在侧栏和手机位置页，可直接进入、信任并创建。
  - Linux：至少验证一个 `/mnt` 或 `/media` 挂载点；WSL 的 `/mnt/c` 可见。
  - 手机端：桌面宽屏与 959px 以下各走一遍位置页 → 浏览 → 盘根 → 返回位置。

## 9. 验收标准

- Windows 上无需手动输入路径即可从侧栏或手机位置页进入 `D:` / `E:` 等任意可读盘符。
- macOS 与 Linux 上能进入根目录、挂载卷/卷目录及常用位置。
- 打开选择器默认回到上次目录；目录失效时安静回到主目录。
- 未信任目录仍可浏览；创建前必须经过信任步骤。
- 盘根返回在手机端回到位置页，在桌面端由侧栏完成换盘。
- 位置列表失败不影响浏览和手动路径。
- 既有测试与 `npm run check` 通过。

## 10. 迁移

- 删除 `DirectoryListing.roots`，同步更新 `server/directories.ts`、`server/app.ts`、`ProjectPicker`、`recent-projects` 相关辅助函数和测试。
- `breadcrumbAnchor` / `breadcrumbTrail` 改为接收 `PickerLocation[]`，匹配逻辑不变。
- 不涉及持久化数据迁移；`trustedRoots` 设置格式不变。
