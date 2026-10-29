export type ModelProvider = 'anthropic' | 'openai' | 'deepseek' | 'zhipu' | 'routing' | 'other';

const ALIASES: Record<string, ModelProvider> = { fable: 'anthropic', opus: 'anthropic', sonnet: 'anthropic', haiku: 'anthropic' };

/**
 * Which vendor serves a model. Ids carry a routing prefix (`zcode/GLM-5.3`, `codex/gpt-6.1-sol`)
 * and Pi adds the gateway in front (`magpie/codex/gpt-6.1-sol`); the CLI's own label is the fallback.
 */
export function modelProvider(id: string, name = ''): ModelProvider {
  const segments = id.toLowerCase().split('/').filter(Boolean);
  const head = segments[0] === 'magpie' ? segments[1] ?? '' : segments[0] ?? '';
  const tail = segments.at(-1) ?? '';
  const byId = (): ModelProvider | null => {
    if (head === 'group' || head === 'router' || head === 'routing' || tail.startsWith('smart-split')) return 'routing';
    if (head === 'anthropic' || head === 'claude' || /^claude/.test(tail)) return 'anthropic';
    if (head === 'openai' || head === 'codex' || head === 'auto' || /^(gpt|codex|o\d)/.test(tail)) return 'openai';
    if (head === 'deepseek' || /^deepseek/.test(tail)) return 'deepseek';
    if (head === 'zhipu' || head === 'zcode' || head === 'bigmodel' || head === 'glm' || /^glm/.test(tail)) return 'zhipu';
    return ALIASES[tail] ?? null;
  };
  const direct = byId();
  if (direct) return direct;
  // Aliases such as "fable (CLI 别名)" keep the vendor only in the label.
  const text = name.toLowerCase();
  if (/claude|anthropic/.test(text)) return 'anthropic';
  if (/deepseek/.test(text)) return 'deepseek';
  if (/glm|zcode|zhipu|chatglm/.test(text)) return 'zhipu';
  if (/codex|openai|gpt/.test(text)) return 'openai';
  if (/routing|smart-split|router/.test(text)) return 'routing';
  return 'other';
}
