import type { SlashCommand } from '../shared/types.js';

let csrf = '';
const TOKEN_KEY = 'better-herdr-token';
function readStoredToken(): string {
  try {
    const saved = localStorage.getItem(TOKEN_KEY);
    if (saved) return saved;
    // Migrate a token from the old per-tab storage so existing sessions keep working.
    const legacy = sessionStorage.getItem(TOKEN_KEY) ?? '';
    if (legacy) localStorage.setItem(TOKEN_KEY, legacy);
    return legacy;
  } catch { return ''; }
}
let accessToken = readStoredToken();
export function setCsrf(value: string) { csrf = value; }
export function setAccessToken(value: string) {
  accessToken = value;
  try {
    if (value) { localStorage.setItem(TOKEN_KEY, value); sessionStorage.removeItem(TOKEN_KEY); }
    else { localStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(TOKEN_KEY); }
  } catch { /* Storage can be unavailable; the in-memory token still works for this page. */ }
}
export function getAccessToken() { return accessToken; }
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); this.name = 'ApiError'; }
}

/** The server asks the picker to confirm trust before it will create anything here. */
export function isTrustRequired(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 409 && error.code === 'trust_required';
}
export type ApiOptions = RequestInit & {
  /** Abort the request after this many milliseconds. Used by sends that must not hang a frozen page. */
  timeoutMs?: number;
};
export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const { timeoutMs, ...init } = options;
  const controller = timeoutMs === undefined ? undefined : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  try {
    const response = await fetch(path, { credentials: 'omit', ...init, ...(controller && !init.signal ? { signal: controller.signal } : {}), headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...init.headers } });
    const body = await response.json().catch(() => ({ error: '服务返回了异常内容，请稍后重试' }));
    if (!response.ok) throw new ApiError(body.error || '请求失败，请稍后重试', response.status, typeof body.code === 'string' ? body.code : undefined);
    return body as T;
  } catch (error) {
    // A timeout says nothing about whether the server accepted the request; callers treat it
    // like a network drop and keep the same requestId for an idempotent retry.
    if (controller?.signal.aborted) throw new ApiError('请求超时，结果尚未确认，请稍后重试', 0, 'timeout');
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
export async function apiBlob(path: string, options: RequestInit = {}): Promise<Blob> {
  const response = await fetch(path, { credentials: 'omit', ...options, headers: { ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...options.headers } });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || '文件读取失败，请稍后重试');
  }
  return response.blob();
}

export async function listAgentCommands(agentId: string): Promise<SlashCommand[]> {
  return (await api<{ commands: SlashCommand[] }>(`/api/agents/${encodeURIComponent(agentId)}/commands`)).commands;
}

export interface TaskOutput { id: string; status: string; summary: string; output: string; truncated: boolean; size: number }

export async function readTaskOutput(agentId: string, taskId: string): Promise<TaskOutput> {
  return api<TaskOutput>(`/api/agents/${encodeURIComponent(agentId)}/tasks/${encodeURIComponent(taskId)}/output`);
}
