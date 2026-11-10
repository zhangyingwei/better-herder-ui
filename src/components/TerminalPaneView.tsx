import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { TerminalPane } from '../../shared/types';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import { takeTerminalFrames } from '../terminal-frame-meter';
import { Icon } from '../ui';
import { InlineNotice } from './Notices';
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

export function TerminalPaneView({ pane, mobile }: { pane: TerminalPane; mobile: boolean }) {
  const [engine, setEngine] = useState<EngineState>('loading');
  const [engineError, setEngineError] = useState('');
  const [ticket, setTicket] = useState('');
  const [ticketError, setTicketError] = useState('');
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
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

  // The WASM is one static file; preflight it here so a missing asset is a
  // sentence in the pane instead of an unhandled rejection inside the widget.
  useEffect(() => {
    let active = true;
    setEngine('loading');
    setEngineError('');
    // The glyph atlas is filled on first paint. A Nerd Font that arrives later
    // would leave permanent tofu in the atlas, so load it before init/mount.
    const fonts = typeof document !== 'undefined' && document.fonts
      ? Promise.all([document.fonts.load('13px "Symbols Nerd Font Mono"'), document.fonts.load('11px "Symbols Nerd Font Mono"'), document.fonts.ready]).catch(() => undefined)
      : Promise.resolve();
    void Promise.all([import('@gkoreli/ghostty-vt-js/browser-terminal').then(module => module.init()), fonts])
      .then(() => { if (active) setEngine('ready'); })
      .catch(error => {
        if (!active) return;
        setEngine('error');
        setEngineError(error instanceof Error ? error.message : String(error));
      });
    return () => { active = false; };
  }, [attempt]);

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
  const title = pane.title || '终端';
  const notice = ticketError
    ? { text: ticketError, retry: true }
    : engine === 'error'
      ? { text: engineError || 'Ghostty 终端加载失败。', retry: true }
      : failure
        ? { text: failure, retry: true }
        : undefined;

  return <div className="terminal-pane" role="region" aria-label="终端分屏">
    <div className="terminal-pane-bar">
      <Icon name="terminal" size={14} className="terminal-pane-icon" />
      <div className="terminal-pane-meta">
        <strong title={title}>{title}</strong>
        {!mobile && pane.cwd && <span title={pane.cwd}>{pane.cwd}</span>}
      </div>
      <span className="terminal-pane-pill">{mobile ? '终端' : '可输入'}</span>
    </div>
    <div className="terminal-pane-stage">
      {engine === 'ready' && ticket && <Suspense fallback={<div className="terminal-pane-loading"><InlineNotice tone="info" loading>正在加载 Ghostty 终端…</InlineNotice></div>}>
        <GhosttyTerminal
          key={`${pane.id}:${attempt}`}
          sessionId={pane.id}
          url={url}
          className="terminal-pane-host"
          reconnectDelayMs={1500}
          options={{
            // The bundled symbols face goes first but covers only the private use
            // area, so it never sizes a cell. JetBrains Mono is the preferred text
            // face (installed on this machine); "SFMono-Regular" is a PostScript
            // name Canvas cannot match, which silently fell through to Menlo.
            fontFamily: '"Symbols Nerd Font Mono", "JetBrains Mono", "Fira Code", Hack, Menlo, Monaco, Consolas, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Apple Color Emoji", "Segoe UI Emoji", monospace',
            fontSize: mobile ? 11 : 13,
            lineHeight: 1.2,
            padding: 6,
            cursorBlink: true,
            scrollback: 0,
            // The workbench is a warm light surface; the terminal uses the same
            // paper/ink tokens instead of a second dark theme. ANSI colours are
            // the warm equivalents of the danger, accent, warning and link tokens.
            theme: {
              background: '#fafaf7',
              foreground: '#262622',
              cursor: '#3f7254',
              cursorAccent: '#fafaf7',
              selectionBackground: '#d5e3d6',
              selectionForeground: '#262622',
              black: '#2e2e28',
              red: '#a64f44',
              green: '#3f7254',
              yellow: '#8a6420',
              blue: '#55719a',
              magenta: '#7a5a8a',
              cyan: '#3f7a7a',
              white: '#6b6b63',
              brightBlack: '#8c8c83',
              brightRed: '#b96a5c',
              brightGreen: '#4f8a66',
              brightYellow: '#b08a3a',
              brightBlue: '#6d89ad',
              brightMagenta: '#946fa3',
              brightCyan: '#4f9494',
              brightWhite: '#44443d',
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
