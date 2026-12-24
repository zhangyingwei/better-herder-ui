import type { MermaidConfig } from 'mermaid';

export const MERMAID_LANGUAGE = 'mermaid';

/** Case-insensitive fence language check; every other fence keeps its code block. */
export function isMermaidLanguage(language: string): boolean {
  return language.trim().toLowerCase() === MERMAID_LANGUAGE;
}

const MERMAID_FONT = 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft Yahei", sans-serif';

/** Warm paper palette matching the conversation's fenced blocks and tokens. */
const MERMAID_CONFIG: MermaidConfig = {
  startOnLoad: false,
  securityLevel: 'strict',
  suppressErrorRendering: true,
  theme: 'base',
  fontFamily: MERMAID_FONT,
  fontSize: 14,
  themeVariables: {
    fontFamily: MERMAID_FONT,
    fontSize: '14px',
    background: '#f7f5ef',
    primaryColor: '#f2efe7',
    primaryTextColor: '#33322d',
    primaryBorderColor: '#d6d0c2',
    secondaryColor: '#f3eddd',
    secondaryTextColor: '#403b31',
    secondaryBorderColor: '#d9c7a4',
    tertiaryColor: '#fbf8f1',
    tertiaryTextColor: '#403b31',
    tertiaryBorderColor: '#e3ddd0',
    lineColor: '#9a9486',
    textColor: '#33322d',
    mainBkg: '#f2efe7',
    nodeBorder: '#d6d0c2',
    clusterBkg: '#faf7f0',
    clusterBorder: '#e3ddd0',
    titleColor: '#403b31',
    edgeLabelBackground: '#f7f5ef',
    noteBkgColor: '#fbf8f1',
    noteBorderColor: '#d9c7a4',
    noteTextColor: '#403b31',
    actorBkg: '#f2efe7',
    actorBorder: '#d6d0c2',
    actorTextColor: '#33322d',
    actorLineColor: '#bdb7a9',
    signalColor: '#6b6559',
    signalTextColor: '#33322d',
    labelBoxBkgColor: '#f3eddd',
    labelBoxBorderColor: '#d9c7a4',
    labelTextColor: '#403b31',
    loopTextColor: '#403b31',
    activationBkgColor: '#f3eddd',
    activationBorderColor: '#9a9486',
    sequenceNumberColor: '#fbf8f1',
    useGradient: false,
    dropShadow: 'none',
  },
};

type MermaidApi = (typeof import('mermaid'))['default'];
interface RenderedDiagram { id: string; svg: string }

let mermaidPromise: Promise<MermaidApi> | null = null;

/** Lazy load keeps the Mermaid chunks out of the initial bundle. */
function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then(module => {
      const mermaid = module.default;
      mermaid.initialize(MERMAID_CONFIG);
      return mermaid;
    }).catch(error => {
      mermaidPromise = null;
      throw error;
    });
  }
  return mermaidPromise;
}

const CACHE_LIMIT = 24;
const renderedCache = new Map<string, RenderedDiagram>();
const pending = new Map<string, Promise<RenderedDiagram>>();

let idCounter = 0;
function nextDiagramId(): string {
  idCounter += 1;
  return `bh-mermaid-${idCounter}`;
}

let renderChain: Promise<unknown> = Promise.resolve();
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = renderChain.then(task, task);
  renderChain = run.then(() => undefined, () => undefined);
  return run;
}

/** Mermaid leaves its measurement wrapper behind when parsing throws; remove it either way. */
function removeTemporaryNodes(id: string) {
  if (typeof document === 'undefined') return;
  document.getElementById(`d${id}`)?.remove();
  document.getElementById(id)?.remove();
  document.getElementById(`i${id}`)?.remove();
}

async function renderFresh(source: string): Promise<RenderedDiagram> {
  const mermaid = await loadMermaid();
  const id = nextDiagramId();
  try {
    const result = await mermaid.render(id, source);
    return { id, svg: result.svg };
  } finally {
    removeTemporaryNodes(id);
  }
}

/**
 * Every DOM copy gets a fresh id so two identical diagrams (or a remounted
 * virtual row) never share SVG ids, styles or marker definitions.
 */
function materialize(rendered: RenderedDiagram): string {
  const id = nextDiagramId();
  return rendered.svg.split(rendered.id).join(id);
}

/** Give an already rendered SVG a fresh id for its preview copy. */
export function cloneMermaidSvg(svg: string): string {
  const id = /<svg\b[^>]*\bid="([^"]+)"/u.exec(svg)?.[1];
  if (!id) return svg;
  const next = nextDiagramId();
  return svg.split(id).join(next);
}

/** Renders one Mermaid source to a sanitized SVG string. Renders run serially. */
export function renderMermaid(source: string): Promise<string> {
  const cached = renderedCache.get(source);
  if (cached) return Promise.resolve(materialize(cached));
  const running = pending.get(source);
  if (running) return running.then(materialize);
  const job = serialize(() => renderFresh(source)).then(rendered => {
    pending.delete(source);
    renderedCache.set(source, rendered);
    if (renderedCache.size > CACHE_LIMIT) {
      const oldest = renderedCache.keys().next().value;
      if (oldest !== undefined) renderedCache.delete(oldest);
    }
    return rendered;
  }, error => {
    pending.delete(source);
    throw error;
  });
  pending.set(source, job);
  return job.then(materialize);
}

/** One concise line for the fallback notice; the full source stays visible below it. */
export function mermaidErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const cleaned = raw.replace(/\u001b\[[0-9;]*m/gu, '').replace(/\s+/gu, ' ').trim();
  if (!cleaned) return '图表语法有误';
  const line = /\bon line (\d+)\b/iu.exec(cleaned);
  if (line) return `语法有误（第 ${line[1]} 行）`;
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}…` : cleaned;
}
