/**
 * OMP (oh-my-pi) native session parsing: the active `parentId` branch, model/thinking
 * changes, message blocks and the "turn is still open" flag. Pure row parsing only.
 *
 * An OMP session file is a journal rather than a chat log: a fixed 256-byte `title`
 * record normally precedes the single `session` header, and every meaningful row is a
 * tree entry carrying `id`/`parentId`. The visible conversation is the parent chain of
 * the last entry, so file order is never the branch order.
 *
 * `piImagePaths` is reused (not copied) because OMP's `read` tool takes the same `path`
 * argument and only that call may preview a picture.
 */
import type { TranscriptInput } from '../../transcripts.js';
import {
  array, collector, fail, object, sameCwd, targetOf, text, timestamp,
  type AgentParseResult, type RecordLine, type Wire,
} from '../shared/transcript.js';
import { piImagePaths } from '../pi/parse.js';

/**
 * Entries that carry no conversation. Unknown entry types are counted, not displayed:
 * only a log where nothing at all is recognized fails, so a future OMP metadata row
 * cannot hide a readable conversation.
 */
const METADATA = new Set([
  'custom', 'custom_message', 'compaction', 'branch_summary', 'reset_boundary', 'label',
  'title', 'title_change', 'model_usage', 'usage', 'service_tier_change', 'mode_change',
  'session_info', 'session_init', 'ttsr_injection', 'credential_pin',
]);

/** OMP `model_change` writes the full routing id; Pi's `provider` + `modelId` is also read. */
function changeModel(entry: Wire): string {
  const native = text(entry.model);
  if (native) return native;
  const modelId = text(entry.modelId);
  if (!modelId) return '';
  const provider = text(entry.provider);
  return provider ? `${provider}/${modelId}` : modelId;
}

/**
 * OMP writes a lone "." text part on turns that only call tools; it is a transport
 * placeholder, not an answer. Keeping it would also break process-only folding, so the
 * transcript renders one 处理过程 row instead of 思考过程 + "." + 处理过程 per step.
 * User messages are never filtered: a person may genuinely send a single dot.
 */
function assistantContent(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.filter(block => {
    const item = object(block);
    return !(text(item.type) === 'text' && text(item.text).trim() === '.');
  });
}

/**
 * Whether the branch ends inside a turn that has not reported back yet. Herdr has no OMP
 * integration in this build, so the workbench derives its spinner from exactly these
 * four shapes: a user turn, a tool result, an assistant row whose tool calls are still
 * unanswered, and OMP's own `tool_execution_start` marker.
 */
function turnOpen(entry: Wire, unanswered: Set<string>): boolean {
  const type = text(entry.type);
  if (type === 'custom') return text(entry.customType) === 'tool_execution_start';
  if (type !== 'message') return false;
  const role = text(object(entry.message).role);
  if (role === 'user' || role === 'toolResult') return true;
  return role === 'assistant' && unanswered.size > 0;
}

export function parseOmpTranscript(records: RecordLine[], input: TranscriptInput): AgentParseResult {
  // The header is not necessarily the first line: a `title` record is written first.
  const headAt = records.findIndex(row => row.data.type === 'session');
  if (headAt < 0) fail('OMP 原生会话缺少会话头');
  const header = records[headAt].data, sessionId = text(header.id), version = Number(header.version);
  if (!sessionId || ![2, 3].includes(version) || !sameCwd(header.cwd, input.cwd)
    || (input.session.kind === 'id' && sessionId !== input.session.value)) fail('OMP 原生会话头与 Herdr 关联不一致或版本不支持');

  const out = collector(input, sessionId, timestamp(header.timestamp), {
    imagePaths: piImagePaths,
    // OMP puts the human-readable purpose of `task`, `ask` and `todo` in `arguments.i`;
    // a call that already has a shared target field (`command`, `path`, …) keeps it.
    toolTarget: (_name, args) => targetOf(args) || text(args.i),
  });

  const entries = records.slice(headAt + 1), index = new Map<string, RecordLine>();
  for (const row of entries) {
    if (row.data.type === 'session') fail('OMP 原生日志包含重复会话头');
    const id = text(row.data.id);
    if (!id) continue;
    // Two entries with one id make the parent chain ambiguous.
    if (index.has(id)) fail('OMP 原生会话分支链不完整');
    index.set(id, row);
  }

  // The default leaf is the last entry that belongs to the tree; trailing title/summary
  // rows without an id are not part of it.
  let leaf: RecordLine | undefined;
  for (const row of entries) if (text(row.data.id)) leaf = row;
  const branch: RecordLine[] = [], seen = new Set<string>();
  while (leaf) {
    const id = text(leaf.data.id);
    if (!id || seen.has(id)) fail('OMP 原生会话分支链不完整');
    seen.add(id); branch.push(leaf);
    const parent = leaf.data.parentId;
    if (parent === null) break;
    const parentId = text(parent);
    if (!parentId || !index.has(parentId)) fail('OMP 原生会话分支链不完整');
    leaf = index.get(parentId);
  }

  let recognized = 0, unknown = 0, model = '', reasoning = '';
  const unanswered = new Set<string>();
  const ordered = branch.reverse();
  for (const row of ordered) {
    const type = text(row.data.type);
    if (type === 'model_change') {
      const changed = changeModel(row.data);
      if (changed) model = changed;
      continue;
    }
    if (type === 'thinking_level_change') {
      const level = text(row.data.thinkingLevel);
      if (level) reasoning = level;
      continue;
    }
    if (type === 'message') {
      const payload = object(row.data.message), role = text(payload.role);
      recognized++;
      if (role === 'assistant') {
        const provider = text(payload.provider), modelId = text(payload.model);
        if (modelId) model = provider ? `${provider}/${modelId}` : modelId;
        // Tool calls and their results are separate entries; pairing is by id, never adjacency.
        for (const block of array(payload.content)) if (block.type === 'toolCall' && text(block.id)) unanswered.add(text(block.id));
      }
      if (role === 'user' || role === 'assistant') out.content(row, role, row.data.id, role === 'assistant' ? assistantContent(payload.content) : payload.content);
      if (role === 'toolResult') {
        const callId = text(payload.toolCallId);
        unanswered.delete(callId);
        out.result(callId, payload.isError === true, true, object(payload.details));
      }
      continue;
    }
    if (METADATA.has(type)) continue;
    unknown++;
  }
  if (unknown && !recognized) fail('无法识别 OMP 原生会话日志格式');

  // A trailing metadata row (`model_usage`, `title_change`, `usage`, …) does not close the
  // turn: the state belongs to the last row that can actually carry one. An explicit
  // `session_exit` is not such metadata — it is the CLI saying nothing runs any more, so an
  // aborted session whose last message is a tool result is not reported as live.
  let active = false;
  for (let at = ordered.length - 1; at >= 0; at--) {
    const entry = ordered[at].data, type = text(entry.type), custom = text(entry.customType);
    if (type === 'custom' && custom === 'session_exit') break;
    if (type === 'message' || (type === 'custom' && custom === 'tool_execution_start')) { active = turnOpen(entry, unanswered); break; }
  }
  return { messages: out.messages(), model, reasoning, active, prompts: [] };
}
