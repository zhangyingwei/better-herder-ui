import { useLayoutEffect, useRef, useState } from 'react';
import type { Agent, Message, Project, Run } from '../../shared/types';
import { Icon } from '../ui';
import { SubagentList } from './SubagentList';
import { SubagentDetail } from './SubagentView';
import './subagent-browser.css';

interface SubagentBrowserProps {
  panelId: string;
  parent: Agent;
  project: Project;
  agents: Agent[];
  messages: Message[];
  runs: Run[];
  onOpenFile: (path: string) => void;
  subagentListRequest?: number;
}

export function SubagentBrowser(props: SubagentBrowserProps) {
  return <BrowserState key={JSON.stringify([props.panelId, props.parent.id])} {...props} />;
}

function BrowserState({ project, agents, messages, runs, onOpenFile, subagentListRequest }: SubagentBrowserProps) {
  const [selectedId, setSelectedId] = useState<string>();
  const [lastViewedId, setLastViewedId] = useState<string>();
  const backRef = useRef<HTMLButtonElement>(null);
  const previousRequest = useRef(subagentListRequest);
  const selected = agents.find(agent => agent.id === selectedId);
  // A removed child stays closed even if a later update includes it again.
  useLayoutEffect(() => { if (selectedId && !selected) setSelectedId(undefined); }, [selectedId, selected]);
  useLayoutEffect(() => {
    if (previousRequest.current !== subagentListRequest) setSelectedId(undefined);
    previousRequest.current = subagentListRequest;
  }, [subagentListRequest]);
  useLayoutEffect(() => { if (selected) backRef.current?.focus({ preventScroll: true }); }, [selected?.id]);
  return <div className="tools-subagents subagent-browser" onKeyDown={event => {
    if (event.key === 'Escape' && selected) { event.preventDefault(); event.stopPropagation(); setSelectedId(undefined); }
  }}>
    <SubagentList agents={agents} active={!selected} lastViewedId={lastViewedId} onSelect={id => { setSelectedId(id); setLastViewedId(id); }} />
    {selected && <section className="subagent-browser-detail" aria-label="子代理详情">
      <nav className="subagent-browser-nav" aria-label="子代理导航"><button ref={backRef} type="button" aria-label="返回子代理列表" onClick={() => setSelectedId(undefined)}><Icon name="chevron" size={13} />子代理列表</button><span>{agents.findIndex(agent => agent.id === selected.id) + 1} / {agents.length}</span></nav>
      <SubagentDetail key={selected.id} agent={selected} project={project} messages={messages} runs={runs} onOpenFile={onOpenFile} />
    </section>}
    <div className="tools-agent-footer">只读查看子代理进度，在主对话中继续交流。</div>
  </div>;
}
