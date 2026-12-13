import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cssEase, MOTION_DURATION, MOTION_EASE } from '../src/ui/motion.js';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const TOKENS_PATH = 'src/ui/tokens.css';
const BUSINESS_CSS = [
  'src/styles.css',
  'src/components/background-tasks.css',
  'src/components/conversation.css',
  'src/components/empty-state.css',
  'src/components/file-viewer.css',
  'src/components/notices.css',
  'src/components/project-picker.css',
  'src/components/pwa-prompts.css',
  'src/components/settings.css',
  'src/components/startup.css',
  'src/components/subagents.css',
  'src/components/tools.css',
];

// Runtime variables are written from TSX (layout math, text scale, animation
// inputs). They are not design tokens and intentionally live outside tokens.css.
const RUNTIME_VARS = new Set([
  '--app-height',
  '--app-top',
  '--tool-width',
  '--panel-ratio',
  '--h',
  '--delay',
  '--dur',
  '--cv-levels',
  '--cv-level-index',
  '--cv-text-scale',
  '--ui-text-scale',
]);

// Component-local variables that remain until the B batch decides their final
// value. Each is declared in the component CSS that consumes it.
const LOCAL_VARS = new Set([
  '--cv-ink',
  '--cv-muted',
  '--cv-line',
  '--cv-soft',
  '--cv-mono',
  '--tools-ink',
  '--tools-muted',
  '--fv-muted',
  '--notice-line',
  '--notice-ink',
  '--notice-success-soft',
]);

const definitions = (css: string) => {
  const names = new Set<string>();
  for (const match of css.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) names.add(match[1]);
  return names;
};

type TokenBlock = {
  selector: string;
  /** Enclosing at-rule, such as `@media (min-width: 960px)`, when the block is nested. */
  atRule?: string;
  /** Position in the file; selector text alone is not a unique block identity. */
  index: number;
  names: string[];
};

