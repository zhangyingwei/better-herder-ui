# HTTPS

工作台使用本地 CA 签发的 HTTPS 证书，不需要 Caddy、Nginx 或 openssl。首次启动时服务端会自动生成一套本机证书，直接以 TLS 监听 `4310` 端口。

## 当前文件

首次启动后，数据目录下会出现：

```text
.better-herdr/tls/
  ca.crt        根证书，安装到手机/电脑
  ca.key        根证书私钥，必须保密
  server.crt    服务器证书
  server.key    服务器私钥，必须保密
```

`.better-herdr/` 已被 `.gitignore` 排除，证书和私钥不会进入 Git。

有效期与续期都是自动的：

- 根证书 10 年
- 服务器证书 397 天（Apple 对服务器证书的上限）
- 启动时如果服务器证书剩余不足 30 天，或 SAN 缺少当前网络的 IP，服务会自动用同一个根 CA 重签服务器证书。手机上安装的根证书继续有效，不需要重装。
- 只有根证书或 `ca.key` 缺失时才无法自动重签；此时会打印警告并继续使用现有证书。

## 访问地址

证书 SAN 自动包含本机所有网卡 IP（局域网、EasyTier、Tailscale 等）、`127.0.0.1`、`::1` 和 `localhost`。启动日志和 `./release/better-herdr url` 会打印当前的访问地址：

```text
https://<本机 IP>:<端口>/
```

旧的 `http://...` 地址不再提供服务。

## 安装根证书

新设备不需要再拷贝文件：在工作台「设置 → 文件与访问 → HTTPS 证书」里点「下载」，或直接访问：

```text
https://<本机 IP>:<端口>/api/ca.crt
```

这个地址不需要登录，返回的就是 `.better-herdr/tls/ca.crt`（只有公开的根证书，私钥不会外传）。如果浏览器提示证书错误，先选「高级 → 继续前往」，进入后再下载并安装。下载入口里的分平台步骤与下面的说明一致。

也可以直接把 `.better-herdr/tls/ca.crt` 传到设备。

**iPhone**

1. 打开证书文件，安装描述文件。
2. 设置 → 通用 → 关于本机 → 证书信任设置。
3. 打开「Better Herdr Local CA」的完全信任。

**Android**

1. 设置中搜索「CA 证书」或「安装证书」。
2. 选择「CA 证书」，安装 `ca.crt`。
3. 按系统提示确认。

**macOS**

双击 `ca.crt`，加入「登录」钥匙串，并将信任设置为「始终信任」；或在终端运行：

```sh
sudo security add-trusted-cert -d -r trustRoot \
  -k /Library/Keychains/System.keychain \
  .better-herdr/tls/ca.crt
```

**Windows**

1. 把 `ca.crt` 传到电脑，双击打开，点「安装证书」。
2. 存储位置选「本地计算机」，下一步选「将所有的证书都放入下列存储」→「受信任的根证书颁发机构」。
3. 完成后**完全退出 Chrome**（含后台进程）再重新打开；Chrome 在 Windows 上读系统证书库，但已在运行的实例不会热加载新证书。

也可以用管理员 PowerShell 安装：

```powershell
Import-Certificate -FilePath .\ca.crt -CertStoreLocation Cert:\LocalMachine\Root
```

访问地址必须是证书 SAN 里的 IP 之一。如果 Windows 用的是别的网卡地址（例如换了 Wi-Fi 网段），重启工作台即可：服务会自动把新 IP 加进 SAN 并重签服务器证书，已安装的根证书继续有效。

安装后访问 HTTPS 不应出现证书警告。只有系统完全信任该 CA，浏览器才会把页面视为安全上下文（`window.isSecureContext === true`）。

## 解锁的浏览器能力

HTTPS 不只是加密传输。工作台的以下能力依赖安全上下文：

- Service Worker 与 PWA 安装（离线壳、更新提示）
- Web Push 通知与通知角标
- 剪贴板写入、Web Share、Web Crypto
- Screen Wake Lock（设置页「保持屏幕常亮」）

iPhone/iPad 的 Web Push 还要求把工作台添加到主屏幕，并从主屏幕启动；Safari 标签页里不会出现通知权限。通知权限是逐台设备、逐次用户手势授权的。

CA 未开启「完全信任」时，Safari 可以通过「继续访问」打开页面，但主屏图标抓取走独立进程、没有交互机会，会失败并显示灰色占位图标。遇到主屏图标空白，先检查「证书信任设置」里的完全信任开关，而不是反复清理缓存。

Chrome 在证书不被信任时会允许「继续前往」，页面照常打开，`window.isSecureContext` 也是 `true`，但**注册 Service Worker 会被拒绝**（控制台报 `An SSL certificate error occurred when fetching the script.`）。结果是工作台能聊天、却开不了通知——设置页会提示「浏览器没有信任工作台的 HTTPS 证书，通知服务无法注册」。这不是通知功能的问题，按上面的步骤装根证书即可，不需要重装浏览器或清缓存。

## 续期服务器证书

不需要手动操作。启动时如果服务器证书剩余不足 30 天，或 SAN 缺少当前网络的 IP，服务会自动用同一个根 CA 重签 `server.crt` / `server.key`。手机和电脑上已安装的根证书继续有效。

启动时还会校验 `server.crt` 是否确实由 `ca.crt` 签发、`server.key` 是否与证书匹配；不匹配就用现有根 CA 重签，避免数据目录被并发写入或复制残缺后继续提供坏证书。首次生成和重签都持有证书目录锁并采用临时文件替换，两个实例同时启动不会写坏证书。

只有根证书或 `ca.key` 缺失时才无法沿用旧根证书重签；此时服务会重新生成一整套证书，已安装旧根证书的设备需要重新安装。手动删除 `.better-herdr/tls/` 后重启也是同样结果：服务会生成新的 CA 和服务器证书，所有设备需要重新安装根证书。

检查剩余天数：

```sh
openssl x509 -in .better-herdr/tls/server.crt -noout -enddate
```

## 配置

默认使用 `<数据目录>/tls/server.crt` 和 `server.key`：首次启动时两者都不存在，服务会自动生成一整套本机证书。只存在一侧、显式配置的路径缺失或不可读时，服务会启动失败并指出缺失文件，不会静默降级为 HTTP。自动生成失败时会打印原因并以 HTTP 启动。

| 环境变量 | 用途 |
| --- | --- |
| `BETTER_HERDR_TLS_CERT` | 替换自动生成的服务器证书路径 |
| `BETTER_HERDR_TLS_KEY` | 替换自动生成的服务器私钥路径 |

`npm run dev:web` 的 Vite 代理与 API 服务读取同一份数据目录、`PORT` 和 TLS 配置，自动选择 `https://127.0.0.1:<PORT>` 或 `http://127.0.0.1:<PORT>` 作为代理目标。自定义 `BETTER_HERDR_DATA` 或证书路径不需要再改 `vite.config.ts`。

## 安全注意

- `ca.key` 和 `server.key` 权限保持 `0600`，不要外传或提交。
- 安装根证书意味着持有 `ca.key` 的人可以伪造任意 HTTPS 站点；只在自己的可信设备上安装。
- 如果根证书私钥泄露，删除整个 `.better-herdr/tls`，重新生成 CA 和服务器证书，并在所有设备重新安装根证书。
- 网络地址变化不需要手动处理：下次启动时服务会自动把新 IP 加进 SAN 并重签服务器证书；根证书和设备信任不受影响。
