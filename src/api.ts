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
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'omit', ...options, headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...options.headers } });
  const body = await response.json().catch(() => ({ error: '服务返回了异常内容，请稍后重试' }));
  if (!response.ok) throw new ApiError(body.error || '请求失败，请稍后重试', response.status, typeof body.code === 'string' ? body.code : undefined);
  return body as T;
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
