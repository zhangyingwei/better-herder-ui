import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODEL_ICON_ART } from '../src/model-icons.js';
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

test('the wider vendor catalog resolves prefixes and model families', () => {
  const cases: [string, string][] = [
    ['google/gemini-2.5-pro', 'google'],
    ['gemini-2.5-flash', 'google'],
    ['qwen/qwen3-max', 'qwen'],
    ['dashscope/qwen-plus', 'qwen'],
    ['moonshot/kimi-k2', 'moonshot'],
    ['kimi-k2-turbo', 'moonshot'],
    ['minimax/abab-6.5', 'minimax'],
    ['mistral/mistral-large', 'mistral'],
    ['mixtral-8x7b', 'mistral'],
    ['xai/grok-4', 'xai'],
    ['cohere/command-r-plus', 'cohere'],
    ['meta/llama-4-70b', 'meta'],
    ['nvidia/nemotron-4', 'nvidia'],
    ['microsoft/phi-4', 'microsoft'],
    ['azure/gpt-5', 'microsoft'],
    ['aws/nova-pro', 'aws'],
    ['bedrock/claude-sonnet', 'aws'],
    ['bytedance/doubao-pro', 'bytedance'],
    ['doubao-pro-32k', 'bytedance'],
    ['baidu/ernie-4.5', 'baidu'],
    ['tencent/hunyuan-pro', 'tencent'],
    ['yi/yi-large', 'yi'],
    ['baichuan/baichuan4', 'baichuan'],
    ['stepfun/step-2', 'stepfun'],
    ['groq/llama-3.3-70b', 'groq'],
    ['openrouter/auto', 'openrouter'],
    ['ollama/qwen3:8b', 'ollama'],
    ['huggingface/llama-3', 'huggingface'],
    ['perplexity/sonar-pro', 'perplexity'],
    ['cerebras/llama-4-scout', 'cerebras'],
    ['together/qwen-2.5', 'together'],
    ['fireworks/llama-v3p1', 'fireworks'],
    ['siliconcloud/deepseek-v3', 'siliconcloud'],
  ];
  for (const [id, provider] of cases) assert.equal(modelProvider(id), provider, id);
});

test('every catalog vendor has a vendored mark', () => {
  const vendors = ['anthropic', 'openai', 'google', 'deepseek', 'qwen', 'moonshot', 'minimax',
    'mistral', 'xai', 'cohere', 'meta', 'nvidia', 'microsoft', 'aws', 'bytedance', 'baidu', 'tencent',
    'yi', 'baichuan', 'stepfun', 'groq', 'openrouter', 'ollama', 'huggingface', 'perplexity', 'cerebras',
    'together', 'fireworks', 'siliconcloud'];
  for (const vendor of vendors) assert.ok(MODEL_ICON_ART[vendor]?.body.length > 20, `${vendor} needs a mark`);
  assert.equal(Object.keys(MODEL_ICON_ART).length, vendors.length);
  // Zhipu is drawn by hand (its vendored mark is a halftone that vanishes at 16px).
  assert.equal(MODEL_ICON_ART.zhipu, undefined);
});

test('the wider catalog still maps Zhipu to its own mark', () => {
  for (const id of ['zhipu/glm-4', 'zcode/GLM-5.3', 'glm-5.2', 'chatglm/turbo']) {
    assert.equal(modelProvider(id), 'zhipu', id);
  }
});

test('the label decides when the id is opaque', () => {
  assert.equal(modelProvider('x-model', 'GPT-6.1-Sol · Codex'), 'openai');
  assert.equal(modelProvider('x-model', 'GLM-5.3 · ZCode'), 'zhipu');
  assert.equal(modelProvider('x-model', '难题给强模型 · routing group'), 'routing');
  assert.equal(modelProvider('x-model', 'Claude Opus 5.5 · Anthropic'), 'anthropic');
  assert.equal(modelProvider('x-model', 'DeepSeek V4 Pro'), 'deepseek');
  assert.equal(modelProvider('custom', 'Internal model'), 'other');
});
