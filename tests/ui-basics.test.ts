import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { IconButtonProps } from '../src/ui/primitives/icon-button';

// The primitives are a pure layer: bundle them once with the same SSR setup as
// tests/modal.test.ts (CSS dropped, React external). No jsdom.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENTRY = `
export * from './src/ui/primitives/icon';
export * from './src/ui/primitives/button';
export * from './src/ui/primitives/icon-button';
export * from './src/ui/primitives/switch';
export * from './src/ui/primitives/segmented-control';
export * from './src/ui/primitives/list-row';
export * from './src/ui/primitives/field';
export * from './src/ui/primitives/state-view';
`;
const result = await build({
  stdin: { contents: ENTRY, resolveDir: ROOT, loader: 'tsx', sourcefile: 'ui-basics-entry.tsx' },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
  loader: { '.css': 'empty' },
});
const compiled: { exports: Record<string, any> } = { exports: {} };
new Function('require', 'module', 'exports', result.outputFiles[0].text)(
  createRequire(import.meta.url), compiled, compiled.exports,
);
const ui: Record<string, any> = compiled.exports;

const render = (component: ComponentType<any>, props: Record<string, any> = {}) =>
  renderToStaticMarkup(createElement(component, props));

// ── Icon ─────────────────────────────────────────────────────

test('every registered icon draws geometry on the shared 24 grid', () => {
  assert.ok(Array.isArray(ui.ICON_NAMES) && ui.ICON_NAMES.length >= 50, 'registry must cover the planned names');
  for (const name of ui.ICON_NAMES) {
    const html = render(ui.Icon, { name });
    assert.match(html, /<(path|circle|rect)[^>]/, `${name} must draw at least one shape`);
    assert.equal(html.includes('viewBox="0 0 24 24"'), true, `${name} must share the 24px grid`);
    assert.equal(html.includes('fill="none"'), true, `${name} must be a line icon`);
    assert.equal(html.includes('stroke="currentColor"'), true, `${name} must inherit colour`);
  }
});

test('Icon defaults to 16px / 1.55 stroke and stays out of the accessibility tree', () => {
  const html = render(ui.Icon, { name: 'close' });
  assert.equal(html.includes('aria-hidden="true"'), true, 'decorative icon must be hidden');
  assert.equal(html.includes('focusable="false"'), true, 'legacy WebKit must not tab to the svg');
  assert.equal(html.includes('width="16"'), true, 'default width is 16');
  assert.equal(html.includes('height="16"'), true, 'default height is 16');
  assert.equal(html.includes('stroke-width="1.55"'), true, 'default stroke width is 1.55');
  assert.equal(html.includes('stroke-linecap="round"'), true, 'line caps are rounded');
});

test('Icon takes a label as its own name and drops aria-hidden', () => {
  const html = render(ui.Icon, { name: 'close', label: '关闭' });
  assert.equal(html.includes('role="img"'), true, 'a labelled icon is an image');
  assert.equal(html.includes('aria-label="关闭"'), true, 'the label becomes the accessible name');
  assert.equal(html.includes('aria-hidden'), false, 'a labelled icon must not be hidden');
});

test('Icon passes size, stroke width and className through', () => {
  const html = render(ui.Icon, { name: 'alert', size: 23, strokeWidth: 2.3, className: 'extra' });
  assert.equal(html.includes('width="23"'), true, 'size reaches width');
  assert.equal(html.includes('height="23"'), true, 'size reaches height');
  assert.equal(html.includes('stroke-width="2.3"'), true, 'call-site stroke width is preserved');
  assert.equal(html.includes('class="ui-icon extra"'), true, 'className is appended');
});

// ── Button ───────────────────────────────────────────────────

test('Button defaults to a non-submitting primary md action', () => {
  const html = render(ui.Button, { children: '保存' });
  assert.match(html, /^<button[^>]*type="button"/, 'default type must be button');
  assert.equal(html.includes('ui-button--primary'), true, 'default variant is primary');
  assert.equal(html.includes('ui-button--md'), true, 'default size is md');
  assert.equal(html.includes('aria-busy'), false, 'a settled button is not busy');
  assert.equal(html.includes('disabled'), false, 'a settled button is enabled');
  assert.match(html, /<span class="ui-button-label">保存<\/span>/, 'the label is wrapped for layout');
});

test('Button combines variant, size and block', () => {
  const html = render(ui.Button, { variant: 'danger', size: 'lg', block: true, children: '删除' });
  assert.equal(html.includes('ui-button--danger'), true, 'danger variant is applied');
  assert.equal(html.includes('ui-button--lg'), true, 'lg size is applied');
  assert.equal(html.includes('is-block'), true, 'block fills the parent width');
});

test('Button loading disables, marks busy and shows a spinner', () => {
  const html = render(ui.Button, { loading: true, children: '保存中…' });
  assert.equal(html.includes('disabled'), true, 'a loading button cannot be clicked again');
  assert.equal(html.includes('aria-busy="true"'), true, 'busy state is announced');
  assert.equal(html.includes('ui-spinner'), true, 'a spinner replaces the leading slot');
  assert.equal(html.includes('保存中…'), true, 'the caller-provided label stays visible');
});

test('Button preserves an explicit submit type', () => {
  const html = render(ui.Button, { type: 'submit', children: '提交' });
  assert.match(html, /type="submit"/, 'form submit buttons must opt in explicitly');
});

test('Button disabled alone never claims to be busy', () => {
  const html = render(ui.Button, { disabled: true, children: '不可用' });
  assert.equal(html.includes('disabled'), true, 'disabled is passed through');
  assert.equal(html.includes('aria-busy'), false, 'disabled is not the same as loading');
});

test('Button orders leading, label and trailing, and forwards className/style', () => {
  const html = render(ui.Button, { leading: 'L', trailing: 'T', className: 'extra', style: { color: 'red' }, children: 'M' });
  const leading = html.indexOf('>L<');
  const label = html.indexOf('ui-button-label');
  const trailing = html.indexOf('>T<');
  assert.ok(leading > 0 && leading < label, 'leading sits before the label');
  assert.ok(trailing > label, 'trailing sits after the label');
  assert.equal(html.includes('ui-button--md extra'), true, 'className is appended');
  assert.equal(html.includes('style="color:red"'), true, 'style is forwarded');
});

// ── IconButton ───────────────────────────────────────────────

test('IconButton requires a label at compile time', () => {
  // Compile-time guard: an icon-only button without a label has no accessible name.
  // @ts-expect-error label is required.
  const missingLabel: IconButtonProps = { icon: 'close' };
  assert.equal(missingLabel.icon, 'close', 'the type guard object still exists at runtime');
});

test('IconButton names itself and renders no visible text', () => {
  const html = render(ui.IconButton, { icon: 'close', label: '关闭' });
  assert.equal(html.includes('aria-label="关闭"'), true, 'the label is the accessible name');
  assert.equal(html.includes('title="关闭"'), true, 'the label doubles as the desktop tooltip');
  assert.equal(html.includes('ui-icon-button--md'), true, 'default size is md');
  assert.equal(html.includes('is-expanded-hit'), true, 'the 44px hit area is on by default');
  const inner = html.slice(html.indexOf('>') + 1, html.lastIndexOf('</button>'));
  assert.equal(inner.startsWith('<svg'), true, 'the button contains only its icon');
});

test('IconButton only emits aria-pressed for toggles', () => {
  const off = render(ui.IconButton, { icon: 'menu', label: '工具面板' });
  assert.equal(off.includes('aria-pressed'), false, 'a plain button is not a toggle');
  const on = render(ui.IconButton, { icon: 'menu', label: '工具面板', active: true });
  assert.equal(on.includes('aria-pressed="true"'), true, 'active toggles are pressed');
  assert.equal(on.includes('is-active'), true, 'active also has a visual class');
});

test('IconButton honours size, tone and the hit-area opt-out', () => {
  const html = render(ui.IconButton, { icon: 'close', label: '关闭', size: 'lg', tone: 'danger', expandedHitArea: false, className: 'extra' });
  assert.match(html, /^<button[^>]*type="button"/, 'defaults to a non-submitting button');
  assert.equal(html.includes('ui-icon-button--lg'), true, 'lg size is applied');
  assert.equal(html.includes('ui-icon-button--danger'), true, 'tone is applied');
  assert.equal(html.includes('is-expanded-hit'), false, 'the hit area can be disabled');
  assert.equal(html.includes('extra'), true, 'className is appended');
});

// ── Switch ───────────────────────────────────────────────────

test('Switch row reports checked state and names itself by its title', () => {
  const on = render(ui.Switch, { checked: true, onCheckedChange: () => {}, label: '允许通知', description: 'Agent 等待或完成时提醒' });
  assert.match(on, /^<button[^>]*type="button"[^>]*role="switch"/, 'the row is a native button that acts as a switch');
  assert.equal(on.includes('aria-checked="true"'), true, 'checked state is exposed');
  assert.equal(on.includes('is-on'), true, 'checked state has a visual class');
  assert.equal(on.includes('允许通知'), true, 'the title is visible');
  assert.equal(on.includes('Agent 等待或完成时提醒'), true, 'the description is visible');
  const labelId = /<strong id="([^"]+)"/.exec(on)?.[1];
  assert.ok(labelId, 'the row title must carry an id');
  assert.equal(on.includes(`aria-labelledby="${labelId}"`), true, 'the switch is named by its title');
});

test('Switch reflects unchecked state without is-on', () => {
  const off = render(ui.Switch, { checked: false, onCheckedChange: () => {}, label: '允许通知' });
  assert.equal(off.includes('aria-checked="false"'), true, 'unchecked state is exposed');
  assert.equal(off.includes('is-on'), false, 'unchecked has no on class');
  assert.equal(off.includes('<small'), false, 'a missing description renders no second line');
});

test('Switch controlOnly renders just the track with an aria-label', () => {
  const html = render(ui.Switch, { controlOnly: true, checked: false, onCheckedChange: () => {}, label: '允许通知' });
  assert.equal(html.includes('ui-switch-copy'), false, 'the parent row owns the copy');
  assert.equal(html.includes('aria-label="允许通知"'), true, 'the standalone track names itself');
  assert.match(html, /class="ui-switch"/, 'the root is the track');
  assert.equal(html.includes('aria-checked="false"'), true, 'state is exposed on the track');
  assert.equal(html.includes('<i aria-hidden="true"></i>'), true, 'the knob is decorative');
});

test('Switch passes disabled, size, danger and className through', () => {
  const html = render(ui.Switch, { checked: true, onCheckedChange: () => {}, label: '关闭 Worktree 时删除目录', disabled: true, size: 'lg', tone: 'danger', className: 'extra' });
  assert.equal(html.includes('ui-switch--danger'), true, 'danger tone is applied');
  assert.equal(html.includes('data-size="lg"'), true, 'the larger track is selected');
  assert.equal(html.includes('is-danger'), true, 'the row notes the destructive tone');
  assert.equal(html.includes('disabled=""'), true, 'disabled is passed through');
  assert.equal(html.includes('extra'), true, 'className is appended');
});

// ── SegmentedControl ─────────────────────────────────────────

test('segmentIndex finds hits and reports misses as -1', () => {
  const options = [{ value: 'low' }, { value: 'high' }];
  assert.equal(ui.segmentIndex(options, 'high'), 1, 'a hit returns its position');
  assert.equal(ui.segmentIndex(options, 'max'), -1, 'an unknown value hides the thumb');
  assert.equal(ui.segmentIndex([], 'low'), -1, 'an empty list has no hit');
  assert.equal(ui.segmentIndex(options, null), -1, 'no selection hides the thumb');
});

test('SegmentedControl renders one native radio per option and marks the selection', () => {
  const html = render(ui.SegmentedControl, {
    value: 'high', onChange: () => {}, label: '思考强度', name: 'effort',
    options: [{ value: 'low', label: '低' }, { value: 'medium', label: '中' }, { value: 'high', label: '高' }],
  });
  assert.equal((html.match(/type="radio"/g) ?? []).length, 3, 'every option is a native radio');
  assert.equal((html.match(/checked=""/g) ?? []).length, 1, 'only the selected option is checked');
  assert.equal((html.match(/name="effort"/g) ?? []).length, 3, 'all radios share the form name');
  assert.equal(html.includes('role="radiogroup"'), true, 'the group has radio semantics');
  assert.equal(html.includes('aria-label="思考强度"'), true, 'the group has an accessible name');
  assert.equal(html.includes('is-selected'), true, 'the selected segment has a visual class');
  assert.equal(html.includes('--ui-seg-index:2'), true, 'the thumb is positioned by the selected index');
  assert.equal(html.includes('ui-segmented-thumb is-hidden'), false, 'a valid selection shows the thumb');
});

test('SegmentedControl hides the thumb when the value is missing', () => {
  const html = render(ui.SegmentedControl, {
    value: null, onChange: () => {}, label: '字号',
    options: [{ value: 'compact', label: '紧凑' }, { value: 'comfortable', label: '舒适' }],
  });
  assert.equal(html.includes('ui-segmented-thumb is-hidden'), true, 'no thumb without a selection');
  assert.equal((html.match(/checked=""/g) ?? []).length, 0, 'no option is checked');
});

test('SegmentedControl disables the group or a single option', () => {
  const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C', disabled: true }];
  const group = render(ui.SegmentedControl, { value: 'a', onChange: () => {}, label: '组', options, disabled: true });
  assert.equal((group.match(/disabled=""/g) ?? []).length, 3, 'a disabled group disables every radio');
  const single = render(ui.SegmentedControl, { value: 'a', onChange: () => {}, label: '组', options });
  assert.equal((single.match(/disabled=""/g) ?? []).length, 1, 'an option-level disabled only affects that option');
});

test('two unnamed groups in one tree get different radio names', () => {
  const group = (label: string) => createElement(ui.SegmentedControl, {
    value: 'a', onChange: () => {}, label,
    options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
  });
  const html = renderToStaticMarkup(createElement('div', null, group('字号'), group('预览')));
  const names = [...html.matchAll(/name="([^"]+)"/g)].map(match => match[1]);
  assert.equal(names.length, 4, 'both groups render their radios');
  assert.equal(new Set(names).size, 2, 'two groups must not share a radio name');
});

test('SegmentedControl forwards data-*, aria-* and style while keeping its thumb variables', () => {
  const html = render(ui.SegmentedControl, {
    value: 'a', onChange: () => {}, label: '组', size: 'sm',
    className: 'extra', style: { marginTop: 4 },
    'data-testid': 'seg', 'aria-describedby': 'seg-help',
    options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
  });
  assert.equal(html.includes('data-size="sm"'), true, 'sm size is selected');
  assert.equal(html.includes('ui-segmented extra'), true, 'className is appended');
  assert.equal(html.includes('margin-top:4px'), true, 'external style is forwarded');
  assert.equal(html.includes('--ui-seg-count:2'), true, 'the internal thumb count stays');
  assert.equal(html.includes('--ui-seg-index:0'), true, 'the internal thumb index stays');
  assert.equal(html.includes('data-testid="seg"'), true, 'data-* reaches the root');
  assert.equal(html.includes('aria-describedby="seg-help"'), true, 'external aria-describedby reaches the root');
  assert.equal(html.includes('aria-label="组"'), true, 'the required label still names the group');
});

// ── ListRow ──────────────────────────────────────────────────

test('ListRow lays out leading, copy and trailing in order', () => {
  const html = render(ui.ListRow, { title: '权限模式', detail: '完整权限，危险操作会询问', leading: 'L', trailing: 'T' });
  assert.match(html, /^<button[^>]*type="button"/, 'the row is a non-submitting button by default');
  const leading = html.indexOf('ui-row-leading');
  const title = html.indexOf('ui-row-title');
  const trailing = html.indexOf('ui-row-trailing');
  assert.ok(leading >= 0 && leading < title, 'leading comes first');
  assert.ok(title < trailing, 'trailing comes last');
  assert.match(html, /<span class="ui-row-title">权限模式<\/span>/, 'the title occupies its slot');
  assert.match(html, /<span class="ui-row-detail">完整权限，危险操作会询问<\/span>/, 'the detail occupies its slot');
  assert.equal(html.includes('ui-row--md'), true, 'default size is md');
});

test('ListRow marks selection and danger independently', () => {
  const html = render(ui.ListRow, { title: '删除目录', selected: true, danger: true, className: 'extra' });
  assert.equal(html.includes('is-selected'), true, 'selected has a visual class');
  assert.equal(html.includes('is-danger'), true, 'danger has a visual class');
  assert.equal(html.includes('extra'), true, 'className is appended');
});

test('ListRow exposes radio role and checked state together', () => {
  const html = render(ui.ListRow, { title: '默认', role: 'radio', 'aria-checked': true });
  assert.equal(html.includes('role="radio"'), true, 'radio semantics are emitted');
  assert.equal(html.includes('aria-checked="true"'), true, 'checked state is emitted with the role');
  const plain = render(ui.ListRow, { title: '默认' });
  assert.equal(plain.includes('aria-checked'), false, 'a plain row has no check state');
});

test('ListRow as="label" renders a label without a button type', () => {
  const html = render(ui.ListRow, { as: 'label', title: '浅色', children: createElement('input', { type: 'radio' }) });
  assert.match(html, /^<label /, 'the root is a label');
  assert.equal(html.includes('type="button"'), false, 'a label is not a button');
  assert.match(html, /<input type="radio"\/>/, 'the caller-owned radio is kept');
});

test('ListRow as="div" is not clickable by keyboard and carries no button state', () => {
  const html = render(ui.ListRow, { as: 'div', title: '会话', disabled: true });
  assert.match(html, /^<div /, 'the root is a div');
  assert.equal(html.includes('type="button"'), false, 'a div has no type attribute');
  assert.equal(html.includes('disabled=""'), false, 'a div cannot be disabled natively');
});

test('ListRow minHeight becomes an inline row-height variable', () => {
  const html = render(ui.ListRow, { title: '权限', size: 'sm', minHeight: 38 });
  assert.equal(html.includes('--ui-row-min:38px'), true, 'one-off heights use the override variable');
});

test('ListRow forwards data attributes and style', () => {
  const html = render(ui.ListRow, { title: '行', 'data-testid': 'row', style: { color: 'red' } });
  assert.equal(html.includes('data-testid="row"'), true, 'data-* is forwarded');
  assert.equal(html.includes('color:red'), true, 'style is forwarded');
});

// ── Field ────────────────────────────────────────────────────

test('Field wires the label to the control and describes it with hint and error', () => {
  const html = render(ui.Field, {
    label: '分支', optional: '可修改', hint: '已建议一个名字', error: '名称不能为空',
    id: 'branch', children: createElement('input', { type: 'text' }),
  });
  assert.match(html, /<label class="ui-field-label" for="branch">/, 'label points at the control');
  assert.equal(html.includes('id="branch"'), true, 'the control gets the same id');
  assert.equal(html.includes('aria-describedby="branch-hint branch-error"'), true, 'hint and error are both described');
  assert.equal(html.includes('aria-invalid="true"'), true, 'an error marks the control invalid');
  assert.match(html, /<p class="ui-field-error" id="branch-error" role="alert">名称不能为空<\/p>/, 'the error is announced');
  assert.equal(html.includes('可修改'), true, 'the optional note is visible');
});

test('Field without an error leaves aria-invalid off and renders no error node', () => {
  const html = render(ui.Field, { label: '名称', hint: '帮助', children: createElement('input', { type: 'text' }) });
  assert.equal(html.includes('aria-invalid'), false, 'valid controls must not be marked invalid');
  assert.equal(html.includes('ui-field-error'), false, 'no error node without an error');
  assert.equal(html.includes('ui-field-hint'), true, 'the hint remains');
});

test('Field keeps a control-supplied id instead of overwriting it', () => {
  const html = render(ui.Field, { label: '名称', id: 'outer', children: createElement('input', { type: 'text', id: 'own' }) });
  assert.match(html, /for="own"/, 'the label follows the control id');
  assert.equal(html.includes('id="outer"'), false, 'the wrapper id does not win over the control id');
});

test('Field merges a pre-existing aria-describedby', () => {
  const html = render(ui.Field, {
    label: '名称', hint: '帮助', children: createElement('input', { type: 'text', 'aria-describedby': 'outside' }),
  });
  assert.match(html, /aria-describedby="outside [^"]*-hint"/, 'existing references are kept first');
});

test('Field forwards data-*, style and external aria-describedby onto the right nodes', () => {
  const html = render(ui.Field, {
    label: '分支', hint: '已建议一个名字', error: '名称不能为空',
    'data-testid': 'field', style: { maxWidth: 320 }, 'aria-describedby': 'outside',
    children: createElement('input', { type: 'text' }),
  });
  assert.equal(html.includes('data-testid="field"'), true, 'data-* reaches the wrapper');
  assert.equal(html.includes('max-width:320px'), true, 'external style reaches the wrapper');
  const rootTag = html.slice(0, html.indexOf('>'));
  assert.equal(rootTag.includes('aria-describedby'), false, 'the wrapper must not repeat the description');
  const described = /aria-describedby="([^"]+)"/.exec(html)?.[1];
  assert.ok(described, 'the control must carry the merged description');
  assert.match(described!, /^outside /, 'the external reference comes first');
  assert.match(described!, /-hint/, 'the hint id is merged in');
  assert.match(described!, /-error/, 'the error id is merged in');
  assert.equal(html.includes('aria-invalid="true"'), true, 'the existing invalid behaviour is unchanged');
});

test('Field renders an action inside the control wrapper', () => {
  const action = createElement('button', { type: 'button' }, '…');
  const html = render(ui.Field, { label: '目录', action, children: createElement('input', { type: 'text' }) });
  assert.equal(html.includes('ui-field-control has-action'), true, 'the action reserves space in the control');
  assert.match(html, /<span class="ui-field-action"><button type="button">…<\/button><\/span>/, 'the action sits in its slot');
});

test('Field forwards className', () => {
  const html = render(ui.Field, { label: '名称', className: 'extra', children: createElement('input', { type: 'text' }) });
  assert.equal(html.includes('ui-field extra'), true, 'className is appended to the root');
});

// ── StateView ────────────────────────────────────────────────

test('StateView empty is a neutral status with the folder icon', () => {
  const html = render(ui.StateView, { title: '还没有项目', detail: '新建一个开始', className: 'extra' });
  assert.equal(html.includes('role="status"'), true, 'empty is announced politely');
  assert.equal(html.includes('is-neutral'), true, 'empty uses the neutral tone');
  assert.equal(html.includes('is-panel'), true, 'panel is the default variant');
  assert.equal(html.includes('M3 7a2 2 0 0 1 2-2h5l2 2h7'), true, 'empty defaults to the folder glyph');
  assert.equal(html.includes('ui-state-spinner'), false, 'empty has no spinner');
  assert.equal(html.includes('extra'), true, 'className is appended');
});

test('StateView error is an alert with the circled glyph', () => {
  const html = render(ui.StateView, { kind: 'error', title: '读取失败' });
  assert.equal(html.includes('role="alert"'), true, 'errors interrupt the reader');
  assert.equal(html.includes('is-error'), true, 'error uses the error tone');
  assert.equal(html.includes('M12 7.5V13M12 16.5h.01'), true, 'error defaults to alert-circle');
});

test('StateView loading shows a spinner instead of an icon', () => {
  const html = render(ui.StateView, { kind: 'loading', title: '正在加载' });
  assert.equal(html.includes('ui-state-spinner'), true, 'loading shows a spinner');
  assert.equal(html.includes('<svg'), false, 'loading does not also draw an icon');
  assert.equal(html.includes('role="status"'), true, 'loading is announced politely');
  assert.equal(html.includes('is-loading'), true, 'the kind is available as a class');
});

test('StateView inline and compact combine', () => {
  const html = render(ui.StateView, { variant: 'inline', compact: true, title: '加载中', kind: 'loading' });
  assert.equal(html.includes('is-inline'), true, 'inline variant is applied');
  assert.equal(html.includes('is-compact'), true, 'compact is applied');
  assert.equal(html.includes('is-panel'), false, 'inline replaces panel');
});

test('StateView lets the caller override the default role', () => {
  const html = render(ui.StateView, { kind: 'error', role: 'status', title: '稍后重试' });
  assert.equal(html.includes('role="status"'), true, 'an explicit role wins');
  assert.equal(html.includes('role="alert"'), false, 'the default alert is not also emitted');
});

test('StateView renders one action slot', () => {
  const html = render(ui.StateView, { action: createElement('button', { type: 'button' }, '重试'), title: '失败', kind: 'error' });
  assert.match(html, /<span class="ui-state-action"><button type="button">重试<\/button><\/span>/, 'the action sits in its slot');
});

test('StateView unsupported defaults to an alert and accepts an icon override', () => {
  const html = render(ui.StateView, { kind: 'unsupported', icon: 'search', title: '无法预览' });
  assert.equal(html.includes('role="alert"'), true, 'unsupported interrupts the reader');
  assert.equal(html.includes('is-error'), true, 'unsupported uses the error tone');
  assert.equal(html.includes('cx="10.5"'), true, 'an explicit icon replaces the default');
});
