import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { PreviewScope } from '../shared/types.js';
import { parsePushProxy } from './push.js';

const PREVIEW_SCOPES: readonly PreviewScope[] = ['project', 'roots', 'any'];

export interface AppSettings {
  /** Extra origins the read-only browser may open. Missing means "use the launch default". */
  browserOrigins?: string[];
  /** How far file previews may reach outside the current project. Missing means "project". */
  previewScope?: PreviewScope;
  /** HTTP proxy for push delivery only. Missing means "use the environment". */
  pushProxy?: string;
}

/**
 * Application settings that are shared by the local workbench, not per-panel UI state.
 * The file is written atomically with 0600 permissions inside the 0700 data directory.
 */
export class SettingsStore {
  private value: AppSettings = {};
  private saving = Promise.resolve();

  constructor(private readonly path: string) {}

  async load() {
    try {
      const saved: unknown = JSON.parse(await readFile(this.path, 'utf8'));
      const record = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved as Record<string, unknown> : {};
      // Validate each setting on its own: an unknown or corrupt field must not discard the others.
      const origins = record.browserOrigins;
      const scope = record.previewScope;
      const proxy = record.pushProxy;
      this.value = {
        ...(Array.isArray(origins) && origins.every(item => typeof item === 'string') ? { browserOrigins: [...origins] } : {}),
        ...(typeof scope === 'string' && PREVIEW_SCOPES.includes(scope as PreviewScope) ? { previewScope: scope as PreviewScope } : {}),
        // A proxy URL the server cannot parse would silently fall back to no
        // proxy and time out on every send, so it is dropped here and the
        // environment default takes over.
        ...(typeof proxy === 'string' && parsePushProxy(proxy) ? { pushProxy: proxy } : {}),
      };
    } catch { this.value = {}; }
  }

  get settings(): AppSettings { return structuredClone(this.value); }

  async update(patch: AppSettings) {
    this.value = { ...this.value, ...patch };
    const data = JSON.stringify(this.value);
    this.saving = this.saving.catch(() => {}).then(async () => {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      await writeFile(`${this.path}.tmp`, data, { mode: 0o600 });
      await rename(`${this.path}.tmp`, this.path);
    });
    await this.saving;
    return this.settings;
  }
}
