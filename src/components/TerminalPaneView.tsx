import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { TerminalPane } from '../../shared/types';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import { takeTerminalFrames } from '../terminal-frame-meter';
import { InlineNotice } from './Notices';
import { Icon } from '../ui';
import { installTerminalCjkFont, installTerminalSupersampling } from './terminal-cjk-font';
import { installTerminalImeAnchor } from './terminal-ime';
import { TERMINAL_CJK_SAMPLE } from './terminal-cjk-sample';
import './terminal-pane.css';

/**
 * A plain Herdr terminal pane, shown as a real interactive terminal.
 *
 * The browser side is Ghostty's VT engine compiled to WASM. The server holds
 * one `herdr terminal session control` per pane and translates its frames to
 * the session protocol this component speaks; see server/terminal-sessions.ts.
 */
const GhosttyTerminal = lazy(() => import('@gkoreli/ghostty-vt-js/react').then(module => ({ default: module.GhosttyTerminal })));

type EngineState = 'loading' | 'ready' | 'error';

export function TerminalPaneView({ pane, mobile, back, label, scrollWithKeys }: {
  pane: Pick<TerminalPane, 'id'>;
  mobile: boolean;
  /** An Agent's CLI sits inside a conversation; this pill returns to the transcript. */
  back?: { label: string; onBack: () => void };
  label?: string;
  /**
   * The Agent TUIs draw with absolute cursor moves in the normal screen, so
   * their viewport never grows terminal scrollback. They do understand
   * PageUp/PageDown, so the wheel and a phone swipe are translated to those
   * keys instead of moving an empty buffer. Plain terminals keep the engine's
   * own scrollback and wheel scrolling.
   */
  scrollWithKeys?: boolean;
}) {
  const [engine, setEngine] = useState<EngineState>('loading');
  const [engineError, setEngineError] = useState('');
  const [ticket, setTicket] = useState('');
  const [ticketError, setTicketError] = useState('');
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  // The overlay counts output frames that actually reached this pane. Ghostty's
  // render loop runs every rAF tick (120 on a ProMotion display) even with no
  // new content, so its own frame callback would overstate the update rate.
  const fpsRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let sampleAt = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const frames = takeTerminalFrames(pane.id);
      const elapsed = Math.max(1, now - sampleAt);
      const fps = Math.round((frames * 1000) / elapsed);
      const label = fpsRef.current;
      if (label) {
        label.textContent = `out ${fps} fps`;
        label.title = `终端输出帧率：空闲为 0；敲字时等于按键速率；连续输出时可见链路上限`;
      }
      sampleAt = now;
    }, 500);
    return () => window.clearInterval(timer);
  }, [pane.id]);

  // Phones have no wheel event, and an Agent TUI keeps its scroll in its own
  // model instead of terminal scrollback. Translate a vertical swipe (and the
  // desktop wheel for that view) into the keys the TUI already understands;
  // a plain terminal turns the swipe into a wheel so Ghostty scrolls its
  // scrollback. The listener sits on the stage, before Ghostty's host handler.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const host = () => stage.querySelector<HTMLElement>('.terminal-pane-host');
    const pageKey = (key: 'PageUp' | 'PageDown') => {
      const target = host();
      if (!target) return;
      (target.querySelector('textarea') ?? target).dispatchEvent(new KeyboardEvent('keydown', {
        key, code: key, bubbles: true, cancelable: true,
      }));
    };
    const wheelStep = 100;
    const touchStep = 120;
    let wheelAccumulator = 0;
    let touchAccumulator = 0;
    let tracking = false;
    let scrolled = false;
    let lastX = 0;
    let lastY = 0;
    const onWheel = (event: WheelEvent) => {
      if (!scrollWithKeys || event.ctrlKey) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const delta = event.deltaY * unit;
      if (!delta) return;
      event.preventDefault();
      event.stopPropagation();
      wheelAccumulator += delta;
      let sent = 0;
      while (Math.abs(wheelAccumulator) >= wheelStep && sent < 3) {
        pageKey(wheelAccumulator < 0 ? 'PageUp' : 'PageDown');
        wheelAccumulator -= Math.sign(wheelAccumulator) * wheelStep;
        sent += 1;
      }
      if (sent >= 3) wheelAccumulator = 0;
    };
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) { tracking = false; return; }
      const touch = event.touches[0]!;
      lastX = touch.clientX; lastY = touch.clientY;
      touchAccumulator = 0;
      scrolled = false;
      tracking = true;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!tracking || event.touches.length !== 1) return;
      const touch = event.touches[0]!;
      const dy = lastY - touch.clientY;
      const dx = lastX - touch.clientX;
      // Keep taps working: only a deliberate vertical drag becomes a scroll.
      if (Math.abs(dy) < 8) return;
      // A horizontal drag belongs to the pane swipe, not to scrolling.
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 8) {
        lastX = touch.clientX; lastY = touch.clientY;
        return;
      }
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
      scrolled = true;
      lastX = touch.clientX; lastY = touch.clientY;
      const target = host();
      if (!target) return;
      if (scrollWithKeys) {
        touchAccumulator += dy;
        let sent = 0;
        while (Math.abs(touchAccumulator) >= touchStep && sent < 2) {
          pageKey(touchAccumulator > 0 ? 'PageDown' : 'PageUp');
          touchAccumulator -= Math.sign(touchAccumulator) * touchStep;
          sent += 1;
        }
        if (sent >= 2) touchAccumulator = 0;
      } else {
        target.dispatchEvent(new WheelEvent('wheel', {
          deltaY: dy, deltaMode: WheelEvent.DOM_DELTA_PIXEL,
          bubbles: true, cancelable: true, clientX: touch.clientX, clientY: touch.clientY,
        }));
      }
    };
    // A swipe must not end as a synthetic click on a terminal link.
    const onTouchEnd = (event: TouchEvent) => {
      if (scrolled && event.cancelable) event.preventDefault();
      tracking = false;
      touchAccumulator = 0;
      scrolled = false;
    };
    stage.addEventListener('wheel', onWheel, { passive: false, capture: true });
    stage.addEventListener('touchstart', onTouchStart, { passive: true });
    stage.addEventListener('touchmove', onTouchMove, { passive: false });
    stage.addEventListener('touchend', onTouchEnd, { passive: false });
    stage.addEventListener('touchcancel', onTouchEnd, { passive: true });
    return () => {
      stage.removeEventListener('wheel', onWheel, { capture: true });
      stage.removeEventListener('touchstart', onTouchStart);
      stage.removeEventListener('touchmove', onTouchMove);
      stage.removeEventListener('touchend', onTouchEnd);
      stage.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [pane.id, scrollWithKeys]);

  // The WASM is one static file; preflight it here so a missing asset is a
  // sentence in the pane instead of an unhandled rejection inside the widget.
  useEffect(() => {
    let active = true;
    setEngine('loading');
    setEngineError('');
    // The glyph atlas is filled on first paint. A Nerd Font that arrives later
    // would leave permanent tofu in the atlas, so load it before init/mount.
    // MiSans is sliced by unicode-range for the DOM; Canvas does not ask the
    // CSS slices for text on its own, so warm every slice a GB2312 character
    // can reach before the terminal paints. "MiSans Terminal" is 250 and its
    // Bold alias is 450: Canvas's grayscale antialiasing looks heavier than
    // DOM text at the transcript's 400/600, and the renderer's `bold` (700) is
    // too heavy at 14px. Phones keep the native PingFang face and never pay
    // for the MiSans download.
    installTerminalCjkFont();
    // 14px CJK on a 1x display is rasterized at 1x; thin strokes look jagged.
    // Supersample the canvas at 2x and let the compositor downscale it. Retina
    // displays already have a ratio >= 2 and are unchanged.
    const releaseSupersampling = installTerminalSupersampling();
    const fonts = typeof document !== 'undefined' && document.fonts
      ? Promise.all([
        document.fonts.load('14px "Maple Mono Terminal"'),
        document.fonts.load('14px "Symbols Nerd Font Mono"'),
        mobile ? Promise.resolve() : Promise.all([
          document.fonts.load('14px "MiSans Terminal"', TERMINAL_CJK_SAMPLE),
          document.fonts.load('14px "MiSans Terminal Bold"', TERMINAL_CJK_SAMPLE),
        ]),
        document.fonts.ready,
      ]).catch(() => undefined)
      : Promise.resolve();
    void Promise.all([import('@gkoreli/ghostty-vt-js/browser-terminal').then(module => {
      installTerminalImeAnchor(module.Terminal);
      return module.init();
    }), fonts])
      .then(() => { if (active) setEngine('ready'); })
      .catch(error => {
        if (!active) return;
        setEngine('error');
        setEngineError(error instanceof Error ? error.message : String(error));
      });
    return () => { active = false; releaseSupersampling(); };
  }, [attempt, mobile]);

  useEffect(() => {
    let active = true;
    setTicket('');
    setTicketError('');
    setFailure('');
    void api<{ ticket: string }>(`/api/panes/${encodeURIComponent(pane.id)}/terminal-ticket`, { method: 'POST', body: '{}' })
      .then(result => { if (active) setTicket(result.ticket); })
      .catch(error => { if (active) setTicketError(userErrorText(error)); });
    return () => { active = false; };
  }, [pane.id, attempt]);

  const retry = () => setAttempt(value => value + 1);
  const url = ticket ? `/api/panes/${encodeURIComponent(pane.id)}/terminal?ticket=${encodeURIComponent(ticket)}` : '';
  // The terminal's Latin cells are Maple Mono; Chinese must fall through to
  // the transcript's own family (MiSans on desktop, PingFang on phones) instead
  // of Maple's CJK, so both panes share one Chinese typeface. MiSans Terminal
  // is the same MiSans slices with Canvas-calibrated weights (250 normal, 450
  // bold through the fillText patch).
  const cjkFallback = mobile ? '"PingFang SC"' : '"MiSans Terminal", "MiSans VF", "PingFang SC"';
  const notice = ticketError
    ? { text: ticketError, retry: true }
    : engine === 'error'
      ? { text: engineError || 'Ghostty 终端加载失败。', retry: true }
      : failure
        ? { text: failure, retry: true }
        : undefined;

  return <div className="terminal-pane" role="region" aria-label={label || '终端分屏'}>
    <div className="terminal-pane-stage" ref={stageRef}>
      {back && <button type="button" className="terminal-pane-back" onClick={back.onBack}><Icon name="back" size={12} />{back.label}</button>}
      {engine === 'ready' && ticket && <Suspense fallback={<div className="terminal-pane-loading"><InlineNotice tone="info" loading>正在加载 Ghostty 终端…</InlineNotice></div>}>
        <GhosttyTerminal
          key={`${pane.id}:${attempt}`}
          sessionId={pane.id}
          url={url}
          className="terminal-pane-host"
          reconnectDelayMs={1500}
          options={{
            // Maple Mono is the terminal's Latin face. Its @font-face stops
            // before CJK (see terminal-pane.css); terminal-cjk-font.ts gives
            // CJK cells a single-family MiSans draw (250 normal / 450 bold)
            // so WebKit cannot fall through to PingFang and bold never asks
            // for 700. Symbols covers only Nerd Font PUA.
            fontFamily: `"Maple Mono Terminal", "Symbols Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, ${cjkFallback}, "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Apple Color Emoji", "Segoe UI Emoji", monospace`,
            // 14px matches the transcript's monospace on both layouts. Phones
            // get a touch more leading and padding for CJK without losing a
            // column; 1.3 keeps the TUI's box glyphs connected on desktop.
            fontSize: 14,
            lineHeight: mobile ? 1.34 : 1.3,
            padding: mobile ? 9 : 8,
            cursorBlink: true,
            // Keep enough history for the wheel/trackpad to move through a
            // normal-screen TUI. 0 made every gesture a no-op.
            scrollback: 5000,
            // The workbench is a warm light surface, so the terminal keeps the
            // paper background instead of introducing a second dark theme.
            // ANSI colours follow GitHub Light: its red/green/blue stay
            // distinguishable on a light background, while the "bright" set is
            // darker rather than lighter so emphasis text does not wash out.
            // Body contrast is 15.1:1; the lowest palette pair is 4.7:1.
            theme: {
              background: '#fafaf7',
              foreground: '#1f2328',
              cursor: '#0969da',
              cursorAccent: '#fafaf7',
              selectionBackground: '#d9e6f7',
              selectionForeground: '#1f2328',
              black: '#1f2328',
              red: '#cf222e',
              green: '#116329',
              yellow: '#9a6700',
              blue: '#0969da',
              magenta: '#8250df',
              cyan: '#1b7c83',
              white: '#646c76',
              brightBlack: '#57606a',
              brightRed: '#a40e26',
              brightGreen: '#0a4a1f',
              brightYellow: '#7d4e00',
              brightBlue: '#0550ae',
              brightMagenta: '#6639ba',
              brightCyan: '#0f5f66',
              brightWhite: '#1f2328',
            },
          }}
          onError={message => setFailure(message || '终端连接失败。')}
          onExit={code => setFailure(code === null ? '终端已退出。' : `终端已退出（${code}）。`)}
        />
      </Suspense>}
      {engine === 'loading' && <div className="terminal-pane-loading"><InlineNotice tone="info" loading>正在加载 Ghostty 终端…</InlineNotice></div>}
      {engine === 'ready' && !ticket && !ticketError && <div className="terminal-pane-loading"><InlineNotice tone="info" loading>正在连接终端…</InlineNotice></div>}
      {notice && <div className="terminal-pane-notice"><InlineNotice tone="error" retry={notice.retry ? retry : undefined}>{notice.text}</InlineNotice></div>}
      <span className="terminal-pane-fps" ref={fpsRef} title="终端输出帧率">out -- fps</span>
    </div>
  </div>;
}
