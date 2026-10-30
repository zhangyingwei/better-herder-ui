import type { DiffHunk, FileChange } from '../shared/types.js';

/**
 * Editing tool results arrive as one of three shapes: Claude's native `structuredPatch`,
 * a standard unified diff (Codex `file_change`, Pi `details.patch`), or just the old and
 * new text. This module normalises all of them into the hunk list the preview renders.
 *
 * A change is carried inside the message that made it, so its size is bounded: the event
 * log keeps whole messages, and a long edit must not push older frames out of it.
 */
const MAX_CHANGE_CHARS = 32 * 1024;
const MAX_TEXT_CHARS = 256 * 1024;
const MAX_HUNKS = 500;
const MAX_HUNK_LINES = 20_000;
const MAX_DIFF_CELLS = 1_000_000;
const CONTEXT = 3;

type Wire = Record<string, unknown>;
const object = (value: unknown): Wire => value && typeof value === 'object' && !Array.isArray(value) ? value as Wire : {};
const text = (value: unknown): string => typeof value === 'string' ? value : '';
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function stringLines(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((line): line is string => typeof line === 'string') : [];
}
function splitLines(value: string): string[] {
  return value.replace(/\r\n/g, '\n').split('\n');
}
/** An empty excerpt has no lines at all, unlike a file whose last line is empty. */
function excerptLines(value: string): string[] {
  return value === '' ? [] : splitLines(value);
}
function normalisedPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}
/** Hunk line numbers came from a real file position, not from a bare old/new excerpt. */
function located(change: Omit<FileChange, 'added' | 'removed'>, isLocated: boolean): FileChange {
  const { added, removed } = countLines(change.hunks);
  return { ...change, added, removed, ...(isLocated ? { located: true } : {}) };
}

export function countLines(hunks: DiffHunk[]): { added: number; removed: number } {
  let added = 0, removed = 0;
  for (const hunk of hunks) for (const line of hunk.lines) {
    if (line.startsWith('+')) added++;
    else if (line.startsWith('-')) removed++;
  }
  return { added, removed };
}

/** Claude's `structuredPatch` hunks, already in file coordinates. */
export function normalizeHunks(value: unknown): DiffHunk[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const hunks: DiffHunk[] = [];
  let total = 0;
  for (const raw of value.slice(0, MAX_HUNKS)) {
    const hunk = object(raw);
    const oldStart = count(hunk.oldStart), oldLines = count(hunk.oldLines);
    const newStart = count(hunk.newStart), newLines = count(hunk.newLines);
    const lines = stringLines(hunk.lines);
    if (oldStart === undefined || oldLines === undefined || newStart === undefined || newLines === undefined || !lines.length) continue;
    total += lines.length;
    if (total > MAX_HUNK_LINES) break;
    hunks.push({ oldStart, oldLines, newStart, newLines, lines });
  }
  return hunks.length ? hunks : undefined;
}

/** Keep whole hunks up to the budget; the counts still describe the full change. */
export function capChange(change: FileChange, maxChars = MAX_CHANGE_CHARS): FileChange {
  const { added, removed } = countLines(change.hunks);
  const kept: DiffHunk[] = [];
  let size = 2;
  for (const hunk of change.hunks) {
    const hunkSize = JSON.stringify(hunk).length + 1;
    if (size + hunkSize > maxChars) break;
    kept.push(hunk);
    size += hunkSize;
  }
  const truncated = kept.length < change.hunks.length;
  return { ...change, hunks: kept, added, removed, ...(truncated || change.truncated ? { truncated: true } : {}) };
}

const HUNK_HEAD = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const DIFF_HEADER = /^(?:diff --git |index |--- |\+\+\+ |new file mode |deleted file mode |old mode |new mode )/;

