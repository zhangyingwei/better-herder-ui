import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import type { AgentCapability, PendingAgentConfig } from '../../shared/types';
import { useScrimDismiss } from '../scrim';
import { useHistoryDismiss } from '../use-history-dismiss';
import { modelProvider } from '../model-provider';
import { ModelIcon } from './ModelIcon';

export interface ConfigPatch { model?: string; reasoning?: string }
export interface ConfigPickerProps {
  capability: AgentCapability;
  model: string;
  reasoning: string;
  pending?: PendingAgentConfig;
  connected: boolean;
  busy: boolean;
  mobile: boolean;
  /** Test-only opening aid; the composer uses the trigger. */
  defaultOpen?: boolean;
  onApply: (patch: ConfigPatch) => void;
}

/** Compact trigger label; the picker itself keeps the full name. */
export function shortModelLabel(name: string): string {
  // Picker labels often append " · <provider/group>"; the trigger only needs the model itself.
  const base = name.slice(name.lastIndexOf('/') + 1).split(' · ')[0];
  return base.replace(/ \(CLI 别名\)$/, '').replace(/（CLI 别名）$/, '');
}

/** Only changed fields are sent, so an untouched "default" reasoning never becomes an invalid command. */
export function configPatch(current: { model: string; reasoning: string }, draft: { model: string; reasoning: string }): ConfigPatch {
  const patch: ConfigPatch = {};
  if (draft.model !== current.model) patch.model = draft.model;
  if (draft.reasoning !== current.reasoning) patch.reasoning = draft.reasoning;
  return patch;
}

/** What each CLI's effort keyword actually means, so the scale reads as more than five words. */
const LEVEL_HINTS: Record<string, string> = {
  off: '不进行推理，直接回答',
  none: '不进行推理，直接回答',
  minimal: '最少推理，优先速度',
  low: '轻量推理，响应更快',
  medium: '速度与深度均衡',
  high: '更深入推理，适合复杂任务',
  xhigh: '高强度推理，适合难题',
  max: '最高强度，最慢也最严谨',
  ultra: '最高强度，并可自动拆分任务',
};

export function levelHint(level: string): string {
  return LEVEL_HINTS[level] ?? '';
}

function Check() {
  return <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>;
}
function Chevron() {
  return <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>;
}
function Close() {
  return <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>;
}

