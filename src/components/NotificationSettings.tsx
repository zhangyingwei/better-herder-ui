import { useEffect, useState } from 'react';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import { isStandaloneNow } from '../pwa';
import {
  disablePush, enablePush, pushNeedsHomeScreenInstall, pushSubscriptionMatchesKey, pushTestSummary, readPushState,
  sendTestNotification, syncPushSubscription, type PushKeyResponse, type PushState,
} from '../push-client';
import { Button, Field, ListRow, Switch } from '../ui';
import './settings.css';

type SettingsSnapshot = { pushProxy: string; pushProxyEnv: string };
type ProxyCheck = { ok: boolean; mode: 'proxy' | 'direct'; target: string; error?: string };

/** Per-device notification permission and the VAPID subscription behind it. */
export function NotificationSettings() {
  const [state, setState] = useState<PushState | null>(null);
  const [server, setServer] = useState<PushKeyResponse | null>(null);
  const [proxy, setProxy] = useState<SettingsSnapshot | null>(null);
  const [proxyDraft, setProxyDraft] = useState('');
  const [proxyBusy, setProxyBusy] = useState(false);
  const [proxyError, setProxyError] = useState('');
  const [proxyResult, setProxyResult] = useState('');
  /** null means unknown (not subscribed, or still checking). */
  const [keyMatches, setKeyMatches] = useState<boolean | null>(null);
  const [keyChecking, setKeyChecking] = useState(false);
  const [keyCheckFailed, setKeyCheckFailed] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState('');
  const [testWarning, setTestWarning] = useState(false);
  /** The push service disowned a subscription; offer the one-tap re-register. */
  const [reregisterSuggested, setReregisterSuggested] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const needsInstall = pushNeedsHomeScreenInstall({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    standalone: isStandaloneNow(),
  });

  useEffect(() => {
    let cancelled = false;
    setState(null);
    setServer(null);
    setKeyMatches(null);
    setKeyChecking(false);
    setKeyCheckFailed(false);
    setSyncFailed(false);
    setLoadError('');
    setProxyError('');
    setProxyResult('');
    Promise.all([
      readPushState(),
      // The browser may still hold a subscription while the server has lost its
      // VAPID key; surface that instead of claiming notifications are working.
      api<PushKeyResponse>('/api/push/key').catch(() => null),
      // Sharing one load keeps the push card from appearing after the switch.
      api<SettingsSnapshot>('/api/settings').catch(() => null),
    ])
      .then(([next, key, saved]) => {
        if (cancelled) return;
        setState(next);
        setServer(key);
        setProxy(saved);
        if (saved) setProxyDraft(saved.pushProxy);
        if (!next.subscribed || !key?.available || !key.publicKey) return;
        // A subscribed device is not "on" until the key and server record are
        // verified. Keep the row in a checking state instead of flashing success.
        setKeyChecking(true);
        // Check the key first: uploading a record bound to an obsolete key can
        // never be delivered. Then repair the server record after a data reset.
        void pushSubscriptionMatchesKey(key.publicKey)
          .then(async matches => {
            if (cancelled) return;
            setKeyMatches(matches);
            if (!matches) { setKeyChecking(false); return; }
            const synced = await syncPushSubscription(api);
            if (cancelled) return;
            setKeyChecking(false);
            setSyncFailed(!synced);
          })
          .catch(() => {
            if (cancelled) return;
            setKeyChecking(false);
            setKeyMatches(null);
            setKeyCheckFailed(true);
          });
      })
      .catch(caught => { if (!cancelled) setLoadError(userErrorText(caught)); });
    return () => { cancelled = true; };
  }, [reload]);

  async function enable() {
    setBusy(true); setError(''); setTestResult(''); setTestWarning(false); setReregisterSuggested(false);
    try {
      const next = await enablePush(api);
      setState(next);
      setKeyMatches(next.subscribed ? true : null);
      setKeyChecking(false);
      setKeyCheckFailed(false);
      setSyncFailed(false);
    } catch (caught) {
      setError(userErrorText(caught));
    } finally { setBusy(false); }
  }

  async function disable() {
    setBusy(true); setError(''); setTestResult(''); setTestWarning(false); setReregisterSuggested(false);
    try {
      const next = await disablePush(api);
      setState(next);
      setKeyMatches(null);
      setKeyChecking(false);
      setKeyCheckFailed(false);
      setSyncFailed(false);
    } catch (caught) {
      setError(userErrorText(caught));
    } finally { setBusy(false); }
  }

  async function testNotification() {
    setTesting(true); setError(''); setTestResult(''); setTestWarning(false); setReregisterSuggested(false);
    try {
      const result = await sendTestNotification(api);
      // The delivery happens on another device, so the row states the outcome itself.
      // Stale subscriptions are reported separately from network failures; only
      // the latter should send the person to the proxy field.
      const summary = pushTestSummary(result);
      setTestWarning(summary.tone === 'warning');
      setReregisterSuggested(summary.reregister);
      if (summary.tone === 'error') setError(summary.text);
      else setTestResult(summary.text);
    } catch (caught) {
      setError(userErrorText(caught));
    } finally { setTesting(false); }
  }

  /**
   * Final fallback when the push service disowns this device: only minting a
   * new endpoint can replace the 410'd one. Re-uploading the live subscription
   * would repeat the same request, so unsubscribe first, then subscribe again.
   */
  async function reregister() {
    setBusy(true); setError(''); setTestResult(''); setTestWarning(false); setReregisterSuggested(false);
    try {
      await disablePush(api);
      const next = await enablePush(api);
      setState(next);
      setKeyMatches(next.subscribed ? true : null);
      setKeyChecking(false);
      setKeyCheckFailed(false);
      setSyncFailed(false);
      if (next.subscribed) setTestResult('本机通知已重新注册，可以再发送一次测试通知');
      else setError('本机通知没有重新开启，请检查系统的通知权限。');
    } catch (caught) {
      setError(userErrorText(caught));
    } finally { setBusy(false); }
  }

  /**
   * Saving applies the proxy in-process, then proves it can reach the push
   * service. The probe is a separate request so a blocked network is reported
   * as "saved but unreachable" instead of turning the save into a failure.
   */
  async function saveProxy() {
    if (!proxy || proxyBusy) return;
    setProxyBusy(true); setProxyError(''); setProxyResult('');
    try {
      const saved = await api<SettingsSnapshot>('/api/settings', { method: 'PATCH', body: JSON.stringify({ pushProxy: proxyDraft.trim() }) });
      setProxy(saved);
      setProxyDraft(saved.pushProxy);
      const check = await api<ProxyCheck>('/api/push/proxy/test', { method: 'POST', body: '{}' });
      setProxyResult(check.ok
        ? (check.mode === 'proxy' ? '已保存，代理连接推送服务正常' : '已保存，当前直连推送服务正常')
        : '');
      if (!check.ok) setProxyError(`已保存，但连接 ${check.target} 失败：${check.error || '未知原因'}`);
    } catch (caught) {
      setProxyError(userErrorText(caught));
    } finally { setProxyBusy(false); }
  }

  const canTest = Boolean(state?.subscribed) && Boolean(server?.available) && !needsInstall && !keyChecking && !keyCheckFailed && keyMatches !== false && !syncFailed;
  return <>
    {needsInstall
      ? <div className="settings-push-note" role="note">
        <strong>先把工作台添加到主屏幕</strong>
        <span>在 iPhone/iPad 的 Safari 中打开这个地址，点「分享」→「添加到主屏幕」，再从主屏幕启动。只有安装后的工作台才能接收通知。</span>
      </div>
      : loadError
        ? <div className="settings-load-error" role="alert"><span>{loadError}</span><button type="button" className="secondary-button" onClick={() => setReload(value => value + 1)}>重试</button></div>
        : state === null
          ? <p className="settings-loading" role="status">正在读取通知设置…</p>
          : !state.supported
            ? <div className="settings-push-note is-muted" role="note"><strong>当前设备不支持通知</strong><span>{state.reason}</span></div>
            : server === null
              ? <div className="settings-push-note is-warning" role="note">
                <strong>无法确认服务器通知状态</strong>
                <span>浏览器里的订阅还在，但暂时读不到服务器的推送配置。稍后重试不会清除本机订阅。</span>
                <button type="button" className="secondary-button" onClick={() => setReload(value => value + 1)}>重试</button>
              </div>
              : !server.available
                ? <div className="settings-push-note is-warning" role="note">
                  <strong>服务器推送暂不可用</strong>
                  <span>{server.reason || '请检查服务器的推送密钥配置。'}{state.subscribed ? ' 本机订阅仍然存在，可以先关闭。' : ''}</span>
                  {state.subscribed && <button type="button" className="secondary-button" disabled={busy} onClick={() => void disable()}>{busy ? '正在关闭…' : '关闭本机通知'}</button>}
                </div>
                : state.permission === 'denied'
                  ? <div className="settings-push-note is-warning" role="note">
                    <strong>通知已被系统关闭</strong>
                    <span>请在系统设置中找到这个工作台（或当前浏览器），允许通知后再回到这里。</span>
                  </div>
                  : keyCheckFailed
                    ? <div className="settings-push-note is-warning" role="note">
                      <strong>无法确认通知订阅状态</strong>
                      <span>浏览器没有返回当前订阅的密钥信息。请重试；如果仍然失败，可以关闭后重新开启通知。</span>
                      <button type="button" className="secondary-button" onClick={() => setReload(value => value + 1)}>重试检查</button>
                    </div>
                    : keyChecking && state.subscribed
                      ? <p className="settings-loading" role="status">正在检查通知订阅…</p>
                      : keyMatches === false
                        ? <div className="settings-push-note is-warning" role="note">
                          <strong>通知密钥已更新</strong>
                          <span>这台设备还绑定着旧密钥，之前的订阅无法收到通知。重新开启会取消旧订阅并重新登记。</span>
                          <button type="button" className="secondary-button" disabled={busy} onClick={() => void enable()}>{busy ? '正在重新开启…' : '重新开启通知'}</button>
                        </div>
                        : syncFailed && state.subscribed
                          ? <div className="settings-push-note is-warning" role="note">
                            <strong>无法同步通知订阅</strong>
                            <span>本机订阅仍然存在，但服务器没有保存成功。检查网络后重试，或关闭再重新开启通知。</span>
                            <button type="button" className="secondary-button" onClick={() => setReload(value => value + 1)}>重试同步</button>
                          </div>
                          : <div className="settings-card">
                            <ListRow
                              as="div"
                              className={`settings-row settings-switch-row${state.subscribed ? ' is-on' : ''}`}
                              title="允许通知"
                              detail={busy ? (state.subscribed ? '正在关闭…' : '正在开启…') : state.subscribed ? '已开启，Agent 等待或完成时提醒' : '未开启'}
                              trailing={<Switch controlOnly checked={state.subscribed} onCheckedChange={checked => void (checked ? enable() : disable())} label="允许通知" disabled={busy} />}
                            />
                            {canTest && !busy && <button type="button" className="settings-row settings-card-action" disabled={testing} onClick={() => void testNotification()}>
                              {testing ? '正在发送…' : '发送测试通知'}
                            </button>}
                            {testResult && <p className={`settings-push-result${testWarning ? ' is-warning' : ''}`} role="status">
                              <span className="settings-push-result-icon" aria-hidden="true">
                                {testWarning
                                  ? '!'
                                  : <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m4.5 12.5 5 5 10-11" /></svg>}
                              </span>
                              <span>{testResult}</span>
                            </p>}
                            {reregisterSuggested && state.subscribed && !busy && <button type="button" className="settings-row settings-card-action" onClick={() => void reregister()}>
                              重新注册本机通知
                            </button>}
                          </div>}
    {/* The proxy is a server-wide setting: the browser only edits it. */}
    {proxy && <div className="settings-card settings-add-row settings-push-proxy">
      <span className="settings-add-label">推送代理</span>
      <Field className="settings-add-field">
        <input
          type="text"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-label="推送代理地址"
          placeholder="http://127.0.0.1:6152"
          value={proxyDraft}
          disabled={proxyBusy}
          onChange={event => { setProxyDraft(event.target.value); setProxyError(''); setProxyResult(''); }}
        />
      </Field>
      <Button variant="plain" className="settings-add-button" disabled={proxyBusy} onClick={() => void saveProxy()}>{proxyBusy ? '检查中…' : '保存'}</Button>
    </div>}
    {proxy && <p className="settings-hint settings-push-proxy-hint">
      留空则使用服务器环境变量{proxy.pushProxyEnv ? `（当前 ${proxy.pushProxyEnv}）` : '（未设置）'}；带用户名密码的代理请配置环境变量。
    </p>}
    {proxyResult && <p className="settings-hint" role="status">{proxyResult}</p>}
    {proxyError && <p className="inline-error" role="alert">{proxyError}</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </>;
}
