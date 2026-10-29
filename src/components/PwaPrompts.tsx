import { useCallback, useEffect, useState } from 'react';
import {
  INSTALL_DISMISSED_AT_KEY,
  applyUpdate,
  isIosSafariNow,
  isStandaloneNow,
  isTextEntryElement,
  registerServiceWorker,
  shouldShowInstallGuide,
  type TextEntryLike,
} from '../pwa';
import './pwa-prompts.css';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface ServiceWorkerMessage {
  type?: unknown;
  agentId?: unknown;
  panelId?: unknown;
}

const PHONE_QUERY = '(max-width: 959px)';

function readDismissedAt(): number | null {
  try {
    const saved = window.localStorage.getItem(INSTALL_DISMISSED_AT_KEY);
    return saved === null ? null : Number(saved);
  } catch {
    return null;
  }
}

function rememberDismissal(at: number): void {
  try {
    window.localStorage.setItem(INSTALL_DISMISSED_AT_KEY, String(at));
  } catch {
    // Private mode or a full quota: the guide simply may return next visit.
  }
}

function useMediaMatch(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function RefreshGlyph() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 12a8 8 0 1 1-2.34-5.66" />
    <path d="M20 4v5h-5" />
  </svg>;
}

function InstallGlyph() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 4v10" />
    <path d="m8.5 10.5 3.5 3.5 3.5-3.5" />
    <path d="M5 19h14" />
  </svg>;
}

function CloseGlyph() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
    <path d="m6 6 12 12M18 6 6 18" />
  </svg>;
}

/**
 * Bottom-of-screen prompts for the two moments the shell needs a human:
 * a waiting service worker (reload when convenient) and the install guide.
 * Neither ever reloads or navigates on its own.
 */
export function PwaPrompts() {
  const phone = useMediaMatch(PHONE_QUERY);
  const displayModeStandalone = useMediaMatch('(display-mode: standalone)');
  const [standalone, setStandalone] = useState(isStandaloneNow);
  const [iosSafari] = useState(isIosSafariNow);
  const [dismissedAt, setDismissedAt] = useState<number | null>(() => (
    typeof window === 'undefined' ? null : readDismissedAt()
  ));
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [updateWorker, setUpdateWorker] = useState<ServiceWorker | null>(null);
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    let frame = 0;
    const sync = () => {
      cancelAnimationFrame(frame);
      // Defer to the next frame so a focusout -> focusin handoff between two
      // fields does not briefly reveal the prompt.
      frame = requestAnimationFrame(() => {
        setTyping(isTextEntryElement(document.activeElement as TextEntryLike | null));
      });
    };
    document.addEventListener('focusin', sync);
    document.addEventListener('focusout', sync);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('focusin', sync);
      document.removeEventListener('focusout', sync);
    };
  }, []);

  useEffect(() => {
    if (displayModeStandalone) setStandalone(true);
  }, [displayModeStandalone]);

  useEffect(() => {
    const installed = () => setStandalone(true);
    window.addEventListener('appinstalled', installed);
    return () => window.removeEventListener('appinstalled', installed);
  }, []);

  useEffect(() => {
    const capture = (event: Event) => {
      // Chromium only shows its own mini-infobar when this is not prevented;
      // the guide below uses the event later for a deliberate install button.
      event.preventDefault();
      setInstallEvent(event as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', capture);
    return () => window.removeEventListener('beforeinstallprompt', capture);
  }, []);

  useEffect(() => {
    let active = true;
    void registerServiceWorker({
      onUpdate: worker => { if (active) setUpdateWorker(worker); },
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!updateWorker || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    // Another tab can activate the waiting worker first. This page must drop its
    // now-stale banner without reloading itself; applyUpdate also handles a click
    // that races the activation.
    const onChange = () => setUpdateWorker(current => (current === updateWorker ? null : current));
    navigator.serviceWorker.addEventListener('controllerchange', onChange);
    return () => navigator.serviceWorker.removeEventListener('controllerchange', onChange);
  }, [updateWorker]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as ServiceWorkerMessage | null;
      if (!data || typeof data !== 'object') return;
      // The push client owns resubscription; this prompt layer ignores it.
      if (data.type === 'better-herdr:push-resubscribe') return;
      if (data.type !== 'better-herdr:open-agent') return;
      window.dispatchEvent(new CustomEvent('better-herdr:open-agent', {
        detail: { agentId: data.agentId, panelId: data.panelId },
      }));
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);

  const dismissInstall = useCallback(() => {
    const now = Date.now();
    rememberDismissal(now);
    setDismissedAt(now);
  }, []);

  const install = useCallback(async () => {
    const promptEvent = installEvent;
    setInstallEvent(null);
    if (!promptEvent) return;
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome !== 'accepted') dismissInstall();
    } catch {
      dismissInstall();
    }
  }, [dismissInstall, installEvent]);

  const reload = useCallback(() => {
    if (updateWorker) applyUpdate(updateWorker);
  }, [updateWorker]);

  const installKind = iosSafari ? 'ios' : installEvent ? 'prompt' : null;
  // iPadOS keeps the desktop layout in landscape but still installs through
  // the Share sheet, so iOS Safari counts as mobile for this one prompt.
  const mobile = phone || iosSafari;
  const showInstall = installKind !== null && shouldShowInstallGuide({
    mobile,
    standalone,
    dismissedAt,
    now: Date.now(),
  });

  // Both prompts are fixed above the safe area; while a field has focus the
  // software keyboard owns that space, so wait rather than cover send/stop.
  if (typing || (!updateWorker && !showInstall)) return null;

  return <div className="pwa-prompts" role="region" aria-label="应用提示">
    {updateWorker && <div className="pwa-prompt" role="status">
      <span className="pwa-prompt-icon is-update"><RefreshGlyph /></span>
      <div className="pwa-prompt-copy">
        <strong>工作台有新版本</strong>
        <span>准备好后重新加载，即可使用最新版本。</span>
      </div>
      <div className="pwa-prompt-actions">
        <button type="button" className="pwa-prompt-action" onClick={reload}>重新加载</button>
        <button type="button" className="pwa-prompt-close" aria-label="关闭新版本提示" onClick={() => setUpdateWorker(null)}><CloseGlyph /></button>
      </div>
    </div>}
    {showInstall && <div className="pwa-prompt">
      <span className="pwa-prompt-icon is-install"><InstallGlyph /></span>
      <div className="pwa-prompt-copy">
        <strong>{installKind === 'ios' ? '把工作台添加到主屏幕' : '安装工作台'}</strong>
        <span>{installKind === 'ios' ? '使用 Safari 的「分享 → 添加到主屏幕」。' : '像 App 一样全屏打开，随时回到工作台。'}</span>
      </div>
      <div className="pwa-prompt-actions">
        {installKind === 'prompt' && <button type="button" className="pwa-prompt-action" onClick={() => void install()}>安装</button>}
        <button type="button" className="pwa-prompt-close" aria-label="关闭安装提示" onClick={dismissInstall}><CloseGlyph /></button>
      </div>
    </div>}
  </div>;
}
