# 工程规范

本文件记录经验证不可妥协的工程红线、发版流程、验收标准与已拍板决定。新增条款须来自真实应用或明确决定；能用自动化检查（测试、Lint、Guard）固化的规则优先落进代码检查，本文件只保留无法自动化的约束。

## 发版与在线更新规范

### 发版前

1. 在 `CHANGELOG.md` 增加 `## <version>` 章节。`desktop/mygo.json` 的 `updates.changelog` 指向该文件；带签名私钥构建时缺少对应章节会直接报错，且该章节会写入 `update-*.json` 的 `notes` 并显示在更新窗口。
2. 同步版本号到 `package.json`、`package-lock.json` 和 `desktop/mygo.json`。实际构建版本来自 `package.json`，经 `mygo build -version` 传入；两处不一致时构建只告警，发版前必须保持一致。
3. 确认更新签名私钥可读且已妥善备份：`MYGO_UPDATER_PRIVATE_KEY` 优先，否则读取 `~/.config/better-herdr/mygo-update.key`（0600），私钥必须位于仓库外。公钥编译在已安装应用中，**不得随意更换密钥**，否则旧安装无法验证后续更新签名；私钥丢失将导致已安装用户无法在线更新。
4. 先提交并推送 `main`，再执行发布；`gh release create --target HEAD` 依赖远端存在该提交。工作区必须干净（`--allow-dirty` 仅限调试，不得用于正式发版）。
5. 运行 `npm run release`（可先 `--dry-run`）。全平台构建通常约 4–10 分钟（Windows NSIS 每架构约 1 分钟）；带密钥构建会尝试读取已发布清单生成 `.delta` 增量更新，网络失败只打印警告并跳过 delta，不影响发布。可用 `node scripts/build-desktop.mjs --all --skip-bun` 复用 `desktop/resources` 中已有服务端二进制加速重建。

### 发布资产契约

- Better Herdr 桌面端每个 Release 固定 14 个资产：5 组 `update-<target>.json` + `better-herdr-<version>-<target>.tar.gz`（`darwin-universal`、`windows-amd64`、`windows-arm64`、`linux-amd64`、`linux-arm64`），macOS `Better-Herdr-<version>-universal.zip`，Windows `better-herdr-setup-<version>-amd64.exe` / `-arm64.exe`，以及 `install.sh`。
- **不得删除任何平台的最新 `update-*.json` 与归档**；已发布的历史版本归档保留在 Releases 中，供后续构建生成增量更新。
- 不发布 8 个裸二进制、Windows 便携 zip、`install.ps1` 与 `SHA256SUMS`。`npm run build:all` 只构建桌面端；确需无图形界面裸二进制时用 `npm run build:binary:all` 单独构建，不随桌面 Release 发布。
- 发布后必须核对：`gh release view v<version> --json assets` 为 14 个资产；`releases/latest` 指向该版本；`releases/latest/download/update-darwin-universal.json` 的 `version`、`notes`、`size` 与 `signature`/`signature2` 正确。

### 同一版本重新发布 / 删减资产

- 已有 Release 的 `gh release upload --clobber` 只替换同名资产，不会删除多余资产，也不会更新发布说明。
- 单删资产用 `gh release delete-asset v<ver> <文件名> --yes`，改说明用 `gh release edit v<ver> --notes-file <file>`；整体重发用 `gh release delete v<ver> --yes --cleanup-tag`，随后在干净且已推送的 `main` 上执行 `node scripts/release.mjs --skip-build`（使用 `release/` 现有资产重建同名 tag/Release 与说明，tag 指向当前 HEAD）。

### 发布后真机验收（强制）

1. macOS：安装上一个 mygo 版本并运行，确认菜单显示旧版本号、`5525` 正常；点击菜单栏「检查更新…」，窗口应显示新版本号与 `CHANGELOG.md` 对应章节的更新说明；点击「安装更新」并完成下载、签名校验后点击「立即重新启动」。
2. 核对菜单版本号、`Info.plist`、`Contents/Resources/bin/better-herdr-server --version`、`/api/diagnostics` 均为新版本，`codesign --verify --deep --strict` 通过；端口、`access-token`、`tls/server.crt`、`settings.json` 保持不变。
3. 确认安装目录无 `.Better Herdr.app.previous` 残留、`~/Library/Application Support/Better Herdr/` 下无 `mygo-rolled-back`；再次点击「检查更新…」显示已是最新版本。GitHub 请求偶发较慢，等待 10–30 秒属正常。
4. Windows / Linux 的首次真实在线更新必须在对应系统各验收一次后，才能声明该平台发布完成；仅有交叉编译与产物检查不算真机验收。
5. 签名边界：macOS 默认仅 ad-hoc 签名（跨机器分发需配置 Developer ID 与公证），Windows 安装包未做代码签名（SmartScreen 会提示未知发布者）。

## 文档归属

- `README.md`：只保留安装、使用、构建与发布命令参考；不写发版操作清单、长期验收标准或一次性验收证据。
- `docs/code-standards.md`（本文件）：长期硬规范、发版流程、验收标准与已拍板决定；新增/变更须在 `AGENTS.md` 路由表登记。
- `docs/subsystems/<module>.md`：子系统职责边界、契约、主运行路径、失败行为与验证命令，只写已落地现状。
- `docs/verification/<名称>.md`：一次性独立验收或真机发布验收记录与证据。
- `LESSONS.md`：仅来自真实返工、独立检查反例、GC 新引入 P0 或用户当场纠偏的教训；达到 `Seen 3×` 后晋升进本文件或自动化检查并删除。
- `AGENTS.md`：按任务类型路由到上述文档，不重复正文。
