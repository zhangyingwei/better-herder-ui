# 桌面端 v1.0.21 发版与真实在线更新验收

- 日期：2026-12-24
- 平台：macOS arm64（本机），`/Applications/Better Herdr.app`，端口 `5525`，数据目录 `~/.better-herdr`
- Release：<https://github.com/zhangyingwei/better-herder-ui/releases/tag/v1.0.21>（最终 14 个资产）

## 更新链路实测

| 步骤 | 实际结果 |
| --- | --- |
| 基线安装 | 安装 mygo 版 1.0.20（原旧 Swift 1.0.20 备份到临时目录），启动后菜单显示 `运行中（https://127.0.0.1:5525）`、`版本 1.0.20`，`/api/diagnostics` 返回 `1.0.20` |
| 菜单检查 | System Events 实际点击菜单栏「检查更新…」，弹出中文原生窗口：`Better Herdr 1.0.21 现已推出，你当前的版本是 1.0.20`，并显示 `CHANGELOG.md` 的 1.0.21 更新说明 |
| 安装更新 | 点击「安装更新」，从 GitHub 实际下载 119.6 MB（进度 16.9→37.4→67.9→102.7→完成），验签并替换后显示「可以重新启动了」 |
| 重启 | 点击「立即重新启动」；旧壳/旧服务端进程退出，新壳/新服务端启动，`codesign --verify --deep --strict` 通过 |
| 版本核对 | 菜单显示 `版本 1.0.21`；`Info.plist` = 1.0.21；`better-herdr-server --version` = 1.0.21；`/api/diagnostics` = 1.0.21、runtime ready |
| 数据连续性 | 端口仍为 `5525`；`access-token`、`tls/server.crt`、`settings.json` 更新前后 SHA-256 一致 |
| 防回滚与清理 | 安装目录无 `.Better Herdr.app.previous` 残留；`~/Library/Application Support/Better Herdr/` 仅 `updater.json`，无 `mygo-rolled-back` |
| 最新版本复检 | 重新发布精简资产后再次点击「检查更新…」，显示「已是最新版本！Better Herdr 1.0.21 是目前可用的最新版本。」（等待约 25 秒） |

## 隔离环境签名与篡改反例（开发阶段）

- 本地 HTTPS feed 的隔离 E2E 验证：篡改归档 1 字节后被 Ed25519 `signature2` 校验拒绝，显示中文错误窗口，应用未损坏；合法签名 1.0.20→1.0.21 更新成功。
- `scripts/release.mjs --dry-run --skip-build` 校验 14 个资产；删除/篡改 `signature2`、`signature`、归档、`size`、delta 与 tag 的反例均被拒绝。

## 未覆盖范围

- Windows / Linux 真机图形托盘、NSIS 安装与两平台真实在线更新未在本机（macOS arm64）执行；仅有交叉编译、产物/签名/清单检查。
- macOS 当前为 ad-hoc 签名，未配置 Developer ID 与公证；Windows 安装包未做代码签名。
- 旧版 1.0.20（Swift 壳）不含更新器，其他机器首次需手动安装 1.0.21，之后才能在线更新。