/** Standard unified diff text (Codex `file_change`, Pi `details.patch`). */
export function changeFromUnified(value: string): FileChange | undefined {
  if (typeof value !== 'string' || !value || value.length > MAX_TEXT_CHARS) return undefined;
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | undefined;
  const rows = value.split(/\r?\n/);
  // The text usually ends with a newline; that final empty row is not a hunk line.
  if (rows.at(-1) === '') rows.pop();
  for (const raw of rows) {
    const head = HUNK_HEAD.exec(raw);
    if (head) {
      current = {
        oldStart: Number(head[1]), oldLines: head[2] === undefined ? 1 : Number(head[2]),
        newStart: Number(head[3]), newLines: head[4] === undefined ? 1 : Number(head[4]), lines: [],
      };
      hunks.push(current);
      continue;
    }
    if (!current) continue;
    // Git's file headers start with `---`/`+++` too, so they must be recognised before the body prefixes.
    if (DIFF_HEADER.test(raw)) { current = undefined; continue; }
    if (raw.startsWith('\\')) continue;
    if (raw === '') current.lines.push(' ');
    else if (raw.startsWith(' ') || raw.startsWith('+') || raw.startsWith('-')) current.lines.push(raw);
    else current = undefined;
  }
  const kept = hunks.filter(hunk => hunk.lines.length);
  return kept.length ? located({ hunks: kept }, true) : undefined;
}

const APPLY_FILE = /^\*\*\* (Add|Update|Delete) File: (.+)$/;
const APPLY_HEADER = /^\*\*\* /;

/** Codex `apply_patch` text, restricted to the section that belongs to `path`. */
export function changeFromApplyPatch(value: string, path: string): FileChange | undefined {
  if (typeof value !== 'string' || !value || value.length > MAX_TEXT_CHARS) return undefined;
  const wanted = normalisedPath(path);
  const body: string[] = [];
  let inside = false, created = false;
  for (const raw of value.split(/\r?\n/)) {
    const file = APPLY_FILE.exec(raw);
    if (file) {
      if (inside) break;
      const target = normalisedPath(file[2].trim());
      inside = !!wanted && (target === wanted || target.endsWith(`/${wanted}`) || wanted.endsWith(`/${target}`));
      created = file[1] === 'Add';
      continue;
    }
    if (APPLY_HEADER.test(raw)) {
      if (inside) break;
      continue;
    }
    if (!inside) continue;
    if (raw.startsWith('\\')) continue;
    // `@@` markers split hunks; they are kept only as separators below.
    if (raw.startsWith('@@')) { body.push(raw); continue; }
    if (raw === '') body.push(' ');
    // Context lines are normally space-prefixed; tolerate a bare line rather than losing the change.
    else body.push(/^[ +\-]/.test(raw) ? raw : ` ${raw}`);
  }
  if (!body.some(line => line !== ' ')) return undefined;
  // `@@` markers split hunks but carry no usable positions; the preview hides the numbers.
  const groups: string[][] = [];
  let group: string[] = [];
  for (const line of body) {
    if (line.startsWith('@@')) {
      if (group.length) groups.push(group);
      group = [];
      continue;
    }
    group.push(line);
  }
  if (group.length) groups.push(group);
  const hunks = groups.filter(lines => lines.some(line => line !== ' '))
    .map(lines => ({ oldStart: 0, oldLines: lines.filter(line => !line.startsWith('+')).length, newStart: 0, newLines: lines.filter(line => !line.startsWith('-')).length, lines }));
  return hunks.length ? capChange(located({ hunks, ...(created ? { created: true } : {}) }, false)) : undefined;
}

function contentHunk(content: string): DiffHunk {
  const lines = splitLines(content);
  // A trailing newline closes the last line; it is not an extra empty line in the file.
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return { oldStart: 1, oldLines: 0, newStart: 1, newLines: lines.length, lines: lines.map(line => `+${line}`) };
}

