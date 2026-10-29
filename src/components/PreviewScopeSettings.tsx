import { useEffect, useState } from 'react';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import type { PreviewScope } from '../../shared/types';
import type { NoticeInput } from '../notifications';
import './settings.css';

type Settings = { previewScope: PreviewScope };

const OPTIONS: { value: PreviewScope; label: string; hint: string }[] = [
  { value: 'project', label: '仅当前项目', hint: '只能打开当前项目内的文件，最安全。' },
  { value: 'roots', label: '允许目录', hint: '可打开 BETTER_HERDR_ROOTS 内的路径（默认 ~/Developer、~/projects、启动目录），仍拦截隐藏文件和依赖目录。' },
  { value: 'any', label: '任意文件', hint: '可以打开服务器账号能读取的任意文件，包括 .env、.ssh 等隐藏文件。' },
];

/** How far clicking a file path may reach outside the current project. */
export function PreviewScopeSettings({ onNotify }: { onNotify?: (input: NoticeInput) => void }) {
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
      onNotify?.({ tone: next === 'any' ? 'info' : 'success', message: next === 'any' ? '已允许预览任意文件，请注意访问安全' : '文件预览范围已更新' });
    } catch (caught) {
      setError(userErrorText(caught));
    } finally { setBusy(false); }
  }

  return <>
    {loadError
      ? <div className="settings-load-error" role="alert"><span>{loadError}</span><button type="button" className="secondary-button" onClick={() => setReload(value => value + 1)}>重试</button></div>
      : scope === null
        ? <p className="settings-loading" role="status">正在读取设置…</p>
        : <div className="settings-card settings-choice-list" role="radiogroup" aria-label="文件预览范围">
          {OPTIONS.map(option => <label key={option.value} className={`settings-row settings-choice${scope === option.value ? ' is-selected' : ''}`}>
            <span className="settings-row-copy"><strong>{option.label}</strong><small>{option.hint}</small></span>
            <input className="settings-choice-input" type="radio" name="preview-scope" value={option.value} checked={scope === option.value} disabled={busy} onChange={() => void choose(option.value)} />
            <span className="settings-choice-check" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 4 4L19 6" /></svg></span>
          </label>)}
        </div>}
    {scope === 'any' && <p className="settings-scope-warning" role="note">高风险：任何能访问本服务并持有令牌的人都能读取这些文件。服务默认监听局域网，请只在完全信任的环境使用。</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </>;
}
