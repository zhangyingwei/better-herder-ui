import { useLayoutEffect, useRef, useState } from 'react';
import type { Agent } from '../../shared/types';
import { STATUS_TEXT } from '../status-copy';
import { subagentMark } from '../subagents';
import { Icon } from '../ui';
import { EmptyState } from './EmptyState';
import './subagent-browser.css';

export interface SubagentListProps {
  agents: Agent[];
  onSelect: (id: string) => void;
  lastViewedId?: string;
  active?: boolean;
}

/** Kept mounted behind the detail so search, scroll and the return target survive. */
export function SubagentList({ agents, onSelect, lastViewedId, active = true }: SubagentListProps) {
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const wasActive = useRef(active);
  useLayoutEffect(() => {
    if (active && !wasActive.current) {
      // The mounted scroll container retains its own offset, including scrolls whose
      // events were still queued when it was hidden. Focus must not scroll it again.
      (lastViewedId ? rows.current.get(lastViewedId) ?? searchRef.current : searchRef.current)?.focus({ preventScroll: true });
    }
    wasActive.current = active;
  }, [active, lastViewedId]);
  const needle = query.trim().toLocaleLowerCase();
  // Preserve upstream order: changing a status must never move a row under the pointer.
  const visible = agents.filter(agent => agent.name.toLocaleLowerCase().includes(needle) || agent.id.toLocaleLowerCase().includes(needle));
  const running = agents.filter(agent => agent.status === 'running').length;
  return <section className="subagent-list" aria-label="子代理列表" hidden={!active}>
    <div className="subagent-list-heading"><h2>子代理</h2><span className="subagent-list-summary">共 {agents.length} 个 · <span>{running} 个进行中</span></span></div>
    <label className="subagent-list-search"><Icon name="search" size={14} /><input ref={searchRef} type="search" aria-label="搜索子代理" placeholder="搜索子代理" autoComplete="off" value={query} onChange={event => {
      setQuery(event.target.value);
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    }} /></label>
    <div ref={scrollRef} className="subagent-list-scroll">
      {!agents.length ? <EmptyState icon="agents" role="status" title="还没有子代理" detail="Claude 子代理开始工作后，它们的进度会显示在这里。" />
        : !visible.length ? <EmptyState icon="search" role="status" title="没有匹配的子代理" detail="换个关键词试试。" />
        : <ul aria-label="选择子代理">{visible.map(agent => {
          const recent = agent.id === lastViewedId;
          const shortId = agent.id.slice(-8);
          return <li key={agent.id}><button ref={node => { if (node) rows.current.set(agent.id, node); else rows.current.delete(agent.id); }} type="button" className={`subagent-list-row${recent ? ' is-recent' : ''}`} aria-label={`${agent.name}，${STATUS_TEXT[agent.status]}，${shortId}${recent ? '，上次查看' : ''}`} onClick={() => onSelect(agent.id)}>
            <span className="subagent-list-avatar" aria-hidden="true">{subagentMark(agent)}<i className={`subagent-list-dot is-${agent.status}`} /></span>
            <span className="subagent-list-copy"><span className="subagent-list-name" title={agent.name}>{agent.name}</span><span className="subagent-list-meta"><span className={`subagent-list-status is-${agent.status}`}>{STATUS_TEXT[agent.status]}</span><span className="subagent-list-id" title={agent.id}>#{shortId}</span>{recent && <span>上次查看</span>}</span></span>
            <Icon name="chevron" size={12} className="subagent-list-chevron" />
          </button></li>;
        })}</ul>}
    </div>
  </section>;
}
