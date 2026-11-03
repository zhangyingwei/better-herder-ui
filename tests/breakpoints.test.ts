import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DESKTOP_MIN_WIDTH,
  DESKTOP_QUERY,
  DISPLAY_MODE_QUERY,
  MOBILE_MAX_WIDTH,
  MOBILE_QUERY,
  isMobileNow,
} from '../src/breakpoints.js';
import { MOBILE_QUERY as MODAL_MOBILE_QUERY } from '../src/modal.js';

/** Evaluate the two query shapes this project allows, the way a browser would. */
function matchesAt(query: string, width: number): boolean {
  const max = /^\(max-width: (\d+)px\)$/.exec(query);
  if (max) return width <= Number(max[1]);
  const min = /^\(min-width: (\d+)px\)$/.exec(query);
  if (min) return width >= Number(min[1]);
  throw new Error(`unexpected media query: ${query}`);
}

test('breakpoint constants carry the agreed numbers and query strings', () => {
  assert.equal(MOBILE_MAX_WIDTH, 959, 'phone width ceiling must stay 959');
  assert.equal(DESKTOP_MIN_WIDTH, 960, 'desktop width floor must stay 960');
  assert.equal(MOBILE_QUERY, '(max-width: 959px)', 'phone query must be spelled from MOBILE_MAX_WIDTH');
  assert.equal(DESKTOP_QUERY, '(min-width: 960px)', 'desktop query must be spelled from DESKTOP_MIN_WIDTH');
  assert.equal(DISPLAY_MODE_QUERY, '(display-mode: standalone)', 'standalone query must have one spelling');
  assert.equal(MOBILE_MAX_WIDTH + 1, DESKTOP_MIN_WIDTH, 'the two breakpoints must touch without a gap');
});

test('phone and desktop queries meet at the 959/960 boundary', () => {
  assert.equal(matchesAt(MOBILE_QUERY, 959), true, '959 belongs to the phone layout');
  assert.equal(matchesAt(DESKTOP_QUERY, 959), false, '959 is not desktop');
  assert.equal(matchesAt(MOBILE_QUERY, 960), false, '960 is not the phone layout');
  assert.equal(matchesAt(DESKTOP_QUERY, 960), true, '960 belongs to the desktop layout');
  assert.equal(matchesAt(MOBILE_QUERY, 320), true, 'narrow phones are mobile');
  assert.equal(matchesAt(DESKTOP_QUERY, 320), false, 'narrow phones are not desktop');
  assert.equal(matchesAt(MOBILE_QUERY, 1440), false, 'wide screens are not mobile');
  assert.equal(matchesAt(DESKTOP_QUERY, 1440), true, 'wide screens are desktop');
});

test('modal re-exports the same phone query instead of its own copy', () => {
  assert.equal(MODAL_MOBILE_QUERY, MOBILE_QUERY, 'modal.ts must re-export the shared phone query');
});

test('isMobileNow reads the phone query from a mocked window', () => {
  const globals = globalThis as { window?: unknown };
  const original = globals.window;
  const asked: string[] = [];
  try {
    delete globals.window;
    assert.equal(isMobileNow(), false, 'no window means not mobile, matching the old SSR guard');

    let width = 959;
    globals.window = { matchMedia: (query: string) => { asked.push(query); return { matches: matchesAt(query, width) }; } };
    assert.equal(isMobileNow(), true, 'a 959px viewport is mobile');

    width = 960;
    assert.equal(isMobileNow(), false, 'a 960px viewport is desktop');

    width = 1280;
    assert.equal(isMobileNow(), false, 'a wide viewport is desktop');

    assert.deepEqual([...new Set(asked)], [MOBILE_QUERY], 'isMobileNow must ask exactly the shared phone query');
  } finally {
    if (original === undefined) delete globals.window;
    else globals.window = original;
  }
});

test('no source file spells the breakpoint again outside the fact source', () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) { walk(path); continue; }
      if (!name.endsWith('.ts') && !name.endsWith('.tsx')) continue;
      if (path === join(src, 'breakpoints.ts') || path === join(src, 'modal.ts')) continue;
      const text = readFileSync(path, 'utf8');
      if (/['"`]\(max-width: 959px\)['"`]|['"`]\(display-mode: standalone\)['"`]|innerWidth\s*<\s*960/.test(text)) {
        offenders.push(path.slice(src.length));
      }
    }
  };
  walk(src);
  assert.deepEqual(offenders, [], 'only breakpoints.ts may spell the breakpoint or standalone query');
});
