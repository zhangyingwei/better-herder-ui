import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { VirtualItem } from '@tanstack/react-virtual';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import type { Element, Root, RootContent } from 'hast';
import type { Agent, AgentCapability, FileEntry, Message, MessageBlock, PendingMessage, Run, Status } from '../../shared/types';
import { findFileReferences, parseFileReference } from '../file-links';
import { userErrorText } from '../error-copy';
import { STATUS_TEXT, statusLabel } from '../status-copy';
import './conversation.css';

export interface ConversationProps {
  agent: Agent;
  messages: Message[];
  runs: Run[];
  capability?: AgentCapability;
  draft: { text: string; contexts: string[] };
  connected: boolean;
  onDraft: (draft: { text: string; contexts: string[] }) => void;
  onSend: () => Promise<void>;
  onStop: (runId: string) => Promise<void>;
  onRetry: (runId: string) => Promise<void>;
  onAnswer: (input: { keys?: string[]; text?: string; option?: number }) => Promise<void>;
  pending: PendingMessage[];
  onPendingSend: (id: string) => Promise<void>;
  onPendingDiscard: (id: string) => Promise<void>;
  onConfigure: (patch: { model?: string; reasoning?: string }) => void;
  onOpenFile: (path: string) => void;
  searchFiles: (query: string) => Promise<FileEntry[]>;
  suggestionsDismissed: boolean;
  onDismissSuggestions: () => void;
}

type ComposerToken = { kind: 'file' | 'command'; query: string; start: number; end: number };

export function getComposerToken(text: string, caret: number): ComposerToken | null {
  const before = text.slice(0, caret);
  const end = caret + (text.slice(caret).match(/^\S*/)?.[0].length ?? 0);
  const mention = before.match(/(?:^|\s)@([^\s@]*)$/u);
  if (mention) return { kind: 'file', query: mention[1], start: caret - mention[1].length - 1, end };
  const command = before.match(/^\/([^\s/]*)$/u);
  return command ? { kind: 'command', query: command[1], start: 0, end } : null;
}

