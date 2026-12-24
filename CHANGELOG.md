# 更新记录

## 1.0.22

- 修复 Windows 上终端分屏无法连接已运行的 Herdr server 的问题：传给 `herdr terminal session control` 的 `HERDR_SOCKET_PATH` 改为 Herdr 约定的裸路径，避免命名管道前缀被重复添加。

## 1.0.21

- 桌面端（macOS / Windows / Linux）统一改用 Go + mygo 菜单栏/托盘壳，服务端作为平台资源随壳一起打包与更新。
- 菜单新增「检查更新…」：使用 mygo 原生中文更新窗口，支持 Ed25519 签名校验、一键安装并重启，壳与服务端同时更新。
- 新增 Windows NSIS 安装包与 Linux 托盘应用；Windows 服务端从数据目录版本化副本启动，避免更新时文件被占用。
- 发布资产新增按平台的更新清单、更新归档与增量更新，发布脚本校验签名密钥、清单 URL 与大小。
- 会话支持渲染 Mermaid 图表并全屏缩放预览。

## 1.0.20

- 初始版本。
