import type { Message, MessageBlock, Run } from '../shared/types';

export type ConversationBlock = { block: MessageBlock; index: number };

export type ConversationItem =
  | { kind: 'block'; block: MessageBlock; index: number }
  | { kind: 'activity'; key: string; blocks: ConversationBlock[] };

/** Thinking, tool calls and applied file changes are process, not the answer itself. */
export function isProcessBlock(block: MessageBlock): boolean {
  return block.type === 'thinking' || block.type === 'tool' || block.type === 'file';
}

/** A background task keeps its own row: its status and output outlive the tool call. */
export const isBackgroundTool = (block: MessageBlock): boolean => block.type === 'tool' && !!block.background;

/** A message that only carries process: no answer text, question or slash command. */
export function isProcessOnlyMessage(blocks: MessageBlock[]): boolean {
  return blocks.length > 0 && blocks.every(isProcessBlock);
}

export const isCommandTool = (name: string): boolean => /shell|bash|exec|terminal|command/i.test(name);

/**
 * Fold consecutive process blocks into one activity group on phones. Text,
 * questions and slash commands stay outside so they still break the flow.
 * Two blocks is the minimum: folding a single step would add a tap for nothing.
 */
export function groupConversationBlocks(blocks: MessageBlock[], enabled: boolean): ConversationItem[] {
  if (!enabled) return blocks.map((block, index) => ({ kind: 'block', block, index }));
  const items: ConversationItem[] = [];
  let pending: ConversationBlock[] = [];
  const flush = () => {
    if (pending.length >= 2) items.push({ kind: 'activity', key: `activity:${pending[0].index}`, blocks: pending });
    else items.push(...pending.map(item => ({ kind: 'block' as const, ...item })));
    pending = [];
  };
  blocks.forEach((block, index) => {
    if (isProcessBlock(block) && !isBackgroundTool(block)) pending.push({ block, index });
    else { flush(); items.push({ kind: 'block', block, index }); }
  });
  flush();
  return items;
}

export interface ActivityStats {
  /** Unique paths, so editing the same file twice still reads as one file. */
  files: number;
  added: number;
  removed: number;
  commands: number;
  tools: number;
  thinking: number;
}

export type ConversationRow = { key: string; messages: Message[]; runs: Run[] };

/**
 * Native records often split one turn into a message per tool call. Fold the
 * consecutive process-only ones so a long turn reads as one row, not twenty.
 * Runs, answers and user messages break the fold.
 */
export function foldProcessRows(rows: ConversationRow[], enabled: boolean): ConversationRow[] {
  if (!enabled) return rows;
  const foldable = (row: ConversationRow) => row.runs.length === 0 && row.messages.length > 0 && row.messages.every(message =>
    message.role === 'assistant' && message.presentation !== 'terminal' && !message.contexts?.length && isProcessOnlyMessage(message.blocks)
    && !message.blocks.some(isBackgroundTool));
  const folded: ConversationRow[] = [];
  for (const row of rows) {
    const previous = folded.at(-1);
    if (previous && foldable(previous) && foldable(row)) previous.messages.push(...row.messages);
    else folded.push({ ...row, messages: [...row.messages] });
  }
  return folded;
}

export function activityStats(blocks: MessageBlock[]): ActivityStats {
  const paths = new Set<string>();
  let added = 0, removed = 0, commands = 0, tools = 0, thinking = 0;
  for (const block of blocks) {
    if (block.type === 'file') {
      paths.add(block.path);
      added += block.added ?? 0;
      removed += block.removed ?? 0;
    } else if (block.type === 'tool') {
      tools += 1;
      if (isCommandTool(block.name)) commands += 1;
    } else if (block.type === 'thinking') {
      thinking += 1;
    }
  }
  return { files: paths.size, added, removed, commands, tools, thinking };
}

/** Human-scale duration for the folded row; only real run timestamps feed it. */
export function formatDuration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 1) return '';
  const total = Math.round(seconds);
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes < 60) return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
}

/** Compact, fixed-width clock for the live running pill: 0:08, 12:34, 1:02:03. */
export function formatClock(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`;
}

export function activitySummary(blocks: MessageBlock[], durationSeconds?: number, live = false): { lead: string; detail: string } {
  const stats = activityStats(blocks);
  const duration = formatDuration(durationSeconds);
  // A live run has no endedAt yet, so duration is unknown; say what it is doing instead.
  const lead = live ? '处理中' : duration ? `处理 ${duration}` : '处理过程';
  const parts: string[] = [];
  if (stats.files) parts.push(`编辑 ${stats.files} 个文件`);
  if (stats.commands) parts.push(`运行 ${stats.commands} 条命令`);
  // Reads and searches stay out when there is already a file/command headline.
  if (!parts.length) {
    const otherTools = stats.tools - stats.commands;
    if (otherTools) parts.push(`调用 ${otherTools} 个工具`);
    else if (stats.thinking) parts.push(`${stats.thinking} 段思考`);
    else parts.push(`${blocks.length} 个步骤`);
  }
  return { lead, detail: parts.join(' · ') };
}
