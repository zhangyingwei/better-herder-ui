let csrf = '';
let accessToken = sessionStorage.getItem('better-herdr-token') ?? '';
export function setCsrf(value: string) { csrf = value; }
export function setAccessToken(value: string) {
  accessToken = value;
  if (value) sessionStorage.setItem('better-herdr-token', value); else sessionStorage.removeItem('better-herdr-token');
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'omit', ...options, headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...options.headers } });
  const body = await response.json().catch(() => ({ error: '服务返回了无法读取的内容' }));
  if (!response.ok) throw new Error(body.error || `请求失败 (${response.status})`);
  return body as T;
}
export async function apiBlob(path: string, options: RequestInit = {}): Promise<Blob> {
  const response = await fetch(path, { credentials: 'omit', ...options, headers: { ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...options.headers } });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `文件读取失败 (${response.status})`);
  }
  return response.blob();
}
