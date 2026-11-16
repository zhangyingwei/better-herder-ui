import type { AgentCapability } from '../../../shared/types.js';
import type {
  AgentAdapter,
  ParsedTranscript,
  TranscriptParseInput,
} from '../types.js';
import type { RecordLine } from '../shared/transcript.js';
import { piAnswer } from './answer.js';
import { parsePiTranscript } from './parse.js';
import { piIsNoise, piTerminalPrompt } from './prompt.js';

/**
 * Pi adapter assembly.
 *
 * Row parsing lives in `./parse.ts` (adapter-core). This module wraps its rows in the
 * `{ transcript, prompts }` envelope and degrades malformed logs to `unavailable` rather
 * than throwing. The parser stays injectable for tests and for a future variant.
 */
export type PiTranscriptParser = (input: TranscriptParseInput) => ParsedTranscript;

let transcriptParser: PiTranscriptParser | null = null;

/** Override the `./parse.ts` entry point (tests, or an Agent-specific variant). */
export function setPiTranscriptParser(parser: PiTranscriptParser | null): void {
  transcriptParser = parser;
}

function unavailable(reason: string): ParsedTranscript {
  return { transcript: { messages: [], children: [], source: 'unavailable', reason }, prompts: [] };
}

function parsePi(input: TranscriptParseInput): ParsedTranscript {
  try {
    if (transcriptParser) return transcriptParser(input);
    const parsed = parsePiTranscript(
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
      },
      prompts: parsed.prompts,
    };
  } catch {
    return unavailable('无法解析 Pi 原生会话日志');
  }
}

export function createPiAdapter(parser?: PiTranscriptParser): AgentAdapter {
  if (parser) transcriptParser = parser;
  return {
    kind: 'pi',

    capabilities(input): AgentCapability {
      return {
        kind: 'pi',
        name: 'Pi',
        available: input?.available === true,
        models: modelList(input?.models),
        reasoning: reasoningList(input?.reasoning),
        commands: [],
        supportsSubagents: false,
      };
    },

    transcript: {
      parse(input) {
        return parsePi(input);
      },
      prompts(parsed) {
        try {
          return Array.isArray(parsed?.prompts) ? parsed.prompts : [];
        } catch {
          return [];
        }
      },
    },

    terminal: {
      detectPrompt(screen, context) {
        return piTerminalPrompt(screen, context);
      },
      isNoise(screen) {
        return piIsNoise(screen);
      },
    },

    answer: {
      begin(prompt, choice) {
        return piAnswer(prompt, choice);
      },
    },
  };
}

export const piAdapter: AgentAdapter = createPiAdapter();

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