export function getCommandSuggestions(commands: AgentCapability['commands'], query: string) {
  return commands.filter(({ name }) => {
    const normalized = name.replace(/^\//, '');
    return /^[a-z][\w:-]*$/i.test(normalized) && normalized.toLowerCase().startsWith(query.toLowerCase());
  });
}

const isActive = (status: Status) => status === 'running' || status === 'queued';
const isSyntheticHerdrRun = (run: Run) => run.steps.length === 1 && run.steps[0].id === 'herdr';
const errorText = (error: unknown) => userErrorText(error, '请稍后重试。');

function Icon({ name, className = '' }: { name: 'file' | 'send' | 'stop' | 'down' | 'close' | 'plus' | 'spark' | 'tool' | 'retry'; className?: string }) {
  const paths = {
    file: 'M12 3H5a1 1 0 0 0-1 1v16h16V11m-8-8 8 8h-8V3M8 15h8M8 18h5',
    send: 'M12 19V5m-6 6 6-6 6 6',
    stop: 'M7 7h10v10H7z',
    down: 'M12 4v16m-6-6 6 6 6-6',
    close: 'm6 6 12 12M6 18 18 6',
    plus: 'M12 5v14M5 12h14',
    spark: 'm12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z',
    tool: 'm8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16',
    retry: 'M4 11a8 8 0 1 1 2 7M4 4v7h7',
  };
  return <svg className={className} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

function FileLink({ reference, children, onOpenFile }: { reference: string; children: ReactNode; onOpenFile: ConversationProps['onOpenFile'] }) {
  return <button type="button" className="cv-file-link" title={`打开 ${reference}`} onClick={() => onOpenFile(reference)}>{children}</button>;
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

function Markdown({ text, onOpenFile }: { text: string; onOpenFile: ConversationProps['onOpenFile'] }) {
  return <div className="cv-markdown"><ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeFileLinks, rehypeSanitize]} components={{
    a: ({ href, children, title }) => {
      const reference = href ? parseFileReference(href, { explicit: true }) : null;
      if (reference) return <FileLink reference={reference.reference} onOpenFile={onOpenFile}>{children}</FileLink>;
      return href ? <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
    },
    img: ({ src, alt, title }) => <img src={src} alt={alt ?? ''} title={title} loading="lazy" referrerPolicy="no-referrer" />,
  }}>{text}</ReactMarkdown></div>;
}

function Block({ block, user, onOpenFile }: { block: MessageBlock; user: boolean; onOpenFile: ConversationProps['onOpenFile'] }) {
  switch (block.type) {
    case 'text': return user ? <div className="cv-user-text"><FileText text={block.text} onOpenFile={onOpenFile} /></div> : <Markdown text={block.text} onOpenFile={onOpenFile} />;
    case 'thinking': return <details className="cv-thinking">
      <summary><Icon name="spark" /><span>思考过程{block.seconds !== undefined ? ` · ${block.seconds} 秒` : ''}</span></summary>
      <Markdown text={block.text} onOpenFile={onOpenFile} />
    </details>;
    case 'tool': {
      const commandWithArguments = /shell|bash|exec|terminal|command/i.test(block.name) && /\s/u.test(block.target.trim());
      const reference = commandWithArguments ? null : parseFileReference(block.target);
      return <div className="cv-tool">
      <Icon name="tool" /><strong>{block.name}</strong><code title={block.target}>{reference
        ? <FileLink reference={reference.reference} onOpenFile={onOpenFile}>{block.target}</FileLink> : block.target}</code>
      {block.status && <span className="cv-tool-status">{statusLabel(block.status)}</span>}
    </div>;
    }
    case 'interaction': return block.answered ? <div className="cv-interaction">
      {block.questions.map((question, index) => <div className="cv-interaction-question" key={index}>
        <span className="cv-interaction-mark" aria-hidden="true">?</span>
        <div><strong>{question.question}</strong>{!!question.options.length && <span className="cv-interaction-options">{question.options.map(option => option.label).join(' · ')}</span>}</div>
      </div>)}
    </div> : null;
    case 'file': return <button type="button" className="cv-file-card" onClick={() => onOpenFile(block.path)} title={block.path}>
      <Icon name="file" /><span className="cv-file-path">{block.path}</span><span className="cv-file-stats">
        {block.added !== undefined && <span className="cv-added">+{block.added}</span>}
        {block.removed !== undefined && <span className="cv-removed">−{block.removed}</span>}
      </span>{block.applied && <span className="cv-applied">已应用</span>}
    </button>;
  }
}

function MessageView({ message, agent, onOpenFile, streaming, onMount }: { message: Message; agent: Agent; onOpenFile: ConversationProps['onOpenFile']; streaming: boolean; onMount: (id: string, node: HTMLElement | null) => void }) {
  const mount = useCallback((node: HTMLElement | null) => onMount(message.id, node), [message.id, onMount]);
  return <article ref={mount} data-message-id={message.id} className={`cv-message cv-message-${message.role}${streaming ? ' cv-message-streaming' : ''}`} onAnimationEnd={event => {
    if (event.target === event.currentTarget) event.currentTarget.classList.remove('cv-message-enter');
  }} aria-label={message.role === 'user' ? '你的消息' : message.role === 'system' ? '系统消息' : `${agent.name} 的消息`}>
    {message.presentation === 'terminal' && <div className="cv-terminal-heading">终端实时输出</div>}
    {message.blocks.map((block, index) => message.presentation === 'terminal' && block.type === 'text' ? <pre className="cv-terminal-output" key={index}><FileText text={block.text} onOpenFile={onOpenFile} /></pre> : <Block key={index} block={block} user={message.role === 'user'} onOpenFile={onOpenFile} />)}
    {!!message.contexts?.length && <div className="cv-message-contexts">{message.contexts.map((path, index) =>
      <button type="button" key={`${path}-${index}`} onClick={() => onOpenFile(path)} title={path}><Icon name="file" /><span>{path}</span></button>,
    )}</div>}
  </article>;
}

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

export type ComposerProps = Pick<ConversationProps, 'agent' | 'capability' | 'draft' | 'connected' | 'onDraft' | 'onSend' | 'onStop' | 'onAnswer' | 'onConfigure' | 'searchFiles' | 'pending' | 'onPendingSend' | 'onPendingDiscard'> & {
  activeRun?: Run;
  stopping?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
};

export function Composer({ agent, capability, draft, connected, onDraft, onSend, onAnswer, onConfigure, searchFiles, activeRun, pending, onPendingSend, onPendingDiscard, inputRef }: ComposerProps) {
  const ownInputRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = inputRef ?? ownInputRef;
  const popupRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const sendingRef = useRef(false);
  const submittedRef = useRef<string | null>(null);
  const searchRef = useRef(searchFiles);
  searchRef.current = searchFiles;
  const [sending, setSending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [sendError, setSendError] = useState('');
  const [focused, setFocused] = useState(false);
  const [isComposing, setIsComposing] = useState(false);
  const [caret, setCaret] = useState(draft.text.length);
  const [dismissedToken, setDismissedToken] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [searchRevision, setSearchRevision] = useState(0);
  const [fileSearch, setFileSearch] = useState<{ query: string; status: 'loading' | 'done' | 'error'; files: FileEntry[]; error?: string }>({ query: '', status: 'loading', files: [] });
  const [answerInput, setAnswerInput] = useState('');
  const [answering, setAnswering] = useState('');
  const [answerError, setAnswerError] = useState('');
  const [queueAction, setQueueAction] = useState<{ id: string; action: 'send' | 'discard' } | null>(null);
  // Shown immediately on send so the message lands in the queue before the server echoes it.
  const [optimistic, setOptimistic] = useState<{ id: string; text: string }[]>([]);
  useEffect(() => {
    setOptimistic(items => {
      const next = items.filter(item => !pending.some(entry => entry.text === item.text));
      return next.length === items.length ? items : next;
    });
  }, [pending]);
  const menuId = useId();
  const hintId = useId();
  const caps = capability?.kind === agent.kind ? capability : undefined;
  const busy = !!activeRun || isActive(agent.status);
  const fingerprint = JSON.stringify(draft);
  const token = focused && !isComposing ? getComposerToken(draft.text, caret) : null;
  const tokenKey = token ? JSON.stringify(token) : '';
  const menuOpen = !!token && tokenKey !== dismissedToken;
  const fileQuery = menuOpen && token?.kind === 'file' ? token.query : null;
  const commands = token?.kind === 'command' ? getCommandSuggestions(caps?.commands ?? [], token.query) : [];
  const files = fileSearch.query === fileQuery && fileSearch.status === 'done'
    ? fileSearch.files.filter(file => file.type === 'file' && !draft.contexts.includes(file.path)).slice(0, 20) : [];
  const optionCount = token?.kind === 'file' ? files.length : commands.length;
  const canSend = connected && caps?.available !== false && !!draft.text.trim() && !sending && !submitted;

  async function answer(input: { keys?: string[]; text?: string; option?: number }, marker: string) {
    if (answering) return;
    setAnswering(marker); setAnswerError('');
    try { await onAnswer(input); setAnswerInput(''); }
    catch (error) { setAnswerError(userErrorText(error)); }
    finally { setAnswering(''); }
  }

  useLayoutEffect(() => {
    const input = textareaRef.current;
    if (!input) return;
    input.style.height = '0px';
    const height = input.scrollHeight;
    input.style.height = `${Math.min(170, Math.max(46, height))}px`;
    input.style.overflowY = height > 170 ? 'auto' : 'hidden';
  }, [draft.text, textareaRef]);

  useEffect(() => {
    if (submittedRef.current !== null && (submittedRef.current !== fingerprint || busy)) {
      submittedRef.current = null;
      setSubmitted(false);
    }
  }, [fingerprint, busy, submitted]);

  useEffect(() => {
    if (fileQuery === null) return;
    let cancelled = false;
    setFileSearch({ query: fileQuery, status: 'loading', files: [] });
    if (!connected) {
      setFileSearch({ query: fileQuery, status: 'error', files: [], error: '连接恢复后可搜索文件。' });
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const found = await searchRef.current(fileQuery);
        if (!cancelled) setFileSearch({ query: fileQuery, status: 'done', files: [...new Map(found.map(file => [file.path, file])).values()] });
      } catch (error) {
        if (!cancelled) setFileSearch({ query: fileQuery, status: 'error', files: [], error: errorText(error) });
      }
    }, 160);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [fileQuery, connected, searchRevision]);

  useEffect(() => { setSelectedIndex(0); }, [tokenKey, optionCount]);
  useEffect(() => {
    popupRef.current?.querySelector<HTMLElement>(`[data-option-index="${selectedIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  function focusAt(position: number) {
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(position, position);
      setCaret(position);
    });
  }

  function chooseOption(index: number) {
    if (!token || composing.current) return;
    if (token.kind === 'file') {
      const file = files[index];
      if (!file) return;
      onDraft({ text: draft.text.slice(0, token.start) + draft.text.slice(token.end), contexts: [...new Set([...draft.contexts, file.path])] });
      focusAt(token.start);
    } else {
      const command = commands[index];
      if (!command) return;
      const insertion = `/${command.name.replace(/^\//, '')} `;
      onDraft({ ...draft, text: draft.text.slice(0, token.start) + insertion + draft.text.slice(token.end) });
      focusAt(token.start + insertion.length);
    }
    setDismissedToken(tokenKey);
  }

  function insertFileTrigger() {
    const input = textareaRef.current;
    const start = input?.selectionStart ?? draft.text.length;
    const end = input?.selectionEnd ?? start;
    const insertion = `${start > 0 && !/\s/.test(draft.text[start - 1]) ? ' ' : ''}@`;
    setDismissedToken('');
    onDraft({ ...draft, text: draft.text.slice(0, start) + insertion + draft.text.slice(end) });
    focusAt(start + insertion.length);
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

  async function send() {
    if (!canSend || composing.current || sendingRef.current || submittedRef.current === fingerprint) return;
    sendingRef.current = true;
    setSending(true);
    setSendError('');
    const local = { id: `local-${Date.now()}-${Math.random().toString(16).slice(2)}`, text: draft.text };
    setOptimistic(items => [...items, local]);
    try {
      await onSend();
      submittedRef.current = fingerprint;
      setSubmitted(true);
      // The server echo normally replaces this row; drop it even if that echo is lost.
      setTimeout(() => setOptimistic(items => items.filter(item => item.id !== local.id)), 5000);
    } catch (error) {
      setOptimistic(items => items.filter(item => item.id !== local.id));
      setSendError(`发送失败：${errorText(error)} 草稿已保留。`);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && menuOpen) { event.preventDefault(); setDismissedToken(tokenKey); return; }
    if (menuOpen && optionCount > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setSelectedIndex(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + optionCount) % optionCount);
      return;
    }
    if (menuOpen && optionCount > 0 && !event.shiftKey && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault(); chooseOption(selectedIndex); return;
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); }
  }

  const configurationDisabled = !connected || caps?.available === false || busy || sending;
  return <div className="cv-composer-area">
    {agent.pendingInput && <section className="cv-pending" aria-label="Agent 等待回答">
      <div className="cv-pending-heading"><span className="cv-pending-dot" aria-hidden="true" /><strong>{agent.name} 正在等待你的回答</strong><span>选择选项或发送按键，回答会直接交给 Agent。</span></div>
      {agent.pendingInput.questions?.map((question, questionIndex) => <div className="cv-pending-question" key={`${question.question}-${questionIndex}`}>
        <p className="cv-pending-q">{question.header && <span className="cv-pending-q-head">{question.header}</span>}{question.question}</p>
        <div className="cv-pending-options" role="group" aria-label={question.question}>
          {question.options.map((option, optionIndex) => <button type="button" key={option.label} disabled={!connected || !!answering} onClick={() => void answer({ option: optionIndex }, `option-${questionIndex}-${optionIndex}`)}>
            <strong>{optionIndex + 1}. {option.label}</strong>
            {option.description && <span>{option.description}</span>}
          </button>)}
        </div>
        {question.multiSelect && <button type="button" className="cv-pending-submit" disabled={!connected || !!answering} onClick={() => void answer({ keys: ['right'] }, `submit-${questionIndex}`)}>{answering === `submit-${questionIndex}` ? <span className="cv-spinner" /> : '提交选择（→）'}</button>}
      </div>)}
      {agent.pendingInput.text && <pre className="cv-pending-output">{agent.pendingInput.text}</pre>}
      {!agent.pendingInput.questions?.length && <div className="cv-pending-keys" role="group" aria-label="快捷回答">
        {[['up', '↑'], ['down', '↓'], ['enter', 'Enter'], ['esc', 'Esc'], ['y', 'y'], ['n', 'n']].map(([key, label]) => <button type="button" key={key} disabled={!connected || !!answering} onClick={() => void answer({ keys: [key] }, key)}>{answering === key ? <span className="cv-spinner" /> : label}</button>)}
      </div>}
      <form className="cv-pending-answer" onSubmit={event => { event.preventDefault(); if (answerInput.trim()) void answer({ text: answerInput }, 'text'); }}>
        <input aria-label="回答内容" placeholder="或输入文字回答，Enter 发送" value={answerInput} disabled={!connected || !!answering} onChange={event => { setAnswerInput(event.currentTarget.value); setAnswerError(''); }} />
        <button type="submit" disabled={!connected || !!answering || !answerInput.trim()}>{answering === 'text' ? <span className="cv-spinner" /> : '发送回答'}</button>
      </form>
      {answerError && <p className="cv-composer-error" role="alert">{answerError}</p>}
    </section>}
    {(optimistic.length > 0 || pending.length > 0) && <ol className="cv-queue" aria-label="排队消息">
      {optimistic.map(item => <li key={item.id} className="cv-queue-item is-sending">
        <span className="cv-queue-text" title={item.text}>{item.text}</span>
        <span className="cv-queue-state" role="status"><span className="cv-spinner" />发送中…</span>
      </li>)}
      {pending.map(item => <li key={item.id} className={`cv-queue-item is-${item.state}`}>
        <span className="cv-queue-text" title={item.text}>{item.text}</span>
        <span className="cv-queue-state" role="status">{item.state === 'sending' && <span className="cv-spinner" />}{item.state === 'queued' ? '等待下一轮' : item.state === 'sending' ? '发送中…' : item.state === 'error' ? item.error || '发送失败' : '已发送'}</span>
        {(item.state === 'queued' || item.state === 'error') && <button type="button" className="cv-queue-action" aria-busy={queueAction?.id === item.id && queueAction.action === 'send' || undefined} disabled={!connected || !!queueAction} onClick={() => void runQueueAction(item.id, 'send', () => onPendingSend(item.id))}>{queueAction?.id === item.id && queueAction.action === 'send' ? <span className="cv-spinner" /> : '立即发送'}</button>}
        {item.state !== 'sending' && item.state !== 'sent' && <button type="button" className="cv-queue-discard" aria-label="删除排队消息" aria-busy={queueAction?.id === item.id && queueAction.action === 'discard' || undefined} disabled={!connected || !!queueAction} onClick={() => void runQueueAction(item.id, 'discard', () => onPendingDiscard(item.id))}>{queueAction?.id === item.id && queueAction.action === 'discard' ? <span className="cv-spinner" /> : <Icon name="close" />}</button>}
      </li>)}
    </ol>}
    <form className="cv-composer" aria-label="消息输入" onSubmit={event => { event.preventDefault(); void send(); }}>
      {menuOpen && <div className="cv-composer-popup" ref={popupRef}>
        <div className="cv-popup-heading">{token?.kind === 'file' ? '添加文件上下文' : '可用命令'}<span>↑ ↓ 选择 · Enter 确认 · Esc 关闭</span></div>
        <div id={menuId} role="listbox" aria-label={token?.kind === 'file' ? '文件搜索结果' : '命令建议'}>
          {token?.kind === 'file' ? <>
            {(fileSearch.query !== fileQuery || fileSearch.status === 'loading') && <p className="cv-popup-state" role="status"><span className="cv-spinner" />正在搜索文件…</p>}
            {fileSearch.query === fileQuery && fileSearch.status === 'error' && <div className="cv-popup-state" role="alert"><span>文件搜索失败：{fileSearch.error}</span><button type="button" className="cv-text-button" disabled={!connected} onMouseDown={event => event.preventDefault()} onClick={() => setSearchRevision(value => value + 1)}>重新搜索</button></div>}
            {fileSearch.query === fileQuery && fileSearch.status === 'done' && !files.length && <p className="cv-popup-state" role="status">没有找到可添加的文件。</p>}
            {files.map((file, index) => <button type="button" role="option" aria-selected={index === selectedIndex} id={`${menuId}-${index}`} data-option-index={index} className="cv-popup-option" tabIndex={-1} key={file.path} title={file.path} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setSelectedIndex(index)} onClick={() => chooseOption(index)}><Icon name="file" /><span><strong>{file.name}</strong><small>{file.path}</small></span></button>)}
          </> : <>
            {!commands.length && <p className="cv-popup-state" role="status">没有匹配的可用命令。</p>}
            {commands.map((command, index) => <button type="button" role="option" aria-selected={index === selectedIndex} id={`${menuId}-${index}`} data-option-index={index} className="cv-popup-option" tabIndex={-1} key={command.name} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setSelectedIndex(index)} onClick={() => chooseOption(index)}><Icon name="tool" /><span><strong>/{command.name.replace(/^\//, '')}</strong><small>{command.description}</small></span></button>)}
          </>}
        </div>
      </div>}
      {!!draft.contexts.length && <div className="cv-context-chips" aria-label="已添加的文件">{draft.contexts.map((path, index) => <span className="cv-context-chip" key={`${path}-${index}`} title={path}>
        <Icon name="file" /><span>{path}</span><button type="button" aria-label={`移除 ${path}`} onClick={() => onDraft({ ...draft, contexts: draft.contexts.filter(context => context !== path) })}><Icon name="close" /></button>
      </span>)}</div>}
      <textarea ref={textareaRef} className="cv-textarea" aria-label="消息" role="combobox" aria-multiline="true" aria-autocomplete="list" aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined} aria-activedescendant={menuOpen && optionCount > 0 ? `${menuId}-${selectedIndex}` : undefined} aria-describedby={hintId} rows={2} placeholder={`向 ${agent.name} 发送消息，@ 添加文件，/ 查看命令`} value={draft.text}
        onChange={event => { setCaret(event.currentTarget.selectionStart); setDismissedToken(''); setSendError(''); onDraft({ ...draft, text: event.currentTarget.value }); }}
        onSelect={event => setCaret(event.currentTarget.selectionStart)} onFocus={event => { setFocused(true); setCaret(event.currentTarget.selectionStart); }} onBlur={() => setFocused(false)}
        onPointerDown={event => {
          // iOS scrolls the whole page to reveal a focused field before the keyboard settles.
          // Focus without scrolling on touch layouts so the header never moves.
          if (window.matchMedia('(max-width: 959px)').matches && document.activeElement !== event.currentTarget) {
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
          }
        }}
        onCompositionStart={() => { composing.current = true; setIsComposing(true); }} onCompositionEnd={event => { composing.current = false; setIsComposing(false); setCaret(event.currentTarget.selectionStart); }} onKeyDown={onKeyDown} />
      <div className="cv-composer-tools">
        <button type="button" className="cv-icon-button" aria-label="添加文件上下文" title="添加文件上下文" onClick={insertFileTrigger}><Icon name="plus" /></button>
        {!!caps?.models.length && <label className="cv-config"><span className="cv-sr-only">模型</span><select aria-label="模型" value={agent.model} disabled={configurationDisabled} onChange={event => onConfigure({ model: event.currentTarget.value })}>
          {!caps.models.some(model => model.id === agent.model) && <option value={agent.model} disabled>{agent.model || '选择模型'}</option>}
          {caps.models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
        </select></label>}
        {!!caps?.reasoning.length && <label className="cv-config"><span className="cv-sr-only">思考强度</span><select aria-label="思考强度" value={agent.reasoning} disabled={configurationDisabled} onChange={event => onConfigure({ reasoning: event.currentTarget.value })}>
          {!caps.reasoning.includes(agent.reasoning) && <option value={agent.reasoning} disabled>{agent.reasoning || '思考强度'}</option>}
          {caps.reasoning.map(reasoning => <option key={reasoning} value={reasoning}>{reasoning || '默认思考强度'}</option>)}
        </select></label>}
        <button type="submit" className="cv-send" aria-label="发送消息" title="发送消息" disabled={!canSend}><Icon name="send" /></button>
      </div>
    </form>
    {sendError && <p className="cv-composer-error" role="alert">{sendError}</p>}
    <div className="cv-composer-hint" id={hintId}>
      <span role="status">{!connected ? '连接已断开，草稿会保留。' : caps?.available === false ? caps.reason || '当前助手暂不可用。' : busy ? '正在处理，新消息会排队，可随时发送。' : 'Enter 发送 · Shift + Enter 换行'}</span>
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
function saveScroll(agentId: string, position: ScrollPosition) {
  scrollPositions.set(agentId, position);
  try { sessionStorage.setItem(`conversation-scroll:${agentId}`, JSON.stringify(position)); } catch { /* Storage is optional. */ }
}

function ConversationContent(props: ConversationProps) {
  const { agent, messages, runs, connected, onOpenFile, suggestionsDismissed, onDismissSuggestions } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [initialScroll] = useState(() => readScroll(agent.id));
  const following = useRef(initialScroll?.following ?? true);
  const inFlight = useRef(new Set<string>());
  const [showLatest, setShowLatest] = useState(false);
  const [pendingActions, setPendingActions] = useState<Record<string, 'stop' | 'retry'>>({});
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
  const ownMessages = useMemo(() => messages.filter(message => message.agentId === agent.id), [messages, agent.id]);
  const ownRuns = useMemo(() => runs.filter(run => run.agentId === agent.id), [runs, agent.id]);
  const displayRuns = useMemo(() => ownRuns.filter(run => !isSyntheticHerdrRun(run)), [ownRuns]);
  const activeRun = ownRuns.findLast(run => isActive(run.status));
  const busy = !!activeRun || isActive(agent.status);
  const streamingMessageId = busy ? ownMessages.findLast(message => message.role === 'assistant' && (!activeRun || message.runId === activeRun.id))?.id : undefined;
  const seenMessages = useRef(new Set(ownMessages.map(message => message.id)));
  const mountMessage = useCallback((id: string, node: HTMLElement | null) => {
    if (!node || seenMessages.current.has(id)) return;
    seenMessages.current.add(id);
    if (following.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) node.classList.add('cv-message-enter');
  }, []);
  useLayoutEffect(() => {
    // Record offscreen arrivals too, so virtual row remounts never replay their entrance.
    for (const message of ownMessages) seenMessages.current.add(message.id);
  }, [ownMessages]);
  const empty = ownMessages.length === 0 && displayRuns.length === 0 && !activeRun;
  const virtualized = ownMessages.length > 100;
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
    const result: { key: string; message?: Message; runs: Run[] }[] = ownMessages.map(message => ({ key: `message:${message.id}`, message, runs: runsAfterMessage.get(message.id) ?? [] }));
    for (const run of unplacedRuns) result.push({ key: `run:${run.id}`, runs: [run] });
    return result;
  }, [ownMessages, displayRuns]);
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
    initialMeasurementsCache: measuredRows.get(agent.id),
    anchorTo: 'end',
    followOnAppend: following.current,
    scrollEndThreshold: 72,
  });

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const saved = readScroll(agent.id);
    following.current = saved?.following ?? true;
    if (virtualized) {
      if (following.current) virtualizer.scrollToEnd();
      else virtualizer.scrollToOffset(saved?.top ?? 0);
    } else scroller.scrollTop = following.current ? scroller.scrollHeight : saved?.top ?? 0;
    setShowLatest(!following.current && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 72);
    return () => {
      saveScroll(agent.id, { top: scroller.scrollTop, following: following.current });
      if (virtualized) measuredRows.set(agent.id, virtualizer.takeSnapshot());
    };
  }, [agent.id, virtualized, virtualizer]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller && following.current) {
      if (virtualized) virtualizer.scrollToEnd();
      else scroller.scrollTop = scroller.scrollHeight;
    }
  }, [ownMessages, displayRuns, virtualized, virtualizer]);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      if (following.current) {
        if (virtualized) virtualizer.scrollToEnd();
        else scroller.scrollTop = scroller.scrollHeight;
      }
      setShowLatest(!following.current && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 72);
    });
    if (contentRef.current) observer.observe(contentRef.current);
    if (scrollRef.current) observer.observe(scrollRef.current);
    return () => observer.disconnect();
  }, [virtualized, virtualizer]);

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
  const suggestions = [
    { title: '熟悉项目', description: '了解结构与启动方式', text: '请先阅读项目结构，说明主要模块和启动方式。' },
    { title: '检查改动', description: '找出问题与验证办法', text: '请检查当前改动，指出可能的问题和验证办法。' },
    { title: '实现功能', description: '从一个明确目标开始', text: '请帮我实现一个功能，先确认需求与最小实现方案。' },
  ];

  return <section className="conversation" aria-label={`与 ${agent.name} 的对话`}>
    <div className="cv-scroll" ref={scrollRef} data-virtualized={virtualized ? 'true' : undefined} role="log" aria-label="对话消息" aria-live="off" tabIndex={0} onScrollCapture={event => {
      const scroller = event.currentTarget;
      following.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 72;
      setShowLatest(!following.current);
      saveScroll(agent.id, { top: scroller.scrollTop, following: following.current });
    }}>
      <div ref={contentRef} className={`cv-content${empty ? ' cv-content-empty' : ''}${virtualized ? ' cv-content-virtual' : ''}`} style={virtualized ? { height: virtualizer.getTotalSize() } : undefined}>
        {empty ? <div className="cv-empty">
          <div className="cv-empty-hero"><Icon name="spark" /><h2>从这里开始</h2><p>与 {agent.name} 一起推进下一件事</p></div>
          {!suggestionsDismissed && <div className="cv-suggestions-wrap"><div className="cv-suggestions-header"><span>试着开始一项任务</span><button type="button" className="cv-icon-button" aria-label="关闭建议" onClick={onDismissSuggestions}><Icon name="close" /></button></div>
            <div className="cv-suggestions">{suggestions.map(suggestion => <button type="button" className="cv-suggestion" key={suggestion.title} onClick={() => { props.onDraft({ ...props.draft, text: suggestion.text }); inputRef.current?.focus(); }}><strong>{suggestion.title}</strong><span>{suggestion.description}</span></button>)}</div>
          </div>}
        </div> : virtualized ? virtualizer.getVirtualItems().map(item => {
          const row = rows[item.index];
          return <div key={item.key} className="cv-virtual-row" data-index={item.index} data-message-id={row.message?.id} ref={virtualizer.measureElement} style={{ transform: `translateY(${item.start}px)` }}>
            {row.message && <MessageView message={row.message} agent={agent} onOpenFile={onOpenFile} streaming={row.message.id === streamingMessageId} onMount={mountMessage} />}
            {row.runs.map(renderRun)}
          </div>;
        }) : rows.map(row => <Fragment key={row.key}>
          {row.message && <MessageView message={row.message} agent={agent} onOpenFile={onOpenFile} streaming={row.message.id === streamingMessageId} onMount={mountMessage} />}
          {row.runs.map(renderRun)}
        </Fragment>)}
      </div>
    </div>
    {showLatest && <div className="cv-latest-wrap"><button type="button" className="cv-latest" onClick={() => {
      const scroller = scrollRef.current;
      following.current = true;
      if (scroller) {
        if (virtualized) virtualizer.scrollToEnd();
        else scroller.scrollTop = scroller.scrollHeight;
        saveScroll(agent.id, { top: scroller.scrollTop, following: true });
      }
      setShowLatest(false);
    }}><Icon name="down" />回到最新</button></div>}
    {busy && <div className="cv-running-dock" role="status" aria-live="polite">
      <div className="cv-running-pill">
        <span className="cv-running-orb" aria-hidden="true" />
        <span className="cv-running-label">正在进行中</span>
        {activeRun && <button type="button" className="cv-running-stop" aria-label="停止生成" title="停止生成" disabled={!connected || pendingActions[activeRun.id] === 'stop'} onClick={() => void runAction(activeRun.id, 'stop')}>
          {pendingActions[activeRun.id] === 'stop' ? <span className="cv-spinner" /> : <Icon name="stop" />}停止
        </button>}
      </div>
    </div>}
    <Composer {...props} inputRef={inputRef} activeRun={activeRun} />
  </section>;
}

export function Conversation(props: ConversationProps) {
  return <ConversationContent key={props.agent.id} {...props} />;
}

export default Conversation;
