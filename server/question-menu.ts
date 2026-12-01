/**
 * Pure parsing helpers for the terminal question UI. Kept out of `server/app.ts` so the
 * read loop in `HerdrService` and the answer route agree on exactly one definition of the
 * visible prompt, and so the identity rules can be tested without a Fastify app.
 */
export type MenuRow = { selected: boolean; index: number; label: string };
export type Menu = { current: number; count: number; custom?: number; submit?: number; drafted?: boolean };

export interface ParsedScreen {
  rows: MenuRow[];
  /** Index of the first row of the last contiguous 1-based block. */
  startLine: number;
  block: MenuRow[];
  base: number;
  special: number;
  labelledSubmit: number;
  end: number;
  submitAt?: number;
  submitSelected: boolean;
  /** Whether the screen shows a cursor/highlight (or a selected Submit row). */
  active: boolean;
  current?: number;
  custom?: number;
  submit?: number;
  /** Whether the custom row holds a previously typed draft instead of "Type something.". */
  drafted: boolean;
  options: MenuRow[];
}

export interface PromptShape {
  kind: 'menu' | 'review' | 'text' | 'trust';
  /** The question or prompt line that identifies this asking. */
  head: string;
  /** Option labels in order, with cursor/number/checkbox marks removed. */
  labels: string[];
  custom: boolean;
  submit: boolean;
  /** Option rows in order; used to confirm a multi-select toggle. */
  rows: { label: string; checked: boolean; selected: boolean }[];
}

export interface PromptContext {
  questions?: { question: string; options: { label: string }[] }[];
  text?: string;
  callId?: string;
}

const reviewScreen = /review your answers|ready to submit your answers/i;
/** The review heading only matters near the bottom; the transcript above may quote it too. */
export function reviewing(screen: string): boolean {
  return reviewScreen.test(screen.trimEnd().split('\n').slice(-14).join('\n'));
}

/**
 * Parse every numbered row, then keep only the last contiguous 1-based block. Older numbered
 * lines in the transcript (previous answers, quoted lists) must not move the cursor anchor.
 */
