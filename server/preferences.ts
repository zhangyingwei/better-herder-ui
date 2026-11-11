import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { UiState } from '../shared/types.js';
const initial = (): UiState => ({ collapsed: [], collapsedSessions: [], lastPanels: {}, panels: {}, drafts: {}, suggestionsDismissed: [], completionSeen: {}, attentionSeen: {}, archivedProjects: [], projectAliases: {} });

const MAX_ALIAS_LENGTH = 80;

/** Accept only usable display names; one corrupt entry is dropped without losing the map. */
function projectAliases(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const aliases: Record<string, string> = {};
  for (const [id, raw] of Object.entries(value)) {
    if (typeof raw !== 'string') continue;
    const name = raw.trim();
    if (!name || name.length > MAX_ALIAS_LENGTH || /[\x00-\x1f\x7f]/.test(name)) continue;
    aliases[id] = name;
  }
  return aliases;
}

/** Only presentation preferences and the archive index reach disk. Drafts never leave process memory. */
export class Preferences {
  private value = initial();
  private saving = Promise.resolve();
  constructor(private path: string) {}
  async load() {
    try {
      const saved = JSON.parse(await readFile(this.path, 'utf8'));
      // Older versions kept a local path-keyed display-name alias here. Project
      // ids are path hashes now, so that legacy map is ignored and dropped the
      // next time this file is saved.
      const { projectNames: _legacyProjectNames, ...presentation } = saved;
      this.value = {
        ...initial(),
        ...presentation,
        drafts: {},
        completionSeen: { ...(saved.completionSeen ?? {}) },
        attentionSeen: { ...(saved.attentionSeen ?? {}) },
        archivedProjects: Array.isArray(saved.archivedProjects) ? saved.archivedProjects : [],
        projectAliases: projectAliases(presentation.projectAliases) ?? {},
      };
    } catch { /* First run or recoverable preference corruption. */ }
  }
  get ui() { return structuredClone(this.value); }
  async update(patch: Partial<UiState>) {
    const old = this.value;
    this.value = {
      ...old,
      ...patch,
      panels: { ...old.panels },
      drafts: { ...old.drafts, ...patch.drafts },
      lastPanels: { ...old.lastPanels, ...patch.lastPanels },
      completionSeen: { ...old.completionSeen, ...patch.completionSeen },
      attentionSeen: { ...old.attentionSeen, ...patch.attentionSeen },
      projectAliases: { ...old.projectAliases, ...patch.projectAliases },
    };
    for (const [key, panel] of Object.entries(patch.panels ?? {})) this.value.panels[key] = { ...old.panels[key], ...panel };
    await this.save();
    return this.ui;
  }
  /** Serialize at write time so overlapping UI updates all land in the last file. */
  private async save() {
    this.saving = this.saving.catch(() => {}).then(async () => {
      const { drafts: _drafts, ...presentation } = this.value;
      const data = JSON.stringify(presentation);
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      await writeFile(`${this.path}.tmp`, data, { mode: 0o600 });
      await rename(`${this.path}.tmp`, this.path);
    });
    await this.saving;
  }
}
