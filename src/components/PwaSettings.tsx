import { useState } from 'react';
import { checkServiceWorkerUpdate, isStandaloneNow } from '../pwa';
import { ListRow } from '../ui';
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

  return <>
    <div className="settings-card">
      <ListRow
        as="div"
        className="settings-row is-static"
        title="运行方式"
        trailing={<span className="settings-row-trailing">
          <span className="settings-row-value">{standalone ? '主屏幕应用' : '浏览器标签页'}</span>
          <button type="button" className="settings-inline-action" disabled={checking} onClick={() => void check()}>
            {checking ? '检查中…' : '检查更新'}
          </button>
        </span>}
      />
    </div>
    {message && <p className="settings-footnote" role="status">{message}</p>}
  </>;
}
