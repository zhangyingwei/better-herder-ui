import { useCallback, useState } from 'react';
import { useWakeLock } from '../use-wake-lock';
import './settings.css';

export const WAKE_LOCK_PREFERENCE_KEY = 'better-herdr:wake-lock';

export function readWakeLockPreference(): boolean {
  try { return window.localStorage.getItem(WAKE_LOCK_PREFERENCE_KEY) === '1'; } catch { return false; }
}

function rememberWakeLock(enabled: boolean): void {
  try { window.localStorage.setItem(WAKE_LOCK_PREFERENCE_KEY, enabled ? '1' : '0'); } catch { /* Per-device preference only. */ }
}

/** The switch is a per-device setting; the server never needs to know about it. */
export function WakeLockSettings() {
  const [enabled, setEnabled] = useState(readWakeLockPreference);
  const { supported, active, error } = useWakeLock(enabled);
  const toggle = useCallback(() => {
    setEnabled(value => {
      rememberWakeLock(!value);
      return !value;
    });
  }, []);
  const detail = !supported
    ? '当前浏览器不支持'
    : active
      ? '已生效，切到后台会自动释放'
      : enabled
        ? '等待页面重新可见'
        : '关闭';

  return <>
    <div className="settings-card">
      <button type="button" role="switch" aria-checked={enabled} disabled={!supported} className={`settings-row settings-switch-row${enabled ? ' is-on' : ''}`} onClick={toggle}>
        <span className="settings-row-copy"><strong>保持屏幕常亮</strong><small>{detail}</small></span>
        <span className="settings-switch" aria-hidden="true"><i /></span>
      </button>
    </div>
    {error && <p className="inline-error" role="alert">{error}</p>}
  </>;
}
