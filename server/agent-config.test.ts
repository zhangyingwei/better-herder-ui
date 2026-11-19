import test from 'node:test';
import assert from 'node:assert/strict';
import { configCommands, isModelId, matchDiscoveredModel, parseConfigScreen, parseTerminalConfig, resolveConfig } from './agent-config.js';
import type { AgentCapability } from '../shared/types.js';

const models = [
  { id: '', name: 'CLI 默认' },
  { id: 'deepseek/deepseek-flash[1m]', name: 'DeepSeek Flash' },
  { id: 'sonnet', name: 'sonnet（CLI 别名）' },
  { id: 'gpt-6-sol', name: 'GPT-6-Sol' },
  { id: 'auto/gpt-6-sol', name: 'Auto GPT-6-Sol' },
  { id: 'magpie/codex/gpt-6.1-sol', name: 'Codex 6.1' },
];
const base: AgentCapability = { kind: 'claude', name: 'Claude Code', available: true, models, reasoning: ['', 'low', 'high'], commands: [], supportsSubagents: false };

test('model IDs accept native spellings and reject terminal or URL injection', () => {
  for (const value of ['sonnet', 'deepseek/deepseek-flash[1m]', 'magpie/codex/gpt-6.1-sol', 'provider/model:tag']) assert.equal(isModelId(value), true, value);
  for (const value of ['', '-model', 'a b', 'a\nb', 'http://example.com', 'file:///tmp/x', 'x'.repeat(257)]) assert.equal(isModelId(value), false, value);
});

test('native model spellings map back to one discovered option', () => {
  assert.equal(matchDiscoveredModel(models, 'deepseek-flash'), 'deepseek/deepseek-flash[1m]');
  assert.equal(matchDiscoveredModel(models, 'deepseek/deepseek-flash[1m]'), 'deepseek/deepseek-flash[1m]');
  assert.equal(matchDiscoveredModel(models, 'gpt-6-sol'), 'gpt-6-sol');
  assert.equal(matchDiscoveredModel(models, 'GPT-6-Sol'), 'gpt-6-sol');
  assert.equal(matchDiscoveredModel(models, 'codex/gpt-6.1-sol'), 'magpie/codex/gpt-6.1-sol');
  assert.equal(matchDiscoveredModel(models, 'gpt-6.1-sol'), 'magpie/codex/gpt-6.1-sol');
  assert.equal(matchDiscoveredModel(models, 'unlisted'), 'unlisted');
});

test('live configuration only accepts locally discovered values', () => {
  assert.deepEqual(resolveConfig('claude', base, { model: 'sonnet' }), { model: 'sonnet' });
  assert.deepEqual(resolveConfig('claude', base, { model: '' }), { model: 'deepseek/deepseek-flash[1m]' });
  assert.deepEqual(resolveConfig('claude', base, { reasoning: 'high' }), { reasoning: 'high' });
  assert.deepEqual(resolveConfig('claude', base, { model: 'not-listed' }), { error: '这个模型不在本机 CLI 的模型列表中。' });
  assert.deepEqual(resolveConfig('claude', base, { reasoning: 'max' }), { error: '思考强度参数无效。' });
  assert.deepEqual(resolveConfig('claude', base, { reasoning: '' }), { error: '请选择一个具体的思考强度。' });
  const noModel = { ...base, models: [{ id: '', name: 'CLI 默认' }] };
  assert.deepEqual(resolveConfig('claude', noModel, { model: '' }), { model: 'default' });
  assert.deepEqual(resolveConfig('codex', noModel, { model: '' }), { error: '没有可用的默认模型，请选择一个具体模型。' });
});

test('native commands differ by CLI and combine Codex model and effort in one line', () => {
  assert.deepEqual(configCommands('claude', { model: 'sonnet', reasoning: 'low' }, { model: 'opus', reasoning: 'high' }), { commands: ['/model opus', '/effort high'] });
  assert.deepEqual(configCommands('codex', { model: 'gpt-6-sol', reasoning: 'high' }, { model: 'gpt-6-sol', reasoning: 'low' }), { commands: ['/model gpt-6-sol --reasoning=low'] });
  assert.deepEqual(configCommands('codex', { model: 'gpt-6-sol', reasoning: 'high' }, { reasoning: 'low' }), { commands: ['/model gpt-6-sol --reasoning=low'] });
  assert.deepEqual(configCommands('codex', { model: '', reasoning: '' }, { reasoning: 'low' }), { commands: [], error: '请先选择一个模型，再切换思考强度。' });
  assert.deepEqual(configCommands('pi', { model: 'a', reasoning: 'medium' }, { model: 'b', reasoning: 'high' }), { commands: ['/model b', '/thinking high'] });
  // OMP's native commands are the same as Pi's; no `/effort` and no combined Codex line.
  assert.deepEqual(configCommands('omp', { model: 'magpie/deepseek/deepseek-flash', reasoning: 'low' }, { model: 'magpie/zcode/GLM-5.3', reasoning: 'high' }), { commands: ['/model magpie/zcode/GLM-5.3', '/thinking high'] });
  assert.deepEqual(configCommands('omp', { model: 'magpie/zcode/GLM-5.3', reasoning: 'high' }, {}), { commands: [] });
  assert.deepEqual(configCommands('claude', { model: 'sonnet', reasoning: 'high' }, { model: 'sonnet', reasoning: 'high' }), { commands: [] });
});

