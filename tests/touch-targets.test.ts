import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

/** The first rule block whose selector starts the given text; formatting-tolerant enough for these files. */
function block(css: string, selector: string): string {
  const at = css.indexOf(selector);
  assert.notEqual(at, -1, `${selector} must exist`);
  const start = css.indexOf('{', at);
  const end = css.indexOf('}', start);
  assert.ok(start > at && end > start, `${selector} must have a rule block`);
  return css.slice(start + 1, end);
}

/**
 * These are the targets the verifier measured below 44pt. Their visual size
 * stays small; the boxes around them grow so a finger can hit them.
 */
test('phone rail title, facepile and split + are at least 44pt', () => {
  const rail = read('../src/components/session-rail.css');
  assert.match(block(rail, '.rail-card-title'), /min-height:\s*44px/, 'the conversation title hit area is 44 high');
  const stack = block(rail, '.pane-stack');
  assert.match(stack, /min-height:\s*44px/, 'the facepile hit area is 44 high');
  assert.match(stack, /min-width:\s*44px/, 'the facepile hit area is 44 wide');
  const add = block(rail, '.pane-add');
  assert.match(add, /width:\s*44px/);
  assert.match(add, /height:\s*44px/);
});

test('session actions and topbar buttons are 44pt on touch layouts', () => {
  const styles = read('../src/styles.css');
  assert.match(styles, /\.sidebar \.session-add,\.sidebar \.session-more\{width:44px;height:44px/, 'phone session actions are 44 wide');
  assert.match(styles, /\.topbar \.icon-button\{width:44px;height:44px\}/, 'phone topbar icon buttons are 44');
  const coarseAt = styles.lastIndexOf('@media (min-width:960px) and (hover:none)');
  assert.notEqual(coarseAt, -1, 'the touch-desktop media block exists');
  let depth = 0, end = coarseAt;
  for (let index = styles.indexOf('{', coarseAt); index < styles.length; index++) {
    if (styles[index] === '{') depth++;
    else if (styles[index] === '}' && --depth === 0) { end = index; break; }
  }
  const rule = styles.slice(coarseAt, end + 1);
  assert.match(rule, /\.session-add,\.session-more\{opacity:1;width:44px;height:44px\}/, 'iPad landscape session actions are 44');
  assert.match(rule, /\.topbar \.icon-button\{width:44px;height:44px\}/, 'iPad landscape topbar buttons are 44');
});
