import { Fragment, memo, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, DragEvent as ReactDragEvent, KeyboardEvent, ReactNode, Ref, RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { ReactVirtualizer, VirtualItem } from '@tanstack/react-virtual';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import type { Element, Root, RootContent } from 'hast';
import type { Agent, AgentCapability, AgentPrompt, AnswerOutcome, AnswerRequest, AnswerResponse, BackgroundTaskInfo, FileChange, FileEntry, HistoryAnchor, Message, MessageBlock, PendingInput, PendingMessage, Project, Run, SlashCommand, Status } from '../../shared/types';
import { commandForm, commandOffered, parseTypedCommand } from '../../shared/commands';
import { backgroundStatusLabel } from '../background-tasks';
import { findFileReferences, parseFileReference } from '../file-links';
import { userErrorText } from '../error-copy';
import { KIND_LABELS } from '../agent-kind';
import { matchMentionTargets, mentionText } from '../mentions';
import type { MentionTarget } from '../mentions';
import { ApiError } from '../api';
import { createRequestId } from '../id';
import { STATUS_TEXT, statusLabel } from '../status-copy';
import { addPromptHistory, loadPromptHistory, savePromptHistory } from '../prompt-history';
import { useHistoryDismiss } from '../use-history-dismiss';
import { useIsMobile } from '../modal';
import { activitySummary, foldProcessRows, formatClock, formatDuration, groupConversationBlocks, type ConversationBlock, type ConversationRow } from '../activity';
import { capsuleIndex } from '../capsule';
import { ConfigPicker } from './ConfigPicker';
import { InlineImage } from './InlineImage';
import { AgentMark } from './AgentMark';
import { StatusMark } from './StatusMark';
import type { StatusMarkTone } from './StatusMark';
import { FullscreenPage, Icon as SharedIcon, Popover, Sheet } from '../ui';
import type { IconName } from '../ui';
import './conversation.css';

// The browser sizes the composer with CSS where it can. Older Safari (before 26.2)
// still needs the scrollHeight measurement below.
const SUPPORTS_FIELD_SIZING = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');

export interface ConversationProps {
  agent: Agent;
  messages: Message[];
  runs: Run[];
  /** The checkout this transcript belongs to; image blocks load their bytes through it. */
  project: Project;
  capability?: AgentCapability;
  draft: { text: string; contexts: string[] };
  connected: boolean;
  offlineQueued?: boolean;
  /** The server could not save the draft, so a refresh would lose it. */
  draftSyncError?: string;
  keepKeyboardOpen: boolean;
  onDraft: (draft: { text: string; contexts: string[] }) => void;
  onSend: (confirm?: boolean) => Promise<void>;
  /** Saves the file and resolves to its project-relative path, which the draft references as context. */
  onUploadFile: (file: File) => Promise<string>;
  onStop: (runId: string) => Promise<void>;
  onRetry: (runId: string) => Promise<void>;
  onAnswer: (input: AnswerRequest) => Promise<AnswerResponse>;
  pending: PendingMessage[];
  onPendingSend: (id: string) => Promise<void>;
  onPendingReconcile: (id: string) => Promise<void>;
  onPendingDiscard: (id: string) => Promise<void>;
  /** Resends text that is already in the Herdr input box, without typing it again. */
  onPendingSubmit: (id: string) => Promise<void>;
  /** Clears only the matching text that is still in the Herdr input box. */
  onPendingClear: (id: string) => Promise<void>;
  /** Clears a draft this send never wrote, then sends the message again. */
  onPendingClearResend: (id: string) => Promise<void>;
  /** Sends the draft already in the box first, then this message once that turn ends. */
  onPendingSubmitResend: (id: string) => Promise<void>;
  onConfigure: (patch: { model?: string; reasoning?: string }) => Promise<void>;
  /** Drops a model/effort change still queued behind the running turn, so messages can go. */
  onCancelConfig: () => Promise<void>;
  onOpenFile: (path: string, change?: FileChange) => void;
  /** Opens the tools rail on the background task tab and reveals this task. */
  onOpenBackgroundTask: (taskId: string) => void;
  /** Session-level task state; fresher than an old message page can be. */
  backgroundTasks: BackgroundTaskInfo[];
  searchFiles: (query: string) => Promise<FileEntry[]>;
  listProjectFiles: (path: string) => Promise<FileEntry[]>;
  /** Other conversations in this project that `@` can reference by pane id. */
  mentionTargets?: MentionTarget[];
  listCommands?: (agentId: string) => Promise<SlashCommand[]>;
  suggestionsDismissed: boolean;
  onDismissSuggestions: () => void;
  onLoadEarlier?: () => Promise<void>;
  /** Two mounts of the same Agent (center and right rail) keep independent scroll positions. */
  scrollKey?: string;
  /** Lead-only content pinned directly above the composer (the weeco team capsule). */
  aboveComposer?: ReactNode;
}

type ComposerToken = { kind: 'mention' | 'command'; query: string; start: number; end: number };

export function getComposerToken(text: string, caret: number): ComposerToken | null {
  const before = text.slice(0, caret);
  const end = caret + (text.slice(caret).match(/^\S*/)?.[0].length ?? 0);
  const mention = before.match(/(?:^|\s)@([^\s@]*)$/u);
  if (mention) return { kind: 'mention', query: mention[1], start: caret - mention[1].length - 1, end };
  const command = before.match(/^\/([^\s/]*)$/u);
  return command ? { kind: 'command', query: command[1], start: 0, end } : null;
}

/** One arrow-key line: conversations first, then files. */
export function composerOptionAt(index: number, mentions: MentionTarget[], files: FileEntry[]): ComposerOption | null {
  if (index < 0) return null;
  if (index < mentions.length) return { kind: 'mention', target: mentions[index] };
  const file = files[index - mentions.length];
  return file ? { kind: 'file', file } : null;
}

export type ComposerOption = { kind: 'mention'; target: MentionTarget } | { kind: 'file'; file: FileEntry };

/** `queued` is Herdr's blocked state: the Agent is waiting for a person. */
function mentionTone(status: Status): StatusMarkTone {
  if (status === 'running') return 'running';
  if (status === 'queued') return 'attention';
  if (status === 'done') return 'done';
  if (status === 'error') return 'error';
  return 'idle';
}

/** Splits a draft so the leading slash command can render as one highlighted tag.
 * Only a command at the very start of the message counts; the rest follows verbatim. */
export function splitCommandHighlight(text: string): { command: string; rest: string } | null {
  const match = /^\/([^\s/]+)/.exec(text);
  return match ? { command: match[0], rest: text.slice(match[0].length) } : null;
}

export function getCommandSuggestions(commands: AgentCapability['commands'], query: string) {
  return commands.filter(({ name }) => {
    const normalized = name.replace(/^\//, '');
    return /^[a-z][\w:.-]*$/i.test(normalized) && normalized.toLowerCase().startsWith(query.toLowerCase());
  });
}

export interface TeammateMessage {
  /** The teammate session's address, e.g. go-agent-research. */
  id: string;
  /** Claude Code assigns a color per teammate; the mark borrows it as a hue. */
  color: string;
  /** What arrived: an idle notification, a plain report, or another envelope type. */
  kind: string;
  /** One readable line for the folded row. */
  summary: string;
  /** The report itself, shown as Markdown once opened. */
  body: string;
  /** ISO time carried by the envelope, when it has one. */
  time: string;
}

export interface TeammateGroup { items: TeammateMessage[]; rest: string }

const TEAMMATE_BLOCK = /<teammate-message([^>]*)>([\s\S]*?)<\/teammate-message>/g;
/** Codex delivers a subagent's final report to the parent session in this envelope. */
const SUBAGENT_BLOCK = /<subagent_notification>\s*(\{[\s\S]*?\})\s*<\/subagent_notification>/g;
/** Claude Code's transport around a delivered message; none of it is the message. */
const TEAMMATE_PREAMBLE = /^\s*Another Claude session sent a message:?\s*/i;
const TEAMMATE_NOTICE = /^\s*This came from another Claude session\b[\s\S]*?(?=\n\s*\n|$)/m;
const PASTED_SHELL = /^\s*<pasted_content[^>]*>([\s\S]*?)<\/pasted_content[^>]*>\s*$/;
const TEAMMATE_KINDS: Record<string, string> = { idle_notification: '空闲通知', message: '消息' };
const SUBAGENT_KINDS: Record<string, string> = { completed: '已完成', failed: '失败', error: '失败', cancelled: '已取消', canceled: '已取消', running: '进行中' };
/** Muted versions of the colors Claude Code hands out, so marks sit in the warm palette. */
const TEAMMATE_HUES: Record<string, string> = {
  blue: '#6c86ad', cyan: '#5f8f95', green: '#6f8b72', yellow: '#a39455',
  orange: '#ad8155', red: '#ad6b63', pink: '#ad7590', purple: '#8a7ba8',
};
const teammateField = (value: unknown) =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';

/** The opening of a report with its Markdown markings dropped: enough for two lines. */
function teammatePreview(body: string): string {
  const parts: string[] = [];
  let fence = false;
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (/^(?:```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence || !line || /^(?:-{3,}|\*{3,}|_{3,})$/.test(line) || /^\|?[\s:|-]+\|?$/.test(line)) continue;
    const plain = line
      .replace(/^[>#\s]+/, '').replace(/^[-*+\d.]+\s+/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').trim();
    if (!plain) continue;
    parts.push(plain);
    if (parts.join(' ').length >= 100) break;
  }
  const preview = parts.join(' ');
  return preview.length > 140 ? `${preview.slice(0, 140)}…` : preview;
}

/**
 * Another agent session's message arrives as Claude Code's transport: a preamble,
 * a <teammate-message> envelope and, for notifications, a JSON payload whose text
 * is one long escaped string. This keeps the report, its author and its kind, and
 * hands back whatever the user wrote around it.
 */
export function parseTeammateMessages(raw: string): TeammateGroup | null {
  if (!raw.includes('<teammate-message') && !raw.includes('<subagent_notification')) return null;
  const text = raw.replace(PASTED_SHELL, '$1').trim();
  const blocks = [...text.matchAll(TEAMMATE_BLOCK)];
  const subagents = [...text.matchAll(SUBAGENT_BLOCK)];
  if (!blocks.length && !subagents.length) return null;
  const items: TeammateMessage[] = [];
  for (const block of blocks) {
    const attrs = block[1] ?? '';
    const attr = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1]?.trim() ?? '';
    const rawBody = (block[2] ?? '').trim();
    let envelope: Record<string, unknown> | null = null;
    if (rawBody.startsWith('{') && rawBody.endsWith('}')) {
      try {
        const value = JSON.parse(rawBody);
        if (value && typeof value === 'object' && !Array.isArray(value)) envelope = value as Record<string, unknown>;
      } catch { envelope = null; }
    }
    const body = (envelope ? teammateField(envelope.result) || teammateField(envelope.summary) : rawBody).trim();
    if (!body) continue;
    const type = envelope ? teammateField(envelope.type) : '';
    items.push({
      id: attr('teammate_id') || (envelope ? teammateField(envelope.from) : '') || '同事',
      color: attr('color'),
      kind: (type && TEAMMATE_KINDS[type]) || type || '消息',
      summary: attr('summary') || (envelope ? teammateField(envelope.summary) : '') || teammatePreview(body),
      body,
      time: envelope ? teammateField(envelope.timestamp) : '',
    });
  }
  // Codex's envelope is `{ agent_path, status: { completed: "<report>" } }`; the report itself
  // is the message, and the transport JSON is never shown as user text.
  for (const block of subagents) {
    let value: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(block[1] ?? '');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed as Record<string, unknown>;
    } catch { value = null; }
    const status = value && value.status && typeof value.status === 'object' ? value.status as Record<string, unknown> : null;
    const entry = status ? Object.entries(status).find(([, body]) => typeof body === 'string' && body.trim()) : undefined;
    if (!entry) continue;
    const body = (entry[1] as string).trim();
    items.push({ id: '子代理', color: '', kind: SUBAGENT_KINDS[entry[0]] ?? '消息', summary: teammatePreview(body), body, time: '' });
  }
  if (!items.length) return null;
  let rest = text;
  for (const block of [...blocks, ...subagents]) rest = rest.split(block[0]).join('\n');
  rest = rest.replace(TEAMMATE_PREAMBLE, '').replace(TEAMMATE_NOTICE, '').trim();
  return { items, rest };
}

/** The clock a teammate envelope carries, keeping the date only when it is not today. */
function teammateTime(stamp: string): string {
  const date = new Date(stamp);
  if (!stamp || Number.isNaN(date.getTime())) return '';
  const clock = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  const today = new Date();
  return date.toDateString() === today.toDateString() ? clock : `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
}

export interface TaskBrief { run: string; member: string; role: string; turn: string; level: string; model: string }

/** weeco starts a member with one header line; that line becomes the folded card summary. */
export function parseTaskBrief(text: string): TaskBrief | null {
  const header = text.split('\n', 1)[0].trim();
  const match = /^weeco run (\S+); (.+)$/.exec(header);
  if (!match) return null;
  const fields = new Map<string, string>();
  for (const part of match[2].split(/;\s+/)) {
    const at = part.indexOf(':');
    if (at > 0) fields.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  // The member alias is the one field without a colon: "member backend".
  const member = /(?:^|;\s*)member\s+([^;]+)/.exec(match[2])?.[1]?.trim();
  const role = fields.get('role'), turn = fields.get('turn');
  if (!member || !role || !turn) return null;
  return { run: match[1], member, role, turn, level: fields.get('level') ?? '', model: fields.get('model') ?? '' };
}

const isActive = (status: Status) => status === 'running' || status === 'queued';

/** Announced once per transition, never on the clock ticking inside the running dock. */
const LIVE_PHASE_TEXT: Record<string, string> = {
  running: '开始运行',
  waiting: 'Agent 正在等待你的回答',
  done: '运行完成',
  failed: '运行失败',
  stopped: '运行已停止',
  idle: '',
};

/** Only a finished run with real timestamps gets a duration in the folded row. */
function runDurationSeconds(run?: Run): number | undefined {
  if (!run?.endedAt) return undefined;
  const started = Date.parse(run.startedAt);
  const ended = Date.parse(run.endedAt);
  return Number.isFinite(started) && Number.isFinite(ended) && ended > started ? (ended - started) / 1000 : undefined;
}
const isSyntheticHerdrRun = (run: Run) => run.steps.length === 1 && run.steps[0].id === 'herdr';

/**
 * The live run clock. It owns the one-second tick so the conversation tree and
 * its virtual rows never re-render just to advance a timer.
 */
const RunElapsed = memo(function RunElapsed({ startedAt }: { startedAt: string }) {
  const start = Date.parse(startedAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(start)) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [start]);
  if (!Number.isFinite(start)) return null;
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  const clock = formatClock(seconds);
  if (!clock) return null;
  return <span className="cv-running-elapsed" role="timer" aria-label={seconds < 1 ? '刚开始' : `已运行 ${formatDuration(seconds)}`}>
    <span className="cv-running-elapsed-sep" aria-hidden="true" />
    <span className="cv-running-elapsed-time">{clock}</span>
  </span>;
});
const errorText = (error: unknown) => userErrorText(error, '请稍后重试。');
const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The shared registry covers 15 of this file's 18 names. Three keep their
 * local geometry because the shared shape differs visibly (the shared `file`
 * is a folded-corner page, `tool` is a wrench, `terminal` has rounded corners):
 * replacing them would change the transcript's look, not just its shell.
 */
const LOCAL_ICON_PATHS: Partial<Record<IconName, string>> = {
  file: 'M12 3H5a1 1 0 0 0-1 1v16h16V11m-8-8 8 8h-8V3M8 15h8M8 18h5',
  tool: 'm8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16',
  terminal: 'M4 5h16v14H4zM8 10l3 3-3 3M13 16h4',
};

function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  const path = LOCAL_ICON_PATHS[name];
  if (!path) return <SharedIcon name={name} size={18} strokeWidth={1.5} className={className} />;
  return <svg className={className} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
}

function FileLink({ reference, change, children, onOpenFile }: { reference: string; change?: FileChange; children: ReactNode; onOpenFile: ConversationProps['onOpenFile'] }) {
  return <button type="button" className="cv-file-link" title={`打开 ${reference}`} onClick={() => onOpenFile(reference, change)}>{children}</button>;
}

function FileText({ text, onOpenFile }: { text: string; onOpenFile: ConversationProps['onOpenFile'] }) {
  const children: ReactNode[] = [];
  let offset = 0;
  for (const match of findFileReferences(text)) {
    children.push(text.slice(offset, match.start), <FileLink key={match.start} reference={match.reference.reference} onOpenFile={onOpenFile}>{text.slice(match.start, match.end)}</FileLink>);
    offset = match.end;
  }
  children.push(text.slice(offset));
  return <>{children}</>;
}

function rehypeFileLinks() {
  return (tree: Root) => {
    function visit(parent: Root | Element) {
      if (parent.type === 'element') {
        if (parent.tagName === 'a') {
          const reference = parseFileReference(String(parent.properties.href ?? ''), { explicit: true });
          // Encode local destinations before sanitization; this also preserves README.md:12.
          if (reference) parent.properties.href = encodeURIComponent(reference.reference);
          return;
        }
        if (['pre', 'script', 'style'].includes(parent.tagName)) return;
      }
      const source: RootContent[] = parent.children;
      parent.children = source.flatMap<RootContent>(node => {
        if (node.type === 'element') visit(node);
        if (node.type !== 'text') return [node];
        const children: (typeof node | Element)[] = [];
        let offset = 0;
        for (const match of findFileReferences(node.value)) {
          children.push({ type: 'text', value: node.value.slice(offset, match.start) }, {
            type: 'element', tagName: 'a', properties: { href: encodeURIComponent(match.reference.reference) },
            children: [{ type: 'text', value: node.value.slice(match.start, match.end) }],
          });
          offset = match.end;
        }
        children.push({ type: 'text', value: node.value.slice(offset) });
        return children;
      });
    }
    visit(tree);
  };
}

// Stable plugin and option identities: a fresh array would defeat Markdown's memo.
const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeFileLinks, rehypeSanitize];

/** The raw text of a hast subtree; a fenced block's copy button needs the source, not the JSX. */
function hastText(node: RootContent | Element): string {
  if (node.type === 'text') return node.value;
  if (node.type === 'element') return node.children.map(hastText).join('');
  return '';
}

/** `ts` from the `language-ts` class react-markdown puts on a fenced block's code. */
function codeLanguage(code: Element): string {
  const classNames = code.properties?.className;
  const names = Array.isArray(classNames) ? classNames.map(String) : typeof classNames === 'string' ? [classNames] : [];
  for (const name of names) {
    const match = /^language-(.+)$/u.exec(name);
    if (match) return match[1];
  }
  return '';
}

/** Copies the fenced block in place; the button itself reports the outcome. */
function CopyCodeButton({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resetTimer.current), []);
  async function copy() {
    let next: 'copied' | 'failed';
    try {
      await navigator.clipboard.writeText(text);
      next = 'copied';
    } catch {
      next = 'failed';
    }
    setState(next);
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setState('idle'), 2000);
  }
  const label = state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : '复制';
  return <button type="button" className={`cv-code-copy is-${state}`} aria-live="polite" onClick={() => void copy()}>
    {state === 'copied' && <Icon name="check" />}
    <span>{label}</span>
  </button>;
}

