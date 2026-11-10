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
test('phone conversation tabs and fixed strip actions are 44pt or taller', () => {
  const rail = read('../src/components/session-rail.css');
  assert.match(block(rail, '.conv-tab{'), /height:\s*48px/, 'each conversation tab is 48 high');
  assert.match(block(rail, '.conv-pane-btn,.conv-new'), /height:\s*48px/, 'the fixed strip actions fill the 48px strip');
  assert.match(block(rail, '.conv-pane-btn{'), /width:\s*46px/, 'the split button is 46 wide');
  assert.match(block(rail, '.conv-new{'), /width:\s*44px/, 'the new-conversation button is 44 wide');
  assert.doesNotMatch(rail, /\.rail-card-title|\.pane-stack|\.pane-add/, 'the card rail targets are gone');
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
