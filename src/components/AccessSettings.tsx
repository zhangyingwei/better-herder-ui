import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../api';
import { userErrorText } from '../error-copy';
import { EmptyState } from './EmptyState';
import { Button, Field, ListRow } from '../ui';
import './settings.css';

/** The two server settings this pane edits; both are lists of absolute folders. */
type AccessSettingsData = { trustedRoots: string[]; previewRoots: string[] };
type GroupKey = 'trusted' | 'preview';

const GROUPS: {
  key: GroupKey;
  title: string;
  hint: string;
  empty: string;
  field: keyof AccessSettingsData;
  inputLabel: string;
  placeholder: string;
  meta: string;
}[] = [
  {
    key: 'trusted',
    title: '信任目录',
    hint: '允许在这里创建 Workspace、文件夹和 Worktree 目标。已有 Herdr 项目读取不受影响。',
    empty: '还没有信任目录。首次在未信任目录创建时会先请你确认。',
    field: 'trustedRoots',
    inputLabel: '要信任的目录',
    placeholder: '~/Developer/new-project',
    meta: '已信任 · 包含子目录',
  },
  {
    key: 'preview',
    title: '文件预览目录',
    hint: '只有文件预览范围选「允许目录」时生效。与创建信任分开管理。',
    empty: '还没有允许预览的目录。',
    field: 'previewRoots',
    inputLabel: '要允许预览的目录',
    placeholder: '~/Developer/design-assets',
    meta: '仅文件预览',
  },
];

