import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import type { Agent, FileChange, Message, MessageBlock, Project, Run } from '../../shared/types';
import { KIND_LABELS } from '../agent-kind';
import { fileLinkReference, fileMarkdownSchema, resolveFileLink } from '../file-markdown';
import { STATUS_TEXT, statusLabel } from '../status-copy';
import { Icon } from '../ui';
import { EmptyState } from './EmptyState';
import { InlineImage } from './InlineImage';
import { ToolIcon } from './ToolIcon';
import './tools.css';
import './subagent-detail.css';

type OpenFile = (path: string, change?: FileChange) => void;

function ReadOnly() { return <span className="tools-readonly"><Icon name="lock" size={11} strokeWidth={1.5} />只读</span>; }

/** A subagent's read-only progress: the tools rail and the phone sheet share this view. */
export function SubagentDetail({ agent, project, messages, runs, onOpenFile }: {
  agent: Agent;
  project: Project;
  messages: Message[];
  runs: Run[];
  onOpenFile: OpenFile;
}) {
  const thread = messages.filter(message => message.agentId === agent.id && message.panelId === agent.panelId);
  const activity = runs.filter(run => run.agentId === agent.id && run.panelId === agent.panelId);
  const live = agent.status === 'running' || activity.some(run => run.status === 'running');
  return <div className="subagent-detail">
    <div className="tools-agent-heading"><Icon name="agents" size={14} strokeWidth={1.5} /><strong title={agent.name}>{agent.name}</strong><span>{STATUS_TEXT[agent.status]}</span>{live && <span className="tools-live"><span className="tools-status-dot is-running" />实时</span>}<ReadOnly /></div>
    <div className="tools-agent-model">{[KIND_LABELS[agent.kind] ?? agent.kind, agent.model, agent.reasoning].filter(Boolean).join(' · ')}</div>
    <SubagentThread key={agent.id} project={project} messages={thread} runs={activity} live={live} onOpenFile={onOpenFile} />
  </div>;
}

function SubagentThread({ project, messages, runs, live, onOpenFile }: { project: Project; messages: Message[]; runs: Run[]; live: boolean; onOpenFile: OpenFile }) {
  const host = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => { if (follow.current && host.current) host.current.scrollTop = host.current.scrollHeight; }, [messages, runs]);
  return <div className="tools-agent-thread" ref={host} onScroll={event => { const element = event.currentTarget; follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 64; }}>
    {!messages.length && !runs.length && <EmptyState icon="agents" loading={live} role="status" title={live ? '子代理正在开始工作…' : '还没有子代理内容'} detail={live ? '收到输出后会实时显示在这里。' : '子代理写入消息或运行步骤后，会显示在这里。'} />}
    {messages.map(message => <article className={`tools-message is-${message.role}`} key={message.id}>
      {message.role !== 'assistant' && <div className="tools-message-heading"><span>{message.role === 'user' ? '任务' : '系统'}</span><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time></div>}
      {messageContents(message.blocks, project, onOpenFile)}
    </article>)}
    {runs.map(run => <section className="tools-run" aria-label="运行步骤" key={run.id}>
      <div className="tools-run-heading"><strong>运行步骤</strong><span className={`tools-status-label is-${run.status}`}>{STATUS_TEXT[run.status]}</span></div>
      {run.steps.length ? <ol>{run.steps.map(step => <li key={step.id}><span className={`tools-status-dot is-${step.status}`} /><span>{step.label}</span><small>{STATUS_TEXT[step.status]}</small></li>)}</ol> : <p>暂无步骤记录</p>}
      {run.error && <div className="tools-run-error" role="alert">{run.error}</div>}
    </section>)}
    {live && <div className="tools-streaming" role="status"><span className="tools-spinner" />正在接收子代理进度…</div>}
  </div>;
}

/** Tool calls are progress noise; group consecutive ones behind a closed disclosure. */
function messageContents(blocks: MessageBlock[], project: Project, onOpenFile: OpenFile) {
  const nodes: ReactNode[] = [];
  const changes = new Map<string, FileChange>();
  for (const block of blocks) if (block.type === 'file' && block.change) changes.set(block.path, block.change);
  let tools: Extract<MessageBlock, { type: 'tool' }>[] = [];
  const flush = () => {
    if (!tools.length) return;
    nodes.push(<ToolGroup key={`tools-${nodes.length}`} blocks={tools} project={project} changes={changes} onOpenFile={onOpenFile} />);
    tools = [];
  };
  blocks.forEach((block, index) => {
    if (block.type === 'tool' && /^(bash|edit|multiedit|write)$/i.test(block.name)) {
      // Commands and file edits explain what the subagent is doing; keep one line visible.
      flush();
      nodes.push(<ToolLine key={`tool-${index}`} block={block} />);
      return;
    }
    if (block.type === 'tool') { tools.push(block); return; }
    flush();
    nodes.push(<MessageContent key={`block-${index}`} project={project} block={block} changes={changes} onOpenFile={onOpenFile} />);
  });
  flush();
  return nodes;
}

