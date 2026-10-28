import { useEffect, useState } from 'react';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import type { PreviewScope } from '../../shared/types';
import './settings.css';

type Settings = { previewScope: PreviewScope };

const OPTIONS: { value: PreviewScope; label: string; hint: string }[] = [
  { value: 'project', label: '仅当前项目', hint: '只能打开项目目录内的文件，最安全。' },
  { value: 'roots', label: '允许目录', hint: '可以打开 BETTER_HERDR_ROOTS 内的绝对路径（默认 ~/Developer、~/projects、启动目录），仍拦截隐藏文件和依赖目录。' },
  { value: 'any', label: '任意文件', hint: '可以打开服务器账号能读取的任意文件，包括 .env、.ssh 等隐藏文件。' },
];

/** How far clicking a file path may reach outside the current project. */
export function PreviewScopeSettings({ onToast }: { onToast?: (message: string) => void }) {
  const [scope, setScope] = useState<PreviewScope | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setScope(null);
    setLoadError('');
    api<Settings>('/api/settings')
      .then(result => { if (!cancelled) setScope(result.previewScope ?? 'project'); })
      .catch(caught => { if (!cancelled) setLoadError(userErrorText(caught)); });
    return () => { cancelled = true; };
  }, [reload]);

  async function choose(next: PreviewScope) {
    if (!scope || busy || next === scope) return;
    setBusy(true);
    setError('');
    try {
      const result = await api<Settings>('/api/settings', { method: 'PATCH', body: JSON.stringify({ previewScope: next }) });
      setScope(result.previewScope);
      onToast?.(next === 'any' ? '已允许预览任意文件，请注意访问安全' : '文件预览范围已更新');
    } catch (caught) {
      setError(userErrorText(caught));
    } finally { setBusy(false); }
  }

  return <section className="settings-section" aria-labelledby="preview-scope-heading">
    <h3 id="preview-scope-heading">文件预览</h3>
    <p className="settings-hint">决定在对话里点击文件路径时能预览哪些文件。修改后立即生效。</p>
    {loadError
      ? <div className="settings-load-error" role="alert"><span>{loadError}</span><button type="button" className="secondary-button" onClick={() => setReload(value => value + 1)}>重试</button></div>
      : scope === null
        ? <p className="settings-loading" role="status">正在读取设置…</p>
        : <div className="settings-scope" role="radiogroup" aria-labelledby="preview-scope-heading">
          {OPTIONS.map(option => <label key={option.value} className={`settings-scope-option${scope === option.value ? ' is-active' : ''}`}>
            <input type="radio" name="preview-scope" value={option.value} checked={scope === option.value} disabled={busy} onChange={() => void choose(option.value)} />
            <strong>{option.label}</strong>
            <small>{option.hint}</small>
          </label>)}
        </div>}
    {scope === 'any' && <p className="settings-scope-warning" role="note">高风险：任何能访问本服务并持有访问令牌的人都能读取这些文件。服务默认监听局域网，建议只在完全信任的环境使用。</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </section>;
}