const Markdown = memo(function Markdown({ text, onOpenFile }: { text: string; onOpenFile: ConversationProps['onOpenFile'] }) {
  // The renderer table closes over `onOpenFile`; every other prop stays module-level.
  const components = useMemo<Components>(() => ({
    a: ({ href, children, title }) => {
      const reference = href ? parseFileReference(href, { explicit: true }) : null;
      if (reference) return <FileLink reference={reference.reference} onOpenFile={onOpenFile}>{children}</FileLink>;
      return href ? <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
    },
    img: ({ src, alt, title }) => <img src={src} alt={alt ?? ''} title={title} loading="lazy" referrerPolicy="no-referrer" />,
    pre: ({ node, children }) => {
      const code = node?.children.find(child => child.type === 'element' && child.tagName === 'code') as Element | undefined;
      const language = code ? codeLanguage(code) : '';
      const source = code ? hastText(code).replace(/\n$/u, '') : '';
      return <div className="cv-code-block">
        <div className="cv-code-bar">
          {language ? <span className="cv-code-lang">{language}</span> : <span />}
          <CopyCodeButton text={source} />
        </div>
        <pre>{children}</pre>
      </div>;
    },
  }), [onOpenFile]);
  return <div className="cv-markdown"><ReactMarkdown skipHtml remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={components}>{text}</ReactMarkdown></div>;
});

function Thinking({ block, onOpenFile }: { block: Extract<MessageBlock, { type: 'thinking' }>; onOpenFile: ConversationProps['onOpenFile'] }) {
  // Long thinking can be tens of kilobytes; parse its Markdown only when the reader opens it.
  const deferred = block.text.length > 2000;
  const [open, setOpen] = useState(false);
  return <details className="cv-thinking" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><Icon name="brain" /><span>思考过程{block.seconds !== undefined ? ` · ${block.seconds} 秒` : ''}</span></summary>
    {(!deferred || open) && <Markdown text={block.text} onOpenFile={onOpenFile} />}
  </details>;
}

/**
 * A phone-sized summary of one stretch of work: real duration and counts, with
 * the original thinking, tools and file cards one tap away. Nothing is invented
 * when the native record has no timestamps or output.
 */
// Memoized like MessageView: any unrelated workbench render (opening the phone
// drawer, a state event elsewhere) must not re-parse the Markdown inside a group.
const Activity = memo(function Activity({ blocks, project, durationSeconds, onOpenFile, onOpenBackgroundTask, backgroundTasks, changes, live = false }: { blocks: ConversationBlock[]; project: Project; durationSeconds?: number; onOpenFile: ConversationProps['onOpenFile']; onOpenBackgroundTask: ConversationProps['onOpenBackgroundTask']; backgroundTasks: BackgroundTaskInfo[]; changes?: Map<string, FileChange>; live?: boolean }) {
  const summary = activitySummary(blocks.map(item => item.block), durationSeconds, live);
  return <details className="cv-activity">
    <summary>
      <Icon name="spark" />
      <span className={`cv-activity-lead${live ? ' is-live' : ''}`}>{summary.lead}</span>
      <span className="cv-activity-detail">{summary.detail}</span>
      <Icon name="chevron" className="cv-activity-chevron" />
    </summary>
    <div className="cv-activity-body">
      {blocks.map(item => <Block key={item.index} block={item.block} project={project} user={false} onOpenFile={onOpenFile} onOpenBackgroundTask={onOpenBackgroundTask} backgroundTasks={backgroundTasks} changes={changes} />)}
    </div>
  </details>;
});

/** The shell tag stays where the command was started; the tools rail holds the details. */
function BackgroundAnchor({ block, backgroundTasks, onOpen }: { block: Extract<MessageBlock, { type: 'tool' }>; backgroundTasks: BackgroundTaskInfo[]; onOpen: ConversationProps['onOpenBackgroundTask'] }) {
  const task = backgroundTasks.find(item => item.id === block.background!.id) ?? block.background!;
  const label = backgroundStatusLabel(task.status);
  return <button type="button" className={`cv-bg-anchor is-${task.status}`} title={`${label}：${block.target}（点击在工具面板查看）`} aria-label={`后台任务：${block.target}，${label}，点击在工具面板查看`} onClick={() => onOpen(task.id)}>
    <Icon name="terminal" />
    <span className="cv-bg-anchor-label">后台</span>
    <span className="cv-bg-anchor-target">{block.target}</span>
    <span className="cv-bg-anchor-dot" aria-hidden="true" />
  </button>;
}

/** The member bootstrap prompt is still the first user turn; only its header stays visible. */
function TaskBriefCard({ brief, text, onOpenFile }: { brief: TaskBrief; text: string; onOpenFile: ConversationProps['onOpenFile'] }) {
  return <details className="cv-task-brief">
    <summary>
      <Icon name="task" />
      <span className="cv-task-brief-lead">任务指派 · {brief.member}</span>
      <span className="cv-task-brief-role">{brief.role}</span>
      <span className="cv-task-brief-meta">turn {brief.turn}{brief.level ? ` · ${brief.level}` : ''}</span>
      <Icon name="chevron" className="cv-task-brief-chevron" />
    </summary>
    <div className="cv-task-brief-body"><FileText text={text} onOpenFile={onOpenFile} /></div>
  </details>;
}

/**
 * One report from another agent session inside your own bubble: who sent it, what
 * kind of message it is, and its first line. Short reports are shown whole; a long
 * one folds, and opening it parses its Markdown.
 */
function TeammateCard({ item, onOpenFile }: { item: TeammateMessage; onOpenFile: ConversationProps['onOpenFile'] }) {
  const [open, setOpen] = useState(false);
  const foldable = item.body.length > 240;
  const hue = TEAMMATE_HUES[item.color.toLowerCase()] ?? '#6f8b72';
  const stamp = teammateTime(item.time);
  const head = <span className="cv-teammate-head">
    <span className="cv-teammate-mark" style={{ background: `${hue}1f`, color: hue }} aria-hidden="true">{item.id.slice(0, 1).toUpperCase()}</span>
    <span className="cv-teammate-id">{item.id}</span>
    <span className="cv-teammate-kind">{item.kind}</span>
    {stamp && <time className="cv-teammate-time" dateTime={item.time}>{stamp}</time>}
  </span>;
  if (!foldable) return <div className="cv-teammate is-static">
    <div className="cv-teammate-summary">{head}</div>
    <div className="cv-teammate-body"><Markdown text={item.body} onOpenFile={onOpenFile} /></div>
  </div>;
  return <details className="cv-teammate" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cv-teammate-summary">
      {head}
      <Icon name="chevron" className="cv-teammate-chevron" />
      {!open && !!item.summary && <span className="cv-teammate-preview">{item.summary}</span>}
    </summary>
    {open && <div className="cv-teammate-body"><Markdown text={item.body} onOpenFile={onOpenFile} /></div>}
  </details>;
}

function Block({ block, project, user, changes, onOpenFile, onOpenBackgroundTask, backgroundTasks }: { block: MessageBlock; project: Project; user: boolean; changes?: Map<string, FileChange>; onOpenFile: ConversationProps['onOpenFile']; onOpenBackgroundTask: ConversationProps['onOpenBackgroundTask']; backgroundTasks: BackgroundTaskInfo[] }) {
  switch (block.type) {
    case 'text': {
      if (!user) return <Markdown text={block.text} onOpenFile={onOpenFile} />;
      const brief = parseTaskBrief(block.text);
      if (brief) return <TaskBriefCard brief={brief} text={block.text} onOpenFile={onOpenFile} />;
      const teammates = parseTeammateMessages(block.text);
      if (teammates) return <>
        {teammates.items.map((item, index) => <TeammateCard key={`${item.id}-${index}`} item={item} onOpenFile={onOpenFile} />)}
        {!!teammates.rest && <div className="cv-user-text"><FileText text={teammates.rest} onOpenFile={onOpenFile} /></div>}
      </>;
      return <div className="cv-user-text"><FileText text={block.text} onOpenFile={onOpenFile} /></div>;
    }
    case 'thinking': return <Thinking block={block} onOpenFile={onOpenFile} />;
    case 'tool': {
      if (block.background) return <BackgroundAnchor block={block} backgroundTasks={backgroundTasks} onOpen={onOpenBackgroundTask} />;
      const commandWithArguments = /shell|bash|exec|terminal|command/i.test(block.name) && /\s/u.test(block.target.trim());
      const reference = commandWithArguments ? null : parseFileReference(block.target);
      // The tool row and its file card open the same edit, so both carry the change.
      const change = changes?.get(block.target);
      return <div className="cv-tool">
      <Icon name="tool" /><strong>{block.name}</strong><code title={block.target}>{reference
        ? <FileLink reference={reference.reference} change={change} onOpenFile={onOpenFile}>{block.target}</FileLink> : block.target}</code>
      {block.status && <span className="cv-tool-status">{statusLabel(block.status)}</span>}
    </div>;
    }
    case 'interaction': return block.answered ? <div className="cv-interaction">
      {block.questions.map((question, index) => <div className="cv-interaction-question" key={index}>
        <span className="cv-interaction-mark" aria-hidden="true">?</span>
        <div><strong>{question.question}</strong>{!!question.options.length && <span className="cv-interaction-options">{question.options.map(option => option.label).join(' · ')}</span>}</div>
      </div>)}
    </div> : null;
    // A slash command is what you said; it keeps your bubble and only the command itself is monospace.
    case 'command': return <div className="cv-command-text"><code className="cv-command-name">{block.name}</code>{block.args ?? ''}</div>;
    // A picture the Agent read is part of the answer, not a step in its process trace.
    case 'image': return <InlineImage project={project} path={block.path} onOpen={onOpenFile} />;
    case 'file': return <button type="button" className="cv-file-card" onClick={() => onOpenFile(block.path, block.change)} title={block.path}>
      <Icon name="file" /><span className="cv-file-path">{block.path}</span><span className="cv-file-stats">
        {block.added !== undefined && <span className="cv-added">+{block.added}</span>}
        {block.removed !== undefined && <span className="cv-removed">−{block.removed}</span>}
      </span>{block.applied && <span className="cv-applied">已应用</span>}
    </button>;
  }
}

// Markdown parsing is not cached by react-markdown, so unchanged messages must not re-render:
// a keystroke changes only the draft, and every other message keeps its object identity.
/** Keys that answer a dialog the panel cannot parse: navigation, confirmation and digits. */
const TERMINAL_KEYS: [string, string][] = [
  ['up', '↑'], ['down', '↓'], ['left', '←'], ['right', '→'],
  ['enter', 'Enter'], ['esc', 'Esc'], ['tab', 'Tab'], ['space', '空格'],
  ['y', 'y'], ['n', 'n'], ['0', '0'], ['1', '1'], ['2', '2'], ['3', '3'],
  ['4', '4'], ['5', '5'], ['6', '6'], ['7', '7'], ['8', '8'], ['9', '9'],
];
/** The smaller set a parsed question needs, so the card stays readable on a phone. */
const QUESTION_KEYS: [string, string][] = [['up', '↑'], ['down', '↓'], ['enter', 'Enter'], ['esc', 'Esc'], ['y', 'y'], ['n', 'n']];

/**
 * A terminal frame and the keys that act on it. Both surfaces that hand the terminal to the
 * person use this one block: a parsed question, and a failed send whose screen could not be read.
 */
function TerminalFrame({ text, keys, busy, disabled, label = '快捷按键', onKey }: { text: string; keys: [string, string][]; busy: string; disabled: boolean; label?: string; onKey: (key: string) => void }) {
  return <>
    {!!text && <pre className="cv-pending-output" aria-label="终端当前画面">{text}</pre>}
    {keys.length > 0 && <div className="cv-pending-keys" role="group" aria-label={label}>
      {keys.map(([key, keyLabel]) => <button type="button" key={key} disabled={disabled || busy === key} onClick={() => onKey(key)}>{busy === key ? <span className="cv-spinner" /> : keyLabel}</button>)}
    </div>}
  </>;
}

/**
 * A send failed because the terminal shows a dialog or picker the workbench cannot read. The
 * failed message carries that frame, so the question card's own layout shows it inline and
 * forwards the person's keys through the answer endpoint.
 */
function TerminalHelpCard({ item, connected, onKey, anchorRef }: { item: PendingMessage; connected: boolean; onKey: (key: string) => Promise<void>; anchorRef: RefObject<HTMLElement | null> }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  async function press(key: string) {
    if (busy || !connected) return;
    setBusy(key); setError('');
    try { await onKey(key); }
    catch (caught) { setError(userErrorText(caught)); }
    finally { setBusy(''); }
  }
  return <section className="cv-pending cv-pending-inline" aria-label="终端需要处理" ref={anchorRef}>
    <div className="cv-pending-heading">
      <span className="cv-pending-dot" aria-hidden="true" />
      <strong>终端里有一个需要你处理的画面</strong>
    </div>
    <p className="cv-pending-notice">用下面的按键处理弹窗或选择，处理好后回到消息重新发送。</p>
    <TerminalFrame text={item.terminal ?? ''} keys={TERMINAL_KEYS} busy={busy} disabled={!connected} onKey={key => void press(key)} />
    {error && <p className="cv-composer-error" role="alert">{error}</p>}
  </section>;
}

const MessageView = memo(function MessageView({ message, agentName, project, onOpenFile, onOpenBackgroundTask, backgroundTasks, streaming, onMount, durationSeconds, mobile, onOpenSendMenu, onRetryDelivery, onReconcileDelivery, onDiscardDelivery, onSubmitDelivery, onClearDelivery, onClearResendDelivery, onSubmitResendDelivery }: {
  message: Message; agentName: string; project: Project; onOpenFile: ConversationProps['onOpenFile']; onOpenBackgroundTask: ConversationProps['onOpenBackgroundTask']; backgroundTasks: BackgroundTaskInfo[]; streaming: boolean; onMount: (id: string, node: HTMLElement | null) => void; durationSeconds?: number; mobile: boolean;
  onOpenSendMenu: (message: Message) => void; onRetryDelivery: (message: Message) => Promise<void>; onReconcileDelivery: (message: Message) => Promise<void>; onDiscardDelivery: (message: Message) => Promise<void>;
  onSubmitDelivery: (message: Message) => Promise<void>; onClearDelivery: (message: Message) => Promise<void>; onClearResendDelivery: (message: Message) => Promise<void>; onSubmitResendDelivery: (message: Message) => Promise<void>;
}) {
  const mount = useCallback((node: HTMLElement | null) => onMount(message.id, node), [message.id, onMount]);
  // Phones fold the trace so the answer stays above the fold; desktop keeps the full log.
  const items = useMemo(() => groupConversationBlocks(
    message.blocks,
    mobile && message.role === 'assistant' && message.presentation !== 'terminal',
  ), [message.blocks, mobile, message.role, message.presentation]);
  // A tool row and its file card name the same path; one change serves both entry points.
  const changes = useMemo(() => {
    const map = new Map<string, FileChange>();
    for (const block of message.blocks) if (block.type === 'file' && block.change) map.set(block.path, block.change);
    return map;
  }, [message.blocks]);
  // Delivery status sits beside the bubble, never inside it, so the bubble never changes height.
  const delivery = message.role === 'user' ? message.delivery : undefined;
  const [menuOpen, setMenuOpen] = useState(false);
  const [resolveMode, setResolveMode] = useState<'clear' | 'submit' | null>(null);
  const [deliveryBusy, setDeliveryBusy] = useState<'retry' | 'reconcile' | 'discard' | 'submit' | 'clear' | 'clearResend' | 'submitResend' | null>(null);
  const [deliveryActionError, setDeliveryActionError] = useState('');
  const statusRef = useRef<HTMLDivElement>(null);
  // A retry that succeeds turns into a spinner and an upserted status removes the menu anyway.
  useEffect(() => { if (delivery !== 'error' && delivery !== 'unconfirmed' && delivery !== 'typed_not_submitted') setMenuOpen(false); }, [delivery]);
  useEffect(() => { if (!menuOpen) setResolveMode(null); }, [menuOpen]);
  // The foreign draft this failed send reported; resolving is offered only for that exact text.
  const foreignDraft = delivery === 'error' && !message.deliveryBlockedBy ? message.deliveryDraft : undefined;
  async function runDeliveryAction(action: 'retry' | 'reconcile' | 'discard' | 'submit' | 'clear' | 'clearResend' | 'submitResend') {
    if (!message.pendingId || deliveryBusy) return;
    setDeliveryActionError('');
    setDeliveryBusy(action);
    try {
      await (action === 'retry' ? onRetryDelivery(message)
        : action === 'reconcile' ? onReconcileDelivery(message)
        : action === 'discard' ? onDiscardDelivery(message)
        : action === 'submit' ? onSubmitDelivery(message)
        : action === 'clear' ? onClearDelivery(message)
        : action === 'clearResend' ? onClearResendDelivery(message)
        : onSubmitResendDelivery(message));
      setMenuOpen(false);
    } catch (error) {
      // The server records the failure on this message. Typed actions keep the menu
      // open with the refusal text so it never reads as a success.
      if (action === 'submit' || action === 'clear' || action === 'clearResend' || action === 'submitResend') {
        setDeliveryActionError(error instanceof Error ? error.message : '操作失败，请在 Herdr 中处理。');
      } else {
        setMenuOpen(false);
      }
    } finally { setDeliveryBusy(null); }
  }
  if (!message.blocks.length && !delivery && !message.contexts?.length) return null;
  return <article ref={mount} data-message-id={message.id} className={`cv-message cv-message-${message.role}${delivery ? ' cv-message-has-status' : ''}${streaming ? ' cv-message-streaming' : ''}`} onAnimationEnd={event => {
    if (event.target === event.currentTarget) event.currentTarget.classList.remove('cv-message-enter');
  }} aria-label={message.role === 'user' ? '你的消息' : message.role === 'system' ? '系统消息' : `${agentName} 的消息`}>
    {message.presentation === 'terminal' && <div className="cv-terminal-heading">终端实时输出</div>}
    {items.map(item => item.kind === 'activity'
      // Only the trailing group is still running; a group followed by answer text already finished.
      ? <Activity key={item.key} blocks={item.blocks} project={project} durationSeconds={durationSeconds} onOpenFile={onOpenFile} onOpenBackgroundTask={onOpenBackgroundTask} backgroundTasks={backgroundTasks} changes={changes} live={streaming && item === items.at(-1)} />
      : message.presentation === 'terminal' && item.block.type === 'text'
        ? <pre className="cv-terminal-output" key={item.index}><FileText text={item.block.text} onOpenFile={onOpenFile} /></pre>
        : <Block key={item.index} block={item.block} project={project} user={message.role === 'user'} onOpenFile={onOpenFile} onOpenBackgroundTask={onOpenBackgroundTask} backgroundTasks={backgroundTasks} changes={changes} />)}
    {!!message.contexts?.length && <div className="cv-message-contexts">{message.contexts.map((path, index) =>
      <button type="button" key={`${path}-${index}`} onClick={() => onOpenFile(path)} title={path}><Icon name="file" /><span>{path}</span></button>,
    )}</div>}
    {delivery && <div className="cv-send-status" ref={statusRef}>
      {delivery === 'sending'
        ? <span className="cv-send-spinner" role="status" aria-label="发送中"><span className="cv-spinner" /></span>
        : delivery === 'typed_not_submitted'
          ? <>
            <button type="button" className="cv-send-typed" aria-label="已填入输入框但未发送，点击处理" title={message.deliveryError || '已填入输入框但未发送'} aria-haspopup={mobile ? 'dialog' : 'menu'} aria-expanded={menuOpen || undefined} onClick={() => { setDeliveryActionError(''); if (mobile) onOpenSendMenu(message); else setMenuOpen(open => !open); }}>
              {deliveryBusy === 'submit' || deliveryBusy === 'clear' ? <span className="cv-spinner" /> : '…'}
            </button>
            {menuOpen && !mobile && <Popover open onClose={() => { setMenuOpen(false); setDeliveryActionError(''); }} title="已填入输入框，未发送" role="menu" header={false} anchor={statusRef.current} align="end" width={132} className="cv-send-menu is-overlay">
              {deliveryActionError && <p className="cv-send-menu-error" role="alert">{deliveryActionError}</p>}
              <button type="button" role="menuitem" disabled={!!deliveryBusy} onClick={() => void runDeliveryAction('submit')}>{deliveryBusy === 'submit' ? <span className="cv-spinner" /> : '补发'}</button>
              <button type="button" role="menuitem" disabled={!!deliveryBusy} onClick={() => void runDeliveryAction('clear')}>{deliveryBusy === 'clear' ? <span className="cv-spinner" /> : '清空'}</button>
              <button type="button" role="menuitem" className="is-danger" disabled={!!deliveryBusy} onClick={() => void runDeliveryAction('discard')}>删除</button>
            </Popover>}
          </>
          : <>
            <button type="button" className={delivery === 'unconfirmed' ? 'cv-send-unconfirmed' : 'cv-send-failed'} aria-label={delivery === 'unconfirmed' ? '送达未确认，点击检查' : '发送失败，点击重新发送'} title={message.deliveryError || (delivery === 'unconfirmed' ? '送达未确认；请先在 Herdr 中查看，避免重复发送。' : '发送失败')} aria-haspopup={mobile ? 'dialog' : 'menu'} aria-expanded={menuOpen || undefined} onClick={() => { if (mobile) onOpenSendMenu(message); else setMenuOpen(open => !open); }}>
              {deliveryBusy === 'retry' || deliveryBusy === 'reconcile' ? <span className="cv-spinner" /> : delivery === 'unconfirmed' ? '…' : '!'}
            </button>
            {menuOpen && !mobile && <Popover open onClose={() => setMenuOpen(false)} title={delivery === 'unconfirmed' ? '送达未确认' : '发送失败'} role="menu" header={false} anchor={statusRef.current} align="end" width={foreignDraft ? 200 : 120} className="cv-send-menu is-overlay">
              {deliveryActionError && <p className="cv-send-menu-error" role="alert">{deliveryActionError}</p>}
              {foreignDraft && <p className="cv-send-menu-note">输入框里未发送的内容：<span>{foreignDraft}</span></p>}
              {delivery === 'unconfirmed'
                ? <>
                  <button type="button" role="menuitem" disabled={!!deliveryBusy} onClick={() => void runDeliveryAction('reconcile')}>检查状态</button>
                  <button type="button" role="menuitem" className="is-danger" disabled={!!deliveryBusy} onClick={() => void runDeliveryAction('discard')}>删除</button>
                </>
                : resolveMode && foreignDraft
                  ? <>
                    <p className="cv-send-menu-note">{resolveMode === 'clear' ? '清空后会把这条消息重新发送。' : '会先按回车发送输入框里的内容，等这一轮结束后再发送这条消息。'}</p>
                    <button type="button" role="menuitem" disabled={!!deliveryBusy} onClick={() => void runDeliveryAction(resolveMode === 'clear' ? 'clearResend' : 'submitResend')}>{deliveryBusy === 'clearResend' || deliveryBusy === 'submitResend' ? <span className="cv-spinner" /> : resolveMode === 'clear' ? '确认清空并重发' : '确认先发送'}</button>
                    <button type="button" role="menuitem" disabled={!!deliveryBusy} onClick={() => setResolveMode(null)}>取消</button>
                  </>
                  : <>
                    {foreignDraft && <button type="button" role="menuitem" disabled={!!deliveryBusy} onClick={() => setResolveMode('submit')}>先发送输入框内容，再发这条</button>}
                    {foreignDraft && <button type="button" role="menuitem" disabled={!!deliveryBusy} onClick={() => setResolveMode('clear')}>清空输入框并重发</button>}
                    <button type="button" role="menuitem" disabled={!!deliveryBusy} onClick={() => void runDeliveryAction('retry')}>重新发送</button>
                    <button type="button" role="menuitem" className="is-danger" disabled={!!deliveryBusy} onClick={() => void runDeliveryAction('discard')}>删除</button>
                  </>}
            </Popover>}
          </>}
    </div>}
  </article>;
});

