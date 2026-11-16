import type { AgentCapability } from '../../../shared/types.js';
import type {
  AgentAdapter,
  AgentPrompt,
  ParsedTranscript,
  TranscriptParseInput,
} from '../types.js';
import type { RecordLine } from '../shared/transcript.js';
import { claudeAnswer } from './answer.js';
import { parseClaudeTranscript } from './parse.js';
import { claudeIsNoise, claudeNativePrompts, claudeTerminalPrompt } from './prompt.js';

/**
 * Claude adapter assembly.
 *
 * Row parsing lives in `./parse.ts` (adapter-core). It returns the pure rows plus native
 * prompts; this module wraps them in the `{ transcript, prompts }` envelope and never lets a
 * malformed log throw into the snapshot build. The parser is still injectable so tests and
 * the caller can substitute one without touching this file.
 */
export type ClaudeTranscriptParser = (input: TranscriptParseInput) => ParsedTranscript;

let transcriptParser: ClaudeTranscriptParser | null = null;

/** Override the `./parse.ts` entry point (tests, or an Agent-specific variant). */
export function setClaudeTranscriptParser(parser: ClaudeTranscriptParser | null): void {
  transcriptParser = parser;
}

function unavailable(reason: string): ParsedTranscript {
  return { transcript: { messages: [], children: [], source: 'unavailable', reason }, prompts: [] };
}

function parseClaude(input: TranscriptParseInput): ParsedTranscript {
  try {
    if (transcriptParser) return transcriptParser(input);
    const parsed = parseClaudeTranscript(
      (Array.isArray(input?.rows) ? input.rows : []) as RecordLine[],
      input.input,
    );
    return {
      transcript: {
        messages: parsed.messages,
        source: 'native',
        ...(parsed.model ? { model: parsed.model } : {}),
        ...(parsed.reasoning ? { reasoning: parsed.reasoning } : {}),
        ...(parsed.background?.length ? { background: parsed.background } : {}),
        ...(parsed.messageOffsets && Object.keys(parsed.messageOffsets).length ? { messageOffsets: parsed.messageOffsets } : {}),
      },
      prompts: parsed.prompts,
    };
  } catch {
    return unavailable('无法解析 Claude 原生会话日志');
  }
}

export function createClaudeAdapter(parser?: ClaudeTranscriptParser): AgentAdapter {
  if (parser) transcriptParser = parser;
  return {
    kind: 'claude',

    capabilities(input): AgentCapability {
      return {
        kind: 'claude',
        name: 'Claude Code',
        available: input?.available === true,
        models: modelList(input?.models),
        reasoning: reasoningList(input?.reasoning),
        commands: [],
        supportsSubagents: true,
      };
    },

    transcript: {
      parse(input) {
        return parseClaude(input);
      },
      prompts(parsed) {
        try {
          const fromTranscript = claudeNativePrompts(parsed?.transcript?.messages ?? []);
          const ids = new Set(fromTranscript.map(prompt => prompt.id));
          const parsedPrompts = (Array.isArray(parsed?.prompts) ? parsed.prompts : [])
            .filter((prompt): prompt is AgentPrompt => !!prompt && !ids.has(prompt.id));
          return [...parsedPrompts, ...fromTranscript];
        } catch {
          return [];
        }
      },
    },

    terminal: {
      detectPrompt(screen, context) {
        return claudeTerminalPrompt(screen, context);
      },
      isNoise(screen) {
        return claudeIsNoise(screen);
      },
    },

    answer: {
      begin(prompt, choice) {
        return claudeAnswer(prompt, choice);
      },
    },
  };
}

export const claudeAdapter: AgentAdapter = createClaudeAdapter();

function modelList(models: unknown): AgentCapability['models'] {
  if (!Array.isArray(models)) return [];
  const list: AgentCapability['models'] = [];
  for (const item of models) {
    if (!item || typeof item !== 'object') continue;
    const value = item as { id?: unknown; name?: unknown; description?: unknown };
    if (typeof value.id !== 'string' || !value.id || typeof value.name !== 'string' || !value.name) continue;
    list.push({
      id: value.id,
      name: value.name,
      ...(typeof value.description === 'string' && value.description ? { description: value.description } : {}),
    });
  }
  return list;
}

function reasoningList(reasoning: unknown): string[] {
  return Array.isArray(reasoning) ? reasoning.filter((item): item is string => typeof item === 'string') : [];
}
