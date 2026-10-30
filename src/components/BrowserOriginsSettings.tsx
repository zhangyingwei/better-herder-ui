import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import './settings.css';

type Settings = { browserOrigins: string[] };

/** Extra origins the interactive project browser may open. Localhost is always allowed. */
export function BrowserOriginsSettings() {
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

  return <>
    {loadError
      ? <div className="settings-load-error" role="alert"><span>{loadError}</span><button type="button" className="secondary-button" onClick={() => setReload(value => value + 1)}>重试</button></div>
      : origins === null
        ? <p className="settings-loading" role="status">正在读取设置…</p>
        : <>
          <div className="settings-card">
            <div className="settings-row is-static">
              <span className="settings-row-note">直连模式：预览浏览器可访问任意 http/https 地址，下面的白名单暂时不生效。</span>
            </div>
          </div>
          <div className="settings-card">
            <div className="settings-row is-static">
              <span className="settings-row-value is-mono">localhost / 127.0.0.1 / ::1</span>
              <span className="settings-row-note">始终允许</span>
            </div>
            {origins.map(origin => <div className="settings-row" key={origin}>
              <span className="settings-row-value is-mono" title={origin}>{origin}</span>
              <button type="button" className="settings-row-action" aria-label={`移除 ${origin}`} title="移除" disabled={busy} onClick={() => void remove(origin)}><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
            </div>)}
            {!origins.length && <div className="settings-row is-static"><span className="settings-row-note">还没有额外允许的网站</span></div>}
          </div>
          <form className="settings-card settings-add-row" onSubmit={event => void add(event)}>
            <input type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-label="要允许的网站地址" placeholder="https://example.com" value={value} onChange={event => { setValue(event.target.value); setError(''); }} disabled={busy} />
            <button type="submit" className="settings-add-button" disabled={busy || !value.trim()}>添加</button>
          </form>
        </>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </>;
}
