/**
 * Reading Claude Code's live input box off one `agent.read --source visible --format ansi`
 * frame. The send path asks this module whether the box is free before it types anything and
 * whether its own text is still sitting there after a failed submit, so a misread here can
 * type into a dialog, append to a draft the user was still editing, or clear someone else's
 * words. Every ambiguous frame therefore answers `unreadable` (refuse) rather than a guess.
 *
 * The screen shapes and rules this follows were measured against Claude Code 2.1.x as herdr
 * reads it, and cross-checked with the earlier ovis/collie research notes on the same TUI. The
 * differences here are structural: one closed state type instead of several predicates,
 * `suggestion` carrying its grey text, and `draft.reason` naming why a draft cannot be cleared
 * with `ctrl+k`/`ctrl+u`.
 *
 * What a frame looks like (real capture, ANSI escapes elided):
 *
 *     ────────────────────────────────────────
 *     ❯
 *     ────────────────────────────────────────
 *       ⏵⏵ bypass permissions on (shift+tab to cycle)
 *
 * Only the rows between the screen's LAST two horizontal rules are the live box: an earlier
 * box above a bash-mode input, or a quoted transcript block, is not it.
 */

/** One visible character with the SGR attributes that were in effect when it was drawn. */
interface Glyph {
  char: string;
  /** Drawn with SGR 2. Claude Code draws its own suggestion, its tip and hints dim. */
  dim: boolean;
  /** Drawn with SGR 7: the cursor Claude draws itself, not content. */
  inverse: boolean;
  /** Foreground color key, for Claude's prompt suggestion drawn in the muted hint color. */
  fg: string;
}

export type ClaudeInputState =
  | { kind: 'empty' }
  | { kind: 'suggestion'; suggestion: string }
  | { kind: 'draft'; content: string; clearable: boolean; reason?: 'multiline' | 'placeholder' | 'bash' | 'unknown' }
  | { kind: 'unreadable'; reason: 'no-box' | 'clipped' | 'ansi' }
  | { kind: 'none'; reason: 'empty-screen' };

/** A horizontal rule of the input box: solid `─`, or labeled as a named session draws it. */
const PLAIN_RULE_RE = /^─{2,}$/;
const LABELED_RULE_RE = /^─{2,}\s.*─$/;

/** The prompt marker of the live input row. */
const PROMPT_CHAR = '❯';

/**
 * Claude Code's IDE pill, drawn right after the prompt while an editor is connected
 * (`[⧉ 3 lines selected]`, `[⧉ In src/foo.ts]`). It is painted in the IDE color, not dim,
 * yet typing and `ctrl+k`/`ctrl+u` leave it alone: it is no input.
 */
const IDE_PILL_RE = /^[ \xa0]?\[⧉ [^\]\n]+\] ?/;

/** Claude Code's new-session tip in an otherwise empty box, not a suggestion to send. */
const TIP_ROW_RE = /^Try "[^"]+"$/;