test('screen parsing picks the latest terminal event, not an older scrollback confirmation', () => {
  assert.deepEqual(parseConfigScreen('claude', '❯ /model opus\n  ⎿  Set model to Opus 5'), { status: 'ok', reasoning: undefined });
  assert.deepEqual(parseConfigScreen('claude', '❯ /effort low\n  ⎿  Set effort level to low (saved as your default for new sessions): Quick'), { status: 'ok', reasoning: 'low' });
  assert.deepEqual(parseConfigScreen('claude', 'Usage: /model <name>. Available: opus, sonnet'), { status: 'error', error: 'Claude 没有接受这个设置。' });
  assert.deepEqual(parseConfigScreen('codex', '• Model changed to gpt-6-sol high for this session only'), { status: 'ok', model: 'gpt-6-sol', reasoning: 'high' });
  assert.deepEqual(parseConfigScreen('codex', "■ Model 'nope' is unavailable. Use /model to see available models."), { status: 'error', error: 'Codex 不接受这个模型：nope' });
  assert.deepEqual(parseConfigScreen('codex', "■ Model 'nope' is unavailable.\n• Model changed to gpt-6-sol high for this session only"), { status: 'ok', model: 'gpt-6-sol', reasoning: 'high' });
  assert.deepEqual(parseConfigScreen('pi', ' Model: deepseek-flash\n(deepseek) deepseek-flash • high'), { status: 'ok', model: 'deepseek-flash' });
  assert.deepEqual(parseConfigScreen('pi', ' Thinking level: medium'), { status: 'ok', reasoning: 'medium' });
  assert.deepEqual(parseConfigScreen('pi', '> definitely-not-a-model\n\n  No matching models\n\n  Enter to select · Escape/Ctrl+C to cancel'), { status: 'error', error: 'Pi 没有找到这个模型。' });
  // The selector also opens when the provider is missing from this Pi session; say so instead of blaming the id.
  assert.deepEqual(parseConfigScreen('pi', '> claude\n\n  Only showing models from configured providers. Use /login to add providers.\n\n  No matching models\n\n  Enter to select · Escape/Ctrl+C to cancel'), { status: 'error', error: 'Pi 当前会话没有配置这个模型所属的服务商，请先在 Pi 中登录或添加凭据后再切换。' });
  assert.deepEqual(parseConfigScreen('pi', '  No matching models\n  Model: deepseek-flash'), { status: 'ok', model: 'deepseek-flash' });
  // OMP owns the same picker; only the wording names OMP.
  assert.deepEqual(parseConfigScreen('omp', ' Model: deepseek-flash\n(deepseek) deepseek-flash • high'), { status: 'ok', model: 'deepseek-flash' });
  assert.deepEqual(parseConfigScreen('omp', ' Thinking level: medium'), { status: 'ok', reasoning: 'medium' });
  assert.deepEqual(parseConfigScreen('omp', '> definitely-not-a-model\n\n  No matching models\n\n  Enter to select · Escape/Ctrl+C to cancel'), { status: 'error', error: 'OMP 没有找到这个模型。' });
  assert.deepEqual(parseConfigScreen('omp', '  Only showing models from configured providers. Use /login to add providers.\n\n  No matching models\n\n  Enter to select · Escape/Ctrl+C to cancel'), { status: 'error', error: 'OMP 当前会话没有配置这个模型所属的服务商，请先在 OMP 中登录或添加凭据后再切换。' });
  assert.deepEqual(parseConfigScreen('omp', ' just some terminal output'), { status: 'unknown' });
});

test('the terminal footer supplies Codex and Pi model/effort when no native transcript exists', () => {
  assert.deepEqual(parseTerminalConfig('codex', '› Ask Codex\n\n  GPT-6.1-Sol ultra · /private/tmp/project\n  ← for agents'), { model: 'GPT-6.1-Sol', reasoning: 'ultra' });
  assert.deepEqual(parseTerminalConfig('codex', '  GPT-6-Sol high · /private/tmp/project'), { model: 'GPT-6-Sol', reasoning: 'high' });
  assert.deepEqual(parseTerminalConfig('pi', '/private/tmp/project (main)\n0.0%/500k (auto)   (magpie) codex/gpt-6.1-sol • medium'), { model: 'magpie/codex/gpt-6.1-sol', reasoning: 'medium' });
  // OMP's footer: only the model display name is positional; the thinking level is never guessed.
  assert.deepEqual(parseTerminalConfig('omp', '⠏ 3m · ◒ DeepSeek-V4.1-Flash · DeepSeek · 📁 ~/Developer/PocketRein · main'), { model: 'DeepSeek-V4.1-Flash' });
  assert.deepEqual(parseTerminalConfig('omp', '  ◒ GLM-5.3 · ZCode · 📁 ~/Developer/x'), { model: 'GLM-5.3' });
  assert.deepEqual(parseTerminalConfig('omp', 'no status line here'), {});
  assert.deepEqual(parseTerminalConfig('claude', '● high · /effort'), {});
});
