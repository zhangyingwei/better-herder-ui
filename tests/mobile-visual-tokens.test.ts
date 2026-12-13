import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');

test('the phone file preview uses warm paper neutrals, not iOS cold greys', () => {
  const css = read('src/components/file-viewer.css');
  for (const cold of ['#6c6c70', '#f0f0f2', '#e9e9eb', '#fafafa', '#f2f2f0', '--color-ios-label', '--color-ios-fill', '--color-ios-line']) {
    assert.equal(css.includes(cold), false, `${cold} must not survive in the phone preview`);
  }
  assert.match(css, /\.modal-wide \.file-viewer-header \{[^}]*border-bottom: \.5px solid var\(--color-line\)/s, 'the phone nav keeps a 0.5px warm hairline');
  assert.match(css, /\.modal-wide \.file-viewer-header \{[^}]*backdrop-filter: blur\(18px\)/s, 'the phone nav keeps its frosted material');
});

test('markdown tables keep a rounded frame, a warm header and horizontal rules only', () => {
  const css = read('src/components/file-viewer.css');
  const table = css.slice(css.indexOf('.file-viewer-markdown table {'), css.indexOf('}', css.indexOf('.file-viewer-markdown table {')));
  assert.match(table, /border-radius: var\(--radius-md\)/, 'the table gets one rounded outer frame');
  assert.match(table, /border: 1px solid var\(--color-line\)/, 'the frame is a single warm hairline');
  const cells = css.slice(css.indexOf('.file-viewer-markdown :is(td, th) {'), css.indexOf('}', css.indexOf('.file-viewer-markdown :is(td, th) {')));
  assert.match(cells, /border: 0;/, 'cells drop the vertical grid');
  assert.match(cells, /border-bottom: 1px solid var\(--color-line\)/, 'rows keep only a horizontal rule');
  assert.match(css, /\.file-viewer-markdown thead th \{[^}]*background: #f7f6ef/s, 'the header sits on a light warm ground');
});

test('diff rows gain a 3px side band without changing their height', () => {
  const css = read('src/components/file-viewer.css');
  assert.match(css, /\.file-viewer-diff-line\.is-added \{[^}]*box-shadow: inset 3px 0 0 #7fa584/s);
  assert.match(css, /\.file-viewer-diff-line\.is-removed \{[^}]*box-shadow: inset 3px 0 0 #c98a7e/s);
  assert.match(css, /\.file-viewer-markdown blockquote \{[^}]*background: #f7f6ef/s, 'quotes get a faint warm ground');
});

test('split-stack copy follows the text-scale tokens', () => {
  const css = read('src/components/split-stack.css');
  assert.doesNotMatch(css, /font-size:\s*\d/, 'no hard-coded pixel font size may bypass the text setting');
  assert.match(css, /\.pane-sheet-add-copy b\s*\{[^}]*font-size:\s*var\(--text-2xl\)/s);
});

test('the phone empty state uses warm ink and muted grey', () => {
  const css = read('src/ui/primitives/state-view.css');
  const mobile = css.slice(css.lastIndexOf('@media (max-width: 959px)'));
  assert.match(mobile, /\.ui-state\.is-panel \.ui-state-copy strong \{ color: var\(--color-ink\)/);
  assert.match(mobile, /\.ui-state\.is-panel \.ui-state-detail \{[^}]*color: var\(--color-muted-mid\)/s);
});
