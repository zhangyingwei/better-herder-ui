import type { AgentCapability } from '../../../shared/types.js';
import type {
  AgentAdapter,
  AgentPrompt,
  ParsedTranscript,
  TranscriptParseInput,
} from '../types.js';
import { codexAnswer } from './answer.js';
import { codexIsNoise, codexNativePrompts, codexScreenShowsPrompt, codexTerminalPrompt } from './prompt.js';

/**
 * Codex adapter: native questions and terminal approval prompts.
 *
 * Row parsing (`./parse.ts`) belongs to arch-core and is injected here rather than
 * imported directly so this adapter compiles and tests before that file lands.
 * Until a parser is registered, `transcript.parse` reports an unavailable
 * transcript instead of throwing — never a crash in the snapshot build.
 */
export type CodexTranscriptParser = (input: TranscriptParseInput) => ParsedTranscript;

let transcriptParser: CodexTranscriptParser | null = null;

/** Registration seam for `server/agents/codex/parse.ts` (arch-core). */
export function setCodexTranscriptParser(parser: CodexTranscriptParser | null): void {
  transcriptParser = parser;
}

type Transcript = ParsedTranscript['transcript'];

const unavailable = (reason: string): Transcript => ({ messages: [], source: 'unavailable', reason });

function promptList(parsed: ParsedTranscript, rows: unknown[]): AgentPrompt[] {
  const merged = new Map<string, AgentPrompt>();
  // This module is the source of truth for `request_user_input_async` shape:
  // its options are plain strings, which a generic interaction reader drops.
  for (const prompt of codexNativePrompts(rows)) merged.set(prompt.id, prompt);
  for (const prompt of parsed.prompts ?? []) if (!merged.has(prompt.id)) merged.set(prompt.id, prompt);
  return [...merged.values()];
}

function capabilities(input: Parameters<AgentAdapter['capabilities']>[0]): AgentCapability {
  const models = input.models.flatMap(model => {
    const value = model as { id?: unknown; name?: unknown; description?: unknown } | null;
    const id = typeof value?.id === 'string' ? value.id : '';
    if (!id) return [];
    return [{
      id,
      name: typeof value?.name === 'string' ? value.name : id,
      ...(typeof value?.description === 'string' ? { description: value.description } : {}),
    }];
  });
  return {
    kind: 'codex',
    name: 'Codex',
    available: input.available,
    models,
    reasoning: input.reasoning.filter(value => typeof value === 'string'),
    commands: [],
    supportsSubagents: true,
  };
}

export const codexAdapter: AgentAdapter = {
  kind: 'codex',

  capabilities,

  transcript: {
    parse(input) {
      let parsed: ParsedTranscript;
      try {
        // `server/agents/index.ts` registers ./parse.ts through the injection seam; a unit
        // test that constructs this adapter alone still gets an explicit unavailable result.
        parsed = transcriptParser
          ? transcriptParser(input)
          : { transcript: unavailable('Codex 行解析器尚未接入'), prompts: [] };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        parsed = { transcript: unavailable(`Codex 日志解析失败：${reason}`), prompts: [] };
      }
      try {
        return { transcript: parsed.transcript, prompts: promptList(parsed, input.rows) };
      } catch {
        return { transcript: parsed.transcript, prompts: parsed.prompts ?? [] };
      }
    },
    prompts(parsed) {
      return parsed.prompts ?? [];
    },
  },

  terminal: {
    detectPrompt(screen, context) {
      try {
        return codexTerminalPrompt(screen, context);
      } catch {
        return null;
      }
    },
    isNoise(screen) {
      return codexIsNoise(screen);
    },
    showsPrompt(screen, prompt) {
      return codexScreenShowsPrompt(screen, prompt);
    },
  },

  answer: {
    begin(prompt, choice) {
      return codexAnswer(prompt, choice);
    },
  },
};

export { codexAnswer, codexVerify } from './answer.js';
export {
  codexIsNoise,
  codexNativePromptStates,
  codexNativePrompts,
  codexPendingNativePrompts,
  codexPromptCallIds,
  codexQueueFooter,
  codexScreenShowsPrompt,
  codexTerminalPrompt,
  codexWorkingLine,
  isCodexPromptCall,
} from './prompt.js';
export type { CodexApprovalPrompt, CodexNativePromptContext, CodexNativePromptState } from './prompt.js';