/**
 * A whole turn can arrive as one assistant message per tool call. On phones
 * those messages collapse into one summary row while keeping every real block.
 */
const ProcessGroup = memo(function ProcessGroup({ messages, agentName, project, onOpenFile, onOpenBackgroundTask, backgroundTasks, streamingMessageId, onMount, durationSeconds }: {
  messages: Message[]; agentName: string; project: Project; onOpenFile: ConversationProps['onOpenFile']; onOpenBackgroundTask: ConversationProps['onOpenBackgroundTask']; backgroundTasks: BackgroundTaskInfo[];
  streamingMessageId: string | undefined; onMount: (id: string, node: HTMLElement | null) => void; durationSeconds?: number;
}) {
  const blocks = useMemo(() => {
    let index = 0;
    return messages.flatMap(message => message.blocks.map(block => ({ block, index: index++ })));
  }, [messages]);
  const changes = useMemo(() => {
    const map = new Map<string, FileChange>();
    for (const item of blocks) if (item.block.type === 'file' && item.block.change) map.set(item.block.path, item.block.change);
    return map;
  }, [blocks]);
  const streaming = messages.some(message => message.id === streamingMessageId);
  const attach = useCallback((node: HTMLElement | null) => {
    for (const message of messages) onMount(message.id, node);
  }, [messages, onMount]);
  return <article ref={attach} data-message-id={messages[0].id} className={`cv-message cv-message-assistant${streaming ? ' cv-message-streaming' : ''}`} onAnimationEnd={event => {
    if (event.target === event.currentTarget) event.currentTarget.classList.remove('cv-message-enter');
  }} aria-label={`${agentName} 的消息`}>
    <Activity blocks={blocks} project={project} durationSeconds={durationSeconds} onOpenFile={onOpenFile} onOpenBackgroundTask={onOpenBackgroundTask} backgroundTasks={backgroundTasks} changes={changes} live={streaming} />
  </article>;
});

function RunCard({ run, connected, busy, pending, error, onAction }: {
  run: Run; connected: boolean; busy: boolean; pending?: 'stop' | 'retry'; error?: string;
  onAction: (runId: string, action: 'stop' | 'retry') => Promise<void>;
}) {
  const active = isActive(run.status);
  return <section className={`cv-run cv-run-${run.status}`} aria-label="运行状态" data-run-id={run.id}>
    <div className="cv-run-header">
      {active ? <span className="cv-run-dot cv-run-pulse" aria-hidden="true" /> : <span className="cv-run-dot" aria-hidden="true" />}
      <span role="status">{STATUS_TEXT[run.status]}</span>
      {active && <button type="button" className="cv-text-button" disabled={!connected || !!pending} onClick={() => void onAction(run.id, 'stop')}>{pending === 'stop' ? '正在停止…' : '停止'}</button>}
      {(run.status === 'error' || run.status === 'cancelled') && <button type="button" className="cv-text-button" disabled={!connected || busy || !!pending} onClick={() => void onAction(run.id, 'retry')}><Icon name="retry" />{pending === 'retry' ? '正在重试…' : '重试'}</button>}
    </div>
    {!!run.steps.length && <ol className="cv-run-steps" aria-label="运行步骤">{run.steps.map(step => <li key={step.id} className={`cv-step cv-step-${step.status}`}>
      <span aria-hidden="true">{step.status === 'done' ? '✓' : step.status === 'error' ? '!' : step.status === 'cancelled' ? '−' : '·'}</span>
      <span>{step.label}</span><span className="cv-sr-only">（{STATUS_TEXT[step.status]}）</span>
    </li>)}</ol>}
    {run.error && <p className="cv-error">{run.error}</p>}
    {error && <p className="cv-error" role="alert">{error}</p>}
  </section>;
}

type AnswerHandlers = { delivered?: () => void; applied?: () => void };

/**
 * The blocked Agent's question lives in the transcript, right after the reply it belongs to.
 * It used to sit above the composer, where a long question covered the conversation the
 * answer depends on; here the reader scrolls the reply and the options in one stream.
 */
/**
 * Terminal approvals repeat the direct key at the end of the label, e.g. "Yes, proceed (y)".
 * The card already renders that key as a badge, so drop the duplicate suffix for display.
 */
function withoutKeyHint(label: string, key?: string): string {
  if (!key) return label;
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return label.replace(new RegExp(`\\s*\\(${escaped}\\)\\s*$`, 'i'), '');
}

/**
 * Pick the card shape from the adapter's normalized prompt. An unparsed prompt keeps the raw
 * terminal card; a plan still answers through the question card. Only a payload without a
 * prompt (an older server) falls back to its flattened kind or the questions it carries.
 */
function cardKind(promptKind: AgentPrompt['kind'] | undefined, pendingKind: PendingInput['kind'], questionCount: number): 'question' | 'approval' | 'trust' | 'terminal' {
  if (!promptKind) return pendingKind ?? (questionCount ? 'question' : 'terminal');
  if (promptKind === 'unknown') return 'terminal';
  if (promptKind === 'approval' || promptKind === 'trust') return promptKind;
  return 'question';
}

function PendingAnswer({ agentName, pendingInput, connected, onAnswer, anchorRef }: {
  agentName: string;
  pendingInput: PendingInput;
  connected: boolean;
  onAnswer: ConversationProps['onAnswer'];
  anchorRef?: RefObject<HTMLElement | null>;
}) {
  const [answerInput, setAnswerInput] = useState('');
  const [answering, setAnswering] = useState('');
  const [answerError, setAnswerError] = useState('');
  // A phone has no Shift and a one-line field has nowhere to put a newline, so
  // its Enter must not submit: the button is the only way to send an answer.
  const mobileLayout = useIsMobile();
  // A transient explanation (question changed / unknown outcome) plus the retry entry for an
  // attempt whose delivery could not be confirmed. The card stays mounted until the server
  // removes the question, so a failed answer never looks like a successful one.
  const [answerNotice, setAnswerNotice] = useState('');
  const [retry, setRetry] = useState<{ input: AnswerRequest; marker: string; promptId?: string; contentKey?: string; handlers?: AnswerHandlers } | null>(null);
  const [answeredQuestions, setAnsweredQuestions] = useState<number[]>([]);
  // The terminal shows one question at a time, so the card does too; a new call starts over.
  const [questionView, setQuestionView] = useState<number | null>(null);
  // Left/right arrows browse the other questions without answering them out of order.
  const [toggledOptions, setToggledOptions] = useState<string[]>([]);
  const pendingQuestions = pendingInput.questions ?? [];
  // The normalized prompt is the contract; an Agent kind or a legacy wire id never picks the shape.
  const kind = cardKind(pendingInput.prompt?.kind, pendingInput.kind, pendingQuestions.length);
  const isApproval = kind === 'approval';
  const isTrust = kind === 'trust';
  const structured = kind === 'question' || isTrust;
  const isTerminal = kind === 'terminal';
  const pendingCallId = pendingInput.callId ?? '';
  // A multi-question AskUserQuestion renders one question per terminal screen; showing them all
  // made every click after the first land on the wrong menu. Prefer the server-identified
  // question: another device may already have answered an earlier one.
  const firstUnanswered = pendingQuestions.findIndex((_, index) => !answeredQuestions.includes(index));
  const activeQuestionIndex = pendingInput.questionIndex !== undefined && pendingInput.questionIndex < pendingQuestions.length && !answeredQuestions.includes(pendingInput.questionIndex)
    ? pendingInput.questionIndex
    : firstUnanswered;
  const activeQuestion = activeQuestionIndex >= 0 ? pendingQuestions[activeQuestionIndex] : undefined;
  const questionCount = pendingQuestions.length;
  // The arrows browse neighbouring questions, but only the terminal's current one can be answered.
  const viewIndex = activeQuestionIndex < 0 ? -1 : Math.min(questionView ?? activeQuestionIndex, questionCount - 1);
  const viewedQuestion = viewIndex >= 0 ? pendingQuestions[viewIndex] : undefined;
  const viewingActive = viewIndex === activeQuestionIndex;
  // An approval is one command with a few direct answers; it never pages like AskUserQuestion.
  const approvalIndex = activeQuestionIndex >= 0 ? activeQuestionIndex : 0;
  const approvalQuestion = isApproval ? pendingQuestions[approvalIndex] : undefined;
  const approvalAnswered = isApproval && answeredQuestions.includes(approvalIndex);
  // A terminal fallback still accepts free text, but never pretends its screen is a question.
  const showAnswerForm = !isApproval && !isTrust && (isTerminal || pendingQuestions.length === 0 || (!!viewedQuestion && viewedQuestion.custom !== false && !!activeQuestion && viewingActive));
  // Stay on the answered question instead of jumping ahead: a moving pointer would otherwise
  // hover-highlight the same slot on the next question and look like a carried-over selection.
  const markAnswered = (index: number) => { setAnsweredQuestions(list => list.includes(index) ? list : [...list, index]); setQuestionView(index); };
  const showQuestion = (next: number) => {
    if (next < 0 || next >= questionCount) return;
    // Moving between questions must not carry the previous button's focus into the new one.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setQuestionView(next);
  };
  useEffect(() => { setAnsweredQuestions(pendingInput.answered ?? []); setQuestionView(null); }, [pendingInput.promptId ?? pendingCallId]);
  // A failed submit ends the asking (a new prompt id) but the terminal keeps its checked rows;
  // keep the local checkmarks by only resetting them when the actual prompt call changes.
  useEffect(() => { setToggledOptions([]); }, [pendingCallId]);
  // The panel's own answers are also recorded by the server, so a remount restores progress
  // instead of re-showing the first question while the terminal has already moved on.
  const serverAnswered = (pendingInput.answered ?? []).join(',');
  useEffect(() => {
    if (!serverAnswered) return;
    setAnsweredQuestions(list => {
      const next = new Set(list);
      for (const index of serverAnswered.split(',').map(Number)) next.add(index);
      return next.size === list.length ? list : [...next].sort((a, b) => a - b);
    });
  }, [pendingCallId, serverAnswered]);

  async function answer(input: AnswerRequest, marker: string, handlers?: AnswerHandlers): Promise<AnswerOutcome | 'failed'> {
    if (answering) return 'failed';
    setAnswering(marker); setAnswerError(''); setAnswerNotice(''); setRetry(null);
    // Every attempt gets a fresh id; a retry after an unknown outcome must re-read the question
    // (the server refuses a stale promptId/contentKey) instead of repeating a blind key press.
    // `contentKey` and `questionIndex` let the answer route prove it still acts on the asking the
    // card rendered; the shared `AnswerRequest` type predates those V2 fields.
    const payload: AnswerRequest & { contentKey?: string; questionIndex?: number } = {
      ...input,
      requestId: createRequestId(),
      ...(pendingInput.promptId ? { promptId: pendingInput.promptId } : {}),
      ...(pendingInput.contentKey ? { contentKey: pendingInput.contentKey } : {}),
      ...(pendingInput.questionIndex !== undefined ? { questionIndex: pendingInput.questionIndex } : {}),
    };
    const timeoutError = new Error('回答请求超时，可以重试或取消提问。');
    let timer = 0;
    try {
      // Without a deadline a stalled terminal read leaves every answer button disabled forever.
      const response = await Promise.race([onAnswer(payload), new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(timeoutError), 20000); })]);
      if (response.outcome === 'delivered') {
        handlers?.delivered?.();
        if (input.text) setAnswerInput('');
        return 'delivered';
      }
      if (response.outcome === 'applied') { handlers?.applied?.(); return 'applied'; }
      if (response.outcome === 'stale') { setAnswerNotice('问题已经更新，请按最新选项回答。'); return 'stale'; }
      if (response.outcome === 'not-waiting') { setAnswerNotice('这个问题已经由终端处理。'); return 'not-waiting'; }
      setAnswerNotice('无法确认回答是否生效。请检查对话内容后重试。');
      setRetry({ input, marker, handlers, promptId: pendingInput.promptId, contentKey: pendingInput.contentKey });
      return response.outcome;
    } catch (error) {
      if (error === timeoutError) {
        setAnswerNotice('无法确认回答是否生效。请检查对话内容后重试。');
        setRetry({ input, marker, handlers, promptId: pendingInput.promptId, contentKey: pendingInput.contentKey });
        return 'unknown';
      }
      const code = error instanceof ApiError ? error.code : undefined;
      if (code === 'prompt_changed') { setAnswerNotice('问题已经更新，请按最新选项回答。'); return 'stale'; }
      if (code === 'not_waiting') { setAnswerNotice('这个问题已经由终端处理。'); return 'not-waiting'; }
      if (code === 'answer_unknown') {
        setAnswerNotice('无法确认回答是否生效。请检查对话内容后重试。');
        setRetry({ input, marker, handlers, promptId: pendingInput.promptId, contentKey: pendingInput.contentKey });
        return 'unknown';
      }
      setAnswerError(userErrorText(error));
      setRetry({ input, marker, handlers, promptId: pendingInput.promptId, contentKey: pendingInput.contentKey });
      return 'failed';
    }
    finally { window.clearTimeout(timer); setAnswering(''); }
  }
  function retryLast() {
    if (!retry) return;
    // contentKey identifies the question itself; promptId also changes when an uncertain attempt
    // rotates the epoch, so comparing promptId would block every legitimate retry. If the
    // question content changed under us, do not send the old option to the new question.
    const changed = retry.contentKey !== undefined && retry.contentKey !== pendingInput.contentKey;
    if (changed) {
      setRetry(null);
      setAnswerNotice('问题已经更新，请按最新选项回答。');
      return;
    }
    const attempt = retry;
    setRetry(null);
    void answer(attempt.input, attempt.marker, attempt.handlers);
  }

  return <section className={`cv-pending cv-pending-inline cv-pending-${kind}`} aria-label={isApproval ? 'Agent 等待审批' : 'Agent 等待回答'} ref={anchorRef}>
    <div className="cv-pending-heading">
      <span className="cv-pending-dot" aria-hidden="true" />
      <strong>{isApproval ? `${agentName} 正在等待审批` : isTrust ? pendingInput.prompt?.title ?? `${agentName} 需要确认项目目录信任` : `${agentName} 正在等待你的回答`}</strong>
      {questionCount > 1 && structured && <span className="cv-pending-count">问题 {Math.max(1, viewIndex + 1)} / {questionCount}</span>}
      <button type="button" className="cv-pending-cancel" title={isApproval ? '向 Agent 发送 Esc，拒绝这次审批' : isTrust ? '取消（不信任这个目录）' : '向 Agent 发送 Esc，取消这次提问'} disabled={!connected || !!answering} onClick={() => void answer({ cancel: true }, 'cancel')}>{answering === 'cancel' ? <span className="cv-spinner" /> : isApproval ? '取消审批' : '取消提问'}</button>
    </div>
    {pendingInput.uncertain && !answerNotice && <p className="cv-pending-notice">这道题可能已经失效；重新回答会先核对终端。</p>}
    {isApproval && <>
      {pendingInput.context?.reason && <p className="cv-pending-approval-reason">{pendingInput.context.reason}</p>}
      {pendingInput.context?.command && <pre className="cv-pending-command" aria-label="待审批命令"><code>{pendingInput.context.command}</code></pre>}
      {approvalQuestion?.question && approvalQuestion.question !== pendingInput.context?.reason && <p className="cv-pending-approval-question">{approvalQuestion.question}</p>}
      {approvalQuestion && !approvalAnswered && <div className="cv-pending-approval-options" role="group" aria-label="审批选项">
        {approvalQuestion.options.map((option, optionIndex) => {
          const marker = `approval-${optionIndex}`;
          const picked = answering === marker;
          return <button type="button" key={option.label} className={`cv-pending-approval-option${picked ? ' is-picked' : ''}`} disabled={!connected || !!answering} onClick={() => void answer({ option: optionIndex, answered: approvalIndex }, marker, { delivered: () => markAnswered(approvalIndex) })}>
            <span className="cv-pending-approval-copy">
              <span className="cv-pending-approval-label">{picked && <span className="cv-spinner" />}{withoutKeyHint(option.label, option.key)}</span>
              {option.description && <span className="cv-pending-approval-desc">{option.description}</span>}
            </span>
            {option.key && <kbd className="cv-pending-key">{option.key}</kbd>}
          </button>;
        })}
      </div>}
    </>}
    {structured && viewedQuestion && <div className="cv-pending-question">
      <p className="cv-pending-q">{viewedQuestion.header && <span className="cv-pending-q-head">{viewedQuestion.header}</span>}{viewedQuestion.question}</p>
      {questionCount > 1 && <div className="cv-pending-nav">
        <button type="button" className="cv-pending-arrow" disabled={viewIndex <= 0 || !!answering} onClick={() => showQuestion(viewIndex - 1)}>‹ 上一题</button>
        <button type="button" className="cv-pending-arrow" disabled={viewIndex >= questionCount - 1 || !!answering} onClick={() => showQuestion(viewIndex + 1)}>下一题 ›</button>
      </div>}
      <div className="cv-pending-options" role="group" aria-label={viewedQuestion.question}>
        {viewedQuestion.options.map((option, optionIndex) => {
          const marker = `option-${viewIndex}-${optionIndex}`;
          const picked = answering === marker;
          const optionKey = `${viewIndex}-${optionIndex}`;
          const checked = picked || toggledOptions.includes(optionKey);
          return <button type="button" key={option.label} className={checked ? 'is-picked' : undefined} aria-pressed={checked || undefined} disabled={!connected || !!answering || !viewingActive} onClick={() => void answer({ option: optionIndex, ...(viewedQuestion.multiSelect ? { toggle: true } : { answered: viewIndex }) }, marker, viewedQuestion.multiSelect
            ? { applied: () => setToggledOptions(list => list.includes(optionKey) ? list.filter(key => key !== optionKey) : [...list, optionKey]) }
            : { delivered: () => markAnswered(viewIndex) })}>
            <span className="cv-pending-option-text">
              <strong>{optionIndex + 1}. {option.label}{picked && <span className="cv-spinner" />}</strong>
              {option.description && <span>{option.description}</span>}
            </span>
            {checked && <span className="cv-pending-check" aria-hidden="true"><Icon name="check" /></span>}
          </button>;
        })}
      </div>
      {viewedQuestion.multiSelect && <button type="button" className="cv-pending-submit" disabled={!connected || !!answering || !viewingActive} onClick={() => void answer({ submit: true, answered: viewIndex }, `submit-${viewIndex}`, { delivered: () => markAnswered(viewIndex) })}>{answering === `submit-${viewIndex}` ? <span className="cv-spinner" /> : '提交选择'}</button>}
      {!viewingActive && <p className="cv-pending-lock">{viewIndex < activeQuestionIndex ? '这个问题的回答已经提交。' : '终端正在依次询问，请先回答前面的问题。'}</p>}
    </div>}
    {!isTerminal && pendingQuestions.length > 0 && !activeQuestion && <p className="cv-pending-wait" role="status"><span className="cv-spinner" />已回答，等待 Agent 继续…</p>}
    {!isApproval && !isTrust && <TerminalFrame
      text={pendingInput.text ?? ''}
      keys={structured ? [] : QUESTION_KEYS}
      busy={answering}
      disabled={!connected || !!answering}
      label="快捷回答"
      onKey={key => void answer({ keys: [key] }, key)}
    />}
    {structured && viewedQuestion?.custom === false && viewingActive && <p className="cv-pending-lock">这个问题只能从选项中选择。</p>}
    {showAnswerForm && <form className="cv-pending-answer" onSubmit={event => { event.preventDefault(); if (answerInput.trim()) void answer({ text: answerInput, ...(activeQuestionIndex >= 0 ? { answered: activeQuestionIndex } : {}) }, 'text', { delivered: () => { if (activeQuestion) markAnswered(activeQuestionIndex); } }); }}>
      <input aria-label="回答内容" placeholder={mobileLayout ? '或输入文字回答，点发送回答按钮' : '或输入文字回答，Enter 发送'} value={answerInput} disabled={!connected || !!answering} onChange={event => { setAnswerInput(event.currentTarget.value); setAnswerError(''); }} onKeyDown={event => {
        // Implicit form submission is the browser's default action for Enter here.
        if (!mobileLayout || event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== 'Enter') return;
        event.preventDefault();
      }} />
      <button type="submit" disabled={!connected || !!answering || !answerInput.trim()}>{answering === 'text' ? <span className="cv-spinner" /> : '发送回答'}</button>
    </form>}
    {answerNotice && <p className="cv-pending-notice" role="status">{answerNotice}</p>}
    {retry && <button type="button" className="cv-pending-retry" disabled={!connected || !!answering} onClick={retryLast}>{answering ? <span className="cv-spinner" /> : '重试'}</button>}
    {answerError && <p className="cv-composer-error" role="alert">{answerError}</p>}
  </section>;
}

