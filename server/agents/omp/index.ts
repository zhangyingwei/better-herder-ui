import type { AgentCapability } from '../../../shared/types.js';
import type {
  AgentAdapter,
  ParsedTranscript,
  TranscriptParseInput,
} from '../types.js';
import type { RecordLine } from '../shared/transcript.js';
import { piAnswer } from '../pi/answer.js';
import { parseOmpTranscript } from './parse.js';

/**
 * OMP adapter assembly.
 *
 * Row parsing lives in `./parse.ts`. This module wraps its rows in the
 * `{ transcript, prompts }` envelope and degrades a malformed log to `unavailable`
 * instead of throwing into the snapshot build.
 *
 * Subagents are read from the transcript reader (OMP writes each `task` child next to
 * its parent session), never through the runtime, so `supportsSubagents` stays false.
 * Terminal prompts are deliberately generic for now: OMP's approval and question text
 * is not verified, and guessing it would block input on an ordinary screen.
 */
function unavailable(reason: string): ParsedTranscript {
  return { transcript: { messages: [], children: [], source: 'unavailable', reason }, prompts: [] };
}

function parseOmp(input: TranscriptParseInput): ParsedTranscript {
  try {
    const parsed = parseOmpTranscript(
      (Array.isArray(input?.rows) ? input.rows : []) as RecordLine[],
      input.input,
    );
    return {
      transcript: {
        messages: parsed.messages,
        children: [],
        source: 'native',
        ...(parsed.model ? { model: parsed.model } : {}),
        ...(parsed.reasoning ? { reasoning: parsed.reasoning } : {}),
        ...(parsed.active !== undefined ? { active: parsed.active } : {}),
      },
      prompts: parsed.prompts,
    };
  } catch {
    return unavailable('无法解析 OMP 原生会话日志');
  }
}

export const ompAdapter: AgentAdapter = {
  kind: 'omp',

  capabilities(input): AgentCapability {
    return {
      kind: 'omp',
      name: 'OMP',
      available: input?.available === true,
      models: modelList(input?.models),
      reasoning: reasoningList(input?.reasoning),
      commands: [],
      supportsSubagents: false,
    };
  },

  transcript: {
    parse(input) {
      return parseOmp(input);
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
    // OMP has no parser here yet; an unrecognized screen is never treated as a prompt.
    detectPrompt() {
      return null;
    },
    isNoise() {
      return false;
    },
  },

  answer: {
    // The safety net for a prompt that only the terminal fallback could produce.
    begin(prompt, choice) {
      return piAnswer(prompt, choice);
    },
  },
};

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