export function ConfigPicker({ capability, model, reasoning, pending, connected, busy, mobile, defaultOpen = false, onApply }: ConfigPickerProps) {
  const displayModel = pending?.model !== undefined ? pending.model : model;
  const displayReasoning = pending?.reasoning !== undefined ? pending.reasoning : reasoning;
  const [open, setOpen] = useState(defaultOpen);
  const [draftModel, setDraftModel] = useState(displayModel);
  const [draftReasoning, setDraftReasoning] = useState(displayReasoning);
  const [query, setQuery] = useState('');
  // The phone presents this picker as a full-height sheet; back must close it.
  useHistoryDismiss(open, () => setOpen(false));
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const modelLabelId = useId();
  const levelLabelId = useId();
  const unavailable = !connected || capability.available === false;
  const disabled = unavailable || pending?.state === 'sending';

  // The discovered list starts with a synthetic default entry; it is not a model the CLI can switch to.
  const modelOptions = capability.models.filter(item => item.id);
  const modelName = (id: string) => {
    const label = modelOptions.find(item => item.id === id)?.name || id;
    return label ? shortModelLabel(label) : '默认模型';
  };
  const levels = capability.reasoning.filter(Boolean);
  const showEffort = displayModel !== '' || displayReasoning !== '';
  const triggerLabel = `模型与思考强度：${modelName(displayModel)}${showEffort ? ` · ${displayReasoning || '默认'}` : ''}`;
  const normalized = query.trim().toLowerCase();
  const visibleModels = modelOptions.filter(item => !normalized || item.name.toLowerCase().includes(normalized) || item.id.toLowerCase().includes(normalized) || (item.description ?? '').toLowerCase().includes(normalized));
  const currentIsListed = modelOptions.some(item => item.id === displayModel);
  const changed = draftModel !== displayModel || draftReasoning !== displayReasoning;
  // "Retry" must resend the failed values, not silently apply a different draft.
  const retryMode = pending?.state === 'error' && !changed;
  const status = pending?.state === 'error'
    ? pending.error || '模型设置失败。'
    : pending?.state === 'sending'
      ? '正在切换…'
      : pending?.state === 'queued' || busy
        ? '将在当前轮次结束后生效。'
        : '';

  function show() {
    setDraftModel(displayModel);
    setDraftReasoning(displayReasoning);
    setQuery('');
    setOpen(true);
  }
  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }
  const dismissSheet = useScrimDismiss(close);
  /** A pick is the request; picking also ends the panel so nothing waits on a second tap. */
  function commit(nextModel: string, nextReasoning: string) {
    const patch = configPatch({ model: displayModel, reasoning: displayReasoning }, { model: nextModel, reasoning: nextReasoning });
    if (Object.keys(patch).length) onApply(patch);
    close();
  }
  function chooseModel(id: string) {
    if (disabled) return;
    setDraftModel(id);
    commit(id, draftReasoning);
  }
  function chooseLevel(level: string) {
    if (disabled) return;
    setDraftReasoning(level);
    commit(draftModel, level);
  }
  function retry() {
    if (disabled || pending?.state !== 'error') return;
    const patch: ConfigPatch = {};
    if (pending.model !== undefined) patch.model = pending.model;
    if (pending.reasoning !== undefined) patch.reasoning = pending.reasoning;
    if (Object.keys(patch).length) onApply(patch);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  useEffect(() => {
    if (!open || mobile) return;
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, mobile]);
  useEffect(() => {
    if (!open || mobile) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open, mobile]);
  // A switch in flight must not slam the panel shut; only losing the Agent does.
  useEffect(() => { if (unavailable && open) setOpen(false); }, [unavailable, open]);

  const search = <label className="cv-config-search"><span className="cv-sr-only">搜索模型</span><input ref={searchRef} type="search" value={query} placeholder="搜索模型" autoComplete="off" onChange={event => setQuery(event.currentTarget.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); const first = visibleModels[0]; if (first) chooseModel(first.id); } }} /></label>;
  const models = <section className="cv-config-section">
    <h3 id={modelLabelId}>模型</h3>
    {!displayModel && <p className="cv-config-note">当前使用默认模型</p>}
    {!!displayModel && !currentIsListed && <p className="cv-config-note">当前使用 {displayModel}（不在本地列表）</p>}
    <div role="radiogroup" aria-labelledby={modelLabelId} className="cv-config-models">
      {visibleModels.map(item => <button type="button" role="radio" aria-checked={draftModel === item.id} className={`cv-config-option${draftModel === item.id ? ' is-selected' : ''}`} key={item.id} disabled={disabled} onClick={() => chooseModel(item.id)}>
        <span className="cv-config-option-icon"><ModelIcon provider={modelProvider(item.id, item.name)} /></span>
        <span className="cv-config-option-text">
          <span className="cv-config-option-label">{item.name}</span>
          {item.description && <span className="cv-config-option-description">{item.description}</span>}
        </span>
        {draftModel === item.id && <Check />}
      </button>)}
      {!visibleModels.length && <p className="cv-config-empty">没有匹配的模型。</p>}
    </div>
  </section>;
  const levelIndex = levels.indexOf(draftReasoning);
  const effort = levels.length > 0 && <section className="cv-config-section">
    <h3 id={levelLabelId}>思考强度</h3>
    {!levels.includes(displayReasoning) && <p className="cv-config-note">当前使用：{displayReasoning || '默认'}</p>}
    <div role="radiogroup" aria-labelledby={levelLabelId} className="cv-config-levels">
      <div className="cv-config-level-track" style={{ '--cv-levels': levels.length } as CSSProperties}>
        {/* One shared thumb slides between segments; the buttons themselves stay flat. */}
        <span className={`cv-config-level-thumb${levelIndex < 0 ? ' is-hidden' : ''}`} aria-hidden="true" style={{ '--cv-level-index': Math.max(levelIndex, 0) } as CSSProperties} />
        {levels.map(level => <button type="button" role="radio" aria-checked={draftReasoning === level} className={`cv-config-level${draftReasoning === level ? ' is-selected' : ''}`} key={level} disabled={disabled} onClick={() => chooseLevel(level)}>{level}</button>)}
      </div>
    </div>
    <p className="cv-config-level-hint" aria-live="polite">{levelIndex >= 0 ? levelHint(draftReasoning) : '未选择时由 CLI 决定'}</p>
  </section>;

  return <div className="cv-config" ref={rootRef}>
    <button ref={triggerRef} type="button" className="cv-config-trigger" aria-label={triggerLabel} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => open ? close() : show()}>
      {!!displayModel && <ModelIcon provider={modelProvider(displayModel, modelOptions.find(item => item.id === displayModel)?.name)} className="cv-model-icon cv-config-trigger-icon" />}
      <span className="cv-config-trigger-model">{modelName(displayModel)}</span>
      {showEffort && <span className="cv-config-trigger-sep" aria-hidden="true">·</span>}
      {showEffort && <span className="cv-config-trigger-reasoning">{displayReasoning || '默认'}</span>}
      <Chevron />
    </button>
    {open && !mobile && <div className="cv-config-pop" role="dialog" aria-label="模型与思考强度">
      <header className="cv-config-head"><strong>模型与思考强度</strong><button type="button" className="cv-config-close" aria-label="关闭" onClick={close}><Close /></button></header>
      <div className="cv-config-body">{search}{models}</div>
      {effort && <div className="cv-config-effort">{effort}</div>}
      {status && <footer className="cv-config-footer"><span className="cv-config-status" role="status">{status}</span>{retryMode && <button type="button" className="cv-config-apply" onClick={retry}>重试</button>}</footer>}
    </div>}
    {open && mobile && <div className="cv-sheet-layer" role="presentation" {...dismissSheet}>
      <div className="cv-config-sheet" role="dialog" aria-modal="true" aria-label="模型与思考强度">
        <div className="cv-config-grabber" aria-hidden="true" />
        <header className="cv-sheet-nav">
          <span aria-hidden="true" />
          <h2>模型与思考强度</h2>
          <button type="button" className="cv-sheet-done" onClick={close}>完成</button>
        </header>
        <div className="cv-config-body">{search}{models}</div>
        {effort && <div className="cv-config-effort">{effort}</div>}
        {status && <div className="cv-config-sheet-status" role="status"><span>{status}</span>{retryMode && <button type="button" className="cv-config-sheet-retry" onClick={retry}>重试</button>}</div>}
      </div>
    </div>}
  </div>;
}
