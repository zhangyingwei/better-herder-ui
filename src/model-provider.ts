export type ModelProvider =
  | 'anthropic' | 'openai' | 'google' | 'deepseek' | 'zhipu' | 'qwen' | 'moonshot' | 'minimax'
  | 'mistral' | 'xai' | 'cohere' | 'meta' | 'nvidia' | 'microsoft' | 'aws' | 'bytedance'
  | 'baidu' | 'tencent' | 'yi' | 'baichuan' | 'stepfun' | 'groq' | 'openrouter' | 'ollama'
  | 'huggingface' | 'perplexity' | 'cerebras' | 'together' | 'fireworks' | 'siliconcloud'
  | 'routing' | 'other';

/** Routing prefixes as the CLIs and gateways spell them. */
const PREFIXES: Record<string, ModelProvider> = {
  anthropic: 'anthropic', claude: 'anthropic',
  openai: 'openai', codex: 'openai', auto: 'openai',
  google: 'google', gemini: 'google', gemma: 'google', vertex: 'google',
  deepseek: 'deepseek',
  zhipu: 'zhipu', zcode: 'zhipu', bigmodel: 'zhipu', glm: 'zhipu', chatglm: 'zhipu',
  qwen: 'qwen', alibaba: 'qwen', dashscope: 'qwen', tongyi: 'qwen',
  moonshot: 'moonshot', kimi: 'moonshot',
  minimax: 'minimax',
  mistral: 'mistral',
  xai: 'xai', grok: 'xai',
  cohere: 'cohere',
  meta: 'meta', llama: 'meta',
  nvidia: 'nvidia', nemotron: 'nvidia',
  microsoft: 'microsoft', azure: 'microsoft',
  aws: 'aws', amazon: 'aws', bedrock: 'aws',
  bytedance: 'bytedance', doubao: 'bytedance', volcengine: 'bytedance',
  baidu: 'baidu', ernie: 'baidu', wenxin: 'baidu',
  tencent: 'tencent', hunyuan: 'tencent',
  yi: 'yi', '01ai': 'yi',
  baichuan: 'baichuan',
  stepfun: 'stepfun',
  groq: 'groq',
  openrouter: 'openrouter',
  ollama: 'ollama',
  huggingface: 'huggingface', hf: 'huggingface',
  perplexity: 'perplexity', pplx: 'perplexity',
  cerebras: 'cerebras',
  together: 'together',
  fireworks: 'fireworks',
  siliconcloud: 'siliconcloud', siliconflow: 'siliconcloud',
  group: 'routing', router: 'routing', routing: 'routing',
};

/** Model families that name their vendor without a prefix. */
const FAMILIES: [RegExp, ModelProvider][] = [
  [/^claude/, 'anthropic'],
  [/^(gpt|chatgpt|o\d)/, 'openai'],
  [/^(gemini|gemma)/, 'google'],
  [/^deepseek/, 'deepseek'],
  [/^(glm|chatglm)/, 'zhipu'],
  [/^qwen/, 'qwen'],
  [/^(kimi|moonshot)/, 'moonshot'],
  [/^(minimax|abab)/, 'minimax'],
  [/^(mistral|mixtral|codestral|devstral)/, 'mistral'],
  [/^grok/, 'xai'],
  [/^command/, 'cohere'],
  [/^llama/, 'meta'],
  [/^nemotron/, 'nvidia'],
  [/^phi/, 'microsoft'],
  [/^nova/, 'aws'],
  [/^(doubao|seed)/, 'bytedance'],
  [/^(ernie|wenxin)/, 'baidu'],
  [/^hunyuan/, 'tencent'],
  [/^baichuan/, 'baichuan'],
  [/^step[-.]/, 'stepfun'],
];

const ALIASES: Record<string, ModelProvider> = { fable: 'anthropic', opus: 'anthropic', sonnet: 'anthropic', haiku: 'anthropic' };

/** The CLI's own label ("GPT-6.1-Sol · Codex") is the last resort. */
const LABELS: [RegExp, ModelProvider][] = [
  [/claude|anthropic/, 'anthropic'],
  [/deepseek/, 'deepseek'],
  [/glm|zcode|zhipu|chatglm/, 'zhipu'],
  [/qwen|通义/, 'qwen'],
  [/kimi|moonshot/, 'moonshot'],
  [/minimax/, 'minimax'],
  [/mistral|mixtral/, 'mistral'],
  [/grok|xai/, 'xai'],
  [/gemini|google/, 'google'],
  [/llama|\bmeta\b/, 'meta'],
  [/doubao|volcengine|bytedance|豆包/, 'bytedance'],
  [/hunyuan|tencent|混元/, 'tencent'],
  [/ernie|baidu|文心/, 'baidu'],
  [/baichuan|百川/, 'baichuan'],
  [/stepfun|阶跃/, 'stepfun'],
  [/openrouter/, 'openrouter'],
  [/ollama/, 'ollama'],
  [/codex|openai|gpt/, 'openai'],
  [/routing|smart-split|router/, 'routing'],
];

/**
 * Which vendor serves a model. Ids carry a routing prefix (`zcode/GLM-5.3`, `codex/gpt-6.1-sol`)
 * and Pi adds the gateway in front (`magpie/codex/gpt-6.1-sol`); the CLI's own label is the fallback.
 */
export function modelProvider(id: string, name = ''): ModelProvider {
  const segments = id.toLowerCase().split('/').filter(Boolean);
  const head = segments[0] === 'magpie' ? segments[1] ?? '' : segments[0] ?? '';
  const tail = segments.at(-1) ?? '';
  const byPrefix = PREFIXES[head];
  if (byPrefix) return byPrefix;
  for (const [pattern, provider] of FAMILIES) if (pattern.test(tail)) return provider;
  const alias = ALIASES[tail];
  if (alias) return alias;
  const text = name.toLowerCase();
  for (const [pattern, provider] of LABELS) if (pattern.test(text)) return provider;
  if (tail.startsWith('smart-split')) return 'routing';
  return 'other';
}