export function parseScreen(screen: string): ParsedScreen | null {
  const rows: MenuRow[] = [];
  const rowLines: number[] = [];
  // Submit/Next usually has no number of its own; it follows "Type something" as a bare row.
  let submitAt: number | undefined;
  let actionAt: number | undefined;
  let actionSelected = false;
  const lines = screen.split('\n');
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    const action = /^\s*([❯›>])?\s*[✔✓☑]?\s*(?:submit(?:\s+answers)?|next|confirm|提交|确认)\.?\s*$/i.exec(line);
    if (action) {
      actionAt = lineIndex;
      actionSelected = !!action[1];
      submitAt = rows.length;
      continue;
    }
    const match = /^\s*([❯›>])?\s*(\d+)\.\s+(.+)$/.exec(line);
    if (!match) continue;
    rows.push({ selected: !!match[1], index: Number(match[2]) - 1, label: match[3].trim() });
    rowLines.push(lineIndex);
  }
  // A pure action menu (a review page with an unnumbered "Submit answers") has no numbered rows.
  if (!rows.length) return actionAt !== undefined
    ? {
      rows, startLine: 0, block: [], base: 0, special: -1, labelledSubmit: -1, end: 0, submitAt,
      submitSelected: actionSelected, active: actionSelected, current: 0, submit: 0, drafted: false, options: [],
    }
    : null;
  let start = rows.length - 1;
  while (start > 0 && rows[start - 1].index === rows[start].index - 1) start--;
  const block = rows.slice(Math.max(0, start));
  const base = block[0]?.index ?? 0;
  const startLine = rowLines[Math.max(0, start)] ?? 0;
  const specialRow = /^(?:\[[ xX✔✓-]?\]\s*)?Type something\.?$/i;
  const chatRow = /^(?:\[[ xX✔✓-]?\]\s*)?Chat about this$/i;
  let special = block.findIndex(row => specialRow.test(row.label));
  const chat = block.findIndex(row => chatRow.test(row.label));
  // Typed into, the custom row shows the draft instead of "Type something.". The rule above
  // "Chat about this" (or the unnumbered Submit directly above it) is the only proof left that
  // this row was the answer field; the row itself is not one of the question's options.
  let drafted = false;
  if (special < 0 && chat >= 2
    && !/^[✔✓☑]?\s*(?:submit(?:\s+answers)?|confirm|提交|确认)\.?$/i.test(block[chat - 1].label)) {
    const from = rowLines[start + chat - 1];
    const to = rowLines[start + chat];
    const between = from !== undefined && to !== undefined ? lines.slice(from + 1, to) : [];
    const divided = between.some(line => /^\s*─{3,}\s*$/.test(line)
      || /^\s*(?:[❯›>]\s*)?(?:submit(?:\s+answers)?|next)\.?\s*$/i.test(line));
    if (divided) {
      special = chat - 1;
      drafted = true;
    }
  }
  const labelledSubmit = block.findIndex(row => /^[✔✓☑]?\s*(?:submit(?:\s+answers)?|confirm|提交|确认)\.?$/i.test(row.label));
  // Rows after the first action row (custom answer / submit / chat) are not choices.
  const end = [special, chat, labelledSubmit]
    .filter(index => index >= 0)
    .reduce((left, index) => Math.min(left, index), block.length);
  const options = block.slice(0, end);
  // Only an action row below this block's first numbered row belongs to it; a transcript
  // above keeps its own old "❯ Next"/"Submit" line out of the current menu.
  const actionHere = actionAt !== undefined && actionAt > startLine;
  const submitSelected = actionHere && actionSelected;
  const bare = actionHere && submitAt !== undefined ? submitAt - start : undefined;
  const submit = bare !== undefined && bare >= 0 && bare <= block.length
    ? bare
    : labelledSubmit >= 0 ? block[labelledSubmit].index - base : undefined;
  const selected = block.find(row => row.selected);
  const current = selected ? selected.index - base : submit;
  const custom = special >= 0 ? block[special].index - base : undefined;
  return {
    rows, startLine, block, base, special, labelledSubmit, end,
    submitAt: actionHere ? submitAt : undefined, submitSelected,
    active: Boolean(selected) || submitSelected, current, custom, submit, drafted, options,
  };
}

/** The public menu shape used by the answer route; kept identical to the original parser. */
export function parseQuestionMenu(screen: string): Menu | null {
  const parsed = parseScreen(screen);
  if (!parsed || !parsed.active) return null;
  // The original parser only rejects a screen with neither a highlighted row nor a selected
  // Submit row; a selected Submit without a resolvable index keeps its undefined current.
  const current = parsed.current as number;
  return {
    current,
    count: parsed.options.length,
    ...(parsed.custom === undefined ? {} : { custom: parsed.custom }),
    ...(parsed.submit === undefined ? {} : { submit: parsed.submit }),
    ...(parsed.drafted ? { drafted: true } : {}),
  };
}

