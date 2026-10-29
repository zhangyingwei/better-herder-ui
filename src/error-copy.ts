const technicalErrors: [RegExp, string][] = [
  [/\bspawn\b.*\bENOENT\b/i, '未找到可用的 Agent，请检查安装。'],
  [/timed out|timeout|超时/i, '操作超时，请稍后重试。'],
  [/ENOENT|ECONNREFUSED|connection failed|socket|disconnected|连接中断/i, '连接已断开，请稍后重试。'],
  [/Failed to fetch|NetworkError|Load failed|network error/i, '连接已断开，请检查网络后重试。'],
  [/HTTP\s+\d{3}/i, '页面无法打开，请检查地址后重试。'],
  [/Browser proxy|blocked redirect|BlockedByClient/i, '这个地址无法预览，请检查后重试。'],
  [/Chromium|playwright/i, '页面预览组件暂时不可用，请联系管理员。'],
  [/viewport|scrollY|blockedPorts|allowedOrigins|session 会话 ID/i, '请求参数无效，请刷新后重试。'],
  [/请求标识|Pane/i, '页面状态已变化，请刷新后重试。'],
];

/** Keep transport details out of the interface; only known user-facing messages pass through. */
export function userErrorText(error: unknown, fallback = '操作未完成，请稍后重试。'): string {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const value = text.trim();
  if (!value) return fallback;
  for (const [pattern, message] of technicalErrors) if (pattern.test(value)) return message;
  return value;
}
