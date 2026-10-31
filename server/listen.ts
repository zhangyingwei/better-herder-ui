export interface ListenOptions {
  /** How many consecutive ports to try before giving up. */
  attempts: number;
}

export function isAddressInUse(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { code?: string; message?: string };
  return value.code === 'EADDRINUSE' || /EADDRINUSE|address already in use/i.test(value.message ?? '');
}

/**
 * Production starts at a dedicated port and walks forward when something else
 * owns it, so the app can run beside the development server (4310) without a
 * manual PORT override. Development passes `attempts: 1` and fails loudly.
 */
export async function listenWithFallback(
  listen: (port: number) => Promise<unknown>,
  startPort: number,
  options: ListenOptions,
): Promise<number> {
  let lastError: unknown;
  for (let offset = 0; offset < Math.max(1, options.attempts); offset += 1) {
    const port = startPort + offset;
    if (port > 65_535) break;
    try {
      await listen(port);
      return port;
    } catch (error) {
      lastError = error;
      if (!isAddressInUse(error)) throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`从端口 ${startPort} 开始没有可用端口`);
}
