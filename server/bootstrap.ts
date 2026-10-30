import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Playwright reads `PLAYWRIGHT_BROWSERS_PATH` when its registry module loads,
 * which happens before the server module body runs. The production entry calls
 * this first, so a `browsers/` directory shipped next to the executable wins
 * over the user cache without changing the code that launches Chromium.
 */
export function prepareRuntime(env: NodeJS.ProcessEnv = process.env, execPath = process.execPath): void {
  if (env.PLAYWRIGHT_BROWSERS_PATH) return;
  const bundled = join(dirname(execPath), 'browsers');
  if (existsSync(bundled)) env.PLAYWRIGHT_BROWSERS_PATH = bundled;
}
