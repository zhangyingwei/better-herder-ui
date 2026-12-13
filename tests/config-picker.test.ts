import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConfigPickerProps } from '../src/components/ConfigPicker.js';

const filename = fileURLToPath(new URL('../src/components/ConfigPicker.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

function props(patch: Partial<ConfigPickerProps> = {}): ConfigPickerProps {
  return {
    capability: {
      kind: 'codex', name: 'Codex', available: true,
      models: [{ id: '', name: 'CLI 默认' }, { id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }],
      reasoning: ['', 'low', 'high'], commands: [], supportsSubagents: false,
    },
    model: 'model-a', reasoning: 'high', connected: true, busy: false, mobile: false,
    onApply: () => {}, ...patch,
  };
}

function render(patch: Partial<ConfigPickerProps> = {}) {
  assert.equal(typeof compiled.exports.ConfigPicker, 'function', 'ConfigPicker must be exported');
  return renderToStaticMarkup(createElement(compiled.exports.ConfigPicker, props(patch)));
}

test('configPatch only sends the fields that changed', () => {
  assert.equal(typeof compiled.exports.configPatch, 'function');
  const patch = compiled.exports.configPatch;
  assert.deepEqual(patch({ model: 'a', reasoning: 'high' }, { model: 'a', reasoning: 'high' }), {});
  assert.deepEqual(patch({ model: 'a', reasoning: 'high' }, { model: 'b', reasoning: 'high' }), { model: 'b' });
  assert.deepEqual(patch({ model: 'a', reasoning: 'high' }, { model: 'a', reasoning: 'low' }), { reasoning: 'low' });
  assert.deepEqual(patch({ model: 'a', reasoning: 'high' }, { model: 'b', reasoning: 'low' }), { model: 'b', reasoning: 'low' });
});

test('the trigger names the current model and reasoning', () => {
  const html = render();
  assert.match(html, /aria-label="模型与思考强度：Model A · high"/);
  assert.match(html, /cv-config-trigger-model">Model A</);
  assert.match(html, /cv-config-trigger-reasoning">high</);
  assert.doesNotMatch(html, /cv-config-pop|cv-config-sheet/);
});

test('shortModelLabel keeps the trigger compact', () => {
  assert.equal(typeof compiled.exports.shortModelLabel, 'function');
  const short = compiled.exports.shortModelLabel;
  assert.equal(short('deepseek/deepseek-flash[1m]'), 'deepseek-flash[1m]');
  assert.equal(short('fable (CLI 别名)'), 'fable');
  assert.equal(short('gpt-6.1-sol'), 'gpt-6.1-sol');
  assert.equal(short('GPT-6.1-Sol · Codex'), 'GPT-6.1-Sol');
  assert.equal(short('难题给强模型，简单的给便宜模型 · routing group'), '难题给强模型，简单的给便宜模型');
});

test('model options show the CLI picker description and match it in search', () => {
  const capability = {
    kind: 'claude' as const, name: 'Claude Code', available: true,
    models: [
      { id: '', name: 'CLI 默认' },
      { id: 'group/smart-split[1m]', name: '难题给强模型 · routing group', description: 'via magpie' },
      { id: 'codex/gpt-6.1-sol', name: 'GPT-6.1-Sol · Codex', description: 'joinwenb@gmail.com · via magpie' },
    ],
    reasoning: [''], commands: [], supportsSubagents: false,
  };
  const html = render({ capability, model: 'codex/gpt-6.1-sol', reasoning: '', defaultOpen: true });
  assert.match(html, /cv-config-option-description">via magpie</);
  assert.match(html, /cv-config-option-description">joinwenb@gmail\.com · via magpie</);
  assert.match(html, /cv-config-option-label">GPT-6\.1-Sol · Codex</);
});

test('the trigger shortens provider prefixes and hides a redundant default effort', () => {
  const capability = {
    kind: 'claude' as const, name: 'Claude Code', available: true,
    models: [{ id: '', name: 'CLI 默认' }, { id: 'deepseek/deepseek-flash[1m]', name: 'deepseek/deepseek-flash[1m]' }],
    reasoning: ['', 'high'], commands: [], supportsSubagents: false,
  };
  const model = render({ capability, model: 'deepseek/deepseek-flash[1m]', reasoning: 'high' });
  assert.match(model, /cv-config-trigger-model">deepseek-flash\[1m\]</);
  assert.match(model, /cv-config-trigger-reasoning">high</);
  const fallback = render({ capability, model: '', reasoning: '' });
  assert.match(fallback, /cv-config-trigger-model">默认模型</);
  assert.doesNotMatch(fallback, /cv-config-trigger-reasoning/);
  assert.match(render({ capability, model: '', reasoning: '', defaultOpen: true }), /当前使用默认模型/);
});

test('the desktop panel lists models and reasoning levels in one place', () => {
  const html = render({ defaultOpen: true });
  assert.match(html, /class="ui-overlay ui-overlay--popover cv-config-pop" role="dialog" aria-labelledby="[^"]+"/);
  assert.match(html, /<h2 class="ui-overlay-title"[^>]*>模型与思考强度<\/h2>/);
  assert.doesNotMatch(html, /cv-config-sheet/);
  assert.match(html, /placeholder="搜索模型"/);
  const models = html.match(/<div role="radiogroup" aria-labelledby="[^"]+" class="cv-config-models">[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.match(models, /Model A/);
  assert.match(models, /Model B/);
  assert.doesNotMatch(models, /CLI 默认/, 'the synthetic default is not a switchable model');
  assert.equal((models.match(/role="radio"/g) ?? []).length, 2);
  assert.equal((models.match(/aria-checked="true"/g) ?? []).length, 1);
  assert.match(models, /aria-checked="true"[^>]*>[\s\S]*?Model A|is-selected[^>]*>[\s\S]*?Model A/);
  const levels = html.match(/<div class="ui-segmented" role="radiogroup" aria-label="思考强度"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.equal((levels.match(/type="radio"/g) ?? []).length, 2, 'the empty level is not offered');
  assert.equal((levels.match(/checked=""/g) ?? []).length, 1, 'exactly one effort level is selected');
  assert.doesNotMatch(levels, />默认</);
  for (const level of ['low', 'high']) assert.ok(levels.includes(`>${level}</span>`), level);
  // A pick applies itself; there is no second confirmation step to forget.
  assert.doesNotMatch(html, /class="cv-config-apply"/);
  assert.doesNotMatch(html, /修改后点/);
});

test('the desktop panel shows queued status instead of applying immediately', () => {
  const html = render({ defaultOpen: true, busy: true, pending: { model: 'model-b', reasoning: 'low', state: 'queued' } });
  assert.match(html, /将在当前轮次结束后生效/);
  assert.match(html, /cv-config-trigger-model">Model B</);
  assert.match(html, /cv-config-trigger-reasoning">low</);
  assert.match(html, /aria-checked="true"[^>]*>[\s\S]*?Model B/);
});

test('a failed switch offers retry with the failed values', () => {
  const html = render({ defaultOpen: true, pending: { model: 'model-b', state: 'error', error: '这个模型不可用。' } });
  assert.match(html, /这个模型不可用。/);
  assert.match(html, /<button type="button" class="cv-config-apply">重试<\/button>/);
  assert.doesNotMatch(html, /class="cv-config-apply">应用</);
});

test('each model row shows its vendor mark, and the trigger repeats the current one', () => {
  const capability = {
    kind: 'claude' as const, name: 'Claude Code', available: true,
    models: [
      { id: '', name: 'CLI 默认' },
      { id: 'deepseek/deepseek-flash[1m]', name: 'DeepSeek V4.1 Flash 1017 · DeepSeek', description: 'via magpie' },
      { id: 'zcode/GLM-5.3[1m]', name: 'GLM-5.3 · ZCode', description: 'via magpie' },
      { id: 'codex/gpt-6.1-sol', name: 'GPT-6.1-Sol · Codex', description: 'via magpie' },
    ],
    reasoning: [''], commands: [], supportsSubagents: false,
  };
  const html = render({ capability, model: 'zcode/GLM-5.3[1m]', reasoning: '', defaultOpen: true });
  assert.equal((html.match(/class="cv-config-option-icon"/g) ?? []).length, 3, 'the synthetic default has no vendor');
  assert.equal((html.match(/class="cv-model-icon"/g) ?? []).length, 3);
  assert.match(html, /class="cv-model-icon cv-config-trigger-icon"/);
});

test('the effort scale is one segmented track with a sliding thumb', () => {
  const selected = render({ defaultOpen: true, reasoning: 'high' });
  assert.match(selected, /class="ui-segmented" role="radiogroup" aria-label="思考强度"[^>]*style="--ui-seg-count:2;--ui-seg-index:1"/);
  assert.match(selected, /class="ui-segmented-thumb" aria-hidden="true"/);
  assert.match(selected, /cv-config-level-hint[^>]*>更深入推理，适合复杂任务</);
  const unset = render({ defaultOpen: true, reasoning: '', model: 'model-a' });
  assert.match(unset, /ui-segmented-thumb is-hidden/);
  assert.match(unset, /未选择时由 CLI 决定/);
  assert.equal(compiled.exports.levelHint('ultra'), '最高强度，并可自动拆分任务');
  assert.equal(compiled.exports.levelHint('unknown-level'), '');
});

test('mobile renders an iOS sheet with a leading cancel action', () => {
  const html = render({ mobile: true, defaultOpen: true });
  assert.match(html, /class="ui-overlay-scrim is-dim" data-kind="sheet"/);
  assert.match(html, /cv-config-sheet" role="dialog" aria-modal="true"/);
  assert.match(html, /ui-overlay-grabber/);
  assert.match(html, /<h2 class="ui-overlay-title"[^>]*>模型与思考强度<\/h2>/);
  // A selection sheet belongs to the "cancel on the left" rule; only full-screen
  // pages use the trailing Done action.
  assert.match(html, /class="ui-overlay-nav-action is-leading">取消</);
  assert.doesNotMatch(html, /ui-overlay-nav-action is-trailing/);
  assert.doesNotMatch(html, /cv-sheet-cancel/);
  assert.match(html, /Model A/);
  assert.match(html, /Model B/);
  assert.doesNotMatch(html, /cv-config-pop/);
});

test('a failed switch on the phone still offers retry in the status strip', () => {
  const html = render({ mobile: true, defaultOpen: true, pending: { model: 'model-b', state: 'error', error: '这个模型不可用。' } });
  assert.match(html, /cv-config-sheet-status/);
  assert.match(html, /这个模型不可用。/);
  assert.match(html, /class="cv-config-sheet-retry">重试</);
});

test('disconnected and unavailable switches are disabled', () => {
  assert.match(render({ connected: false }), /aria-label="模型与思考强度[^"]*"[^>]*disabled/);
  assert.match(render({ capability: { kind: 'codex', name: 'Codex', available: false, models: [], reasoning: [], commands: [], supportsSubagents: false } }), /aria-label="模型与思考强度[^"]*"[^>]*disabled/);
});

test('the effort footer keeps the inset wrapper its CSS expects', () => {
  const html = render({ defaultOpen: true });
  assert.match(html, /class="cv-config-effort"/, 'the footer keeps the class that owns its padding and divider');
  assert.match(html, /class="cv-config-effort"><section class="cv-config-section"/, 'the effort section stays inside that wrapper');
});