export type ComposerProps = Pick<ConversationProps, 'agent' | 'capability' | 'draft' | 'connected' | 'offlineQueued' | 'draftSyncError' | 'keepKeyboardOpen' | 'onDraft' | 'onSend' | 'onUploadFile' | 'onStop' | 'onConfigure' | 'onCancelConfig' | 'searchFiles' | 'listProjectFiles' | 'mentionTargets' | 'listCommands' | 'pending' | 'onPendingSend' | 'onPendingReconcile' | 'onPendingDiscard' | 'onPendingSubmit' | 'onPendingClear'> & {
  activeRun?: Run;
  stopping?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  /** The transcript hands a file drop to the attachment pipeline it owns. */
  apiRef?: Ref<ComposerHandle>;
  /** The textarea grew or shrank a line; the transcript settles to the new bottom in the same frame. */
  onComposerGrow?: (state: { wasAtBottom: boolean; topBefore: number }) => void;
};

export type ComposerHandle = { addFiles: (files: File[], ignoredFolders?: number) => void };

type Attachment = { id: number; name: string; image: boolean; previewUrl?: string; path?: string; status: 'uploading' | 'ready' | 'error'; error?: string };
type Picker = { path: string; entries: FileEntry[] | null; selected: string[]; status: 'loading' | 'done' | 'error'; error: string };
const maxAttachmentBytes = 20 * 1024 * 1024;
const maxAttachments = 6;
const maxContexts = 20;
const attachmentType = /^image\/(?:png|jpe?g|gif|webp)$/i;
const imageName = /\.(?:png|jpe?g|gif|webp)$/i;

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function Composer({ agent, capability, draft, connected, offlineQueued, draftSyncError, keepKeyboardOpen, onDraft, onSend, onUploadFile, onConfigure, onCancelConfig, searchFiles, listProjectFiles, mentionTargets = [], listCommands, activeRun, pending, onPendingSend, onPendingDiscard, onPendingSubmit, onPendingClear, inputRef, apiRef, onComposerGrow }: ComposerProps) {
  const ownInputRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = inputRef ?? ownInputRef;
  const popupRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLFormElement>(null);
  const highlightInnerRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const sendingRef = useRef(false);
  const submittedRef = useRef<string | null>(null);
  const searchRef = useRef(searchFiles);
  searchRef.current = searchFiles;
  const [sending, setSending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [sendError, setSendError] = useState('');
  const [configApplyError, setConfigApplyError] = useState('');
  const [focused, setFocused] = useState(false);
  const [isComposing, setIsComposing] = useState(false);
  const [caret, setCaret] = useState(draft.text.length);
  const [dismissedToken, setDismissedToken] = useState('');
  // Sent prompts live on this device only, newest first, one list per Agent.
  const [history, setHistory] = useState<string[]>(() => loadPromptHistory(agent.id));
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [searchRevision, setSearchRevision] = useState(0);
  const [fileSearch, setFileSearch] = useState<{ query: string; status: 'loading' | 'done' | 'error'; files: FileEntry[]; error?: string }>({ query: '', status: 'loading', files: [] });
  const [commandCatalog, setCommandCatalog] = useState<SlashCommand[]>(capability?.commands ?? []);
  const [commandStatus, setCommandStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const commandRequest = useRef(0);
  const [confirmCommand, setConfirmCommand] = useState<{ name: string; text: string } | null>(null);
  const [menuRoom, setMenuRoom] = useState<number | null>(null);
  const [queueAction, setQueueAction] = useState<{ id: string; action: 'send' | 'discard' } | null>(null);
  // Text left in the Herdr input box is not queued: it needs its own resend/clear
  // notice above the composer, and only the newest typed pending drives it.
  const [typedAction, setTypedAction] = useState<'submit' | 'clear' | null>(null);
  const [typedActionError, setTypedActionError] = useState('');
  // Uploaded files live where the Agent can read them; the draft carries their
  // project-relative path as a context file, never as visible prompt text.
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const attachmentSeq = useRef(0);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The "+" menu offers project files and local uploads; the project picker browses directories.
  const [addMenu, setAddMenu] = useState<'menu' | 'project' | null>(null);
  const [picker, setPicker] = useState<Picker>({ path: '', entries: null, selected: [], status: 'loading', error: '' });
  const [pickerRevision, setPickerRevision] = useState(0);
  // Desktop popovers inherit the composer's width, the way the old in-flow
  // popups did; a layout effect keeps the anchor and its width in step.
  const [composerWidth, setComposerWidth] = useState<number>();
  const addMenuRef = useRef<HTMLDivElement>(null);
  // Phones get iOS action sheets and page sheets instead of popovers above the composer.
  const mobileLayout = useIsMobile();
  const browseRef = useRef(listProjectFiles);
  browseRef.current = listProjectFiles;
  const mounted = useRef(true);
  const draftRef = useRef(draft); draftRef.current = draft;
  const attachmentsRef = useRef(attachments); attachmentsRef.current = attachments;
  const fallbackCommandsRef = useRef(capability?.commands ?? []);
  fallbackCommandsRef.current = capability?.commands ?? [];
  useEffect(() => {
    if (!listCommands) { setCommandCatalog(fallbackCommandsRef.current); setCommandStatus('idle'); return; }
    const request = ++commandRequest.current;
    setCommandStatus('loading');
    listCommands(agent.id).then(rows => {
      if (!mounted.current || commandRequest.current !== request) return;
      setCommandCatalog(rows);
      setCommandStatus('idle');
    }, () => {
      if (!mounted.current || commandRequest.current !== request) return;
      setCommandStatus('error');
    });
  }, [agent.id, listCommands]);
  useEffect(() => { setHistory(loadPromptHistory(agent.id)); setHistoryIndex(-1); }, [agent.id]);
  useEffect(() => () => { mounted.current = false; for (const item of attachmentsRef.current) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); }, []);
  useEffect(() => {
    setConfirmCommand(current => current && draft.text.trim() !== current.text.trim() ? null : current);
  }, [draft.text]);
  const menuId = useId();
  const hintId = useId();
  const caps = capability?.kind === agent.kind ? capability : undefined;
  const busy = !!activeRun || isActive(agent.status);
  const fingerprint = JSON.stringify(draft);
  const commandHighlight = splitCommandHighlight(draft.text);
  const token = focused && !isComposing ? getComposerToken(draft.text, caret) : null;
  const tokenKey = token ? JSON.stringify(token) : '';
  const menuOpen = !!token && tokenKey !== dismissedToken;
  const referenceQuery = menuOpen && token?.kind === 'mention' ? token.query : null;
  const commands = token?.kind === 'command' ? getCommandSuggestions(commandCatalog.filter(commandOffered), token.query) : [];
  const mentions = referenceQuery === null ? [] : matchMentionTargets(mentionTargets, referenceQuery);
  const files = fileSearch.query === referenceQuery && fileSearch.status === 'done'
    ? fileSearch.files.filter(file => file.type === 'file' && !draft.contexts.includes(file.path)).slice(0, 20) : [];
  const optionCount = token?.kind === 'mention' ? mentions.length + files.length : commands.length;
  const uploading = attachments.some(item => item.status === 'uploading');
  // A thumbnail chip already stands for its path, so the plain path chip would duplicate it.
  const attachmentPaths = attachments.flatMap(item => item.path ? [item.path] : []);
  const visibleContexts = draft.contexts.filter(path => !attachmentPaths.includes(path));
  const canSend = caps?.available !== false && !!draft.text.trim() && !uploading && !sending && !submitted;
  const pickerOpen = addMenu === 'project';
  const pickerSegments = picker.path ? picker.path.split('/') : [];
  // The desktop menus and sheets own their history entry through the shared
  // overlay engine. Only the phone's inline autocomplete is still local UI, so
  // it keeps its own entry: Back closes the menu instead of leaving the workbench.
  useHistoryDismiss(menuOpen && mobileLayout, () => setDismissedToken(tokenKey));

  // Desktop popovers anchored to the composer take its width, like the old
  // in-flow popups did. ResizeObserver keeps that true when the pane resizes.
  useLayoutEffect(() => {
    const form = composerRef.current;
    if (!form || (!menuOpen && !pickerOpen)) return;
    const update = () => setComposerWidth(form.getBoundingClientRect().width);
    update();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    observer?.observe(form);
    window.addEventListener('resize', update);
    return () => { observer?.disconnect(); window.removeEventListener('resize', update); };
  }, [menuOpen, pickerOpen]);

  function writeDraft(next: { text: string; contexts: string[] }) {
    draftRef.current = next;
    onDraft(next);
  }

  function addFiles(files: File[], ignoredFolders = 0) {
    if (ignoredFolders) setSendError('暂不支持拖入文件夹，已忽略。');
    if (!files.length) return;
    const room = Math.max(0, maxAttachments - attachmentsRef.current.length);
    if (files.length > room) setSendError(room === 0 ? `每条消息最多附带 ${maxAttachments} 个文件。` : `最多一次附带 ${maxAttachments} 个文件。`);
    const oversized = files.filter(file => file.size > maxAttachmentBytes);
    if (oversized.length) setSendError('单个文件不能超过 20 MB。');
    for (const file of files.filter(item => item.size <= maxAttachmentBytes).slice(0, room)) {
      const id = ++attachmentSeq.current;
      // Only the four supported image types get a thumbnail; anything else is a file chip.
      const image = attachmentType.test(file.type) || (!file.type && imageName.test(file.name));
      const previewUrl = image ? URL.createObjectURL(file) : undefined;
      setAttachments(current => [...current, { id, name: file.name || '文件', image, previewUrl, status: 'uploading' }]);
      void onUploadFile(file).then(path => {
        if (!mounted.current) return;
        // A chip removed mid-upload must not leave behind a reference the user cannot see.
        if (!attachmentsRef.current.some(item => item.id === id)) return;
        // The prompt channel is text-only: the path rides along as a context file, so
        // sending appends it while the composer shows only the thumbnail.
        const current = draftRef.current;
        if (!current.contexts.includes(path)) writeDraft({ ...current, contexts: [...current.contexts, path] });
        setAttachments(list => list.map(item => item.id === id ? { ...item, path, status: 'ready' } : item));
      }, error => {
        if (!mounted.current) return;
        setAttachments(list => list.map(item => item.id === id ? { ...item, status: 'error', error: userErrorText(error) } : item));
        setSendError(`附件上传失败：${userErrorText(error)}`);
      });
    }
  }

  function removeAttachment(item: Attachment) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    setAttachments(list => list.filter(entry => entry.id !== item.id));
    if (!item.path) return;
    // Only the reference goes; whatever the user typed stays exactly as it is.
    const current = draftRef.current;
    if (current.contexts.includes(item.path)) writeDraft({ ...current, contexts: current.contexts.filter(context => context !== item.path) });
  }

  function clearAttachments() {
    for (const item of attachmentsRef.current) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    setAttachments([]);
  }

  // A file dropped on the transcript reaches the same pipeline as the + menu and paste.
  useImperativeHandle(apiRef, () => ({ addFiles }));

  function pasteImages(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.items)
      .filter(item => item.kind === 'file')
      .map(item => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (!files.length) return;
    event.preventDefault();
    addFiles(files);
  }

  useLayoutEffect(() => {
    const input = textareaRef.current;
    if (!input) return;
    // The transcript is the nearest scrollable ancestor; remember where it stood before measuring.
    const scroller = input.closest('.conversation')?.querySelector<HTMLElement>('.cv-scroll');
    const topBefore = scroller?.scrollTop ?? 0;
    const wasAtBottom = !!scroller && scroller.scrollHeight - scroller.clientHeight - topBefore < 1;
    // With field-sizing: content the browser already grew the box during layout; writing a
    // measured height here would shrink it for an instant, so only run the legacy path.
    if (!SUPPORTS_FIELD_SIZING) {
      // Measure from the natural two-row height, never from zero: a zero-height box puts the caret
      // outside the visible area and Chrome answers by scrolling the transcript underneath.
      input.style.height = 'auto';
      const height = input.scrollHeight;
      input.style.height = `${Math.min(170, Math.max(46, height))}px`;
      input.style.overflowY = height > 170 ? 'auto' : 'hidden';
    }
    // The fallback measurement shrinks the textarea for an instant, which can clamp the
    // transcript's scrollTop to a temporary maximum. Settle after every growth so the final layout wins.
    onComposerGrow?.({ wasAtBottom, topBefore });
  }, [draft.text, textareaRef, onComposerGrow]);

  // The highlight backdrop is clipped to the textarea, so it must track the
  // textarea's scroll offset and content width to stay pixel-aligned with the
  // visible text. clientWidth excludes any scrollbar gutter, so long lines wrap
  // at the same point even on browsers where the scrollbar takes layout space.
  useLayoutEffect(() => {
    const input = textareaRef.current;
    const inner = highlightInnerRef.current;
    if (!input || !inner) return;
    inner.style.transform = `translateY(${-input.scrollTop}px)`;
    inner.style.width = `${input.clientWidth}px`;
  }, [draft.text, textareaRef]);

  useEffect(() => {
    if (submittedRef.current !== null && (submittedRef.current !== fingerprint || busy)) {
      submittedRef.current = null;
      setSubmitted(false);
    }
  }, [fingerprint, busy, submitted]);

  useEffect(() => {
    if (referenceQuery === null) return;
    let cancelled = false;
    setFileSearch({ query: referenceQuery, status: 'loading', files: [] });
    if (!connected) {
      setFileSearch({ query: referenceQuery, status: 'error', files: [], error: '连接恢复后可搜索文件。' });
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const found = await searchRef.current(referenceQuery);
        if (!cancelled) setFileSearch({ query: referenceQuery, status: 'done', files: [...new Map(found.map(file => [file.path, file])).values()] });
      } catch (error) {
        if (!cancelled) setFileSearch({ query: referenceQuery, status: 'error', files: [], error: errorText(error) });
      }
    }, 160);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [referenceQuery, connected, searchRevision]);

  useEffect(() => { setSelectedIndex(0); }, [tokenKey, optionCount]);
  useEffect(() => {
    popupRef.current?.querySelector<HTMLElement>(`[data-option-index="${selectedIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);
  // A phone keyboard shrinks the visual viewport, not the layout viewport. Cap the popup to the
  // room actually above the composer so its first rows are not pushed off-screen.
  useLayoutEffect(() => {
    if (!menuOpen) { setMenuRoom(null); return; }
    const update = () => {
      const form = composerRef.current;
      if (!form) return;
      const visualTop = window.visualViewport?.offsetTop ?? 0;
      // The app header and agent tabs stay above the conversation; the menu must not slide under them.
      const conversationTop = form.closest('.conversation')?.getBoundingClientRect().top ?? visualTop;
      const room = Math.floor(form.getBoundingClientRect().top - Math.max(visualTop, conversationTop) - 8);
      setMenuRoom(Math.max(72, Math.min(340, room)));
    };
    update();
    const timer = window.setTimeout(update, 300);
    const viewport = window.visualViewport;
    window.addEventListener('resize', update);
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', update);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
    };
  }, [menuOpen]);

  // The project picker loads one directory at a time; a stale response never replaces a newer path.
  useEffect(() => {
    if (!pickerOpen) return;
    let cancelled = false;
    const path = picker.path;
    setPicker(current => ({ ...current, entries: null, status: 'loading', error: '' }));
    if (!connected) {
      setPicker(current => current.path === path ? { ...current, entries: [], status: 'error', error: '连接恢复后可浏览项目文件。' } : current);
      return;
    }
    browseRef.current(path).then(entries => {
      if (cancelled) return;
      setPicker(current => current.path === path
        ? { ...current, status: 'done', entries: [...entries].sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name, 'en')) }
        : current);
    }, error => {
      if (!cancelled) setPicker(current => current.path === path ? { ...current, entries: [], status: 'error', error: errorText(error) } : current);
    });
    return () => { cancelled = true; };
  }, [pickerOpen, picker.path, pickerRevision, connected]);

  function openDirectory(path: string) {
    setPicker(current => ({ ...current, path, entries: null, status: 'loading', error: '' }));
  }

  function togglePickerFile(path: string) {
    setPicker(current => ({ ...current, selected: current.selected.includes(path) ? current.selected.filter(item => item !== path) : [...current.selected, path] }));
  }

  function addPickedFiles() {
    if (!picker.selected.length) return;
    const current = draftRef.current;
    const merged = [...new Set([...current.contexts, ...picker.selected])];
    if (merged.length > maxContexts) setSendError(`每条消息最多添加 ${maxContexts} 个参考文件。`);
    writeDraft({ ...current, contexts: merged.slice(0, maxContexts) });
    setAddMenu(null);
  }

  const addOptions = [
    { key: 'project', icon: 'folder' as const, title: '项目文件', hint: '浏览项目目录，选择参考文件', run: () => { setPicker({ path: '', entries: null, selected: [], status: 'loading', error: '' }); setAddMenu('project'); } },
    ...(mobileLayout ? [{ key: 'camera', icon: 'camera' as const, title: '拍照', hint: '用相机拍摄后上传', run: () => { setAddMenu(null); cameraInputRef.current?.click(); } }] : []),
    { key: 'image', icon: 'image' as const, title: '上传图片', hint: '从相册或设备选择图片', run: () => { setAddMenu(null); imageInputRef.current?.click(); } },
    { key: 'file', icon: 'upload' as const, title: '上传文件', hint: '任意文件，保存到项目后再发送', run: () => { setAddMenu(null); fileInputRef.current?.click(); } },
  ];
  const pickerCrumbs = <nav className="cv-picker-crumbs" aria-label="项目目录">
    <button type="button" aria-current={picker.path ? undefined : 'page'} onClick={() => openDirectory('')}>项目</button>
    {pickerSegments.map((segment, index) => <Fragment key={`${segment}-${index}`}>
      <span aria-hidden="true">/</span>
      <button type="button" aria-current={index === pickerSegments.length - 1 ? 'page' : undefined} onClick={() => openDirectory(pickerSegments.slice(0, index + 1).join('/'))}>{segment}</button>
    </Fragment>)}
  </nav>;
  const pickerList = <div className="cv-picker-list">
    {picker.status === 'loading' && <p className="cv-popup-state" role="status"><span className="cv-spinner" />正在读取目录…</p>}
    {picker.status === 'error' && <div className="cv-popup-state" role="alert"><span>读取失败：{picker.error}</span><button type="button" className="cv-text-button" onClick={() => setPickerRevision(value => value + 1)}>重试</button></div>}
    {picker.status === 'done' && !picker.entries?.length && <p className="cv-popup-state" role="status">这个目录是空的。</p>}
    {picker.entries?.map(entry => entry.type === 'directory'
      ? <button type="button" key={entry.path} className="cv-popup-option is-folder" title={entry.path} onClick={() => openDirectory(entry.path)}><Icon name="folder" /><span><strong>{entry.name}</strong><small>{entry.path}</small></span><Icon name="chevron" className="cv-picker-chevron" /></button>
      : <button type="button" key={entry.path} aria-pressed={picker.selected.includes(entry.path)} title={entry.path} className={`cv-popup-option${picker.selected.includes(entry.path) ? ' is-picked' : ''}`} onClick={() => togglePickerFile(entry.path)}><span className="cv-picker-check" aria-hidden="true">{picker.selected.includes(entry.path) && <Icon name="check" />}</span><span><strong>{entry.name}</strong><small>{fileSize(entry.size)}</small></span></button>)}
  </div>;

  function focusAt(position: number) {
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(position, position);
      setCaret(position);
    });
  }

  function chooseOption(index: number) {
    if (!token || composing.current) return;
    if (token.kind === 'mention') {
      const option = composerOptionAt(index, mentions, files);
      if (!option) return;
      if (option.kind === 'mention') {
        // The pane id travels in the message, so the Agent can target this conversation
        // with `herdr agent prompt` instead of guessing from the title.
        const insertion = mentionText(option.target);
        onDraft({ ...draft, text: draft.text.slice(0, token.start) + insertion + draft.text.slice(token.end) });
        focusAt(token.start + insertion.length);
      } else {
        onDraft({ text: draft.text.slice(0, token.start) + draft.text.slice(token.end), contexts: [...new Set([...draft.contexts, option.file.path])] });
        focusAt(token.start);
      }
    } else {
      const command = commands[index];
      if (!command) return;
      const insertion = `/${command.name.replace(/^\//, '')} `;
      onDraft({ ...draft, text: draft.text.slice(0, token.start) + insertion + draft.text.slice(token.end) });
      focusAt(token.start + insertion.length);
    }
    setDismissedToken(tokenKey);
  }

  async function runQueueAction(id: string, action: 'send' | 'discard', run: () => Promise<void>) {
    if (queueAction) return;
    setQueueAction({ id, action }); setSendError('');
    const started = Date.now();
    try { await run(); }
    catch (error) { setSendError(userErrorText(error)); }
    finally {
      // Keep the spinner visible long enough to read even when the request is instant.
      const wait = 250 - (Date.now() - started);
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      setQueueAction(null);
    }
  }
  /** A model switch queued behind the running turn is the only thing holding its messages. */
  const [configCancel, setConfigCancel] = useState(false);
  async function cancelConfig() {
    if (configCancel) return;
    setConfigCancel(true); setSendError('');
    try { await onCancelConfig(); }
    catch (error) { setSendError(userErrorText(error)); }
    finally { setConfigCancel(false); }
  }

  async function send(confirm = false) {
    if (!canSend || composing.current || sendingRef.current || submittedRef.current === fingerprint) return;
    const trimmed = draft.text.trim();
    if (trimmed.startsWith('/')) {
      if (draft.contexts.length) { setSendError('斜杠命令不能附带文件，请先移除附件。'); return; }
      const typed = parseTypedCommand(commandCatalog, trimmed);
      if (typed) {
        const form = commandForm(typed.command, typed.argument);
        if (form?.interaction === 'terminal') { setSendError('这个命令需要在 Herdr 终端中完成。'); return; }
        if (form?.interaction === 'dialog') { setSendError('请使用输入框下方的模型与思考强度选择器。'); return; }
        if (typed.command.danger && !confirm) { setConfirmCommand({ name: typed.command.name, text: draft.text }); return; }
      }
    }
    sendingRef.current = true;
    setSending(true);
    setSendError('');
    try {
      await onSend(confirm || undefined);
      submittedRef.current = fingerprint;
      setSubmitted(true);
      // Only a delivered prompt enters history; a failed send keeps its draft.
      const nextHistory = addPromptHistory(history, trimmed);
      setHistory(nextHistory);
      savePromptHistory(agent.id, nextHistory);
      setHistoryIndex(-1);
      clearAttachments();
      if (mobileLayout) {
        if (keepKeyboardOpen) {
          // Pointer-down already keeps the field focused on the send path; this
          // covers Enter, dictation and any focus change before the request ends.
          requestAnimationFrame(() => {
            const input = textareaRef.current;
            if (input && document.activeElement !== input) input.focus({ preventScroll: true });
          });
        } else {
          textareaRef.current?.blur();
        }
      }
    } catch (error) {
      // A failed send keeps the draft (App puts it back), so say so where the text came back.
      // A timeout is ambiguous: App queues the same requestId, so it is retried idempotently.
      const timeout = (error as { code?: unknown })?.code === 'timeout';
      setSendError(timeout ? '发送超时，结果尚未确认；正在自动重试，草稿已保留。' : `发送失败：${errorText(error)} 草稿已保留。`);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  function confirmRun() {
    const pending = confirmCommand;
    if (!pending) return;
    setConfirmCommand(null);
    if (draftRef.current.text.trim() !== pending.text.trim()) { setSendError('草稿已改变，请重新发送。'); return; }
    void send(true);
  }

  function commandScope(command: SlashCommand): string {
    if (command.source === 'skill') return '技能 · ';
    if (command.source === 'prompt') return '模板 · ';
    if (command.source === 'command') return command.origin === 'project' ? '项目命令 · ' : '用户命令 · ';
    return '';
  }

  function commandWarning(name: string): string {
    if (name === 'clear') return '这会清空当前对话上下文。';
    if (name === 'exit' || name === 'quit') return '这会结束当前 Agent 进程。';
    if (name === 'logout') return '这会退出登录，其他会话也可能受影响。';
    if (name === 'new') return '这会开始新会话，当前上下文不再继续。';
    return '这个操作可能不可撤销。';
  }

  // Arrow keys browse sent prompts only with an empty field, or once browsing
  // has started; otherwise they keep their normal caret movement.
  function browseHistory(direction: 1 | -1) {
    const next = direction === 1 ? Math.min(historyIndex + 1, history.length - 1) : historyIndex - 1;
    const text = next < 0 ? '' : history[next];
    setHistoryIndex(next);
    onDraft({ ...draft, text });
    requestAnimationFrame(() => {
      const input = textareaRef.current;
      if (!input) return;
      input.setSelectionRange(text.length, text.length);
      setCaret(text.length);
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && menuOpen) { event.preventDefault(); setDismissedToken(tokenKey); return; }
    if (!menuOpen && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      // History owns the arrow only from the first/last line of an unselected draft;
      // inside a multi-line draft the caret must keep moving normally.
      const input = event.currentTarget;
      const collapsed = input.selectionStart === input.selectionEnd;
      const onFirstLine = collapsed && !input.value.slice(0, input.selectionStart).includes('\n');
      const onLastLine = collapsed && !input.value.slice(input.selectionEnd).includes('\n');
      if (event.key === 'ArrowUp' && onFirstLine && (historyIndex >= 0 || !draft.text.trim())) {
        if (!history.length) return;
        event.preventDefault();
        browseHistory(1);
        return;
      }
      if (event.key === 'ArrowDown' && onLastLine && historyIndex >= 0) {
        event.preventDefault();
        browseHistory(-1);
        return;
      }
    }
    if (menuOpen && optionCount > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setSelectedIndex(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + optionCount) % optionCount);
      return;
    }
    if (menuOpen && optionCount > 0 && !event.shiftKey && (event.key === 'Enter' || event.key === 'Tab')) {
      // Tab picks here; the overlay's Tab trap must not see the same key and
      // move focus into the closing popover.
      event.preventDefault(); event.stopPropagation(); chooseOption(selectedIndex); return;
    }
    // The autocomplete lives while the field has focus. Any Tab — even with an
    // empty list — must stay at the field: the overlay's Tab trap would move
    // focus into the popover, blur the field and tear the list down.
    if (menuOpen && event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); return; }
    // A phone keyboard has no Shift, so Enter must stay a newline there; the
    // send button is the only way to send. Desktop keeps Enter to send.
    if (event.key === 'Enter' && !event.shiftKey && !mobileLayout) { event.preventDefault(); void send(); }
  }

  // A busy Agent queues the change; the picker applies model and effort together.
  const configError = agent.pendingConfig?.state === 'error' ? agent.pendingConfig.error || '模型设置失败。' : '';
  const configPending = !!agent.pendingConfig && agent.pendingConfig.state !== 'error';
  // Only a change still waiting for its turn can be dropped; one being typed cannot be recalled.
  const configCancelable = agent.pendingConfig?.state === 'queued';
  // Only messages the Agent has not taken yet belong in the queue. Delivery outcomes live
  // beside the message bubble, as the rest of the conversation's send status does.
  const waiting = pending.filter(item => item.state === 'queued' || (item.state === 'sending' && queueAction?.id === item.id));
  // The newest typed pending explains what is stranded in the TUI input box.
  const typedPending = pending.findLast(item => item.state === 'typed_not_submitted');
  // A different stranded message is a new problem; never carry the old refusal over.
  useEffect(() => { setTypedActionError(''); }, [typedPending?.id]);
  async function runTypedAction(action: 'submit' | 'clear') {
    if (!typedPending || typedAction) return;
    setTypedActionError('');
    setTypedAction(action);
    try {
      await (action === 'submit' ? onPendingSubmit(typedPending.id) : onPendingClear(typedPending.id));
      setTypedActionError('');
    } catch (error) {
      // Keep the notice and the pending item: the server refused (409) or the
      // request failed, and the user needs the reason to act in Herdr.
      setTypedActionError(error instanceof Error ? error.message : '操作失败，请在 Herdr 中处理。');
    } finally { setTypedAction(null); }
  }
  // The queue card lingers for a beat after it empties, so it can fade out instead of vanishing.
  const queueLive = waiting.length > 0;
  const [queueSettled, setQueueSettled] = useState(true);
  const queueRows = useRef<ReactNode>(null);
  useEffect(() => {
    if (queueLive) { setQueueSettled(false); return; }
    const timer = setTimeout(() => setQueueSettled(true), reducedMotion() ? 0 : 240);
    return () => clearTimeout(timer);
  }, [queueLive]);
  const liveRows = <>
    {waiting.map(item => <li key={item.id} className={`cv-queue-item is-${item.state}`}>
      <span className="cv-queue-text" title={item.text}>{item.text}</span>
      <span className="cv-queue-state" role="status">{item.state === 'sending' && <span className="cv-spinner" />}{item.state === 'queued' ? configPending ? '等待模型设置生效' : '等待下一轮' : '发送中…'}</span>
      {item.state === 'queued' && configPending && configCancelable && <button type="button" className="cv-queue-action" aria-busy={configCancel || undefined} disabled={!connected || configCancel} onClick={() => void cancelConfig()}>{configCancel ? <span className="cv-spinner" /> : '取消切换'}</button>}
      {item.state === 'queued' && !configPending && <button type="button" className="cv-queue-action" aria-busy={queueAction?.id === item.id && queueAction.action === 'send' || undefined} disabled={!connected || !!queueAction} onClick={() => void runQueueAction(item.id, 'send', () => onPendingSend(item.id))}>{queueAction?.id === item.id && queueAction.action === 'send' ? <span className="cv-spinner" /> : '立即发送'}</button>}
      {item.state !== 'sending' && <button type="button" className="cv-queue-discard" aria-label="删除排队消息" aria-busy={queueAction?.id === item.id && queueAction.action === 'discard' || undefined} disabled={!connected || !!queueAction} onClick={() => void runQueueAction(item.id, 'discard', () => onPendingDiscard(item.id))}>{queueAction?.id === item.id && queueAction.action === 'discard' ? <span className="cv-spinner" /> : <Icon name="close" />}</button>}
    </li>)}
  </>;
  if (queueLive) queueRows.current = liveRows;
  const showQueue = queueLive || !queueSettled;
  // One list renders in the inline popup (phones) and in the shared Popover
  // (desktop); role=listbox and aria-activedescendant stay on the textarea.
  const suggestions = <>
    <div className="cv-popup-heading">{token?.kind === 'mention' ? '引用对话或文件' : '可用命令'}<span>↑ ↓ 选择 · Enter 确认 · Esc 关闭</span></div>
    <div ref={popupRef} id={menuId} role="listbox" aria-label={token?.kind === 'mention' ? '对话与文件搜索结果' : '命令建议'}>
      {token?.kind === 'mention' ? <>
        {!mentions.length && fileSearch.query === referenceQuery && fileSearch.status === 'done' && !files.length && <p className="cv-popup-state" role="status">没有匹配的对话或文件。</p>}
        {!!mentions.length && <div className="cv-popup-section" role="group" aria-label="对话">
          <p className="cv-popup-group" role="presentation">对话</p>
          {mentions.map((target, index) => <button type="button" role="option" aria-selected={index === selectedIndex} id={`${menuId}-${index}`} data-option-index={index} className="cv-popup-option is-conversation" tabIndex={-1} key={target.panelId} title={`${target.title} · ${KIND_LABELS[target.kind]} · ${statusLabel(target.status)}`} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setSelectedIndex(index)} onClick={() => chooseOption(index)}><AgentMark kind={target.kind} /><span><strong>{target.title}</strong><small>{KIND_LABELS[target.kind]}</small></span><StatusMark tone={mentionTone(target.status)} size="sm" /></button>)}
        </div>}
        {(fileSearch.query !== referenceQuery || fileSearch.status === 'loading') && <p className="cv-popup-state" role="status"><span className="cv-spinner" />正在搜索文件…</p>}
        {fileSearch.query === referenceQuery && fileSearch.status === 'error' && <div className="cv-popup-state" role="alert"><span>文件搜索失败：{fileSearch.error}</span><button type="button" className="cv-text-button" disabled={!connected} onMouseDown={event => event.preventDefault()} onClick={() => setSearchRevision(value => value + 1)}>重新搜索</button></div>}
        {fileSearch.query === referenceQuery && fileSearch.status === 'done' && !files.length && mentions.length > 0 && <p className="cv-popup-state" role="status">没有找到可添加的文件。</p>}
        {!!files.length && <div className="cv-popup-section" role="group" aria-label="文件">
          <p className="cv-popup-group" role="presentation">文件</p>
          {files.map((file, index) => { const optionIndex = mentions.length + index; return <button type="button" role="option" aria-selected={optionIndex === selectedIndex} id={`${menuId}-${optionIndex}`} data-option-index={optionIndex} className="cv-popup-option" tabIndex={-1} key={file.path} title={file.path} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setSelectedIndex(optionIndex)} onClick={() => chooseOption(optionIndex)}><Icon name="file" /><span><strong>{file.name}</strong><small>{file.path}</small></span></button>; })}
        </div>}
      </> : <>
        {!commands.length && <p className="cv-popup-state" role="status">{commandStatus === 'loading' ? '正在加载命令…' : commandStatus === 'error' ? '命令加载失败，可以直接输入命令。' : '没有匹配的可用命令。'}</p>}
        {commands.map((command, index) => <button type="button" role="option" aria-selected={index === selectedIndex} id={`${menuId}-${index}`} data-option-index={index} className="cv-popup-option" tabIndex={-1} key={command.name} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setSelectedIndex(index)} onClick={() => chooseOption(index)}><Icon name="tool" /><span><strong>/{command.name.replace(/^\//, '')}</strong><small>{commandScope(command)}{command.argumentHint ? `${command.argumentHint} · ` : ''}{command.description}</small></span></button>)}
      </>}
    </div>
  </>;
  return <div className="cv-composer-area">
    {confirmCommand && <div className="cv-command-confirm" role="alert">
      <div><strong>运行 /{confirmCommand.name}？</strong><span>{commandWarning(confirmCommand.name)}</span></div>
      <div className="cv-command-confirm-actions">
        <button type="button" className="cv-text-button" onClick={() => setConfirmCommand(null)}>取消</button>
        <button type="button" className="cv-command-confirm-run" disabled={!connected || sending} onClick={confirmRun}>运行</button>
      </div>
    </div>}
    {showQueue && <ol className={`cv-queue${queueLive ? '' : ' is-leaving'}`} aria-label="排队消息">{queueLive ? liveRows : queueRows.current}</ol>}
    {typedPending && <div className="cv-typed-notice" aria-label="TUI 输入框里有未发送的内容">
      <span className="cv-typed-notice-copy">
        <span className="cv-typed-notice-title" role="status">TUI 输入框里有未发送的内容</span>
        {typedPending.draft && <span className="cv-typed-notice-draft" title={typedPending.draft}>{typedPending.draft}</span>}
      </span>
      <span className="cv-typed-notice-actions">
        <button type="button" disabled={!connected || !!typedAction} aria-busy={typedAction === 'submit' || undefined} onClick={() => void runTypedAction('submit')}>{typedAction === 'submit' ? <span className="cv-spinner" /> : '补发'}</button>
        <button type="button" disabled={!connected || !!typedAction} aria-busy={typedAction === 'clear' || undefined} onClick={() => void runTypedAction('clear')}>{typedAction === 'clear' ? <span className="cv-spinner" /> : '清空'}</button>
      </span>
      {typedActionError && <p className="cv-typed-notice-error" role="alert">{typedActionError}</p>}
    </div>}
    <form ref={composerRef} className="cv-composer" aria-label="消息输入" onSubmit={event => { event.preventDefault(); void send(); }}>
      {/* A phone keeps the autocomplete inline above the keyboard: a modal
          sheet would cover the keyboard and lose the caret. Desktop uses the
          shared anchored layer, which owns Esc, the outside click and Tab. */}
      {menuOpen && (mobileLayout
        ? <div className={`cv-composer-popup${menuRoom !== null && menuRoom < 240 ? ' is-compact' : ''}`} style={menuRoom !== null ? { maxHeight: menuRoom } : undefined}>{suggestions}</div>
        : <Popover open onClose={() => setDismissedToken(tokenKey)} title={token?.kind === 'mention' ? '对话与文件搜索结果' : '命令建议'} header={false} anchor={composerRef.current} placement="above" gap={8} width={composerWidth ?? 640} className={`cv-composer-popup is-overlay${menuRoom !== null && menuRoom < 240 ? ' is-compact' : ''}`} initialFocus="none" restoreFocus={false}>{suggestions}</Popover>)}
      {pickerOpen && (mobileLayout
        ? <FullscreenPage open onClose={() => setAddMenu(null)} title="项目文件" mobile navAction="cancel" className="cv-picker-sheet is-overlay" scrimClassName="cv-sheet-layer is-picker" navTrailing={<button type="button" className="ui-overlay-nav-action cv-picker-done" disabled={!picker.selected.length} onClick={addPickedFiles}>添加{picker.selected.length ? ` (${picker.selected.length})` : ''}</button>}>
          {pickerCrumbs}
          {pickerList}
        </FullscreenPage>
        : <Popover open onClose={() => setAddMenu(null)} title="选择项目文件" header={false} anchor={composerRef.current} placement="above" gap={8} width={composerWidth ?? 640} className="cv-composer-popup cv-project-picker is-overlay">
          {pickerCrumbs}
          {pickerList}
          <div className="cv-picker-footer">
            <span role="status">{picker.selected.length ? `已选择 ${picker.selected.length} 个文件` : '选择要参考的文件'}</span>
            <button type="button" className="cv-picker-add" disabled={!picker.selected.length} onClick={addPickedFiles}>添加</button>
          </div>
        </Popover>)}
      {!!visibleContexts.length && <div className="cv-context-chips" aria-label="已添加的文件">{visibleContexts.map((path, index) => <span className="cv-context-chip" key={`${path}-${index}`} title={path}>
        <Icon name="file" /><span>{path}</span><button type="button" aria-label={`移除 ${path}`} onClick={() => onDraft({ ...draft, contexts: draft.contexts.filter(context => context !== path) })}><Icon name="close" /></button>
      </span>)}</div>}
      {!!attachments.length && <div className="cv-attachments" aria-label="附件">{attachments.map(item => <div className={`cv-attachment is-${item.status}${item.image ? '' : ' is-file'}`} key={item.id}>
        {item.image && item.previewUrl ? <img src={item.previewUrl} alt={item.name} /> : <span className="cv-attachment-file" title={item.name}><Icon name="file" /><span>{item.name}</span></span>}
        {item.status === 'uploading' && <span className="cv-attachment-state" role="status" aria-label="正在上传"><span className="cv-spinner" /></span>}
        {item.status === 'error' && <span className="cv-attachment-state is-error" role="alert" title={item.error}>!</span>}
        <button type="button" aria-label={`移除 ${item.name}`} onClick={() => removeAttachment(item)}><Icon name="close" /></button>
      </div>)}</div>}
      <div className="cv-textarea-wrap">
        <div className="cv-textarea-highlight" aria-hidden="true" style={isComposing ? { display: 'none' } : undefined}>
          <div className="cv-textarea-highlight-inner" ref={highlightInnerRef}>{commandHighlight ? <><mark className="cv-command-tag">{commandHighlight.command}</mark><span>{commandHighlight.rest}</span></> : draft.text}</div>
        </div>
        <textarea ref={textareaRef} className={`cv-textarea${isComposing ? ' is-composing' : ''}`} aria-label="消息" role="combobox" aria-multiline="true" aria-autocomplete="list" aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined} aria-activedescendant={menuOpen && optionCount > 0 ? `${menuId}-${selectedIndex}` : undefined} aria-describedby={hintId} rows={2} placeholder={`向 ${agent.name} 发送消息，@ 引用文件或对话，/ 查看命令`} value={draft.text}
          onChange={event => { setCaret(event.currentTarget.selectionStart); setHistoryIndex(-1); setDismissedToken(''); setSendError(''); onDraft({ ...draft, text: event.currentTarget.value }); }}
          onSelect={event => setCaret(event.currentTarget.selectionStart)} onFocus={event => { setFocused(true); setCaret(event.currentTarget.selectionStart); }} onBlur={() => setFocused(false)} onPaste={pasteImages}
          onPointerDown={event => {
            // iOS scrolls the whole page to reveal a focused field before the keyboard settles.
            // Focus without scrolling on touch layouts so the header never moves.
            if (mobileLayout && document.activeElement !== event.currentTarget) {
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
            }
          }}
          onScroll={event => { const inner = highlightInnerRef.current; if (inner) inner.style.transform = `translateY(${-event.currentTarget.scrollTop}px)`; }}
          onCompositionStart={() => { composing.current = true; setIsComposing(true); }} onCompositionEnd={event => { composing.current = false; setIsComposing(false); setCaret(event.currentTarget.selectionStart); }} onKeyDown={onKeyDown} />
      </div>
      <div className="cv-composer-tools">
        <input ref={imageInputRef} type="file" accept="image/*" multiple hidden onChange={event => { addFiles(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ''; }} />
        {mobileLayout && <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" hidden onChange={event => { addFiles(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ''; }} />}
        <input ref={fileInputRef} type="file" multiple hidden onChange={event => { addFiles(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ''; }} />
        <div className="cv-add" ref={addMenuRef}>
          <button type="button" className="cv-icon-button" aria-label="添加附件" title="添加项目文件或上传附件" aria-haspopup="menu" aria-expanded={!!addMenu} onClick={() => { if (!addMenu && mobileLayout) textareaRef.current?.blur(); setAddMenu(value => value ? null : 'menu'); }}><Icon name="plus" /></button>
          {addMenu === 'menu' && !mobileLayout && <Popover open onClose={() => setAddMenu(null)} title="添加附件" role="menu" header={false} anchor={addMenuRef.current} placement="above" gap={6} width={240} className="cv-add-menu is-overlay">
            {addOptions.map(option => <button type="button" role="menuitem" key={option.key} onClick={option.run}><Icon name={option.icon} /><span><strong>{option.title}</strong><small>{option.hint}</small></span></button>)}
          </Popover>}
        </div>
        {mobileLayout && <button type="button" className="cv-icon-button" aria-label="输入历史" title="输入历史" aria-haspopup="dialog" onClick={() => { setHistory(loadPromptHistory(agent.id)); setHistoryOpen(true); textareaRef.current?.blur(); }}><Icon name="clock" /></button>}
        {caps && (caps.models.some(item => item.id) || caps.reasoning.some(Boolean)) && <ConfigPicker capability={caps} model={agent.model} reasoning={agent.reasoning} pending={agent.pendingConfig} connected={connected} busy={busy} mobile={mobileLayout} onCancel={configCancelable ? cancelConfig : undefined} cancelling={configCancel} onApply={patch => { setConfigApplyError(''); void onConfigure(patch).catch(error => setConfigApplyError(userErrorText(error))); }} />}
        <button type="submit" className="cv-send" aria-label="发送消息" title="发送消息" disabled={!canSend} onPointerDown={event => {
          // iOS dismisses the keyboard when a button takes focus. Keep it on the
          // textarea so the next message can be typed without tapping again.
          if (mobileLayout && keepKeyboardOpen) event.preventDefault();
        }}><Icon name="send" /></button>
      </div>
      {addMenu === 'menu' && mobileLayout && <Sheet open onClose={() => setAddMenu(null)} title="添加附件" role="menu" mobile navAction="cancel" className="cv-action-sheet is-overlay" scrimClassName="cv-sheet-layer">
        <div className="cv-action-group">
          {addOptions.map(option => <button type="button" role="menuitem" key={option.key} onClick={option.run}>{option.title}</button>)}
        </div>
      </Sheet>}
      {historyOpen && mobileLayout && <Sheet open onClose={() => setHistoryOpen(false)} title="输入历史" mobile navAction="cancel" className="cv-action-sheet is-overlay" scrimClassName="cv-sheet-layer">
        {history.length ? <div className="cv-history-group">
          {history.map((text, index) => <button type="button" role="menuitem" key={`${index}-${text.slice(0, 24)}`} className="cv-history-item" onClick={() => {
            setHistoryOpen(false);
            setHistoryIndex(-1);
            onDraft({ ...draft, text });
            requestAnimationFrame(() => {
              const input = textareaRef.current;
              if (!input) return;
              input.focus({ preventScroll: true });
              input.setSelectionRange(text.length, text.length);
              setCaret(text.length);
            });
          }}>{text.replace(/\s+/g, ' ').trim()}</button>)}
        </div> : <p className="cv-history-empty">还没有发送过消息。</p>}
      </Sheet>}
    </form>
    {(sendError || configApplyError || configError) && <p className="cv-composer-error" role="alert">{sendError || configApplyError || configError}</p>}
    <div className="cv-composer-hint" id={hintId}>
      <span role="status" className={!connected ? 'is-offline' : draftSyncError ? 'is-error' : undefined}>{offlineQueued ? '网络恢复后会自动发送这条消息。' : !connected ? '连接已断开，草稿会保留。' : draftSyncError ? draftSyncError : caps?.available === false ? caps.reason || '当前助手暂不可用。' : agent.pendingConfig?.state === 'queued' ? '模型设置将在当前轮次结束后生效。' : agent.pendingConfig?.state === 'sending' ? '正在切换模型…' : busy ? '正在处理，新消息会排队，可随时发送。' : mobileLayout ? '回车换行 · 点发送按钮发送' : 'Enter 发送 · Shift + Enter 换行'}</span>
    </div>
  </div>;
}

type ScrollPosition = { top: number; following: boolean };
const scrollPositions = new Map<string, ScrollPosition>();
const measuredRows = new Map<string, VirtualItem[]>();
function readScroll(agentId: string): ScrollPosition | undefined {
  if (scrollPositions.has(agentId)) return scrollPositions.get(agentId);
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(`conversation-scroll:${agentId}`) ?? 'null');
    if (saved && typeof saved === 'object' && 'top' in saved && typeof saved.top === 'number' && Number.isFinite(saved.top) && saved.top >= 0 && 'following' in saved && typeof saved.following === 'boolean') return saved as ScrollPosition;
  } catch { /* In-memory positions still work when storage is unavailable. */ }
}
const pendingScrollWrites = new Set<string>();
let scrollWriteTimer: ReturnType<typeof setTimeout> | undefined;
function flushScrollWrites() {
  if (scrollWriteTimer !== undefined) { clearTimeout(scrollWriteTimer); scrollWriteTimer = undefined; }
  if (!pendingScrollWrites.size) return;
  for (const agentId of pendingScrollWrites) {
    const position = scrollPositions.get(agentId);
    if (!position) continue;
    try { sessionStorage.setItem(`conversation-scroll:${agentId}`, JSON.stringify(position)); } catch { /* Storage is optional. */ }
  }
  pendingScrollWrites.clear();
}
function saveScroll(agentId: string, position: ScrollPosition) {
  // Momentum scrolling fires this many times a second; keep the in-memory value current but batch storage writes.
  scrollPositions.set(agentId, position);
  pendingScrollWrites.add(agentId);
  if (scrollWriteTimer === undefined) scrollWriteTimer = setTimeout(flushScrollWrites, 200);
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flushScrollWrites);

/**
 * How close the bottom edge of your message has to be above the viewport before its capsule hands
 * over: over this last stretch the capsule lifts and dissolves, so it is already gone by the time
 * the message itself slides into view. The two never sit on top of each other.
 */
const CAPSULE_HANDOFF = 32;

/** The one-line quote of a message of mine that the capsule and the rail ticks both show. */
const ownSnippet = (message?: Message) => {
  const block = message?.blocks.find(item => item.type === 'text');
  const text = block?.type === 'text' ? block.text : '';
  // A teammate's envelope quotes its whole transport; the sender is the useful label.
  const teammates = parseTeammateMessages(text);
  if (teammates) return `来自 ${teammates.items[0].id} 的消息`;
  return text.replace(/\s+/g, ' ').trim() || '我发的消息';
};

type RailTick = { index: number | null; id: string; top: number; snippet: string };
type UserAnchor = HistoryAnchor & { index?: number };

function ConversationContent(props: ConversationProps) {
  const { agent, messages, runs, connected, onOpenFile, suggestionsDismissed, onDismissSuggestions } = props;
  // A second mount of the same Agent must not share the first mount's scroll.
  const scrollKey = props.scrollKey ?? agent.id;
  const mobile = useIsMobile();
  const mobileRef = useRef(mobile); mobileRef.current = mobile;
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Files dropped anywhere in the pane land in the composer's attachment pipeline.
  const composerApi = useRef<ComposerHandle>(null);
  const [fileDrag, setFileDrag] = useState(false);
  const fileDragDepth = useRef(0);
  const [initialScroll] = useState(() => readScroll(scrollKey));
  const following = useRef(initialScroll?.following ?? true);
  const inFlight = useRef(new Set<string>());
  const [showLatest, setShowLatest] = useState(false);
  // The blocked question is part of the transcript now; a pill returns to it when it scrolls away.
  const pendingRef = useRef<HTMLElement>(null);
  const [pendingAway, setPendingAway] = useState(false);
  const pendingShown = useRef('');
  const [earlier, setEarlier] = useState<'idle' | 'loading' | 'error'>('idle');
  // The floating shortcut back to the message you sent just before the part you are reading.
  const [capsule, setCapsule] = useState<{ id: string; leaving: boolean } | null>(null);
  const capsuleShown = useRef<string | null>(null);
  const capsuleEl = useRef<HTMLButtonElement>(null);
  // On wide screens the capsule gives way to a rail of ticks, one per message of mine.
  const [rail, setRail] = useState<{ height: number; ticks: RailTick[] }>({ height: 220, ticks: [] });
  const [railCurrent, setRailCurrent] = useState<number | null>(null);
  const [pendingAnchor, setPendingAnchor] = useState<string | null>(null);
  const pendingPages = useRef(0);
  const railSig = useRef('');
  // A jump should read as scrolling, not as a cut — and while it is in flight it is our scroll,
  // not the reader's, so it must not flip "following the latest" or start loading older pages.
  const jumping = useRef(false);
  const jumpLand = useRef(0);
  const jumpTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const capsuleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const capsuleFrame = useRef(0);
  const firstMessageId = useRef<string | undefined>(undefined);
  const listRef = useRef<Message[]>([]);
  const virtualizedRef = useRef(false);
  const virtualizerRef = useRef<ReactVirtualizer<HTMLDivElement, HTMLDivElement> | null>(null);
  const pinCancel = useRef<(() => void) | null>(null);
  const lastLoadAt = useRef(0);
  const lastScrollSave = useRef(0);
  const loadingEarlier = useRef(false);
  const [pendingActions, setPendingActions] = useState<Record<string, 'stop' | 'retry'>>({});
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
  // A failed send is retried from beside its bubble; phones confirm through a
  // shared Sheet, desktop through an anchored Popover.
  const [sendMenu, setSendMenu] = useState<Message | null>(null);
  const [sendMenuBusy, setSendMenuBusy] = useState<'submit' | 'clear' | 'retry' | 'reconcile' | 'discard' | 'clearResend' | 'submitResend' | null>(null);
  const [sendMenuError, setSendMenuError] = useState('');
  const [sendMenuResolve, setSendMenuResolve] = useState<'clear' | 'submit' | null>(null);
  // Functions in a ref keep MessageView memoized; the props themselves are rebuilt each render.
  const deliveryActions = useRef({ send: props.onPendingSend, reconcile: props.onPendingReconcile, discard: props.onPendingDiscard, submit: props.onPendingSubmit, clear: props.onPendingClear, clearResend: props.onPendingClearResend, submitResend: props.onPendingSubmitResend });
  deliveryActions.current = { send: props.onPendingSend, reconcile: props.onPendingReconcile, discard: props.onPendingDiscard, submit: props.onPendingSubmit, clear: props.onPendingClear, clearResend: props.onPendingClearResend, submitResend: props.onPendingSubmitResend };
  // App rebuilds these handlers every render; a ref keeps MessageView/ProcessGroup memoized.
  const messageActions = useRef({ openBackgroundTask: props.onOpenBackgroundTask, loadEarlier: props.onLoadEarlier });
  messageActions.current = { openBackgroundTask: props.onOpenBackgroundTask, loadEarlier: props.onLoadEarlier };
  const openBackgroundTask = useCallback((taskId: string) => messageActions.current.openBackgroundTask(taskId), []);
  const openSendMenu = useCallback((message: Message) => { setSendMenuError(''); setSendMenuBusy(null); setSendMenuResolve(null); setSendMenu(message); }, []);
  // The failed message's frame is rendered by the same inline card as a parsed question.
  const helpItem = props.pending.findLast(item => item.state === 'error' && item.terminal !== undefined);
  const pressHelpKey = useCallback(async (key: string) => {
    if (!helpItem) return;
    await props.onAnswer({ keys: [key], pendingId: helpItem.id });
  }, [helpItem, props.onAnswer]);
  // The composer's own layout effect runs first (children commit before parents); settling here
  // moves the transcript with the input in a single frame, instead of squashing it then lifting it.
  const settleComposerGrow = useRef<(state: { wasAtBottom: boolean; topBefore: number }) => void>(() => {});
  settleComposerGrow.current = state => {
    const scroller = scrollRef.current;
    if (!scroller || jumping.current) return;
    // Reading history: measuring may have clamped the scroll offset, so put the transcript back.
    if (!state.wasAtBottom) {
      if (Math.abs(scroller.scrollTop - state.topBefore) >= 1) scroller.scrollTop = state.topBefore;
      return;
    }
    following.current = true;
    // Measuring can clamp scrollTop to a temporary maximum; only correct real drift from the bottom.
    if (Math.abs(scroller.scrollTop - (scroller.scrollHeight - scroller.clientHeight)) < 1) return;
    if (virtualizedRef.current) virtualizerRef.current?.scrollToEnd();
    else scroller.scrollTop = scroller.scrollHeight;
    scheduleCapsule();
  };
  const onComposerGrow = useCallback((state: { wasAtBottom: boolean; topBefore: number }) => settleComposerGrow.current(state), []);
  const retryDelivery = useCallback(async (message: Message) => {
    if (message.pendingId) await deliveryActions.current.send(message.pendingId);
  }, []);
  const reconcileDelivery = useCallback(async (message: Message) => {
    if (message.pendingId) await deliveryActions.current.reconcile(message.pendingId);
  }, []);
  const discardDelivery = useCallback(async (message: Message) => {
    if (message.pendingId) await deliveryActions.current.discard(message.pendingId);
  }, []);
  // A typed prompt is already in the TUI box: resend or clear it there, never by retyping.
  const submitDelivery = useCallback(async (message: Message) => {
    if (message.pendingId) await deliveryActions.current.submit(message.pendingId);
  }, []);
  const clearDelivery = useCallback(async (message: Message) => {
    if (message.pendingId) await deliveryActions.current.clear(message.pendingId);
  }, []);
  // Replaces a draft this send never left behind; the server clears only the text it reported.
  const clearResendDelivery = useCallback(async (message: Message) => {
    if (message.pendingId) await deliveryActions.current.clearResend(message.pendingId);
  }, []);
  // Sends the draft first (Enter only), then queues this message behind that turn.
  const submitResendDelivery = useCallback(async (message: Message) => {
    if (message.pendingId) await deliveryActions.current.submitResend(message.pendingId);
  }, []);
  // The phone sheet stays open while the server works, so a refusal can be read
  // in place instead of vanishing with the closed sheet.
  async function runSendMenuAction(action: 'submit' | 'clear' | 'retry' | 'reconcile' | 'discard' | 'clearResend' | 'submitResend') {
    if (!sendMenu || sendMenuBusy) return;
    const target = sendMenu;
    setSendMenuError('');
    setSendMenuBusy(action);
    try {
      await (action === 'submit' ? submitDelivery(target)
        : action === 'clear' ? clearDelivery(target)
        : action === 'clearResend' ? clearResendDelivery(target)
        : action === 'submitResend' ? submitResendDelivery(target)
        : action === 'retry' ? retryDelivery(target)
        : action === 'reconcile' ? reconcileDelivery(target)
        : discardDelivery(target));
      setSendMenu(null);
    } catch (error) {
      setSendMenuError(error instanceof Error ? error.message : '操作失败，请在 Herdr 中处理。');
    } finally { setSendMenuBusy(null); }
  }
  const ownMessages = useMemo(() => messages.filter(message => message.agentId === agent.id), [messages, agent.id]);
  firstMessageId.current = ownMessages[0]?.id;
  listRef.current = ownMessages;
  // The rail describes the native conversation, not just the bounded transport window:
  // anchors carry every prompt from the server even when its message is not loaded yet.
  const userAnchors = useMemo<UserAnchor[]>(() => {
    const byId = new Map<string, UserAnchor>();
    for (const anchor of agent.history?.anchors ?? []) byId.set(anchor.id, { ...anchor });
    ownMessages.forEach((message, index) => {
      if (message.role !== 'user') return;
      const known = byId.get(message.id);
      byId.set(message.id, {
        id: message.id,
        text: known?.text || ownSnippet(message),
        createdAt: message.createdAt || known?.createdAt || '',
        index,
      });
    });
    return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }, [agent.history?.anchors, ownMessages]);
  const ownRuns = useMemo(() => runs.filter(run => run.agentId === agent.id), [runs, agent.id]);
  const displayRuns = useMemo(() => ownRuns.filter(run => !isSyntheticHerdrRun(run)), [ownRuns]);
  const activeRun = ownRuns.findLast(run => isActive(run.status));
  const busy = !!activeRun || isActive(agent.status);
  // The running dock takes real height above the composer; grow and shrink it instead of snapping,
  // or it jolts the whole message area the moment a run starts.
  const [dockSettled, setDockSettled] = useState(true);
  useEffect(() => {
    if (busy) { setDockSettled(false); return; }
    const timer = setTimeout(() => setDockSettled(true), reducedMotion() ? 0 : 260);
    return () => clearTimeout(timer);
  }, [busy]);
  const showDock = busy || !dockSettled;
  const latestRun = displayRuns.at(-1);
  // One polite announcement per state change; the dock's elapsed clock must stay silent.
  const livePhase = agent.pendingInput ? 'waiting' : busy ? 'running'
    : latestRun ? latestRun.status === 'error' ? 'failed' : latestRun.status === 'cancelled' ? 'stopped' : 'done' : 'idle';
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const livePhaseRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = livePhaseRef.current;
    livePhaseRef.current = livePhase;
    if (previous === null || previous === livePhase) return;
    setLiveAnnouncement(LIVE_PHASE_TEXT[livePhase] ?? '');
  }, [livePhase]);
  const streamingMessageId = busy ? ownMessages.findLast(message => message.role === 'assistant' && (!activeRun || message.runId === activeRun.id))?.id : undefined;
  const loadEarlier = useCallback(async () => {
    const onLoadEarlier = messageActions.current.loadEarlier;
    if (!onLoadEarlier || loadingEarlier.current || !agent.history?.hasMore) return;
    loadingEarlier.current = true;
    lastLoadAt.current = Date.now();
    following.current = false;
    const anchorId = firstMessageId.current;
    setEarlier('loading');
    try { await onLoadEarlier(); setEarlier('idle'); }
    catch { setEarlier('error'); }
    finally {
      loadingEarlier.current = false;
      if (anchorId) {
        // Pages arrive in several batches; keep the message that was on top pinned until things settle.
        pinCancel.current?.();
        let active = true;
        pinCancel.current = () => { active = false; };
        const deadline = performance.now() + 3000;
        let lastIndex = 0, pending = -1, stableAt = performance.now();
        const pin = () => {
          if (!active) return;
          const index = listRef.current.findIndex(message => message.id === anchorId);
          if (index > 0 && index !== lastIndex) { lastIndex = index; pending = index; stableAt = performance.now(); }
          // Batches and virtual measurements settle for a moment before moving the view once.
          if (pending > 0 && performance.now() - stableAt > 300) {
            const scroller = scrollRef.current;
            if (virtualizedRef.current) {
              const messageId = listRef.current[pending]?.id;
              const row = rowsRef.current.findIndex(item => item.messages.some(message => message.id === messageId));
              if (row >= 0) virtualizerRef.current?.scrollToIndex(row, { align: 'start' });
            } else if (scroller) {
              const element = scroller.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchorId)}"]`);
              if (element) scroller.scrollTop = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
            }
            pending = -1;
          }
          if (performance.now() < deadline) requestAnimationFrame(pin);
          else active = false;
        };
        requestAnimationFrame(pin);
      }
    }
  }, [agent.history?.hasMore]);
  // A rail or capsule target can sit pages above the bounded window. Walk history until
  // it appears, then scroll; the cap keeps a broken page from spinning forever.
  useEffect(() => {
    if (!pendingAnchor) return;
    const index = ownMessages.findIndex(message => message.id === pendingAnchor);
    if (index >= 0) {
      setPendingAnchor(null);
      jumpToCapsule(index);
      return;
    }
    if (!agent.history?.hasMore || earlier === 'error' || pendingPages.current >= 30) {
      setPendingAnchor(null);
      return;
    }
    if (earlier !== 'idle') return;
    pendingPages.current += 1;
    void loadEarlier();
  }, [pendingAnchor, ownMessages, earlier, agent.history?.hasMore, loadEarlier]);
  const seenMessages = useRef<Set<string> | null>(null);
  if (!seenMessages.current) seenMessages.current = new Set(ownMessages.map(message => message.id));
  const mountMessage = useCallback((id: string, node: HTMLElement | null) => {
    if (!node || seenMessages.current!.has(id)) return;
    seenMessages.current!.add(id);
    // Your own message lands where it belongs. Desktops append it instantly, the way Codex and
    // Claude Code do; on a phone it springs up from the composer, the way Messages does.
    const last = listRef.current[listRef.current.length - 1]?.id === id;
    if (following.current && node.classList.contains('cv-message-user') && last) {
      if (!reducedMotion() && mobileRef.current) node.classList.add('cv-message-sent');
      return;
    }
    if (following.current && !reducedMotion()) node.classList.add('cv-message-enter');
  }, []);
  useLayoutEffect(() => {
    // Record offscreen arrivals too, so virtual row remounts never replay their entrance.
    for (const message of ownMessages) seenMessages.current!.add(message.id);
  }, [ownMessages]);
  const empty = ownMessages.length === 0 && displayRuns.length === 0 && !activeRun;
  const virtualized = ownMessages.length > 100;
  const runById = useMemo(() => new Map(runs.map(run => [run.id, run])), [runs]);
  // Native assistant messages often carry no runId; the run is anchored to the
  // user message that started the turn. Attribute it forward for the duration.
  const runByUserMessage = useMemo(() => {
    const map = new Map<string, Run>();
    for (const run of runs) if (run.userMessageId) map.set(run.userMessageId, run);
    return map;
  }, [runs]);
  const turnRunByMessage = useMemo(() => {
    const map = new Map<string, Run>();
    let currentUserMessage = '';
    for (const message of ownMessages) {
      if (message.role === 'user') currentUserMessage = message.id;
      const run = currentUserMessage ? runByUserMessage.get(currentUserMessage) : undefined;
      if (run) map.set(message.id, run);
    }
    return map;
  }, [ownMessages, runByUserMessage]);
  const rows = useMemo(() => {
    const lastMessageForRun = new Map<string, string>();
    const messageIds = new Set(ownMessages.map(message => message.id));
    for (const message of ownMessages) if (message.runId) lastMessageForRun.set(message.runId, message.id);
    const runsAfterMessage = new Map<string, Run[]>();
    const unplacedRuns: Run[] = [];
    for (const run of displayRuns) {
      const anchor = lastMessageForRun.get(run.id) ?? (messageIds.has(run.userMessageId) ? run.userMessageId : undefined);
      if (anchor) runsAfterMessage.set(anchor, [...(runsAfterMessage.get(anchor) ?? []), run]);
      else unplacedRuns.push(run);
    }
    const result: ConversationRow[] = ownMessages.map(message => ({ key: `message:${message.id}`, messages: [message], runs: runsAfterMessage.get(message.id) ?? [] }));
    for (const run of unplacedRuns) result.push({ key: `run:${run.id}`, messages: [], runs: [run] });
    return foldProcessRows(result, mobile);
  }, [ownMessages, displayRuns, mobile]);
  const rowsRef = useRef(rows); rowsRef.current = rows;
  const rowDuration = (row: ConversationRow) => {
    for (const message of row.messages) {
      const value = runDurationSeconds(message.runId ? runById.get(message.runId) : turnRunByMessage.get(message.id));
      if (value !== undefined) return value;
    }
    return undefined;
  };
  const getItemKey = useCallback((index: number) => rows[index].key, [rows]);
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: virtualized ? rows.length : 0,
    enabled: virtualized,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize: () => 160,
    overscan: 6,
    gap: 22,
    paddingStart: 26,
    paddingEnd: 18,
    initialRect: { width: 780, height: 768 },
    initialOffset: () => following.current ? rows.length * 182 : initialScroll?.top ?? scrollRef.current?.scrollTop ?? 0,
    initialMeasurementsCache: measuredRows.get(scrollKey),
    anchorTo: 'end',
    followOnAppend: following.current,
    scrollEndThreshold: 72,
  });
  virtualizedRef.current = virtualized;
  virtualizerRef.current = virtualizer;

  /**
   * The message of mine the capsule points at, plus where its bottom edge sits right now.
   *
   * The capsule is a stand-in for that message: pinned to the top edge for as long as the message
   * is out of sight above, handed over the moment the message's last line comes into view.
   * `bottom` is `-Infinity` when the message is older than everything on screen, which simply
   * means "still far above". `center` is the newest of my messages at or above the viewport's
   * midline — the rail's reading position, which stays meaningful even while the capsule hides.
   */
  /** The newest prompt at or above a visible message; anchors cover prompts whose message is not loaded. */
  function anchorAbove(createdAt: string): string | null {
    if (!createdAt) return null;
    let found: string | null = null;
    for (const anchor of userAnchors) {
      if (anchor.createdAt <= createdAt) found = anchor.id;
      else break;
    }
    return found;
  }

  function locateCapsule(): { id: string | null; bottom: number; center: number | null } {
    const scroller = scrollRef.current;
    if (!scroller || !ownMessages.length) return { id: null, bottom: Number.NEGATIVE_INFINITY, center: null };
    const box = scroller.getBoundingClientRect();
    const midline = box.top + box.height / 2;
    let index = -1;
    let bottom = 0;
    let center: number | null = null;
    let firstCreatedAt = '';
    if (virtualized) {
      for (const item of virtualizer.getVirtualItems()) {
        const message = rows[item.index]?.messages.find(message => message.role === 'user');
        if (!message) continue;
        const at = ownMessages.indexOf(message);
        if (at < 0) continue;
        const itemTop = box.top + item.start - scroller.scrollTop;
        if (itemTop < box.bottom && at > index) { index = at; bottom = itemTop + (item.end - item.start); }
        if (itemTop + (item.end - item.start) <= midline && (center === null || at > center)) center = at;
      }
      if (index < 0) {
        for (const item of virtualizer.getVirtualItems()) {
          if (item.end <= scroller.scrollTop) continue;
          const message = rows[item.index]?.messages[0];
          if (message) { firstCreatedAt = message.createdAt; break; }
        }
        // Nothing of mine is rendered near the top edge: the one above is further up than the window.
        let firstVisible = ownMessages.length;
        for (const item of virtualizer.getVirtualItems()) {
          const message = rows[item.index]?.messages.find(message => message.role === 'user');
          if (!message || item.end <= scroller.scrollTop) continue;
          const at = ownMessages.indexOf(message);
          if (at >= 0 && at < firstVisible) firstVisible = at;
        }
        const earlier = capsuleIndex(ownMessages, firstVisible, false);
        const id = earlier !== null ? ownMessages[earlier]?.id ?? null : anchorAbove(firstCreatedAt);
        return { id, bottom: Number.NEGATIVE_INFINITY, center: earlier };
      }
      // Any part of it on screen answers the question: the capsule steps aside.
      return bottom <= box.top
        ? { id: ownMessages[index].id, bottom, center: center ?? index }
        : { id: null, bottom, center: center ?? index };
    }
    const indexById = new Map(ownMessages.map((message, at) => [message.id, at]));
    for (const article of scroller.querySelectorAll<HTMLElement>('article[data-message-id]')) {
      const at = indexById.get(article.dataset.messageId ?? '');
      if (at === undefined) continue;
      const rect = article.getBoundingClientRect();
      if (!firstCreatedAt && rect.bottom > box.top) firstCreatedAt = ownMessages[at].createdAt;
      if (ownMessages[at].role !== 'user') continue;
      if (rect.top < box.bottom && at > index) { index = at; bottom = rect.bottom; }
      if (rect.bottom <= midline && (center === null || at > center)) center = at;
    }
    if (index < 0) return { id: anchorAbove(firstCreatedAt), bottom: Number.NEGATIVE_INFINITY, center };
    return bottom <= box.top
      ? { id: ownMessages[index].id, bottom, center: center ?? index }
      : { id: null, bottom, center: center ?? index };
  }

  /** Where one of my messages sits in the scroll content, in content pixels from the top. */
  function messageOffset(id: string): number {
    const scroller = scrollRef.current;
    if (!scroller) return 0;
    if (virtualized) {
      const row = rows.findIndex(item => item.messages.some(message => message.id === id));
      return row < 0 ? 0 : virtualizer.getOffsetForIndex(row, 'start')?.[0] ?? 0;
    }
    const article = scroller.querySelector<HTMLElement>(`article[data-message-id="${CSS.escape(id)}"]`);
    if (!article) return 0;
    return article.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  }

  /** Map my messages onto the rail once per transcript change; scrolling only moves the highlight. */
  function syncRail() {
    const scroller = scrollRef.current;
    if (!scroller) return;
    if (!userAnchors.length) {
      railSig.current = '';
      setRail(current => (current.ticks.length ? { ...current, ticks: [] } : current));
      return;
    }
    const total = scroller.scrollHeight;
    const loaded = userAnchors.filter(anchor => anchor.index !== undefined).length;
    const signature = `${userAnchors.length}:${userAnchors[0].id}:${userAnchors[userAnchors.length - 1].id}:${loaded}:${Math.round(total / 120)}:${Math.round(window.innerHeight)}`;
    if (signature === railSig.current) return;
    railSig.current = signature;
    const height = Math.round(Math.min(320, Math.max(160, window.innerHeight * .34)));
    let tops: number[];
    if (loaded !== userAnchors.length || userAnchors.length * 14 > height - 8) {
      // Prompts that are still pages away have no DOM position to measure, and a dense rail
      // reads better evenly spaced: one tick per prompt, in order.
      const span = height - 8;
      tops = userAnchors.map((_, at) => 4 + (userAnchors.length === 1 ? span / 2 : (at * span) / (userAnchors.length - 1)));
    } else {
      // Proportional to where each message sits in the transcript; once ticks would collide, even spacing wins.
      const scaled = userAnchors.map(({ id }) => Math.min(1, messageOffset(id) / Math.max(1, total)) * (height - 8) + 4);
      tops = [];
      scaled.forEach((top, at) => { tops[at] = Math.max(top, at ? tops[at - 1] + 14 : top); });
    }
    setRail({
      height,
      ticks: userAnchors.map((anchor, at) => ({
        index: anchor.index ?? null,
        id: anchor.id,
        top: Math.round(tops[at]),
        snippet: anchor.text,
      })),
    });
  }

  /**
   * Drive the capsule's hand-off straight from the scroll offset, so it can be reversed at any
   * instant: as your message's last line approaches the top edge the capsule lifts, shrinks and
   * dissolves, and scrolling back down brings it straight back. Never a fire-and-forget animation.
   */
  function positionCapsule(found: { id: string | null; bottom: number }) {
    const element = capsuleEl.current;
    const scroller = scrollRef.current;
    if (!element) return;
    if (found.id === null || !scroller) {
      element.style.opacity = '0';
      return;
    }
    const box = scroller.getBoundingClientRect();
    const progress = Math.min(1, Math.max(0, 1 - (box.top - found.bottom) / CAPSULE_HANDOFF));
    element.style.transform = progress > 0 ? `translateY(${(-6 * progress).toFixed(2)}px) scale(${(1 - .03 * progress).toFixed(3)})` : '';
    element.style.opacity = String(1 - progress);
    element.style.visibility = progress >= 1 ? 'hidden' : '';
    element.style.pointerEvents = progress > .2 ? 'none' : '';
    element.classList.toggle('is-handing-over', progress > 0);
  }

  function syncCapsule() {
    syncRail();
    const found = locateCapsule();
    const id = found.id;
    if (id !== capsuleShown.current) {
      capsuleShown.current = id;
      clearTimeout(capsuleTimer.current);
      if (id === null) {
        setCapsule(current => current ? { ...current, leaving: true } : null);
        capsuleTimer.current = setTimeout(() => setCapsule(null), reducedMotion() ? 0 : 180);
      } else {
        setCapsule({ id, leaving: false });
      }
    }
    setRailCurrent(found.center);
    positionCapsule(found);
  }

  /** Scroll events fire faster than the layout reads are worth; recompute at most once a frame. */
  function scheduleCapsule() {
    if (capsuleFrame.current) return;
    capsuleFrame.current = requestAnimationFrame(() => { capsuleFrame.current = 0; syncCapsule(); });
  }

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const saved = readScroll(scrollKey);
    following.current = saved?.following ?? true;
    if (virtualized) {
      if (following.current) virtualizer.scrollToEnd();
      else virtualizer.scrollToOffset(saved?.top ?? 0);
    } else scroller.scrollTop = following.current ? scroller.scrollHeight : saved?.top ?? 0;
    setShowLatest(!following.current && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 72);
    return () => {
      saveScroll(scrollKey, { top: scroller.scrollTop, following: following.current });
      if (virtualized) measuredRows.set(scrollKey, virtualizer.takeSnapshot());
    };
  }, [agent.id, scrollKey, virtualized, virtualizer]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    // A glide of ours is already on its way; snapping to the end would cut it short.
    if (scroller && following.current && !jumping.current) {
      if (virtualized) virtualizer.scrollToEnd();
      else scroller.scrollTop = scroller.scrollHeight;
    }
    scheduleCapsule();
  }, [ownMessages, displayRuns, virtualized, virtualizer]);

  // A question arrives without a new message, so the message effect above never sees it.
  // Follow only when the reader is already at the bottom; otherwise the jump pill brings them back.
  // The failed message's terminal card and the question card share one mount point and one
  // jump capsule; only one is ever shown, because a real question already owns the terminal.
  const helpKey = !agent.pendingInput && helpItem ? `${helpItem.id}:${helpItem.terminal?.length ?? 0}` : '';
  const pendingKey = agent.pendingInput ? `${agent.pendingInput.callId ?? ''}:${agent.pendingInput.questions?.length ?? 0}` : helpKey;
  useLayoutEffect(() => {
    if (!pendingKey) { pendingShown.current = ''; return; }
    if (pendingKey === pendingShown.current) return;
    pendingShown.current = pendingKey;
    const scroller = scrollRef.current;
    if (!scroller || !following.current || jumping.current) return;
    if (virtualized) virtualizer.scrollToEnd();
    // The card sits after the virtual content, so the virtualizer's own end stops above it.
    scroller.scrollTop = scroller.scrollHeight;
    scheduleCapsule();
  }, [pendingKey, virtualized, virtualizer]);

  useEffect(() => {
    const scroller = scrollRef.current, target = pendingRef.current;
    if (!pendingKey || !scroller || !target || typeof IntersectionObserver === 'undefined') { setPendingAway(false); return; }
    // The scroller is the root, so the card counts as away only when no part of it is in view.
    const observer = new IntersectionObserver(([entry]) => setPendingAway(!entry.isIntersecting), { root: scroller });
    observer.observe(target);
    return () => observer.disconnect();
  }, [pendingKey]);

  const jumpToPending = useCallback(() => {
    pendingRef.current?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  }, []);

  useEffect(() => () => { pinCancel.current?.(); }, []);

  // A file dropped just outside the pane must not replace the workbench with the file itself.
  useEffect(() => {
    const guard = (event: DragEvent) => {
      if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) event.preventDefault();
    };
    window.addEventListener('dragover', guard);
    window.addEventListener('drop', guard);
    return () => { window.removeEventListener('dragover', guard); window.removeEventListener('drop', guard); };
  }, []);

  // The run status floats over the message area, so the scroller keeps a matching bottom inset:
  // keep the newest message above the pill rather than letting it cover the tail of the reply.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !following.current || jumping.current) return;
    if (virtualized) virtualizer.scrollToEnd();
    else scroller.scrollTop = scroller.scrollHeight;
  }, [showDock]);

  // Taking the wheel (or a key) mid-glide hands control straight back to the reader.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const release = () => { jumping.current = false; clearTimeout(jumpTimer.current); };
    scroller.addEventListener('wheel', release, { passive: true });
    scroller.addEventListener('touchstart', release, { passive: true });
    scroller.addEventListener('keydown', release);
    return () => {
      scroller.removeEventListener('wheel', release);
      scroller.removeEventListener('touchstart', release);
      scroller.removeEventListener('keydown', release);
    };
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      if (following.current && !jumping.current) {
        if (virtualized) virtualizer.scrollToEnd();
        else scroller.scrollTop = scroller.scrollHeight;
      }
      setShowLatest(!following.current && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 72);
      scheduleCapsule();
    });
    if (contentRef.current) observer.observe(contentRef.current);
    if (scrollRef.current) observer.observe(scrollRef.current);
    return () => observer.disconnect();
  }, [virtualized, virtualizer]);

  // New messages and layout changes (a run card appearing) move the capsule's target too.
  useEffect(() => {
    const frame = requestAnimationFrame(syncCapsule);
    return () => cancelAnimationFrame(frame);
  }, [ownMessages, displayRuns]);
  // The chip mounts one render after its target is found; place it before it is ever seen.
  useEffect(() => {
    if (!capsule || capsule.leaving) return;
    const frame = requestAnimationFrame(() => positionCapsule(locateCapsule()));
    return () => cancelAnimationFrame(frame);
  }, [capsule?.id, capsule?.leaving]);
  useEffect(() => () => {
    clearTimeout(capsuleTimer.current);
    clearTimeout(jumpTimer.current);
    if (capsuleFrame.current) cancelAnimationFrame(capsuleFrame.current);
  }, []);

  async function runAction(runId: string, action: 'stop' | 'retry') {
    if (!connected || inFlight.current.has(runId) || (action === 'retry' && busy)) return;
    inFlight.current.add(runId);
    setPendingActions(current => ({ ...current, [runId]: action }));
    setActionErrors(current => ({ ...current, [runId]: '' }));
    try { await (action === 'stop' ? props.onStop(runId) : props.onRetry(runId)); }
    catch (error) { setActionErrors(current => ({ ...current, [runId]: `${action === 'stop' ? '停止' : '重试'}失败：${errorText(error)}` })); }
    finally {
      inFlight.current.delete(runId);
      setPendingActions(current => { const next = { ...current }; delete next[runId]; return next; });
    }
  }

  const renderRun = (run: Run) => <RunCard key={run.id} run={run} connected={connected} busy={busy} pending={pendingActions[run.id]} error={actionErrors[run.id]} onAction={runAction} />;
  const capsuleSnippet = useMemo(
    () => userAnchors.find(anchor => anchor.id === capsule?.id)?.text ?? (capsule ? '我发的消息' : ''),
    [capsule, userAnchors],
  );
  /**
   * Every jump between messages glides. Reduced motion keeps the instant cut, and a gesture during
   * the glide hands the scroll straight back to the reader.
   */
  function glideTo(top: number, scroll: (behavior: ScrollBehavior) => void) {
    const behavior: ScrollBehavior = reducedMotion() ? 'auto' : 'smooth';
    clearTimeout(jumpTimer.current);
    jumping.current = behavior === 'smooth';
    jumpLand.current = top;
    if (jumping.current) jumpTimer.current = setTimeout(() => { jumping.current = false; }, 1200);
    scroll(behavior);
  }
  function jumpToCapsule(index: number) {
    const scroller = scrollRef.current;
    const message = ownMessages[index];
    if (!scroller || !message) return;
    following.current = false;
    if (virtualized) {
      const row = rows.findIndex(item => item.messages.some(item => item.id === message.id));
      if (row >= 0) glideTo(virtualizer.getOffsetForIndex(row, 'start')?.[0] ?? scroller.scrollTop, behavior => virtualizer.scrollToIndex(row, { align: 'start', behavior }));
    } else {
      const element = scroller.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(message.id)}"]`);
      if (element) {
        const top = scroller.scrollTop + element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
        glideTo(top, behavior => scroller.scrollTo({ top, behavior }));
      }
    }
    scheduleCapsule();
  }
  /** An anchor can be loaded already, or several pages above the current window. */
  function jumpToAnchor(id: string) {
    const index = ownMessages.findIndex(message => message.id === id);
    if (index >= 0) { jumpToCapsule(index); return; }
    pendingPages.current = 0;
    setPendingAnchor(id);
  }
  function jumpToLatest() {
    const scroller = scrollRef.current;
    following.current = true;
    setShowLatest(false);
    if (!scroller) return;
    glideTo(scroller.scrollHeight, behavior => {
      if (virtualized) virtualizer.scrollToEnd({ behavior });
      else scroller.scrollTo({ top: scroller.scrollHeight, behavior });
    });
  }
  const suggestions = [
    { title: '熟悉项目', description: '了解结构与启动方式', text: '请先阅读项目结构，说明主要模块和启动方式。' },
    { title: '检查改动', description: '找出问题与验证办法', text: '请检查当前改动，指出可能的问题和验证办法。' },
    { title: '实现功能', description: '从一个明确目标开始', text: '请帮我实现一个功能，先确认需求与最小实现方案。' },
  ];
  const renderRowMessages = (row: ConversationRow) => row.messages.length > 1
    ? <ProcessGroup messages={row.messages} agentName={agent.name} project={props.project} onOpenFile={onOpenFile} onOpenBackgroundTask={openBackgroundTask} backgroundTasks={props.backgroundTasks} streamingMessageId={streamingMessageId} onMount={mountMessage} durationSeconds={rowDuration(row)} />
    : row.messages[0] && <MessageView message={row.messages[0]} agentName={agent.name} project={props.project} onOpenFile={onOpenFile} onOpenBackgroundTask={openBackgroundTask} backgroundTasks={props.backgroundTasks} streaming={row.messages[0].id === streamingMessageId} onMount={mountMessage} durationSeconds={rowDuration(row)} mobile={mobile} onOpenSendMenu={openSendMenu} onRetryDelivery={retryDelivery} onReconcileDelivery={reconcileDelivery} onDiscardDelivery={discardDelivery} onSubmitDelivery={submitDelivery} onClearDelivery={clearDelivery} onClearResendDelivery={clearResendDelivery} onSubmitResendDelivery={submitResendDelivery} />;

  // Dropping a file is an attachment gesture, not a navigation gesture: dragging text
  // over the pane must stay untouched, so only drags carrying `Files` arm the overlay.
  const carriesFiles = (event: ReactDragEvent<HTMLElement>) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  function resetFileDrag() {
    fileDragDepth.current = 0;
    setFileDrag(false);
  }

  function onPaneDragEnter(event: ReactDragEvent<HTMLElement>) {
    if (mobile || !carriesFiles(event)) return;
    event.preventDefault();
    fileDragDepth.current += 1;
    setFileDrag(true);
  }

  function onPaneDragOver(event: ReactDragEvent<HTMLElement>) {
    if (mobile || !carriesFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }

  function onPaneDragLeave(event: ReactDragEvent<HTMLElement>) {
    if (mobile || (!fileDrag && !carriesFiles(event))) return;
    fileDragDepth.current = Math.max(0, fileDragDepth.current - 1);
    if (!fileDragDepth.current) setFileDrag(false);
  }

  function onPaneDrop(event: ReactDragEvent<HTMLElement>) {
    if (mobile || !carriesFiles(event)) return;
    event.preventDefault();
    resetFileDrag();
    const items = Array.from(event.dataTransfer.items).filter(item => item.kind === 'file');
    const files: File[] = [];
    let folders = 0;
    for (const item of items) {
      // A directory has no bytes to upload; the server only stores files.
      if (item.webkitGetAsEntry?.()?.isDirectory) { folders += 1; continue; }
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    if (!items.length) files.push(...Array.from(event.dataTransfer.files));
    if (files.length || folders) composerApi.current?.addFiles(files, folders);
  }

  return <section className="conversation" aria-label={`与 ${agent.name} 的对话`} onDragEnter={onPaneDragEnter} onDragOver={onPaneDragOver} onDragLeave={onPaneDragLeave} onDrop={onPaneDrop}>
    {agent.history?.hasMore && earlier !== 'idle' && <div className="cv-earlier-wrap">{earlier === 'loading' ? <div className="cv-earlier cv-earlier-status" role="status"><span className="cv-spinner" />正在加载更早的消息…</div> : <button type="button" className="cv-earlier" onClick={() => void loadEarlier()}>加载失败，点击重试</button>}</div>}
    <div className="cv-scroll-shell">
    <div className={`cv-scroll${showDock ? ' is-docked' : ''}`} ref={scrollRef} data-virtualized={virtualized ? 'true' : undefined} role="log" aria-label="对话消息" aria-live="off" tabIndex={0} onScrollCapture={event => {
      const scroller = event.currentTarget;
      if (jumping.current) {
        // Our own glide: keep the intent that started it, and consider it done once it lands.
        if (Math.abs(scroller.scrollTop - jumpLand.current) <= 2) {
          jumping.current = false;
          clearTimeout(jumpTimer.current);
          saveScroll(scrollKey, { top: scroller.scrollTop, following: following.current });
        }
      } else {
        following.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 72;
        setShowLatest(!following.current);
        if (scroller.scrollTop < 240 && Date.now() - lastLoadAt.current > 800) void loadEarlier();
        // Storage writes are synchronous; a scroll gesture does not need every frame persisted.
        const now = Date.now();
        if (now - lastScrollSave.current > 120) { lastScrollSave.current = now; saveScroll(scrollKey, { top: scroller.scrollTop, following: following.current }); }
      }
      scheduleCapsule();
    }}>
      <div ref={contentRef} className={`cv-content${empty ? ' cv-content-empty' : ''}${virtualized ? ' cv-content-virtual' : ''}`} style={virtualized ? { height: virtualizer.getTotalSize() } : undefined}>
        {empty ? <div className="cv-empty">
          <div className="cv-empty-hero"><Icon name="spark" /><h2>从这里开始</h2><p>与 {agent.name} 一起推进下一件事</p></div>
          {!suggestionsDismissed && <div className="cv-suggestions-wrap"><div className="cv-suggestions-header"><span>试着开始一项任务</span><button type="button" className="cv-icon-button" aria-label="关闭建议" onClick={onDismissSuggestions}><Icon name="close" /></button></div>
            <div className="cv-suggestions">{suggestions.map(suggestion => <button type="button" className="cv-suggestion" key={suggestion.title} onClick={() => { props.onDraft({ ...props.draft, text: suggestion.text }); inputRef.current?.focus(); }}><strong>{suggestion.title}</strong><span>{suggestion.description}</span></button>)}</div>
          </div>}
        </div> : virtualized ? virtualizer.getVirtualItems().map(item => {
          const row = rows[item.index];
          return <div key={item.key} className="cv-virtual-row" data-index={item.index} data-message-id={row.messages[0]?.id} ref={virtualizer.measureElement} style={{ transform: `translateY(${item.start}px)` }}>
            {renderRowMessages(row)}
            {row.runs.map(renderRun)}
          </div>;
        }) : rows.map(row => <Fragment key={row.key}>
          {renderRowMessages(row)}
          {row.runs.map(renderRun)}
        </Fragment>)}
      </div>
      {agent.pendingInput
        ? <PendingAnswer agentName={agent.name} pendingInput={agent.pendingInput} connected={props.connected} onAnswer={props.onAnswer} anchorRef={pendingRef} />
        : helpItem && <TerminalHelpCard item={helpItem} connected={props.connected} onKey={pressHelpKey} anchorRef={pendingRef} />}
    </div>
    {/* Bottom chrome: "back to latest" and the live run share one centered capsule row. */}
    <div className="cv-bottom-dock">
      <button type="button" className={`cv-latest${showLatest ? ' is-shown' : ''}${showDock ? ' is-compact' : ''}`} onClick={jumpToLatest} aria-label="回到最新" aria-hidden={showLatest ? undefined : true} tabIndex={showLatest ? 0 : -1}>
        <Icon name="down" /><span className="cv-latest-text">回到最新</span>
      </button>
      {(agent.pendingInput || helpItem) && pendingAway && <button type="button" className="cv-pending-jump" onClick={jumpToPending}>
        <Icon name="down" />{agent.pendingInput ? '回答问题' : '处理终端画面'}
      </button>}
      {showDock && <div className={`cv-running-dock${busy ? '' : ' is-leaving'}`}>
        <div className="cv-running-pill">
          <span className="cv-running-orb" aria-hidden="true" />
          <span className="cv-running-label" data-text="正在进行中">正在进行中</span>
          {activeRun && <RunElapsed startedAt={activeRun.startedAt} />}
          {activeRun && <button type="button" className="cv-running-stop" aria-label="停止生成" title="停止生成" disabled={!connected || pendingActions[activeRun.id] === 'stop'} onClick={() => void runAction(activeRun.id, 'stop')}>
            {pendingActions[activeRun.id] === 'stop' ? <span className="cv-spinner" /> : <Icon name="stop" />}停止
          </button>}
        </div>
      </div>}
    </div>
    <span className="cv-sr-only cv-live-status" role="status" aria-live="polite">{liveAnnouncement}</span>
    {/* Floating chrome (capsule, rail) anchors to the reading column via this centered ghost layer. */}
    <div className="cv-float-col">
      {capsule && <button type="button" ref={capsuleEl} style={{ opacity: 0 }} className={`cv-capsule${earlier !== 'idle' ? ' is-below-earlier' : ''}${capsule.leaving ? ' is-leaving' : ''}`} disabled={capsule.leaving} onClick={() => jumpToAnchor(capsule.id)} title={capsuleSnippet} aria-label={`回到我发的消息：${capsuleSnippet}`}>
        <span className="cv-capsule-text">{capsuleSnippet}</span>
      </button>}
      {rail.ticks.length > 0 && <nav className="cv-rail" style={{ height: rail.height }} aria-label="快速回到我发的消息">
        {rail.ticks.map(tick => <button key={tick.id} type="button" className={`cv-rail-tick${railCurrent !== null && tick.index !== null && railCurrent === tick.index ? ' is-current' : ''}${pendingAnchor === tick.id ? ' is-loading' : ''}`} style={{ top: tick.top }} aria-label={`跳转到：${tick.snippet}`} aria-current={railCurrent !== null && tick.index !== null && railCurrent === tick.index ? true : undefined} onClick={() => jumpToAnchor(tick.id)}>
          <span className="cv-rail-peek" aria-hidden="true">{tick.snippet}</span>
        </button>)}
      </nav>}
    </div>
    </div>
    {mobile && sendMenu && <Sheet open onClose={() => { setSendMenu(null); setSendMenuError(''); setSendMenuResolve(null); }} title={sendMenu.delivery === 'typed_not_submitted' ? '已填入输入框，未发送' : sendMenu.delivery === 'unconfirmed' ? '送达未确认' : '发送失败'} role="menu" mobile navAction="cancel" className="cv-action-sheet is-overlay" scrimClassName="cv-sheet-layer">
      {sendMenuError && <p className="cv-sheet-error" role="alert">{sendMenuError}</p>}
      {sendMenu.delivery === 'error' && sendMenu.deliveryDraft && !sendMenu.deliveryBlockedBy && <p className="cv-sheet-note">输入框里未发送的内容：<span>{sendMenu.deliveryDraft}</span></p>}
      {sendMenuResolve && <p className="cv-sheet-note">{sendMenuResolve === 'clear' ? '清空后会把这条消息重新发送。' : '会先按回车发送输入框里的内容，等这一轮结束后再发送这条消息。'}</p>}
      <div className="cv-action-group">
        {sendMenu.delivery === 'typed_not_submitted' ? <>
          <button type="button" role="menuitem" disabled={!!sendMenuBusy} onClick={() => void runSendMenuAction('submit')}>{sendMenuBusy === 'submit' ? <span className="cv-spinner" /> : '补发'}</button>
          <button type="button" role="menuitem" disabled={!!sendMenuBusy} onClick={() => void runSendMenuAction('clear')}>{sendMenuBusy === 'clear' ? <span className="cv-spinner" /> : '清空'}</button>
        </> : sendMenu.delivery === 'unconfirmed'
          ? <button type="button" role="menuitem" disabled={!!sendMenuBusy} onClick={() => void runSendMenuAction('reconcile')}>{sendMenuBusy === 'reconcile' ? <span className="cv-spinner" /> : '检查状态'}</button>
          : sendMenuResolve && sendMenu.deliveryDraft && !sendMenu.deliveryBlockedBy
            ? <>
              <button type="button" role="menuitem" disabled={!!sendMenuBusy} onClick={() => void runSendMenuAction(sendMenuResolve === 'clear' ? 'clearResend' : 'submitResend')}>{sendMenuBusy === 'clearResend' || sendMenuBusy === 'submitResend' ? <span className="cv-spinner" /> : sendMenuResolve === 'clear' ? '确认清空并重发' : '确认先发送'}</button>
              <button type="button" role="menuitem" disabled={!!sendMenuBusy} onClick={() => setSendMenuResolve(null)}>取消</button>
            </>
            : <>
              {sendMenu.deliveryDraft && !sendMenu.deliveryBlockedBy && <button type="button" role="menuitem" disabled={!!sendMenuBusy} onClick={() => setSendMenuResolve('submit')}>先发送输入框内容，再发这条</button>}
              {sendMenu.deliveryDraft && !sendMenu.deliveryBlockedBy && <button type="button" role="menuitem" disabled={!!sendMenuBusy} onClick={() => setSendMenuResolve('clear')}>清空输入框并重发</button>}
              <button type="button" role="menuitem" disabled={!!sendMenuBusy} onClick={() => void runSendMenuAction('retry')}>{sendMenuBusy === 'retry' ? <span className="cv-spinner" /> : '重新发送'}</button>
            </>}
        <button type="button" role="menuitem" disabled={!!sendMenuBusy} onClick={() => void runSendMenuAction('discard')}>{sendMenuBusy === 'discard' ? <span className="cv-spinner" /> : '删除'}</button>
      </div>
    </Sheet>}
    {fileDrag && !mobile && <div className="cv-drop-overlay" role="status" aria-live="polite">      <div className="cv-drop-card">
        <span className="cv-drop-icon" aria-hidden="true"><Icon name="upload" /></span>
        <span className="cv-drop-copy"><strong>松开以添加附件</strong><span>图片和文件会先上传，再随消息发送</span></span>
      </div>
    </div>}
    {props.aboveComposer}
    <Composer {...props} inputRef={inputRef} apiRef={composerApi} activeRun={activeRun} onComposerGrow={onComposerGrow} />
  </section>;
}

export function Conversation(props: ConversationProps) {
  return <ConversationContent key={props.agent.id} {...props} />;
}

export default Conversation;
