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
test('phone conversation tabs stay 44pt tall and square, and only collapse when they overflow', () => {
  const rail = read('../src/components/session-rail.css');
  const tab = block(rail, '.conv-tab{');
  assert.match(tab, /height:\s*44px/, 'each conversation tab is 44 high');
  assert.match(tab, /width:\s*100px/, 'the plain layout gives every tab its title width');
  assert.match(tab, /border-radius:\s*0/, 'tabs keep square corners');
  assert.match(rail, /\.conv-tab\.is-active\{[^}]*width:168px/s, 'the current tab is wider');
  assert.match(rail, /\.conv-tab\.is-active\{[^}]*border-bottom-color:transparent/s, 'the current tab opens into the conversation instead of sitting on the baseline');
  assert.match(rail, /\.conversation-tabs\.is-compact \.conv-tab:not\(\.is-active\)\{[^}]*width:54px/s, 'only the overflow layout narrows the other tabs');
  assert.match(rail, /\.conversation-tabs\.is-compact \.conv-tab:not\(\.is-active\) \+ \.conv-tab:not\(\.is-active\)\{margin-left:-10px\}/, 'collapsed neighbours overlap by 10');
  assert.match(rail, /\.conv-tab\.is-active\{[^}]*inset 0 -2px 0 var\(--color-accent\)/s, 'the accent edge belongs to the active tab and grows with it');
  assert.match(rail, /\.conv-tab\{[^}]*transition:width 220ms/s, 'the active tab expands on a width transition instead of snapping');
  assert.match(rail, /\.conversation-tabs\.is-compact \.conv-tab\.is-active \.conv-tab-name\{[^}]*transition:opacity 90ms[^}]*130ms/s, 'the expanding title waits until the box can hold it');
  assert.match(rail, /\.conv-tab-name\{[^}]*white-space:nowrap/s, 'the title stays on one line so the width transition cannot reflow it');
  assert.match(rail, /\.conversation-tabs\.is-compact \.conv-tab:not\(\.is-active\) \.conv-tab-name\{[^}]*opacity:0/s, 'collapsed tabs hide the title at once instead of leaving clipped glyphs');
  assert.match(block(rail, '.conv-new{'), /height:\s*44px/, 'the fixed new-conversation action fills the strip');
  assert.match(block(rail, '.conv-new{'), /width:\s*44px/, 'the new-conversation action is 44 wide');
  assert.doesNotMatch(rail, /conv-pane-btn|pane-sheet/, 'the split entry moved to the topbar avatar stack');
});

test('the floating split switcher keeps 44pt targets and stops overlapping avatars', () => {
  const stack = read('../src/components/split-stack.css');
  const bar = block(stack, '.split-stack{');
  assert.match(bar, /position:\s*absolute/, 'the switcher floats over the conversation');
  assert.match(bar, /top:\s*10px/, 'it sits at the top-right of the content area');
  assert.match(bar, /right:\s*12px/, 'it sits at the top-right of the content area');
  assert.match(block(stack, '.split-avatar,.split-add{'), /height:\s*44px/, 'each avatar keeps a 44pt target');
  assert.match(block(stack, '.split-avatar,.split-add{'), /width:\s*40px/, 'the target stays wide enough to hit');
  assert.match(block(stack, '.split-avatar-face,.split-add-face{'), /width:\s*26px/, 'the visible face stays 26pt');
  assert.doesNotMatch(stack, /margin-left:-9px/, 'avatars no longer overlap');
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

test('the phone terminal back pill keeps its 24px face inside a 44px hit band', () => {
  const css = read('../src/components/terminal-pane.css');
  assert.match(css, /\.terminal-pane-back\{top:7px;left:10px;height:24px/, 'the visible pill stays 24 high');
  const band = block(css, '.terminal-pane-back::after{');
  assert.match(band, /height:\s*44px/, 'an invisible 44px band is the real touch target');
  assert.match(band, /left:\s*-8px;\s*right:\s*-8px/, 'the band widens the pill horizontally too');
});
