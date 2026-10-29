import { useState } from 'react';
import { checkServiceWorkerUpdate, isStandaloneNow } from '../pwa';
import './settings.css';

/** Install mode and an explicit update check for the mobile PWA. */
export function PwaSettings() {
  const [standalone] = useState(isStandaloneNow);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');

  async function check() {
    setChecking(true);
    setMessage('');
    try {
      const result = await checkServiceWorkerUpdate();
      setMessage(result === 'update'
        ? '发现新版本，请使用底部的「重新加载」更新。'
        : result === 'current'
          ? '已是最新版本。'
          : result === 'unsupported'
            ? '当前环境不支持自动更新检查；请通过 HTTPS 安装为应用后再试。'
            : '检查更新失败，请检查网络后重试。');
    } finally {
      setChecking(false);
    }
  }

  return <section className="settings-section" aria-labelledby="pwa-heading">
    <h3 id="pwa-heading">应用</h3>
    <p className="settings-hint">主屏幕应用可以全屏运行；新版本只在你点「重新加载」后生效，不会打断正在运行的对话。</p>
    <div className="settings-push-row">
      <span className="settings-push-status"><i />运行方式：{standalone ? '主屏幕应用' : '浏览器标签页'}</span>
      <button type="button" className="secondary-button" disabled={checking} onClick={() => void check()}>
        {checking ? '正在检查…' : '检查更新'}
      </button>
    </div>
    {message && <p className="settings-hint" role="status">{message}</p>}
  </section>;
}
