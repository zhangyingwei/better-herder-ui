import { useEffect, useState } from 'react';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import type { NoticeInput } from '../notifications';
import {
  disablePush, enablePush, pushNeedsHomeScreenInstall, pushSubscriptionMatchesKey, readPushState,
  sendTestNotification, syncPushSubscription, type PushKeyResponse, type PushState,
} from '../push-client';
import './settings.css';

function isStandaloneNow(): boolean {
  try { if (window.matchMedia('(display-mode: standalone)').matches) return true; } catch { /* Older browsers lack the query. */ }
  return (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** Per-device notification permission and the VAPID subscription behind it. */
export function NotificationSettings({ onNotify }: { onNotify?: (input: NoticeInput) => void }) {
  const [state, setState] = useState<PushState | null>(null);
  const [server, setServer] = useState<PushKeyResponse | null>(null);
  /** null means unknown (not subscribed, or still checking). */
  const [keyMatches, setKeyMatches] = useState<boolean | null>(null);
  const [keyChecking, setKeyChecking] = useState(false);
  const [keyCheckFailed, setKeyCheckFailed] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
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
    Promise.all([
      readPushState(),
      // The browser may still hold a subscription while the server has lost its
      // VAPID key; surface that instead of claiming notifications are working.
      api<PushKeyResponse>('/api/push/key').catch(() => null),
    ])
      .then(([next, key]) => {
        if (cancelled) return;
        setState(next);
        setServer(key);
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
    setBusy(true); setError('');
    try {
      const next = await enablePush(api);
      setState(next);
      setKeyMatches(next.subscribed ? true : null);
      setKeyChecking(false);
      setKeyCheckFailed(false);
      setSyncFailed(false);
      onNotify?.({ tone: 'success', message: '通知已开启，Agent 等待或完成时会提醒你' });
    } catch (caught) {
      setError(userErrorText(caught));
    } finally { setBusy(false); }
  }

  async function disable() {
    setBusy(true); setError('');
    try {
      const next = await disablePush(api);
      setState(next);
      setKeyMatches(null);
      setKeyChecking(false);
      setKeyCheckFailed(false);
      setSyncFailed(false);
      onNotify?.({ tone: 'info', message: '通知已关闭' });
    } catch (caught) {
      setError(userErrorText(caught));
    } finally { setBusy(false); }
  }

  async function testNotification() {
    setTesting(true); setError('');
    try {
      const result = await sendTestNotification(api);
      onNotify?.({
        tone: result.devices > 0 ? 'success' : 'info',
        message: result.devices > 0 ? `已向 ${result.devices} 台设备发送测试通知` : '没有已开启通知的设备',
      });
    } catch (caught) {
      setError(userErrorText(caught));
    } finally { setTesting(false); }
  }

  return <section className="settings-section" aria-labelledby="notifications-heading">
    <h3 id="notifications-heading">通知</h3>
    <p className="settings-hint">Agent 等待你回答或任务完成时，即使工作台在后台也能收到提醒。通知只包含 Agent 名称，不包含消息正文。</p>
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
                            : <div className="settings-push-row">
                              <span className={`settings-push-status${state.subscribed ? ' is-on' : ''}`}><i aria-hidden="true" />{state.subscribed ? '已开启' : '未开启'}</span>
                              {state.subscribed
                                ? <button type="button" className="secondary-button" disabled={busy} onClick={() => void disable()}>{busy ? '正在关闭…' : '关闭通知'}</button>
                                : <button type="button" className="primary-button" disabled={busy} onClick={() => void enable()}>{busy ? '正在开启…' : '开启通知'}</button>}
                            </div>}
    {state?.subscribed && server?.available && !needsInstall && !keyChecking && !keyCheckFailed && keyMatches !== false && !syncFailed && (
      <div className="settings-push-test">
        <button type="button" className="secondary-button" disabled={busy || testing} onClick={() => void testNotification()}>
          {testing ? '正在发送…' : '发送测试通知'}
        </button>
        <span>会发到所有已开启通知的设备</span>
      </div>
    )}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </section>;
}
