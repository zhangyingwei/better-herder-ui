import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import type { NoticeInput } from '../notifications';
import './settings.css';

type Settings = { browserOrigins: string[] };

/** Extra origins the interactive project browser may open. Localhost is always allowed. */
export function BrowserOriginsSettings({ onNotify }: { onNotify?: (input: NoticeInput) => void }) {
  const [origins, setOrigins] = useState<string[] | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setOrigins(null);
    setLoadError('');
    api<Settings>('/api/settings')
      .then(result => { if (!cancelled) setOrigins(result.browserOrigins); })
      .catch(caught => { if (!cancelled) setLoadError(userErrorText(caught)); });
    return () => { cancelled = true; };
  }, [reload]);

  async function persist(next: string[]) {
    setBusy(true);
    setError('');
    try {
      const result = await api<Settings>('/api/settings', { method: 'PATCH', body: JSON.stringify({ browserOrigins: next }) });
      setOrigins(result.browserOrigins);
      onNotify?.({ tone: 'success', message: '浏览器预览允许地址已更新' });
      return true;
    } catch (caught) {
      setError(userErrorText(caught));
      return false;
    } finally { setBusy(false); }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!origins || busy) return;
    const raw = value.trim();
    if (!raw) { setError('请输入要允许的网站地址。'); return; }
    let origin: string;
    try {
      const url = new URL(raw);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
      origin = url.origin;
    } catch { setError('请输入完整的网站地址（origin），例如 https://example.com'); return; }
    if (origins.includes(origin)) { setError('这个地址已经在允许列表里。'); return; }
    if (await persist([...origins, origin])) setValue('');
  }

  async function remove(origin: string) {
    if (!origins || busy) return;
    await persist(origins.filter(item => item !== origin));
  }

  return <section className="settings-section" aria-labelledby="browser-origins-heading">
    <h3 id="browser-origins-heading">浏览器预览</h3>
    <p className="settings-hint">右栏是独立的远程浏览器，只能打开本机地址和下方列出的网站。页面脚本、表单和 WebSocket 都会真实执行，跳转或加载的其他域名也要分别添加。外部网站能像普通浏览器一样访问本机服务，只添加你信任的完整 origin。</p>
    {loadError
      ? <div className="settings-load-error" role="alert"><span>{loadError}</span><button type="button" className="secondary-button" onClick={() => setReload(value => value + 1)}>重试</button></div>
      : origins === null
        ? <p className="settings-loading" role="status">正在读取设置…</p>
        : <>
          <div className="settings-origins">
            <div className="settings-origin is-local"><span>localhost / 127.0.0.1 / ::1</span><small>始终允许</small></div>
            {origins.map(origin => <div className="settings-origin" key={origin}><span title={origin}>{origin}</span><button type="button" className="settings-origin-remove" aria-label={`移除 ${origin}`} title="移除" disabled={busy} onClick={() => void remove(origin)}><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button></div>)}
            {!origins.length && <p className="settings-empty">还没有额外允许的网站。</p>}
          </div>
          <form className="settings-add" onSubmit={event => void add(event)}>
            <input type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-label="要允许的网站地址" placeholder="https://example.com" value={value} onChange={event => { setValue(event.target.value); setError(''); }} disabled={busy} />
            <button type="submit" className="secondary-button" disabled={busy || !value.trim()}>添加</button>
          </form>
        </>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </section>;
}
