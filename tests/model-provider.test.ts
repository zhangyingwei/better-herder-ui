import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelProvider } from '../src/model-provider.js';

test('provider comes from the vendor prefix each CLI actually lists', () => {
  const cases: [string, string][] = [
    ['deepseek/deepseek-flash[1m]', 'deepseek'],
    ['deepseek/deepseek-v4-pro[1m]', 'deepseek'],
    ['group/smart-split[1m]', 'routing'],
    ['auto/gpt-6.1-sol', 'openai'],
    ['auto/gpt-5.6-luna', 'openai'],
    ['codex/gpt-6.1-terra', 'openai'],
    ['zcode/GLM-5.3[1m]', 'zhipu'],
    ['zcode/GLM-5-Turbo', 'zhipu'],
    ['anthropic/claude-opus-5-5', 'anthropic'],
    ['claude-sonnet-5', 'anthropic'],
    ['glm-5.2', 'zhipu'],
    ['gpt-6-sol', 'openai'],
    ['o3', 'openai'],
    ['deepseek-flash', 'deepseek'],
  ];
  for (const [id, provider] of cases) assert.equal(modelProvider(id), provider, id);
});

test('Pi gateway prefixes and Claude Code aliases still resolve', () => {
  assert.equal(modelProvider('magpie/codex/gpt-6.1-sol'), 'openai');
  assert.equal(modelProvider('magpie/group/smart-split'), 'routing');
  assert.equal(modelProvider('magpie/zcode/GLM-5.2'), 'zhipu');
  assert.equal(modelProvider('magpie/deepseek/deepseek-flash'), 'deepseek');
  assert.equal(modelProvider('fable'), 'anthropic');
  assert.equal(modelProvider('opus'), 'anthropic');
  assert.equal(modelProvider('sonnet'), 'anthropic');
  assert.equal(modelProvider(''), 'other');
});

test('the label decides when the id is opaque', () => {
  assert.equal(modelProvider('x-model', 'GPT-6.1-Sol · Codex'), 'openai');
  assert.equal(modelProvider('x-model', 'GLM-5.3 · ZCode'), 'zhipu');
  assert.equal(modelProvider('x-model', '难题给强模型 · routing group'), 'routing');
  assert.equal(modelProvider('x-model', 'Claude Opus 5.5 · Anthropic'), 'anthropic');
  assert.equal(modelProvider('x-model', 'DeepSeek V4 Pro'), 'deepseek');
  assert.equal(modelProvider('custom', 'Internal model'), 'other');
});
