import type { AgentKind, AgentCapability, AnswerResponse, Message, MessageBlock, Status } from '../../shared/types.js';
import type { AgentTranscript, TranscriptInput, TranscriptPage } from '../transcripts.js';

/**
 * Per-Agent adapter boundary.
 *
 * Adapters are pure: they receive decoded transcript rows or terminal text and
 * return normalized data. IO, caching, Herdr state and HTTP routes stay outside.
 */
export type PromptKind = 'question' | 'approval' | 'trust' | 'queue' | 'plan' | 'unknown';
export type PromptSource = 'native' | 'terminal' | 'synthetic';
export type PromptConfidence = 'exact' | 'parsed' | 'fallback';

export interface AgentPromptOption {
  label: string;
  description?: string;
  /** Direct key the Agent accepts, e.g. "y", "p", "esc". */
  key?: string;
}

export interface AgentPromptQuestion {
  header?: string;
  question: string;
  options: AgentPromptOption[];
  multiSelect?: boolean;
  /** False when this question allows only its options; absent means free text is available. */
  custom?: boolean;
}

export interface AgentPrompt {
  /** Native call id, or a stable screen fingerprint. */
  id: string;
  kind: PromptKind;
  title: string;
  /** Approval context: why, and which command. */
  context?: { reason?: string; command?: string; text?: string };
  questions: AgentPromptQuestion[];
  allowCancel: boolean;
  source: PromptSource;
  confidence: PromptConfidence;
  promptId?: string;
  contentKey?: string;
  questionIndex?: number;
}

/**
 * A prompt read from a transcript is history until it is proven to be the
 * interaction the Agent waits on right now.
 */
export interface PromptRecord {
  prompt: AgentPrompt;
  identity: string;
  createdAt: string;
  lastSeenAt: string;
  status: 'pending' | 'answered' | 'expired' | 'cancelled';
  evidence: { agentStatus?: Status; terminalSeenAt?: string; nativeResultSeen?: boolean };
}

export type AnswerChoice =
  | { option: number; question?: number }
  | { toggle: number; question?: number }
  | { submit: true; question?: number }
  | { keys: string[] }
  | { text: string; question?: number }
  | { cancel: true };

export interface AnswerStep {
  kind: 'key' | 'text' | 'wait';
  value?: string;
  ms?: number;
}

export interface AnswerExecutionState {
  before: string;
  sent: AnswerStep[];
  attempt: number;
  current: string;
}

export interface VerificationRule {
  kind: 'prompt-gone' | 'option-selected' | 'native-appended';
  fingerprint?: string;
}

/** The adapter plans one step at a time; the dispatcher re-reads the screen between steps. */
export interface AnswerExecution {
  next(state: AnswerExecutionState): AnswerStep | undefined;
  verify(before: string, after: string): 'applied' | 'pending' | 'stale';
  maxSteps: number;
  timeoutMs: number;
  expect: VerificationRule;
}

export interface AnswerRequestV2 {
  choice: AnswerChoice;
  requestId: string;
  promptId: string;
  contentKey: string;
  questionIndex?: number;
}

export interface TerminalPromptContext {
  agentStatus: Status;
  inputReady: boolean;
  /** The previous fixed-screen text, when the caller has one. */
  before?: string;
  /** Known native prompt, if any; lets the terminal parser confirm or supersede it. */
  native?: AgentPrompt | null;
}

export interface TranscriptParseInput {
  kind: AgentKind;
  rows: unknown[];
  input: TranscriptInput;
  page?: TranscriptPage;
  /**
   * Subagent logs are parsed without parent-session association and with sidechain rows,
   * exactly like the pre-migration `claude(..., false, true)` call.
   */
  flags?: { mustAssociate?: boolean; includeSidechain?: boolean };
}

export interface ParsedTranscript {
  transcript: AgentTranscript;
  /** Native structured prompts, usually interaction blocks or tool calls. */
  prompts: AgentPrompt[];
}

export interface AgentAdapter {
  readonly kind: AgentKind;

  capabilities(input: { available: boolean; models: unknown[]; reasoning: string[] }): AgentCapability;

  transcript: {
    /** Parse already-decoded rows; IO/caching stays in the shared transcript layer. */
    parse(input: TranscriptParseInput): ParsedTranscript;
    /** Extract native structured prompts from the parsed transcript. */
    prompts(parsed: ParsedTranscript): AgentPrompt[];
  };

  terminal: {
    /** Parse a fixed-size screen; return null when it is not a prompt. */
    detectPrompt(screen: string, context: TerminalPromptContext): AgentPrompt | null;
    /** Known non-prompts: status lines, queued follow-up footer, working spinner. */
    isNoise(screen: string): boolean;
    /**
     * The screen waits on a terminal decision the adapter cannot turn into a card (for
     * example a Pi trust menu whose cursor moved off the default row). Input stays disabled
     * even though `detectPrompt` returns null. Absent means "no such state".
     */
    blocksInput?(screen: string): boolean;
    /**
     * Does this screen still show the exact native prompt? A generic menu/card shape is not
     * enough: a model picker can look like a question and must not inherit an old prompt.
     * Absent means "the caller has no agent-specific matcher"; callers keep their old rule.
     */
    showsPrompt?(screen: string, prompt: AgentPrompt): boolean;
  };

  answer: {
    /** Start one serialized answer; the dispatcher drives next() by re-reading the screen. */
    begin(prompt: AgentPrompt, choice: AnswerChoice): AnswerExecution;
  };

  /** Optional Agent-specific tool-card normalization. */
  tools?: { toBlocks(call: unknown): MessageBlock[] };
  /** Optional child/subagent projection. */
  children?: { parse(files: unknown[]): AgentTranscript['children'] };
  /** Optional footer/command/capability parsing. */
  config?: {
    parseModelFooter(screen: string): { model?: string; reasoning?: string };
  };
}

export type AnswerRouteResult = AnswerResponse & { prompt?: AgentPrompt };
export type AgentMessage = Message;