/** Strip decoration that does not change which question is on screen. */
export function normalizeLine(line: string): string {
  return line
    // Herdr reads with strip_ansi, but keep the parser safe if a caller passes raw text.
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .trim()
    .replace(/^[❯›>→]\s*/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/^\[[ xX✔✓☑-]?\]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const chrome = /^[\s│┃┆┇┊┋╭╮╰╯─━┄┅┈┉┌┐└┘├┤┬┴┼▁▔]+$|↑↓|←→|enter (?:to )?select|esc (?:to )?cancel|shift\+tab|space (?:to )?select|tab (?:to )?(?:toggle|select)/i;

/** The prompt line immediately above the menu; wrapped lines collapse to one line. */
function questionHead(screen: string, startLine: number): string {
  const lines = screen.split('\n');
  for (let index = Math.min(startLine - 1, lines.length - 1); index >= 0; index--) {
    if (chrome.test(lines[index])) continue;
    const value = normalizeLine(lines[index]);
    if (value && !chrome.test(value)) return value;
  }
  return '';
}

/** A plain terminal prompt has no numbered block; its last few lines are its identity. */
function textHead(screen: string): string {
  return screen.split('\n')
    .map(normalizeLine)
    .filter(value => value && !chrome.test(value))
    .slice(-3)
    .join('\n');
}

export function checkedLabel(label: string): boolean {
  return /^\s*\[[✔✓xX]\]/.test(label) || /^\s*[✔✓☑]/.test(label);
}

/**
 * A stable description of the visible prompt. Cursor position and checked state are
 * deliberately excluded: arrows and checkbox toggles are part of answering, not a new asking.
 */
export function promptShape(screen: string, pending?: PromptContext): PromptShape | null {
  const parsed = parseScreen(screen);
  if (parsed && parsed.active) {
    const rows = parsed.options.map(row => ({
      label: normalizeLine(row.label),
      checked: checkedLabel(row.label),
      selected: row.selected,
    }));
    return {
      kind: reviewing(screen) ? 'review' : 'menu',
      head: questionHead(screen, parsed.startLine),
      labels: rows.map(row => row.label),
      custom: parsed.custom !== undefined,
      submit: parsed.submit !== undefined,
      rows,
    };
  }
  // Pi's trust menu and Claude's safety check both use arrow rows rather than a
  // numbered menu. Their highlighted row is the only answerable position.
  const trustScreen = /^\s*[→❯›>]\s*(?:Trust|No, exit|Yes, I trust this folder)\s*$/m.test(screen)
    && /(?:Trust project folder|Quick safety check|I trust this folder)/i.test(screen);
  if (trustScreen) {
    const lines = screen.split('\n').map(line => line.trim()).filter(Boolean);
    const labels = lines
      .map(normalizeLine)
      .filter(line => /^(?:Trust|No, exit|Yes, I trust this folder|Trust parent folder|Do not trust)$/i.test(line));
    return {
      kind: 'trust',
      head: lines.find(line => /Trust project folder|Quick safety check/i.test(line)) ?? lines.slice(-3).join(' '),
      labels: labels.length ? labels : ['Trust'],
      custom: false,
      submit: false,
      rows: [],
    };
  }
  // A blocked terminal approval can render numbered rows without a cursor; pending.text is
  // the only evidence that this screen is a prompt rather than ordinary output.
  if (pending?.text) return { kind: 'text', head: textHead(screen), labels: [], custom: false, submit: false, rows: [] };
  return null;
}

/** The identity string shared by the client prompt id and the server-side confirmation key. */
export function shapeKey(shape: PromptShape): string {
  return JSON.stringify([shape.kind, shape.head, shape.labels, shape.custom, shape.submit]);
}

/**
 * Which of a multi-question prompt's questions the terminal is showing. Only a unique match
 * counts; the caller falls back to the client's reported index when the text is ambiguous.
 */
export function matchQuestionIndex(shape: PromptShape, questions: PromptContext['questions']): number | undefined {
  if (!questions?.length) return undefined;
  if (questions.length === 1) return 0;
  const head = shape.head.replace(/\s+/g, ' ').trim();
  if (head) {
    const byText = questions
      .map((question, index) => {
        const value = question.question.replace(/\s+/g, ' ').trim();
        return value && (head.includes(value) || value.includes(head)) ? index : -1;
      })
      .filter(index => index >= 0);
    if (byText.length === 1) return byText[0];
  }
  if (shape.labels.length) {
    const labels = shape.labels.map(label => label.replace(/\s+/g, ' ').trim());
    const byLabel = questions
      .map((question, index) => {
        const options = question.options.map(option => option.label.replace(/\s+/g, ' ').trim());
        return labels.every(label => options.includes(label)) ? index : -1;
      })
      .filter(index => index >= 0);
    if (byLabel.length === 1) return byLabel[0];
  }
  return undefined;
}
