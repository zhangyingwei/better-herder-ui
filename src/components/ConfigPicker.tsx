import { useEffect, useId, useRef, useState } from 'react';
import type { AgentCapability, PendingAgentConfig } from '../../shared/types';
import { modelProvider } from '../model-provider';
import { ModelIcon } from './ModelIcon';
import { Icon, ListRow, Popover, SegmentedControl, Sheet } from '../ui';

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
  /** Drops a change still queued behind the running turn; absent when there is nothing to drop. */
  onCancel?: () => void | Promise<void>;
  cancelling?: boolean;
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

export function ConfigPicker({ capability, model, reasoning, pending, connected, busy, mobile, defaultOpen = false, onApply, onCancel, cancelling = false }: ConfigPickerProps) {
  const displayModel = pending?.model !== undefined ? pending.model : model;
  const displayReasoning = pending?.reasoning !== undefined ? pending.reasoning : reasoning;
  const [open, setOpen] = useState(defaultOpen);
  const [draftModel, setDraftModel] = useState(displayModel);
  const [draftReasoning, setDraftReasoning] = useState(displayReasoning);
  const [query, setQuery] = useState('');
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
  // Only a change still waiting for its turn can be dropped; one already being typed cannot.
  const cancelControl = pending?.state === 'queued' && onCancel
    ? <button type="button" className="cv-config-cancel" aria-busy={cancelling || undefined} disabled={cancelling} onClick={() => void onCancel()}>{cancelling ? '取消中…' : '取消切换'}</button>
    : null;

  function show() {
    setDraftModel(displayModel);
    setDraftReasoning(displayReasoning);
    setQuery('');
    setOpen(true);
  }
  function close() {
    setOpen(false);
  }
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

  // A switch in flight must not slam the panel shut; only losing the Agent does.
  useEffect(() => { if (unavailable && open) setOpen(false); }, [unavailable, open]);

  const search = <label className="cv-config-search"><span className="cv-sr-only">搜索模型</span><input ref={searchRef} type="search" value={query} placeholder="搜索模型" autoComplete="off" onChange={event => setQuery(event.currentTarget.value)} onKeyDown={event => { if (event.nativeEvent.isComposing || event.keyCode === 229) return; if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); const first = visibleModels[0]; if (first) chooseModel(first.id); } }} /></label>;
  const models = <section className="cv-config-section">
    <h3 id={modelLabelId}>模型</h3>
    {!displayModel && <p className="cv-config-note">当前使用默认模型</p>}
    {!!displayModel && !currentIsListed && <p className="cv-config-note">当前使用 {displayModel}（不在本地列表）</p>}
    <div role="radiogroup" aria-labelledby={modelLabelId} className="cv-config-models">
      {visibleModels.map(item => <ListRow key={item.id} role="radio" aria-checked={draftModel === item.id} selected={draftModel === item.id} disabled={disabled} size="sm" className="cv-config-option" leading={<span className="cv-config-option-icon"><ModelIcon provider={modelProvider(item.id, item.name)} /></span>} title={<span className="cv-config-option-label">{item.name}</span>} detail={item.description ? <span className="cv-config-option-description">{item.description}</span> : undefined} trailing={draftModel === item.id ? <Icon name="check" size={15} strokeWidth={2.2} /> : undefined} onClick={() => chooseModel(item.id)} />)}
      {!visibleModels.length && <p className="cv-config-empty">没有匹配的模型。</p>}
    </div>
  </section>;
  const levelIndex = levels.indexOf(draftReasoning);
  const effort = levels.length > 0 && <div className="cv-config-effort"><section className="cv-config-section">
    <h3 id={levelLabelId}>思考强度</h3>
    {!levels.includes(displayReasoning) && <p className="cv-config-note">当前使用：{displayReasoning || '默认'}</p>}
    <SegmentedControl value={draftReasoning} onChange={chooseLevel} label="思考强度" size="sm" disabled={disabled} options={levels.map(level => ({ value: level, label: level }))} />
    <p className="cv-config-level-hint" aria-live="polite">{levelIndex >= 0 ? levelHint(draftReasoning) : '未选择时由 CLI 决定'}</p>
  </section></div>;
  const statusDesktop = status ? <footer className="cv-config-footer"><span className="cv-config-status" role="status">{status}</span>{cancelControl}{retryMode && <button type="button" className="cv-config-apply" onClick={retry}>重试</button>}</footer> : null;
  const statusMobile = status ? <div className="cv-config-sheet-status" role="status"><span>{status}</span>{cancelControl}{retryMode && <button type="button" className="cv-config-sheet-retry" onClick={retry}>重试</button>}</div> : null;

  return <div className="cv-config">
    <button ref={triggerRef} type="button" className="cv-config-trigger" aria-label={triggerLabel} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => open ? close() : show()}>
      {!!displayModel && <ModelIcon provider={modelProvider(displayModel, modelOptions.find(item => item.id === displayModel)?.name)} className="cv-model-icon cv-config-trigger-icon" />}
      <span className="cv-config-trigger-model">{modelName(displayModel)}</span>
      {showEffort && <span className="cv-config-trigger-sep" aria-hidden="true">·</span>}
      {showEffort && <span className="cv-config-trigger-reasoning">{displayReasoning || '默认'}</span>}
      <Icon name="chevron" size={12} strokeWidth={1.8} />
    </button>
    {!mobile && <Popover open={open} onClose={close} title="模型与思考强度" anchor={triggerRef.current} placement="above" width={380} initialFocusRef={searchRef} className="cv-config-pop" footer={effort || statusDesktop ? <>{effort}{statusDesktop}</> : undefined}>
      <div className="cv-config-body">{search}{models}</div>
    </Popover>}
    {mobile && <Sheet open={open} onClose={close} title="模型与思考强度" mobile={mobile} navAction="cancel" className="cv-config-sheet" footer={effort || statusMobile ? <>{effort}{statusMobile}</> : undefined}>
      <div className="cv-config-body">{search}{models}</div>
    </Sheet>}
  </div>;
}
