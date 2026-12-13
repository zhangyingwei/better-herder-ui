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
import { TerminalKeyBar } from './TerminalKeyBar';
import { dispatchTerminalKey } from '../terminal-keys';
import type { TerminalScrollState } from '../../shared/terminal-scroll';
import { TerminalScrollQueue } from '../terminal-scroll-queue';
import { installTerminalGeometryAccess } from './terminal-geometry';
import { installTerminalGestures } from './terminal-gestures';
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

export function TerminalPaneView({ pane, mobile, back, label }: {
  pane: Pick<TerminalPane, 'id'>;
  mobile: boolean;
  /** An Agent's CLI sits inside a conversation; this pill returns to the transcript. */
  back?: { label: string; onBack: () => void };
  label?: string;
}) {
  const [engine, setEngine] = useState<EngineState>('loading');
  const [engineError, setEngineError] = useState('');
  const [ticket, setTicket] = useState('');
  const [ticketError, setTicketError] = useState('');
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [scrollAttempt, setScrollAttempt] = useState(0);
  const [scrollIssue, setScrollIssue] = useState<{ text: string; error: boolean }>();
  const stageRef = useRef<HTMLDivElement>(null);
  // The overlay counts output frames that actually reached this pane. Ghostty's
  // render loop runs every rAF tick (120 on a ProMotion display) even with no
  // new content, so its own frame callback would overstate the update rate.
  const fpsRef = useRef<HTMLSpanElement>(null);
  // The engine initialises once per attempt. A breakpoint change may load the
  // other layout's fonts, but must not tear the terminal (and its WebSocket) down.
  const mobileRef = useRef(mobile);
  mobileRef.current = mobile;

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

  // Herdr owns history; the mirror's local buffer is only a screen replay.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let active = true;
    let ready = false;
    let state: TerminalScrollState | undefined;
    let position = { column: 1, row: 1 };
    const path = `/api/panes/${encodeURIComponent(pane.id)}/terminal-scroll`;
    setScrollIssue(undefined);

    const showState = (value: TerminalScrollState) => {
      state = value;
      setScrollIssue(value.mode === 'unavailable'
        ? { text: value.message || '当前没有可滚动的历史内容。', error: false }
        : undefined);
      if (value.mode === 'unavailable') gestures.cancel();
      else if (value.mode === 'history') {
        if (value.offsetFromBottom === 0) gestures.stopAtBoundary(1);
        if (value.offsetFromBottom === value.maxOffsetFromBottom) gestures.stopAtBoundary(-1);
      }
    };
    const showError = (error: unknown) => {
      ready = false;
      gestures.cancel();
      setScrollIssue({ text: userErrorText(error), error: true });
    };
    const queue = new TerminalScrollQueue<TerminalScrollState>({
      send: lines => api<TerminalScrollState>(path, {
        method: 'POST', body: JSON.stringify({ lines, ...position }), timeoutMs: 8000,
      }),
      onState: showState,
      onError: showError,
    });
    const gestures = installTerminalGestures(stage, {
      scroll: (lines, cell) => {
        if (!ready) return;
        position = cell;
        // Re-read capability on new movement even after an empty-history state:
        // a shell may have produced history since the preceding request.
        queue.enqueue(lines);
      },
      cancelPending: direction => queue.cancelPending(direction),
      viewportRows: () => state?.viewportRows ?? 0,
    });
    void api<TerminalScrollState>(path, { timeoutMs: 8000 }).then(value => {
      if (!active) return;
      ready = true;
      showState(value);
    }).catch(error => { if (active) showError(error); });
    return () => {
      active = false;
      queue.dispose();
      gestures.dispose();
    };
  }, [pane.id, attempt, scrollAttempt]);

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
    const phone = mobileRef.current;
    const fonts = typeof document !== 'undefined' && document.fonts
      ? Promise.all([
        document.fonts.load('14px "Maple Mono Terminal"'),
        document.fonts.load('14px "Symbols Nerd Font Mono"'),
        phone ? Promise.resolve() : Promise.all([
          document.fonts.load('14px "MiSans Terminal"', TERMINAL_CJK_SAMPLE),
          document.fonts.load('14px "MiSans Terminal Bold"', TERMINAL_CJK_SAMPLE),
        ]),
        document.fonts.ready,
      ]).catch(() => undefined)
      : Promise.resolve();
    void Promise.all([import('@gkoreli/ghostty-vt-js/browser-terminal').then(module => {
      installTerminalImeAnchor(module.Terminal);
      installTerminalGeometryAccess(module.Terminal);
      return module.init();
    }), fonts])
      .then(() => { if (active) setEngine('ready'); })
      .catch(error => {
        if (!active) return;
        setEngine('error');
        setEngineError(error instanceof Error ? error.message : String(error));
      });
    return () => { active = false; releaseSupersampling(); };
  }, [attempt]);

  // The new layout's face may arrive after the glyph atlas is painted; Ghostty
  // cannot hot-swap it, so the switch takes effect the next time the terminal
  // opens. Never trade the connection for a font.
  useEffect(() => {
    if (mobile || typeof document === 'undefined' || !document.fonts) return;
    void Promise.all([
      document.fonts.load('14px "MiSans Terminal"', TERMINAL_CJK_SAMPLE),
      document.fonts.load('14px "MiSans Terminal Bold"', TERMINAL_CJK_SAMPLE),
    ]).catch(() => undefined);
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

  return <div className="terminal-pane" role="region" aria-label={label || '终端分屏'} data-tab-swipe="ignore" data-edge-swipe="ignore">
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
            // Full mirror frames are not PTY history. Herdr owns the scrollback.
            scrollback: 0,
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
      {!notice && scrollIssue && <div className="terminal-pane-notice"><InlineNotice tone={scrollIssue.error ? 'error' : 'info'} retry={() => setScrollAttempt(value => value + 1)}>{scrollIssue.text}</InlineNotice></div>}
      <span className="terminal-pane-fps" ref={fpsRef} title="终端输出帧率">out -- fps</span>
    </div>
    {/* The phone keyboard cannot send Esc, arrows or control chords; the bar
        sits above it and sends the same keydown a hardware keyboard would. */}
    {mobile && <TerminalKeyBar
      disabled={engine !== 'ready' || !ticket || Boolean(failure)}
      onKey={(spec, modifiers) => { dispatchTerminalKey(stageRef.current, spec, modifiers); }}
    />}
  </div>;
}
