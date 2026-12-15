import { useEffect, useRef, useState } from 'react';
import type { TerminalPane } from '../../shared/types';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import { takeTerminalFrames } from '../terminal-frame-meter';
import { InlineNotice } from './Notices';
import { Icon } from '../ui';
import { installTerminalCjkFont, installTerminalSupersampling } from './terminal-cjk-font';
import { TERMINAL_CJK_SAMPLE } from './terminal-cjk-sample';
import { TerminalKeyBar } from './TerminalKeyBar';
import { dispatchTerminalKey } from '../terminal-keys';
import type { TerminalScrollState } from '../../shared/terminal-scroll';
import type { TerminalCapabilities } from '../../shared/terminal-pane';
import { TerminalScrollQueue } from '../terminal-scroll-queue';
import { installTerminalGestures } from './terminal-gestures';
import { TerminalHost, type TerminalHostController } from './TerminalHost';
import { canUseTerminalWorker } from '../terminal-worker/host';
import './terminal-pane.css';

/**
 * A plain Herdr terminal pane, shown as a real interactive terminal.
 *
 * The browser side is Ghostty's VT engine compiled to WASM, hosted either in a
 * Worker with an OffscreenCanvas (preferred) or on the main thread. The server
 * holds one `herdr terminal session control` per pane and translates its frames
 * to the session protocol this component speaks; see server/terminal-sessions.ts.
 */
type EngineState = 'loading' | 'ready' | 'error';

/** Mint one short-lived terminal ticket: the initial mount and every reconnect share it. */
function mintTerminalTicket(paneId: string): Promise<string> {
  return api<{ ticket: string }>(`/api/panes/${encodeURIComponent(paneId)}/terminal-ticket`, {
    method: 'POST',
    body: '{}',
  }).then(result => result.ticket);
}