/** Walk top-level blocks, descending into at-rules so media-scoped overrides stay visible. */
function blocksOf(css: string): TokenBlock[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks: TokenBlock[] = [];
  const walk = (text: string, atRule?: string) => {
    let offset = 0;
    for (;;) {
      const open = text.indexOf('{', offset);
      if (open < 0) return;
      let depth = 0, close = open;
      for (; close < text.length; close++) {
        if (text[close] === '{') depth++;
        else if (text[close] === '}' && --depth === 0) break;
      }
      const prelude = text.slice(offset, open).trim(), body = text.slice(open + 1, close);
      if (prelude.startsWith('@')) walk(body, atRule ? `${atRule} ${prelude}` : prelude);
      else blocks.push({
        selector: prelude,
        ...(atRule ? { atRule } : {}),
        index: blocks.length,
        names: [...body.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map(declaration => declaration[1]),
      });
      offset = close + 1;
    }
  };
  walk(source);
  return blocks;
}

const blockLabel = (block: TokenBlock) => `${block.selector}${block.atRule ? ` in ${block.atRule}` : ''}#${block.index}`;

const tokenValue = (css: string, name: string) => {
  const match = css.match(new RegExp(`${name}\\s*:\\s*([^;]+);`));
  assert.ok(match, `token ${name} must be declared in tokens.css`);
  return match![1].trim();
};

const normalized = (value: string) => value.replace(/\s+/g, '').replace(/(^|[,(])0\./g, '$1.');

test('every var() reference in business CSS resolves to tokens.css, a local token, or a runtime variable', () => {
  const tokenNames = definitions(read(TOKENS_PATH));
  const localNames = new Set<string>();
  for (const path of BUSINESS_CSS) {
    for (const name of definitions(read(path))) {
      if (LOCAL_VARS.has(name)) localNames.add(name);
    }
  }

  const unresolved: string[] = [];
  for (const path of BUSINESS_CSS) {
    const css = read(path);
    for (const match of css.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
      const name = match[1];
      if (tokenNames.has(name) || localNames.has(name) || RUNTIME_VARS.has(name)) continue;
      unresolved.push(`${path}: ${name}`);
    }
  }

  assert.deepEqual(
    [...new Set(unresolved)].sort(),
    [],
    'business CSS must not reference undefined custom properties',
  );
});

test('motion tokens in CSS match the TS authoring source', () => {
  const css = read(TOKENS_PATH);
  const easeCases: Array<[string, readonly [number, number, number, number]]> = [
    ['--ease-pane', MOTION_EASE.pane],
    ['--ease-out', MOTION_EASE.out],
    ['--ease-pop', MOTION_EASE.pop],
  ];
  for (const [name, curve] of easeCases) {
    assert.equal(
      normalized(tokenValue(css, name)),
      normalized(cssEase(curve)),
      `${name} must equal cssEase(MOTION_EASE) for the same curve`,
    );
  }

  assert.equal(
    tokenValue(css, '--dur-pane'),
    `${MOTION_DURATION.pane * 1000}ms`,
    '--dur-pane must match MOTION_DURATION.pane',
  );
  assert.equal(
    tokenValue(css, '--dur-sheet'),
    `${MOTION_DURATION.sheet * 1000}ms`,
    '--dur-sheet must match MOTION_DURATION.sheet',
  );
  for (const [name, seconds] of [
    ['--dur-base', MOTION_DURATION.base],
    ['--dur-slow', MOTION_DURATION.slow],
    ['--dur-fast', MOTION_DURATION.fast],
  ] as const) {
    assert.equal(
      tokenValue(css, name),
      `${seconds * 1000}ms`,
      `${name} must match MOTION_DURATION for the same duration`,
    );
  }
});

const TOKEN_PREFIXES = 'color|radius|space|text|leading|row|shadow|ring|z|ease|dur|safe|font';
const CONVERSATION_SCOPE = ':where(.conversation, .cv-composer-area)';
/** The one deliberate exception: desktop-only font faces, scoped by breakpoint. */
const DESKTOP_MEDIA = '@media (min-width: 960px)';

test('design tokens are only declared in tokens.css', () => {
  const pattern = new RegExp(`--(?:${TOKEN_PREFIXES})-[a-zA-Z0-9-]+\\s*:`, 'g');
  const duplicated: string[] = [];
  for (const path of BUSINESS_CSS) {
    const css = read(path).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of css.matchAll(pattern)) {
      duplicated.push(`${path}: ${match[0].trim()}`);
    }
  }
  assert.deepEqual(
    duplicated,
    [],
    'token-prefixed custom properties must be declared only in src/ui/tokens.css',
  );

  const blocks = blocksOf(read(TOKENS_PATH));

  const rootBlocks = blocks.filter(block => block.selector === ':root' && !block.atRule);
  assert.equal(rootBlocks.length, 1, 'tokens.css must declare exactly one base :root block');
  assert.ok(rootBlocks[0].names.length > 0, 'the :root block must declare tokens');

  // Desktop font faces are the only token override allowed inside a media query.
  const desktopRoots = blocks.filter(block => block.selector === ':root' && block.atRule);
  assert.equal(desktopRoots.length, 1, 'only the desktop font switch may scope :root inside an at-rule');
  assert.equal(desktopRoots[0].atRule, DESKTOP_MEDIA, 'the scoped :root belongs to the desktop breakpoint');
  assert.ok(
    desktopRoots[0].names.length > 0 && desktopRoots[0].names.every(name => name.startsWith('--font-')),
    'a media-scoped :root may only switch font tokens',
  );

  // The conversation scope is a single block. Counting by block identity (not
  // by selector text) keeps a second same-selector block visible.
  const conversationBlocks = blocks.filter(block => block.selector === CONVERSATION_SCOPE);
  assert.equal(
    conversationBlocks.length,
    1,
    'tokens.css must declare exactly one conversation scope block',
  );

  // A duplicated name inside the same block silently overrides the earlier
  // value in every stylesheet; it is always a mistake.
  const duplicateInBlock: string[] = [];
  for (const block of blocks) {
    const seen = new Set<string>();
    for (const name of block.names) {
      if (seen.has(name)) duplicateInBlock.push(`${blockLabel(block)}: ${name}`);
      seen.add(name);
    }
  }
  assert.deepEqual(duplicateInBlock, [], 'a token block must not declare the same token twice');

  // The conversation scope must re-declare the whole text scale (see the
  // comment in tokens.css). Every other token stays defined exactly once,
  // in :root.
  const ownersByName = new Map<string, TokenBlock[]>();
  for (const block of blocks) {
    for (const name of block.names) {
      if (!ownersByName.has(name)) ownersByName.set(name, []);
      ownersByName.get(name)!.push(block);
    }
  }

  const disallowedReDeclarations: string[] = [];
  for (const [name, owners] of ownersByName) {
    if (owners.length < 2) continue;
    const known = owners.every(owner => owner === rootBlocks[0] || owner === conversationBlocks[0] || owner === desktopRoots[0]);
    const conversationOverride = owners.includes(conversationBlocks[0]) && name.startsWith('--text-');
    const fontOverride = owners.includes(desktopRoots[0]) && name.startsWith('--font-');
    // A base value plus exactly one deliberate override: the conversation text scale or the desktop fonts.
    if (known && owners.length === 2 && (conversationOverride || fontOverride)) continue;
    disallowedReDeclarations.push(`${name} (${owners.map(blockLabel).join(' + ')})`);
  }
  assert.deepEqual(
    disallowedReDeclarations,
    [],
    'only --text-* may be re-declared in the conversation scope, and --font-* in the desktop breakpoint',
  );
});

test('the conversation scope re-declares the complete text scale', () => {
  const blocks = blocksOf(read(TOKENS_PATH));
  const rootBlocks = blocks.filter(block => block.selector === ':root' && !block.atRule);
  assert.equal(rootBlocks.length, 1, 'tokens.css must declare exactly one base :root block');

  const conversationBlocks = blocks.filter(block => block.selector === CONVERSATION_SCOPE);
  assert.equal(
    conversationBlocks.length,
    1,
    'tokens.css must declare exactly one conversation scope block',
  );

  const rootTextTokens = rootBlocks[0].names.filter(name => name.startsWith('--text-')).sort();
  const conversationTextTokens = conversationBlocks[0].names
    .filter(name => name.startsWith('--text-'))
    .sort();

  assert.ok(rootTextTokens.length > 0, 'the :root block must declare text tokens');
  assert.deepEqual(
    conversationTextTokens,
    rootTextTokens,
    'the conversation scope must re-declare every --text-* token',
  );
});

/** WCAG 2.x relative luminance for an opaque #rrggbb colour. */
function luminance(hex: string): number {
  const value = hex.replace('#', '');
  const channels = [0, 2, 4].map(offset => Number.parseInt(value.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map(channel => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(foreground: string, background: string): number {
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

test('muted text tokens reach 4.5:1 on both paper surfaces and keep their order', () => {
  const css = read(TOKENS_PATH);
  const levels = ['--color-muted', '--color-muted-mid', '--color-muted-faint'].map(name => ({
    name,
    value: tokenValue(css, name),
  }));
  for (const { name, value } of levels) {
    for (const background of ['#fafaf7', '#ffffff']) {
      const ratio = contrast(value, background);
      assert.ok(ratio >= 4.5, `${name} (${value}) is ${ratio.toFixed(2)}:1 on ${background}, below 4.5:1`);
    }
  }
  // Strongest-to-faintest must stay monotonic, otherwise the three levels collapse.
  const ratios = levels.map(level => contrast(level.value, '#fafaf7'));
  assert.ok(ratios[0] > ratios[1] && ratios[1] > ratios[2], `levels must stay ordered: ${ratios.map(value => value.toFixed(2)).join(' > ')}`);
});