function AccessGlyph({ name, size = 14 }: { name: GroupKey; size?: number }) {
  const paths: Record<GroupKey, ReactNode> = {
    trusted: <><path d="M7 10V8a5 5 0 0 1 10 0v2" /><rect x="5" y="10" width="14" height="10" rx="2.5" /></>,
    preview: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

/**
 * Access folders are a server setting edited from any device: trust governs
 * what may be created, preview only how far file links may reach. Add forms
 * stay collapsed until asked for, so the page reads as two permission lists.
 */
export function AccessSettings() {
  const [data, setData] = useState<AccessSettingsData | null>(null);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [drafts, setDrafts] = useState<Record<GroupKey, string>>({ trusted: '', preview: '' });
  const [adding, setAdding] = useState<GroupKey | null>(null);
  const [busy, setBusy] = useState<GroupKey | ''>('');
  const [errors, setErrors] = useState<Record<GroupKey, string>>({ trusted: '', preview: '' });

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setLoadError('');
    api<Partial<AccessSettingsData>>('/api/settings')
      .then(result => {
        if (cancelled) return;
        setData({ trustedRoots: result.trustedRoots ?? [], previewRoots: result.previewRoots ?? [] });
      })
      .catch(caught => { if (!cancelled) setLoadError(userErrorText(caught)); });
    return () => { cancelled = true; };
  }, [reload]);

  function setError(key: GroupKey, message: string) {
    setErrors(current => ({ ...current, [key]: message }));
  }
  function startAdd(key: GroupKey) {
    setAdding(key);
    setDrafts(current => ({ ...current, [key]: '' }));
    setError(key, '');
  }
  function cancelAdd(key: GroupKey) {
    if (busy) return;
    setAdding(null);
    setDrafts(current => ({ ...current, [key]: '' }));
    setError(key, '');
  }

  async function add(key: GroupKey, event: FormEvent) {
    event.preventDefault();
    const path = drafts[key].trim();
    if (!path || busy) return;
    setBusy(key);
    setError(key, '');
    try {
      if (key === 'trusted') {
        const result = await api<{ trustedRoots: string[] }>('/api/trusted-roots', { method: 'POST', body: JSON.stringify({ path }) });
        setData(current => current && { ...current, trustedRoots: result.trustedRoots });
      } else {
        const current = data;
        const result = await api<Partial<AccessSettingsData>>('/api/settings', {
          method: 'PATCH',
          body: JSON.stringify({ previewRoots: [...(current?.previewRoots ?? []), path] }),
        });
        setData({
          trustedRoots: result.trustedRoots ?? current?.trustedRoots ?? [],
          previewRoots: result.previewRoots ?? [],
        });
      }
      setDrafts(current => ({ ...current, [key]: '' }));
      setAdding(null);
    } catch (caught) {
      setError(key, userErrorText(caught));
    } finally {
      setBusy('');
    }
  }

  async function remove(key: GroupKey, path: string) {
    if (busy) return;
    setBusy(key);
    setError(key, '');
    try {
      if (key === 'trusted') {
        const result = await api<{ trustedRoots: string[] }>('/api/trusted-roots', { method: 'DELETE', body: JSON.stringify({ path }) });
        setData(current => current && { ...current, trustedRoots: result.trustedRoots });
      } else {
        const current = data;
        const result = await api<Partial<AccessSettingsData>>('/api/settings', {
          method: 'PATCH',
          body: JSON.stringify({ previewRoots: (current?.previewRoots ?? []).filter(item => item !== path) }),
        });
        setData({
          trustedRoots: result.trustedRoots ?? current?.trustedRoots ?? [],
          previewRoots: result.previewRoots ?? [],
        });
      }
    } catch (caught) {
      setError(key, userErrorText(caught));
    } finally {
      setBusy('');
    }
  }

  if (loadError) {
    return <div className="settings-load-error" role="alert">
      <span>{loadError}</span>
      <Button variant="secondary" className="secondary-button" onClick={() => setReload(value => value + 1)}>重试</Button>
    </div>;
  }
  if (!data) return <p className="settings-loading" role="status">正在读取访问目录…</p>;

  return <div className="settings-access">
    {GROUPS.map(group => {
      const paths = data[group.field];
      const isAdding = adding === group.key;
      return <section key={group.key} className="settings-access-group" aria-label={group.title}>
        <div className="settings-access-head">
          <span className={`settings-access-mark is-${group.key}`}><AccessGlyph name={group.key} size={15} /></span>
          <h3>{group.title}</h3>
        </div>
        <p className="settings-access-hint">{group.hint}</p>
        <div className="settings-card">
          {paths.map(path => <ListRow
            as="div"
            key={path}
            className="settings-row is-static settings-access-row"
            leading={<span className={`settings-access-row-mark is-${group.key}`}><AccessGlyph name={group.key} /></span>}
            title={<span className="settings-access-path" title={path}>{path}</span>}
            detail={group.meta}
            trailing={<Button variant="plain" className="settings-access-remove" disabled={Boolean(busy)} onClick={() => void remove(group.key, path)}>移除</Button>}
          />)}
          {!paths.length && <div className="settings-access-empty">
            <EmptyState icon="folder" variant="inline" title={group.empty} />
          </div>}
          {isAdding ? <form className="settings-access-form" onSubmit={event => void add(group.key, event)}>
            <Field className="settings-access-field">
              <input
                type="text"
                value={drafts[group.key]}
                placeholder={group.placeholder}
                aria-label={group.inputLabel}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                disabled={Boolean(busy)}
                onChange={event => { setDrafts(current => ({ ...current, [group.key]: event.target.value })); setError(group.key, ''); }}
              />
            </Field>
            <div className="settings-access-form-actions">
              <Button type="submit" size="sm" className="settings-access-submit" disabled={Boolean(busy) || !drafts[group.key].trim()}>{busy === group.key ? '添加中…' : '添加'}</Button>
              <Button variant="plain" className="settings-access-cancel" disabled={Boolean(busy)} onClick={() => cancelAdd(group.key)}>取消</Button>
            </div>
          </form> : <Button variant="plain" className="settings-access-add" aria-expanded={false} disabled={Boolean(busy)} onClick={() => startAdd(group.key)} leading={<span className="settings-access-plus" aria-hidden="true">+</span>}>
            添加目录
          </Button>}
        </div>
        {errors[group.key] && <p className="inline-error" role="alert">{errors[group.key]}</p>}
      </section>;
    })}
  </div>;
}
