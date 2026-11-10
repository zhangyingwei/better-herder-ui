import type { BrowserPaneEvent, BrowserPaneViewport } from '../shared/browser-pane';

/**
 * The mirror's control state, kept apart from the canvas so the wire events can
 * be reasoned about and tested without a browser.
 *
 * `connecting` covers the ticket request and the socket opening; `loading`
 * means the socket is up but the server has not announced `ready` yet; `live`
 * means frames may arrive. A dropped connection stops at `disconnected` and
 * waits for the retry button: reconnecting on its own would hide a pane that
 * really went away.
 */
export type MirrorStatus = 'connecting' | 'loading' | 'live' | 'disconnected' | 'error';

export interface MirrorState {
  status: MirrorStatus;
  message: string;
  viewport?: BrowserPaneViewport;
}

export const INITIAL_MIRROR_STATE: MirrorState = { status: 'connecting', message: '' };

/** The only events the wire protocol allows; anything else is ignored. */
export function mirrorAfterEvent(state: MirrorState, event: BrowserPaneEvent): MirrorState {
  if (event.type === 'ready') return { status: 'live', message: '', viewport: event.viewport };
  if (event.type === 'state') {
    return event.live
      ? { ...state, status: 'live', message: '' }
      : { ...state, status: 'disconnected', message: event.message || '浏览器分屏已断开' };
  }
  // Cursor observations are drawn by the view and never change the mirror state.
  if (event.type === 'cursor') return state;
  return { ...state, status: 'error', message: event.message || '镜像加载失败' };
}

/** A socket that closes before the server explained itself is a drop, not a failure. */
export function mirrorAfterClose(state: MirrorState): MirrorState {
  if (state.status === 'error') return state;
  return { status: 'disconnected', message: state.message || '镜像连接已断开', viewport: state.viewport };
}

/** What the in-place notice says; the live state with no frame yet is still loading. */
export function mirrorNotice(status: MirrorStatus, message: string, hasFrame: boolean): { text: string; loading: boolean; retry: boolean } | undefined {
  if (status === 'error') return { text: message || '镜像加载失败', loading: false, retry: true };
  if (status === 'disconnected') return { text: message || '镜像连接已断开', loading: false, retry: true };
  if (status === 'live') return hasFrame ? undefined : { text: '正在读取画面…', loading: true, retry: false };
  return { text: status === 'loading' ? '正在读取首帧…' : '正在连接浏览器分屏…', loading: true, retry: false };
}