/** A paste or an image Claude folded into a placeholder row: content, however it is colored. */
const PLACEHOLDER_RE = /\[(?:Pasted text #\d+|Image #\d+)/;

/** A dim hint Claude draws inside the box under the input; it is no draft. */
const HINT_ROW_RE = /^(?:\?|!) for (?:shortcuts|bash mode)$|^ctrl\+[a-z] to (?:edit|expand|see)\b/;

/** The footer hint Claude draws in its muted secondary color. */
const FOOTER_HINT = '(shift+tab to cycle)';

/** `previewClaudeInput`'s cap, counted in characters (never split a surrogate pair). */
export const CLAUDE_INPUT_PREVIEW_CHARS = 160;

/** How much of a row a state's text keeps. */
type AnsiState = { dim: boolean; inverse: boolean; fg: string };

/**
 * Every escape sequence, as the alternatives a terminal line uses:
 *  - `params final` CSI (`m` for SGR, anything else moves or erases),
 *  - `ESC ]` OSC (window title, hyperlinks; invisible),
 *  - a charset designator (`ESC ( B`),
 *  - any other two-character escape (`ESC 7`, `ESC 8`, `ESC c`).
 */
const ESCAPE_RE = /\u001b(?:\[([0-?]*)[ -/]*([@-~])|(\][^\u0007\u001b]*(?:\u0007|\u001b\\))|([()][0-9A-Za-z])|([@-Z\\-_]))/g;

/** The same sequences, for callers that only want the drawn characters. */
const STRIP_RE = new RegExp(ESCAPE_RE.source, 'g');

/** Control characters a screen row never carries in place of text; a tab is spacing, not one. */
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/;

/**
 * Apply one SGR sequence to the running attributes. `dim` and `inverse` classify hint and
 * suggestion rows; `fg` records the foreground so Claude's prompt suggestion drawn in the
 * muted footer color (Claude Code 2.1.357 on Windows) is not mistaken for typed text.
 * `38`/`48`/`58` are skipped whole so the `2` of a `38;2;r;g;b` color is a color mode, not dim.
 */
function applySgr(params: string, state: AnsiState): void {
  const codes = (params === '' ? '0' : params).split(';').map(code => (code === '' ? 0 : Number(code)));
  for (let index = 0; index < codes.length; index++) {
    const code = codes[index]!;
    if (!Number.isFinite(code)) continue;
    if (code === 38) {
      const mode = codes[index + 1];
      if (mode === 5) {
        state.fg = `idx:${codes[index + 2] ?? 0}`;
        index += 2;
      } else if (mode === 2) {
        state.fg = `rgb:${codes[index + 2] ?? 0},${codes[index + 3] ?? 0},${codes[index + 4] ?? 0}`;
        index += 4;
      } else if (mode !== undefined) index += 1;
    } else if (code === 48 || code === 58) {
      const mode = codes[index + 1];
      index += mode === 5 ? 2 : mode === 2 ? 4 : 0;
    } else if (code === 0) {
      state.dim = false;
      state.inverse = false;
      state.fg = 'default';
    } else if (code === 22) state.dim = false;
    else if (code === 2) state.dim = true;
    else if (code === 27) state.inverse = false;
    else if (code === 7) state.inverse = true;
    else if (code === 39) state.fg = 'default';
    else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) state.fg = `named:${code}`;
  }
}

/**
 * One screen row as drawn characters plus whether anything on it could hide what was shown.
 * Cursor movement, erasing, a bare `ESC` no alternative matched, or a control character all
 * make a row unsafe: the reader would see a screen the escapes had rewritten.
 */
function scanRow(line: string): { glyphs: Glyph[]; unsafe: boolean } {
  const glyphs: Glyph[] = [];
  const state: AnsiState = { dim: false, inverse: false, fg: 'default' };
  let offset = 0;
  let escapes = 0;
  let unsafe = false;
  const push = (text: string): void => {
    if (CONTROL_RE.test(text)) unsafe = true;
    for (const char of text) glyphs.push({ char, dim: state.dim, inverse: state.inverse, fg: state.fg });
  };
  for (const match of line.matchAll(ESCAPE_RE)) {
    escapes++;
    push(line.slice(offset, match.index));
    offset = match.index + match[0].length;
    if (match[2] === 'm') applySgr(match[1] ?? '', state);
    else if (match[2] !== undefined) unsafe = true; // cursor motion, erase, SGR-private modes
    // OSC (3) and charset (4) draw nothing: drop them
    else if (match[5] !== undefined) unsafe = true; // ESC 7/8, ESC c, ...: unknown state
  }
  push(line.slice(offset));
  // A truncated escape (a dangling ESC) is dropped by no alternative above; it could still hide
  // the row's tail, so the frame is not read.
  if (line.split('\u001b').length - 1 !== escapes) unsafe = true;
  return { glyphs, unsafe };
}

/** A screen row's drawn characters, escapes removed. */
function plainLine(line: string): string {
  return line.replace(STRIP_RE, '');
}

/** Whether a drawn character is spacing: spaces, NBSP (Claude uses it after the prompt) and tabs. */
const isBlank = (char: string): boolean => char.trim() === '';

/** Drop Claude's IDE pill from the glyphs right after the prompt. */
function withoutIdePill(glyphs: Glyph[]): Glyph[] {
  const match = IDE_PILL_RE.exec(glyphs.map(glyph => glyph.char).join(''));
  return match === null ? glyphs : glyphs.slice(Array.from(match[0]).length);
}

/**
 * Whether the frame draws no color and no dim at all, as Claude Code does under `NO_COLOR`
 * (or with `strip_ansi`). There, grey suggestion and typed text look the same: the box is read
 * conservatively as a draft, except for Claude's exact tip row.
 */
function colorless(ansi: string): boolean {
  for (const match of ansi.matchAll(/\u001b\[([0-9;:]*)m/g)) {
    for (const code of (match[1] || '0').split(/[;:]/).map(value => Number(value || 0))) {
      if (!Number.isFinite(code)) continue;
      if (code === 2) return false;
      if ((code >= 30 && code <= 38) || (code >= 40 && code <= 48)) return false;
      if ((code >= 90 && code <= 97) || (code >= 100 && code <= 107)) return false;
    }
  }
  return true;
}

/** One row's drawn text with escapes gone, NBSP as a space, its own spaces collapsed and trimmed. */
function rowText(glyphs: Glyph[]): string {
  return glyphs.map(glyph => glyph.char).join('').replace(/\xa0/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A hint row Claude draws under the input: dim and one of its fixed phrasings. */
function isHintRow(glyphs: Glyph[]): boolean {
  const visible = glyphs.filter(glyph => !isBlank(glyph.char));
  return visible.length > 0 && visible.every(glyph => glyph.dim) && HINT_ROW_RE.test(rowText(glyphs));
}

/**
 * The muted foreground Claude draws its footer hint with. Newer Claude Code versions paint
 * the prompt suggestion in this same theme color (a truecolor foreground, not SGR 2), so read
 * it from the frame instead of hardcoding one theme's palette.
 */
function footerHintColor(lines: string[], bottom: number): string | undefined {
  for (const line of lines.slice(bottom + 1)) {
    const row = scanRow(line);
    if (row.unsafe) continue;
    const starts: number[] = [];
    let text = '';
    for (const glyph of row.glyphs) {
      starts.push(text.length);
      text += glyph.char;
    }
    const at = text.indexOf(FOOTER_HINT);
    if (at < 0) continue;
    const first = starts.indexOf(at);
    if (first < 0) continue;
    const end = at + FOOTER_HINT.length;
    const colors = new Set<string>();
    for (let index = first; index < row.glyphs.length && starts[index]! < end; index++) {
      const glyph = row.glyphs[index]!;
      if (!isBlank(glyph.char)) colors.add(glyph.fg);
    }
    if (colors.size === 1) {
      const color = [...colors][0]!;
      return color === 'default' ? undefined : color;
    }
  }
  return undefined;
}

/**
 * Parse one frame of `agent.read --source visible --format ansi` into what the live input box
 * holds. See the module comment for the screen shape and the state type for the answers.
 *
 * Never guesses: a screen with no `❯` box under the last two rules, a box without its top rule,
 * or a box with cursor movement in it is `unreadable`, and the caller must refuse to send.
 */
export function parseClaudeInput(ansi: string): ClaudeInputState {
  const lines = ansi.split('\n').map(line => line.replace(/\r$/, ''));
  const plain = lines.map(plainLine);
  if (plain.every(line => line.trim() === '')) return { kind: 'none', reason: 'empty-screen' };

  const rules = plain.map(line => PLAIN_RULE_RE.test(line.trim()) || LABELED_RULE_RE.test(line.trim()));
  let bottom = -1;
  for (let index = rules.length - 1; index >= 0; index--) if (rules[index]) { bottom = index; break; }
  // A screen with no rule has no input box we know: never type into it blind.
  if (bottom < 0) return { kind: 'unreadable', reason: 'no-box' };
  let top = -1;
  for (let index = bottom - 1; index >= 0; index--) if (rules[index]) { top = index; break; }
  // Only the bottom rule: the box is taller than the pane and its top is scrolled off.
  if (top < 0) return { kind: 'unreadable', reason: 'clipped' };

  const rows = lines.slice(top + 1, bottom).map(scanRow);
  if (rows.some(row => row.unsafe)) return { kind: 'unreadable', reason: 'ansi' };

  // The prompt marker must open the box's first non-blank row. A region whose first row is
  // something else is transcript (a markdown rule around a quoted block), not the input box.
  let marker = -1;
  for (let index = 0; index < rows.length; index++) {
    if (rows[index]!.glyphs.every(glyph => isBlank(glyph.char))) continue;
    marker = index;
    break;
  }
  if (marker < 0) return { kind: 'unreadable', reason: 'no-box' };
  const markerGlyphs = rows[marker]!.glyphs;
  const promptAt = markerGlyphs.findIndex(glyph => glyph.char === PROMPT_CHAR);
  if (promptAt < 0) return { kind: 'unreadable', reason: 'no-box' };
  // Anything but spacing left of the prompt is not an input row we know how to read.
  if (markerGlyphs.slice(0, promptAt).some(glyph => !isBlank(glyph.char))) return { kind: 'unreadable', reason: 'no-box' };

  const contentRows: Glyph[][] = [withoutIdePill(markerGlyphs.slice(promptAt + 1))];
  for (let index = marker + 1; index < rows.length; index++) contentRows.push(rows[index]!.glyphs);

  // Hints Claude draws under the input are not content; everything else after the prompt is.
  // The number of rows is what `ctrl+k`/`ctrl+u` cannot cope with: they edit one screen row.
  const contentBoxes = contentRows.filter(glyphs => !isHintRow(glyphs));
  const rowsText = contentBoxes.map(rowText);
  const visible = contentBoxes.flatMap(glyphs => glyphs).filter(glyph => !isBlank(glyph.char));
  if (visible.length === 0) return { kind: 'empty' };

  const joined = rowsText.filter(text => text !== '');
  const content = joined.join('\n').trim();
  const flat = content.replace(/\s+/g, ' ');

  // A paste or an image Claude folded into a placeholder is content, however it is colored: it is
  // no suggestion, and only Claude's own paste handling can take it back out.
  if (PLACEHOLDER_RE.test(content)) return { kind: 'draft', content, clearable: false, reason: 'placeholder' };

  // Claude's suggestion is drawn dim or in the footer's muted color, and its own cursor
  // (inverse, possibly over the first character) is not content. Any other non-dim,
  // non-inverse character is typed text.
  const muted = footerHintColor(lines, bottom);
  const dim = visible.filter(glyph => glyph.dim);
  const mutedGlyphs = muted === undefined ? [] : visible.filter(glyph => !glyph.dim && !glyph.inverse && glyph.fg === muted);
  const typed = visible.filter(glyph => !glyph.dim && !glyph.inverse && glyph.fg !== muted);
  if (typed.length === 0 && (dim.length > 0 || mutedGlyphs.length > 0)) {
    const suggestion = normalizeClaudeInput(rowsText.join('\n')).replace(/\n/g, ' ');
    if (suggestion === '' || TIP_ROW_RE.test(suggestion)) return { kind: 'empty' };
    return { kind: 'suggestion', suggestion };
  }

  // Under NO_COLOR the tip is drawn without dim, so only its exact words, as the box's whole
  // content on a screen drawn without any color, tell it from typed text.
  if (colorless(ansi) && contentBoxes.length === 1 && TIP_ROW_RE.test(flat)) return { kind: 'empty' };

  let reason: 'multiline' | 'bash' | 'unknown' | undefined;
  if (flat.startsWith('!')) reason = 'bash';
  else if (contentBoxes.length > 1) reason = 'multiline';
  // Without colors (or with a dim/muted fragment inside typed text) a suggestion cannot be
  // told from words the user typed: the box is a draft, but clearing it would be a guess, so
  // it is not offered.
  else if (dim.length > 0 || mutedGlyphs.length > 0 || colorless(ansi)) reason = 'unknown';
  return { kind: 'draft', content, clearable: reason === undefined, ...(reason === undefined ? {} : { reason }) };
}

/**
 * Claude asks before re-reading the whole conversation under a newly selected model. The modal
 * hides the input box, so every read of the box answers `unreadable` until someone answers it.
 * The first row ("Yes, switch") is the default, so a single Enter confirms the switch.
 */
export function switchModelPrompt(value: string): boolean {
  const lines = value.split('\n').map(line => normalizeClaudeInput(line)).filter(Boolean);
  const tailText = lines.slice(-14).join('\n');
  return /Switch model\?/i.test(tailText) && /1\.\s*Yes,\s*switch/i.test(tailText);
}

/**
 * Claude folds a pasted chunk into one placeholder row. A multi-row paste keeps its row count
 * (`[Pasted text #1 +3 lines]`); the text itself lives in Claude's paste cache, off screen.
 * Callers that sent a known multi-row prompt can compare that count as the only on-screen
 * evidence of which paste this is.
 */
export function pastePlaceholder(value: string): { text: string; lines?: number } | null {
  const content = normalizeClaudeInput(value);
  const match = /^\[Pasted text #(\d+)(?: \+(\d+) lines?)?\]$/.exec(content);
  if (!match) return null;
  return { text: content, ...(match[2] === undefined ? {} : { lines: Number(match[2]) + 1 }) };
}

/**
 * The box text as the send path compares it: escapes gone, `❯` and the IDE pill dropped, NBSP as
 * a space, each row's spacing collapsed and trimmed, empty rows dropped, rows joined with `\n`.
 * Rows are kept apart on purpose: `sameClaudeInput` needs to know where the TUI wrapped.
 */
export function normalizeClaudeInput(value: string): string {
  return value
    .split('\n')
    .map(line => {
      let text = plainLine(line.replace(/\r$/, '')).replace(/\xa0/g, ' ').trim();
      text = text.replace(/^❯\s*/, '');
      text = text.replace(IDE_PILL_RE, '');
      return text.replace(/\s+/g, ' ').trim();
    })
    .filter(row => row !== '')
    .join('\n');
}

/** What `sameClaudeInput` compares against: one flat line, all spacing collapsed. */
function expectedText(value: string): string {
  return plainLine(value).replace(/\xa0/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Whether the box holds the expected text. The TUI wraps a long line at the pane's width, so
 * the box's rows are matched over the expected text one after another: a wrap between words
 * leaves one space (or the row break, also accepted), a wrap inside a word (CJK has no spaces)
 * joins with nothing. Any other change of characters — a space the user typed, an edited word —
 * is no match.
 *
 * Empty input never matches: an unreadable box and an empty expectation must not look equal to a
 * caller about to clear or type over it. Chinese is compared as it is drawn: no case folding or
 * width folding.
 */
export function sameClaudeInput(box: string, expected: string): boolean {
  const rows = normalizeClaudeInput(box).split('\n').filter(row => row !== '');
  const text = expectedText(expected);
  if (text === '' || rows.length === 0) return false;
  // Walk the rows over the positions they can occupy; never a regex built from the rows, which
  // backtracks exponentially over a box of blank rows.
  let at = new Set<number>([0]);
  rows.forEach((row, index) => {
    const next = new Set<number>();
    for (const from of at) {
      // After the first row a wrap either ate no space (inside a word) or one (between words).
      const starts = index === 0 ? [from] : /\s/.test(text[from] ?? '') ? [from, from + 1] : [from];
      for (const start of starts) if (text.startsWith(row, start)) next.add(start + row.length);
    }
    at = next;
  });
  return at.has(text.length);
}

/**
 * One line for a pending message's `draft` field: the box text with `❯`, the IDE pill and escapes
 * gone, spacing collapsed, cut to {@link CLAUDE_INPUT_PREVIEW_CHARS} characters. Never leaves a
 * newline or a split surrogate pair.
 */
export function previewClaudeInput(value: string): string {
  const oneLine = normalizeClaudeInput(value).replace(/\n/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(oneLine);
  return chars.length <= CLAUDE_INPUT_PREVIEW_CHARS
    ? oneLine
    : `${chars.slice(0, CLAUDE_INPUT_PREVIEW_CHARS - 1).join('')}…`;
}