function toolStatusKind(statuses: string[]): 'error' | 'cancelled' | 'running' | 'done' | '' {
  if (statuses.some(value => /fail|error/i.test(value))) return 'error';
  if (statuses.some(value => /cancel|stop|abort/i.test(value))) return 'cancelled';
  if (statuses.some(value => !/done|complete|success/i.test(value))) return 'running';
  return statuses.length ? 'done' : '';
}

/** Bash and edits stay visible: one ellipsized target line, expanded for the full text. */
function ToolLine({ block }: { block: Extract<MessageBlock, { type: 'tool' }> }) {
  const target = block.target.trim();
  const status = toolStatusKind(block.status ? [block.status] : []);
  return <details className="tools-tool-line">
    <summary>
      <Icon name="tool" size={13} strokeWidth={1.5} />
      <strong>{block.name}</strong>
      <code title={target}>{target}</code>
      {block.status && <span className={`tools-tool-group-status is-${status}`}><span className={`tools-status-dot is-${status}`} />{statusLabel(block.status)}</span>}
      <Icon name="chevron" size={12} strokeWidth={1.5} className="tools-tool-line-caret" />
    </summary>
    <pre>{target}</pre>
  </details>;
}

function ToolGroup({ blocks, project, changes, onOpenFile }: { blocks: Extract<MessageBlock, { type: 'tool' }>[]; project: Project; changes: Map<string, FileChange>; onOpenFile: OpenFile }) {
  const status = toolStatusKind(blocks.flatMap(block => block.status ? [block.status] : []));
  const names = [...new Set(blocks.map(block => block.name))].join(' · ');
  return <details className="tools-tool-group">
    <summary>
      <Icon name="tool" size={13} strokeWidth={1.5} />
      <strong>工具调用</strong>
      <span className="tools-tool-count">{blocks.length}</span>
      <em title={names}>{names}</em>
      {status && <span className={`tools-tool-group-status is-${status}`}><span className={`tools-status-dot is-${status}`} />{STATUS_TEXT[status]}</span>}
      <Icon name="chevron" size={12} strokeWidth={1.5} className="tools-tool-group-caret" />
    </summary>
    <div className="tools-tool-group-body">{blocks.map((block, index) => <MessageContent key={`${block.id ?? 'tool'}-${index}`} project={project} block={block} changes={changes} onOpenFile={onOpenFile} />)}</div>
  </details>;
}

function MessageContent({ project, block, changes, onOpenFile }: { project: Project; block: MessageBlock; changes?: Map<string, FileChange>; onOpenFile: OpenFile }) {
  if (block.type === 'text') return <div className="tools-markdown"><ReactMarkdown skipHtml rehypePlugins={[[rehypeSanitize, fileMarkdownSchema]]} urlTransform={url => resolveFileLink(url, project) || /^https?:\/\//i.test(url) ? url : ''} components={{ a: ({ children, href }) => {
    const path = href ? resolveFileLink(href, project) : null;
    return path ? <button type="button" className="tools-file-link" title={`预览 ${path}`} onClick={() => onOpenFile(fileLinkReference(href!, project)!)}>{children}</button> : href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
  }, img: ({ alt }) => <span className="tools-image-alt">{alt ? `[图片：${alt}]` : '[图片]'}</span> }}>{block.text}</ReactMarkdown></div>;
  if (block.type === 'thinking') return <details className="tools-thinking"><summary>思考过程{block.seconds != null && <span>{block.seconds} 秒</span>}</summary><div>{block.text}</div></details>;
  if (block.type === 'image') return <InlineImage project={project} path={block.path} onOpen={onOpenFile} />;
  if (block.type === 'interaction') return <div className="tools-tool-call"><Icon name="tool" size={13} strokeWidth={1.5} /><span><strong>询问</strong><code>{block.questions.map(question => question.question).join(' · ')}</code></span>{block.answered !== false && <small>已回答</small>}</div>;
  if (block.type === 'tool') {
    const path = block.target && /^(?:file:\/\/|\/|\.\.?\/|[^\s/]+\/|[^\s/]+\.[a-z\d]+(?::\d+(?::\d+)?)?$)/i.test(block.target) ? resolveFileLink(block.target, project) : null;
    return <div className="tools-tool-call"><Icon name="tool" size={13} strokeWidth={1.5} /><span><strong>{block.name}</strong>{block.target && (path ? <button type="button" className="tools-tool-path" title={`预览 ${path}`} onClick={() => onOpenFile(fileLinkReference(block.target, project)!, changes?.get(block.target))}><code>{block.target}</code></button> : <code>{block.target}</code>)}</span>{block.status && <small>{statusLabel(block.status)}</small>}</div>;
  }
  if (block.type !== 'file') return null;
  return <button type="button" className="tools-file-card" onClick={() => onOpenFile(block.path, block.change)} title={`打开 ${block.path}`}><ToolIcon name="file" size={17} /><span>{block.path}<small>{block.applied ? '已应用 · 点击只读查看' : '点击只读查看'}</small></span>{(block.added != null || block.removed != null) && <span className="tools-file-changes">{block.added != null && <span className="is-added">+{block.added}</span>}{block.removed != null && <span className="is-removed">−{block.removed}</span>}</span>}</button>;
}
