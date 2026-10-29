import { MODEL_ICON_ART } from '../model-icons';
import type { ModelProvider } from '../model-provider';

export type { ModelProvider };

/** Brand tint per vendor; the shape carries the recognition, the tint keeps the scan easy. */
export const PROVIDER_TINT: Record<ModelProvider, string> = {
  anthropic: '#d97757',
  openai: '#262622',
  google: '#4285f4',
  deepseek: '#4d6bfe',
  zhipu: '#2d2d2d',
  qwen: '#615ced',
  moonshot: '#1f2329',
  minimax: '#e94f64',
  mistral: '#ff7000',
  xai: '#111111',
  cohere: '#39594d',
  meta: '#0467df',
  nvidia: '#76b900',
  microsoft: '#0078d4',
  aws: '#ff9900',
  bytedance: '#3c8cff',
  baidu: '#2932e1',
  tencent: '#0052d9',
  yi: '#0f6b4f',
  baichuan: '#f2573a',
  stepfun: '#12a67c',
  groq: '#f55036',
  openrouter: '#6467f2',
  ollama: '#262622',
  huggingface: '#e0a800',
  perplexity: '#1fb8cd',
  cerebras: '#f15a24',
  together: '#262622',
  fireworks: '#ff5c28',
  siliconcloud: '#6366f1',
  routing: '#7e7e74',
  other: '#a3a39a',
};

/** Zhipu's mark is a dark tile with a knocked-out Z; the tile supplies its own ground. */
const ZHIPU_STROKES = [
  'M15.47 7.1l-1.3 1.85c-.2.29-.54.47-.9.47h-7.1V7.09c-.01.01 9.3.01 9.3.01z',
  'M24.3 7.1 13.14 22.91H5.7L16.86 7.1z',
  'M14.53 22.91l1.31-1.86c.2-.29.54-.47.9-.47h7.09v2.33h-9.3z',
];

export function ModelIcon({ provider, className = 'cv-model-icon' }: { provider: ModelProvider; className?: string }) {
  const art = MODEL_ICON_ART[provider];
  if (provider === 'zhipu') {
    return <svg className={className} viewBox="0 0 30 30" aria-hidden="true" focusable="false">
      <rect x="1.49" y="1.49" width="27.02" height="27.02" rx="4" fill={PROVIDER_TINT.zhipu} />
      {ZHIPU_STROKES.map(d => <path key={d} fill="#fff" d={d} />)}
    </svg>;
  }
  if (provider === 'routing') {
    // No vendor owns a routing group: one node fanning out to two says "this one picks for you".
    return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true" focusable="false" style={{ color: PROVIDER_TINT.routing }}>
      <path d="M7.4 11.2 16.6 7" />
      <path d="M7.4 12.8 16.6 17" />
      <circle cx="5.4" cy="12" r="1.9" />
      <circle cx="18.6" cy="6.4" r="1.9" />
      <circle cx="18.6" cy="17.6" r="1.9" />
    </svg>;
  }
  if (!art) {
    return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true" focusable="false" style={{ color: PROVIDER_TINT.other }}>
      <circle cx="12" cy="12" r="8.2" />
      <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" />
    </svg>;
  }
  return <svg className={className} viewBox={art.viewBox} fill="currentColor" fillRule="evenodd" aria-hidden="true" focusable="false"
    style={{ color: PROVIDER_TINT[provider] }} dangerouslySetInnerHTML={{ __html: art.body }} />;
}
