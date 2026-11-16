/**
 * Pi native log parsing: the active parentId branch, model/thinking changes and messages.
 * Pure row parsing only. Pi has no structured questions; its only native prompt today is
 * the directory trust menu, read from the terminal.
 */
import type { TranscriptInput } from '../../transcripts.js';
import {
  collector, fail, object, sameCwd, staticImagePaths, text, timestamp,
  type AgentParseResult, type RecordLine, type Wire,
} from '../shared/transcript.js';

/** Pi's `read` tool prefers `path`; only that call can preview a picture. */
export function piImagePaths(name: string, input: Wire): string[] {
  return name.toLowerCase() === 'read' ? staticImagePaths([text(input.path || input.file_path)]) : [];
}

export function parsePiTranscript(records: RecordLine[], input: TranscriptInput): AgentParseResult {
  const header = records[0].data;
  if (header.type !== 'session' || !text(header.id) || !sameCwd(header.cwd, input.cwd)
    || (input.session.kind === 'id' && header.id !== input.session.value) || ![2, 3].includes(Number(header.version))) fail('Pi 原生会话头与 Herdr 关联不一致或版本不支持');
  const out = collector(input, text(header.id), timestamp(header.timestamp), { imagePaths: piImagePaths });
  const entries = records.slice(1), index = new Map<string, RecordLine>();
  for (const row of entries) {
    if (row.data.type === 'session') fail('Pi 原生日志包含重复会话头');
    if (text(row.data.id)) index.set(text(row.data.id), row);
  }
  const path: RecordLine[] = [], seen = new Set<string>();
  let current = entries.at(-1);
  while (current) {
    const id = text(current.data.id);
    if (!id || seen.has(id)) fail('Pi 原生会话分支链不完整');
    seen.add(id); path.push(current);
    const parent = current.data.parentId;
    if (parent === null) break;
    if (!text(parent) || !index.has(text(parent))) fail('Pi 原生会话分支链不完整');
    current = index.get(text(parent));
  }
  const metadata = new Set(['model_change', 'thinking_level_change', 'usage', 'compaction', 'context_edit', 'branch_summary', 'custom', 'custom_message', 'label', 'session_info']);
  let recognized = 0, unknown = 0, model = '', reasoning = '';
  for (const row of path.reverse()) {
    const type = text(row.data.type);
    if (type === 'model_change') {
      const provider = text(row.data.provider), modelId = text(row.data.modelId);
      if (modelId) model = provider ? `${provider}/${modelId}` : modelId;
      continue;
    }
    if (type === 'thinking_level_change') {
      if (text(row.data.thinkingLevel)) reasoning = text(row.data.thinkingLevel);
      continue;
    }
    if (metadata.has(type)) continue;
    if (type !== 'message') { unknown++; continue; }
    const payload = object(row.data.message); recognized++;
    if (payload.role === 'assistant') {
      const provider = text(payload.provider), modelId = text(payload.model);
      if (modelId) model = provider ? `${provider}/${modelId}` : modelId;
    }
    if (payload.role === 'user' || payload.role === 'assistant') out.content(row, payload.role, row.data.id, payload.content);
    if (payload.role === 'toolResult') out.result(payload.toolCallId, payload.isError === true, true, object(payload.details));
  }
  if (unknown && !recognized) fail('无法识别 Pi 原生会话日志格式');
  return { messages: out.messages(), model, reasoning, prompts: [] };
}

/**
 * Whether the screen is Pi's directory trust gate. The answerable prompt (and its single
 * selectable row) belongs to the Pi prompt adapter; this predicate exists because a trust
 * screen with a moved cursor still blocks input without offering anything to answer.
 */
export function piTrustScreen(screen: string): boolean {
  return /Trust project folder\?/.test(screen);
}
