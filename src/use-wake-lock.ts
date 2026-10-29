import { useEffect, useRef, useState } from 'react';

type WakeLockNavigator = Navigator & {
  wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinel> };
};

/** The API is secure-context only and still absent on some desktop browsers. */
export function wakeLockSupported(navigatorLike: Partial<Navigator> = navigator): boolean {
  const wakeLock = (navigatorLike as WakeLockNavigator).wakeLock;
  return Boolean(wakeLock && typeof wakeLock.request === 'function');
}

/**
 * Holds the screen awake only while the page is visible. The browser releases
 * the sentinel when the tab is hidden; this hook re-requests it when the user
 * comes back, which is the behavior iOS and Android both expect.
 */
export function useWakeLock(enabled: boolean): { supported: boolean; active: boolean; error: string } {
  const supported = wakeLockSupported();
  const [active, setActive] = useState(false);
  const [error, setError] = useState('');
  const current = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    if (!enabled || !supported || typeof document === 'undefined') return;
    let cancelled = false;
    const release = () => {
      const sentinel = current.current;
      current.current = null;
      if (sentinel) void sentinel.release().catch(() => undefined);
    };
    const request = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      try {
        const sentinel = await (navigator as WakeLockNavigator).wakeLock!.request('screen');
        if (cancelled) { void sentinel.release().catch(() => undefined); return; }
        release();
        current.current = sentinel;
        setActive(true);
        setError('');
        sentinel.addEventListener('release', () => { if (!cancelled) setActive(false); });
      } catch {
        if (!cancelled) { setActive(false); setError('系统未允许保持屏幕常亮，请检查浏览器设置。'); }
      }
    };
    const visibility = () => {
      if (document.visibilityState === 'visible') void request();
      else { release(); setActive(false); }
    };
    void request();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', visibility);
      release();
      setActive(false);
    };
  }, [enabled, supported]);

  return { supported, active, error };
}
