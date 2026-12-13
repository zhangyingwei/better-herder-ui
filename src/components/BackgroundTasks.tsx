import { useEffect, useRef, useState } from 'react';
import type { BackgroundTaskInfo } from '../../shared/types';
import { backgroundStatusLabel } from '../background-tasks';
import { readTaskOutput } from '../api';
import { EmptyState } from './EmptyState';
import { ToolIcon as Icon } from './ToolIcon';
import './background-tasks.css';

function TaskState({ task }: { task: BackgroundTaskInfo }) {
  return <span className={`bg-task-state is-${task.status}`}><span className="bg-task-dot" aria-hidden="true" />{backgroundStatusLabel(task.status)}</span>;
}

/** The log occupies the whole detail body, so long installs scroll like a real console. */
export function BackgroundTaskOutput({ agentId, task }: { agentId: string; task: BackgroundTaskInfo }) {
  const [read, setRead] = useState<{ output: string; truncated: boolean; error?: string } | null>(null);
  const [revision, setRevision] = useState(0);
  const log = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    const load = async () => {
      // A hidden page has nobody reading the log, and an overlapping response
      // could paint older output over newer output.
      if (inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const result = await readTaskOutput(agentId, task.id);
        if (!cancelled) setRead({ output: result.output, truncated: result.truncated });
      } catch (error) {
        if (!cancelled) setRead({ output: '', truncated: false, error: error instanceof Error ? error.message : '输出读取失败' });
      } finally { inFlight = false; }
    };
    void load();
    if (task.status !== 'running') return () => { cancelled = true; };
    const timer = window.setInterval(() => void load(), 1500);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [agentId, task.id, task.status, revision]);
  // New output follows the tail unless the reader deliberately scrolled up.
  useEffect(() => {
    const node = log.current;
    if (!node || !following.current) return;
    node.scrollTop = node.scrollHeight;
  }, [read?.output]);
  return <div className="bg-task-output-panel">
    <div className="bg-task-log-head">
      <span>输出</span>
      {!!read?.truncated && <span className="bg-task-log-note">最后 64 KiB</span>}
      <button type="button" className="bg-task-log-action" aria-label="刷新输出" title="刷新输出" onClick={() => setRevision(value => value + 1)}><Icon name="refresh" size={13} /></button>
    </div>
    <div className="bg-task-log">
      {read?.error
        ? <p className="bg-task-empty is-error" role="alert">{read.error}<button type="button" className="bg-task-link" onClick={() => setRevision(value => value + 1)}>重试</button></p>
        : read === null
          ? <p className="bg-task-empty" role="status"><span className="bg-task-spinner" />正在读取输出…</p>
          : read.output.trim()
            ? <pre className="bg-task-output" ref={log} onScroll={event => {
              const node = event.currentTarget;
              following.current = node.scrollHeight - node.scrollTop - node.clientHeight <= 24;
            }}>{read.output}</pre>
            : <EmptyState compact icon="task" title="暂时没有输出" detail="任务产生输出后会显示在这里。" />}
    </div>
  </div>;
}

/**
 * The tools rail's durable list. Opening the tab shows every task; an inline capsule in the
 * conversation asks the rail to jump straight to one task's detail.
 */
export function BackgroundTasksPane({ tasks, agentId, emptyText, focusTask, onFocusHandled }: {
  tasks: BackgroundTaskInfo[]; agentId: string; emptyText: string;
  focusTask?: string | null; onFocusHandled?: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(() => focusTask ?? null);
  const handled = useRef(onFocusHandled); handled.current = onFocusHandled;
  useEffect(() => {
    if (!focusTask) return;
    setSelected(focusTask);
    handled.current?.();
  }, [focusTask]);
  if (!tasks.length) return <EmptyState icon="task" title={emptyText} detail="后台命令运行后，会在这里显示进度和输出。" />;
  const task = selected ? tasks.find(item => item.id === selected) : undefined;
  if (task) return <div className="bg-task-detail">
    <div className="bg-task-detail-head">
      <button type="button" className="bg-task-back" onClick={() => setSelected(null)}><Icon name="chevron" size={13} className="bg-task-back-icon" />全部后台任务</button>
      <TaskState task={task} />
    </div>
    <div className="bg-task-detail-info">
      <code className="bg-task-command">{task.target}</code>
      {!!task.summary && <p className="bg-task-summary">{task.summary}</p>}
    </div>
    <BackgroundTaskOutput agentId={agentId} task={task} />
  </div>;
  const running = tasks.filter(item => item.status === 'running').length;
  const finished = tasks.length - running;
  return <div className="bg-task-pane">
    <p className="bg-task-list-head">{running ? `${running} 个运行中${finished ? ` · ${finished} 个已结束` : ''}` : `${finished} 个已结束`}</p>
    <div className="bg-task-list" role="list">
      {tasks.map(item => <button type="button" role="listitem" key={item.id} className={`bg-task-row is-${item.status}`} onClick={() => setSelected(item.id)} aria-label={`${item.target}，${backgroundStatusLabel(item.status)}`}>
        <span className="bg-task-dot" aria-hidden="true" />
        <span className="bg-task-row-main">
          <code title={item.target}>{item.target}</code>
          <span className="bg-task-meta" title={item.summary}>{backgroundStatusLabel(item.status)}{item.summary ? ` · ${item.summary}` : ''}</span>
        </span>
        <Icon name="chevron" size={13} className="bg-task-chevron" />
      </button>)}
    </div>
  </div>;
}
