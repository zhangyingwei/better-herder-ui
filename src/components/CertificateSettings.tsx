import { useEffect, useState } from 'react';
import { Icon } from '../ui';
import './settings.css';

type Platform = 'iphone' | 'android' | 'windows' | 'mac';

const PLATFORMS: { key: Platform; label: string; steps: string[] }[] = [
  {
    key: 'iphone',
    label: 'iPhone / iPad',
    steps: [
      '点右侧的「下载」，Safari 会提示下载描述文件。',
      '允许下载后打开「设置」，点顶部的「已下载描述文件」并安装；没有看到时到 通用 → VPN 与设备管理 里找。',
      '进入 设置 → 通用 → 关于本机 → 证书信任设置，打开「Better Herdr Local CA」的完全信任。',
    ],
  },
  {
    key: 'android',
    label: 'Android',
    steps: [
      '点右侧的「下载」，文件会保存到「下载」。',
      '在设置中搜索「CA 证书」或「安装证书」，选择「CA 证书」。',
      '安装时选择下载的 better-herdr-ca.crt，并按系统提示确认。',
    ],
  },
  {
    key: 'windows',
    label: 'Windows',
    steps: [
      '下载后双击 better-herdr-ca.crt，点「安装证书」。',
      '存储位置选「本地计算机」，再选「将所有的证书都放入下列存储」→「受信任的根证书颁发机构」。',
      '完全退出 Chrome 或 Edge（包括后台进程）后重新打开。',
    ],
  },
  {
    key: 'mac',
    label: 'macOS',
    steps: [
      '下载后双击 better-herdr-ca.crt，加入「登录」钥匙串。',
      '在「钥匙串访问」中找到「Better Herdr Local CA」，双击并展开「信任」。',
      '把「使用此证书时」改为「始终信任」，然后关闭窗口并输入系统密码。',
    ],
  },
];

function currentPlatform(): Platform {
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; the touch point count distinguishes it.
  if (/iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iphone';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  return 'mac';
}

/**
 * The root certificate is the one file a new device needs before HTTPS is
 * trusted. Downloading it here avoids copying files over a cable, and the
 * per-platform steps are the part users cannot infer from the file itself.
 */
export function CertificateSettings() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [expanded, setExpanded] = useState<Platform | null>(() => currentPlatform());

  useEffect(() => {
    let cancelled = false;
    fetch('/api/ca.crt', { method: 'HEAD' })
      .then(response => { if (!cancelled) setAvailable(response.ok); })
      .catch(() => { if (!cancelled) setAvailable(false); });
    return () => { cancelled = true; };
  }, []);

  return <>
    <div className="settings-card">
      <div className="settings-row is-static settings-cert-row">
        <span className="settings-cert-mark"><Icon name="lock" size={15} /></span>
        <span className="settings-row-copy">
          <strong>根证书</strong>
          <small>新设备安装并信任后，浏览器才会把工作台视为安全连接。</small>
        </span>
        {available === false
          ? <span className="settings-row-value">当前未启用 HTTPS</span>
          : <a className="settings-inline-action" href="/api/ca.crt" download="better-herdr-ca.crt">下载</a>}
      </div>
    </div>
    {available === false
      ? <p className="settings-footnote">服务端没有配置根证书，因此没有文件可下载。配置 HTTPS 后这里会显示下载入口。</p>
      : <>
        <p className="settings-footnote">文件可以随时重新下载；已经信任的设备不需要重复安装。证书续期时只更新服务器证书，根证书保持不变。</p>
        <div className="settings-cert-platforms">
          {PLATFORMS.map(platform => {
            const open = expanded === platform.key;
            return <section className={`settings-cert-platform${open ? ' is-open' : ''}`} key={platform.key} aria-label={platform.label}>
              <button type="button" className="settings-cert-platform-head" aria-expanded={open} onClick={() => setExpanded(open ? null : platform.key)}>
                <span className="settings-cert-platform-name">{platform.label}</span>
                {platform.key === currentPlatform() && <span className="settings-cert-current">当前设备</span>}
                <Icon name="chevron" size={13} className="settings-cert-chevron" />
              </button>
              {open && <ol className="settings-cert-steps">
                {platform.steps.map(step => <li key={step}>{step}</li>)}
              </ol>}
            </section>;
          })}
        </div>
      </>}
  </>;
}
