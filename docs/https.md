# HTTPS

工作台使用本地 CA 签发的 HTTPS 证书，不需要 Caddy、Nginx 或其他额外应用。Fastify 直接读取证书并在 `4310` 端口提供 TLS。

## 当前文件

```text
.better-herdr/tls/
  ca.crt        根证书，安装到手机/电脑
  ca.key        根证书私钥，必须保密
  server.crt    服务器证书
  server.key    服务器私钥，必须保密
  server.ext    服务器证书的 SAN 配置
```

`.better-herdr/` 已被 `.gitignore` 排除，证书和私钥不会进入 Git。

当前有效期：

- 根证书：2026-10-29 → 2036-10-26
- 服务器证书：2026-10-29 → 2027-11-30

## 访问地址

```text
https://10.222.0.2:4310/       EasyTier
https://192.168.2.200:4310/    局域网
https://100.102.150.18:4310/   Tailscale
```

旧的 `http://...:4310` 地址不再提供服务。证书 SAN 已包含以上三个 IP、`127.0.0.1` 和 `localhost`。

## 安装根证书

把 `.better-herdr/tls/ca.crt`（桌面已复制一份 `better-herdr-ca.crt`）传到设备。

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

安装后访问 HTTPS 不应出现证书警告。只有系统完全信任该 CA，浏览器才会把页面视为安全上下文（`window.isSecureContext === true`）。

## 解锁的浏览器能力

HTTPS 不只是加密传输。工作台的以下能力依赖安全上下文：

- Service Worker 与 PWA 安装（离线壳、更新提示）
- Web Push 通知与通知角标
- 剪贴板写入、Web Share、Web Crypto
- Screen Wake Lock（设置页「保持屏幕常亮」）

iPhone/iPad 的 Web Push 还要求把工作台添加到主屏幕，并从主屏幕启动；Safari 标签页里不会出现通知权限。通知权限是逐台设备、逐次用户手势授权的。

CA 未开启「完全信任」时，Safari 可以通过「继续访问」打开页面，但主屏图标抓取走独立进程、没有交互机会，会失败并显示灰色占位图标。遇到主屏图标空白，先检查「证书信任设置」里的完全信任开关，而不是反复清理缓存。

## 续期服务器证书

服务器证书到期前，用同一个根 CA 重签即可。手机上的根证书不需要重装。

```sh
cd .better-herdr/tls

openssl genrsa -out server.key.new 2048
openssl req -new -key server.key.new -subj "/CN=better-herdr" -out server.csr

# 如果 IP 变了，先更新 server.ext 中的 subjectAltName
openssl x509 -req -in server.csr \
  -CA ca.crt -CAkey ca.key -CAcreateserial \
  -out server.crt.new -days 397 -sha256 -extfile server.ext

mv server.key.new server.key
mv server.crt.new server.crt
rm -f server.csr
chmod 600 server.key ca.key
```

然后重启工作台进程（当前 HTTPS 证书只在启动时读取一次）。

可以用下面的命令检查剩余天数：

```sh
openssl x509 -in .better-herdr/tls/server.crt -noout -enddate
openssl x509 -checkend 2592000 -noout -in .better-herdr/tls/server.crt
```

第二条命令返回 0 表示 30 天内不会过期。

## 配置

默认自动检测 `.better-herdr/tls/server.crt` 和 `server.key`：两者同时存在时启用 HTTPS，都不存在时使用 HTTP。只存在一侧，或显式配置的路径缺失、不可读时，服务会启动失败并指出缺失文件，不会静默降级为 HTTP。

| 环境变量 | 用途 |
| --- | --- |
| `BETTER_HERDR_TLS_CERT` | 覆盖服务器证书路径 |
| `BETTER_HERDR_TLS_KEY` | 覆盖服务器私钥路径 |

`npm run dev:web` 的 Vite 代理与 API 服务读取同一份数据目录、`PORT` 和 TLS 配置，自动选择 `https://127.0.0.1:<PORT>` 或 `http://127.0.0.1:<PORT>` 作为代理目标。自定义 `BETTER_HERDR_DATA` 或证书路径不需要再改 `vite.config.ts`。

## 安全注意

- `ca.key` 和 `server.key` 权限保持 `0600`，不要外传或提交。
- 安装根证书意味着持有 `ca.key` 的人可以伪造任意 HTTPS 站点；只在自己的可信设备上安装。
- 如果根证书私钥泄露，删除整个 `.better-herdr/tls`，重新生成 CA 和服务器证书，并在所有设备重新安装根证书。
- 如果 EasyTier/Tailscale 地址变化，更新 `server.ext` 的 SAN 后重签服务器证书；根证书和设备信任不受影响。