export function TerminalPaneView({ pane, mobile, back, label, onReadyController }: {
  pane: Pick<TerminalPane, 'id'>;
  mobile: boolean;
  /** An Agent's CLI sits inside a conversation; this pill returns to the transcript. */
  back?: { label: string; onBack: () => void };
  label?: string;
  /** Integration/diagnostic seam: the live engine handle once the host mounts. */
  onReadyController?: (controller: TerminalHostController) => void;
}) {
  const [engine, setEngine] = useState<EngineState>('loading');
  const [engineError, setEngineError] = useState('');
  const [hostReady, setHostReady] = useState(false);
  const [ticket, setTicket] = useState('');
  const [ticketError, setTicketError] = useState('');
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [scrollAttempt, setScrollAttempt] = useState(0);
  const [scrollIssue, setScrollIssue] = useState<{ text: string; error: boolean }>();
  const stageRef = useRef<HTMLDivElement>(null);
  // The overlay counts output frames that actually reached this pane. The
  // render loop runs every rAF tick (120 on a ProMotion display) even with no
  // new content, so the engines report frames explicitly instead.
  const fpsRef = useRef<HTMLSpanElement>(null);
  // The engine initialises once per attempt. A breakpoint change may load the
  // other layout's fonts, but must not tear the terminal (and its WebSocket) down.
  const mobileRef = useRef(mobile);
  mobileRef.current = mobile;
  // The scroll channel is chosen once the socket says what the server supports;
  // these refs bridge the host's callbacks to the live effect instance.
  const controllerRef = useRef<TerminalHostController | null>(null);
  const attachedRef = useRef<((capabilities?: TerminalCapabilities) => void) | undefined>(undefined);
  const scrollStateRef = useRef<((state: TerminalScrollState) => void) | undefined>(undefined);
  const scrollErrorRef = useRef<((message: string) => void) | undefined>(undefined);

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
  // The server decides the channel: `wsScroll` keeps gestures on the open
  // terminal socket (zero HTTP), otherwise this falls back to the original
  // `GET|POST /api/panes/:id/terminal-scroll` contract.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let active = true;
    let channel: 'none' | 'ws' | 'http' = 'none';
    let ready = false;
    let state: TerminalScrollState | undefined;
    let position = { column: 1, row: 1 };
    let capabilityRead = false;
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
      send: lines => channel === 'ws'
        ? (controllerRef.current?.sendScroll({ lines, ...position }) ?? Promise.reject(new Error('终端尚未就绪。')))
        : api<TerminalScrollState>(path, {
          method: 'POST', body: JSON.stringify({ lines, ...position }), timeoutMs: 8000,
        }),
      // Only the ws application channel pipelines gestures; history and HTTP
      // stay strictly one request at a time.
      maxInFlight: () => (channel === 'ws' && state?.mode === 'application' ? 6 : 1),
      coalesceMs: () => (channel === 'ws' && state?.mode === 'application' ? 20 : 0),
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

    const readHttpCapability = () => {
      if (!active || capabilityRead) return;
      capabilityRead = true;
      ready = false;
      void api<TerminalScrollState>(path, { timeoutMs: 8000 }).then(value => {
        if (!active) return;
        ready = true;
        queue.resume();
        showState(value);
      }).catch(error => { if (active) showError(error); });
    };
    const applyCapabilities = (capabilities?: TerminalCapabilities) => {
      if (!active) return;
      if (capabilities?.wsScroll === true) {
        channel = 'ws';
        queue.resume();
        // `attached` is followed by the server's initial `scroll_state`, which
        // is what flips `ready`; no HTTP probe is sent in this channel.
        return;
      }
      channel = 'http';
      readHttpCapability();
    };
    const syncSocketScroll = (): boolean => {
      const controller = controllerRef.current;
      if (!controller?.attached || !controller.wsScrollSupported) return false;
      channel = 'ws';
      // Not ready until this explicit sync answers: a failed queue must not be
      // revived by a late directed reply.
      ready = false;
      void controller.syncScroll()
        .then(value => {
          if (!active || channel !== 'ws') return;
          ready = true;
          queue.resume();
          showState(value);
        })
        .catch(error => { if (active && channel === 'ws') showError(error); });
      return true;
    };

    attachedRef.current = applyCapabilities;
    // Only the server's unsolicited push (no request id) reaches this ref;
    // directed replies are consumed by the sendScroll/syncScroll promise.
    scrollStateRef.current = value => {
      if (channel !== 'ws') return;
      ready = true;
      queue.resume();
      showState(value);
    };
    scrollErrorRef.current = message => {
      if (channel !== 'ws') return;
      showError(new Error(message));
    };

    // A retry re-runs this effect with the socket already attached: the attach
    // push is gone, so ask for the current state explicitly (WS) or re-read the
    // HTTP capability contract.
    if (controllerRef.current?.attached && !syncSocketScroll()) applyCapabilities({ wsScroll: false });

    return () => {
      active = false;
      attachedRef.current = undefined;
      scrollStateRef.current = undefined;
      scrollErrorRef.current = undefined;
      queue.dispose();
      gestures.dispose();
    };
  }, [pane.id, attempt, scrollAttempt]);

  // The glyph atlas is filled on first paint. The main-thread renderer cannot
  // hot-swap it, so its Nerd Font and MiSans slices must load before the engine
  // starts. The worker renderer loads fonts itself and can start immediately,
  // overlapping Maple Mono, WASM compilation and the WebSocket handshake.
  useEffect(() => {
    let active = true;
    setEngine('loading');
    setEngineError('');
    setHostReady(false);
    installTerminalCjkFont();
    // 14px CJK on a 1x display is rasterized at 1x; thin strokes look jagged.
    // Supersample the canvas at 2x and let the compositor downscale it. Retina
    // displays already have a ratio >= 2 and are unchanged.
    const releaseSupersampling = installTerminalSupersampling();
    const phone = mobileRef.current;
    const worker = canUseTerminalWorker();
    if (worker) {
      // Background only: the worker fetches the slices and glyphs it needs, and
      // the host's own onReady drives the loading overlay.
      if (typeof document !== 'undefined') {
        void document.fonts?.load('14px "Maple Mono Terminal"').catch(() => undefined);
      }
      setEngine('ready');
    } else {
      // The desktop fallback rasterizes CJK on the main thread, so its MiSans
      // slices must be ready before the first paint. "MiSans Terminal" is 250
      // and its Bold alias is 450: Canvas's grayscale antialiasing looks
      // heavier than DOM text at the transcript's 400/600, and the renderer's
      // `bold` (700) is too heavy at 14px. Phones keep the native PingFang
      // face and never pay for the MiSans download.
      const needsMainThreadCjk = !phone;
      const fonts = typeof document !== 'undefined' && document.fonts
        ? Promise.all([
          document.fonts.load('14px "Maple Mono Terminal"'),
          document.fonts.load('14px "Symbols Nerd Font Mono"'),
          needsMainThreadCjk ? Promise.all([
            document.fonts.load('14px "MiSans Terminal"', TERMINAL_CJK_SAMPLE),
            document.fonts.load('14px "MiSans Terminal Bold"', TERMINAL_CJK_SAMPLE),
          ]) : Promise.resolve(),
          document.fonts.ready,
        ]).catch(() => undefined)
        : Promise.resolve();
      void fonts
        .then(() => { if (active) setEngine('ready'); })
        .catch(error => {
          if (!active) return;
          setEngine('error');
          setEngineError(error instanceof Error ? error.message : String(error));
        });
    }
    return () => { active = false; releaseSupersampling(); };
  }, [attempt]);

  // The new layout's face may arrive after the glyph atlas is painted; the
  // engine cannot hot-swap it, so the switch takes effect the next time the
  // terminal opens. Never trade the connection for a font.
  useEffect(() => {
    // Worker panes load CJK slices per glyph; only the main-thread renderer
    // needs the full desktop warm-up (and TerminalHost does it when it degrades).
    if (mobile || canUseTerminalWorker() || typeof document === 'undefined' || !document.fonts) return;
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
    void mintTerminalTicket(pane.id)
      .then(next => { if (active) setTicket(next); })
      .catch(error => { if (active) setTicketError(userErrorText(error)); });
    return () => { active = false; };
  }, [pane.id, attempt]);

  // A different pane is a different terminal: show its loading state until the
  // new host reports ready instead of inheriting the previous pane's overlay.
  useEffect(() => {
    setHostReady(false);
  }, [pane.id]);

  const retry = () => setAttempt(value => value + 1);
  const url = ticket ? `/api/panes/${encodeURIComponent(pane.id)}/terminal?ticket=${encodeURIComponent(ticket)}` : '';
  const resolveUrl = async () => {
    const nextTicket = await mintTerminalTicket(pane.id);
    return `/api/panes/${encodeURIComponent(pane.id)}/terminal?ticket=${encodeURIComponent(nextTicket)}`;
  };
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
  const loading = !notice && (engine === 'loading' || (engine === 'ready' && Boolean(ticket) && !hostReady));

  return <div className="terminal-pane" role="region" aria-label={label || '终端分屏'} data-tab-swipe="ignore" data-edge-swipe="ignore">
    <div className="terminal-pane-stage" ref={stageRef}>
      {back && <button type="button" className="terminal-pane-back" onClick={back.onBack}><Icon name="back" size={12} />{back.label}</button>}
      {engine === 'ready' && ticket && <TerminalHost
        key={`${pane.id}:${attempt}`}
        sessionId={pane.id}
        url={url}
        resolveUrl={resolveUrl}
        className="terminal-pane-host"
        mobile={mobile}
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
        onReadyController={controller => {
          controllerRef.current = controller;
          onReadyController?.(controller);
        }}
        onReady={() => setHostReady(true)}
        onAttached={capabilities => attachedRef.current?.(capabilities)}
        onScrollState={value => scrollStateRef.current?.(value)}
        onScrollError={message => scrollErrorRef.current?.(message)}
        onError={message => setFailure(message || '终端连接失败。')}
        onExit={code => setFailure(code === null ? '终端已退出。' : `终端已退出（${code}）。`)}
      />}
      {loading && <div className="terminal-pane-loading"><InlineNotice tone="info" loading>正在加载 Ghostty 终端…</InlineNotice></div>}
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