/** One edit's line operations; a huge middle degrades to "all removed, then all added". */
function diffOps(oldLines: string[], newLines: string[]): { kind: ' ' | '+' | '-'; text: string }[] {
  if (!oldLines.length) return newLines.map(line => ({ kind: '+' as const, text: line }));
  if (!newLines.length) return oldLines.map(line => ({ kind: '-' as const, text: line }));
  if (oldLines.length * newLines.length > MAX_DIFF_CELLS) {
    return [...oldLines.map(line => ({ kind: '-' as const, text: line })), ...newLines.map(line => ({ kind: '+' as const, text: line }))];
  }
  const table: Uint32Array[] = Array.from({ length: oldLines.length + 1 }, () => new Uint32Array(newLines.length + 1));
  for (let i = oldLines.length - 1; i >= 0; i--) {
    for (let j = newLines.length - 1; j >= 0; j--) {
      table[i][j] = oldLines[i] === newLines[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const ops: { kind: ' ' | '+' | '-'; text: string }[] = [];
  let i = 0, j = 0;
  while (i < oldLines.length && j < newLines.length) {
    if (oldLines[i] === newLines[j]) { ops.push({ kind: ' ', text: oldLines[i] }); i++; j++; }
    else if (table[i + 1][j] >= table[i][j + 1]) { ops.push({ kind: '-', text: oldLines[i] }); i++; }
    else { ops.push({ kind: '+', text: newLines[j] }); j++; }
  }
  while (i < oldLines.length) ops.push({ kind: '-', text: oldLines[i++] });
  while (j < newLines.length) ops.push({ kind: '+', text: newLines[j++] });
  return ops;
}

/** Fallback when a tool result carries no native patch: the old/new excerpt is all we have. */
export function changeFromTexts(oldValue: unknown, newValue: unknown): FileChange | undefined {
  if (typeof oldValue !== 'string' || typeof newValue !== 'string' || oldValue === newValue) return undefined;
  if (oldValue.length > MAX_TEXT_CHARS || newValue.length > MAX_TEXT_CHARS) return undefined;
  const oldLines = excerptLines(oldValue), newLines = excerptLines(newValue);
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix++;
  const before = oldLines.slice(Math.max(0, prefix - CONTEXT), prefix);
  const after = oldLines.slice(oldLines.length - suffix, oldLines.length - suffix + Math.min(suffix, CONTEXT));
  const lines = [
    ...before.map(line => ` ${line}`),
    ...diffOps(oldLines.slice(prefix, oldLines.length - suffix), newLines.slice(prefix, newLines.length - suffix)).map(op => `${op.kind}${op.text}`),
    ...after.map(line => ` ${line}`),
  ];
  if (!lines.some(line => line.startsWith('+') || line.startsWith('-'))) return undefined;
  const hunk: DiffHunk = {
    oldStart: Math.max(1, prefix - before.length + 1), oldLines: lines.filter(line => !line.startsWith('+')).length,
    newStart: Math.max(1, prefix - before.length + 1), newLines: lines.filter(line => !line.startsWith('-')).length,
    lines,
  };
  return capChange(located({ hunks: [hunk], ...(oldValue === '' ? { created: true } : {}) }, false));
}

interface TextEdit { old: string; fresh: string; all?: boolean }

/** Edit / MultiEdit / Pi edit inputs, whose pairs all match the original file. */
export function changeFromTool(name: string, input: unknown): FileChange | undefined {
  const args = object(input);
  const tool = name.toLowerCase();
  if (tool === 'edit' || tool === 'multiedit') {
    // Claude's Edit carries one pair at the top level; Pi's edit and Claude's MultiEdit use `edits`.
    const raw = Array.isArray(args.edits) ? args.edits.map(object) : tool === 'edit' ? [args] : [];
    const pairs: TextEdit[] = raw.map(pair => ({ old: text(pair.old_string ?? pair.oldText), fresh: text(pair.new_string ?? pair.newText), all: pair.replace_all === true || pair.replaceAll === true }));
    const hunks: DiffHunk[] = [];
    let replacedAll = false;
    for (const pair of pairs) {
      if (!pair.old && !pair.fresh) continue;
      const change = changeFromTexts(pair.old, pair.fresh);
      if (!change) continue;
      hunks.push(...change.hunks);
      replacedAll ||= pair.all === true;
    }
    return hunks.length ? capChange(located({ hunks, ...(replacedAll ? { replacedAll: true } : {}) }, false)) : undefined;
  }
  if (tool === 'write') {
    const content = text(args.content);
    return content ? capChange(located({ hunks: [contentHunk(content)] }, false)) : undefined;
  }
  const patch = text(args.patch) || text(args.diff);
  return patch ? changeFromUnified(patch) : undefined;
}
