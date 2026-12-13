import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');

/** These surfaces must degrade to a static, still-readable state under the OS setting. */
const ANIMATED = [
  'src/components/startup.css',
  'src/components/status-mark.css',
  'src/components/background-tasks.css',
  'src/components/notices.css',
  'src/components/pwa-prompts.css',
  'src/components/download.css',
  'src/components/settings.css',
];

test('every looping surface stops under prefers-reduced-motion', () => {
  for (const path of ANIMATED) {
    const css = read(path);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/, `${path} needs a reduced-motion block`);
    const block = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
    assert.match(block, /(?:animation|transition): none/, `${path} must stop its motion, not merely slow it`);
  }
});

test('the startup screen keeps its wordmark and waveform visible when motion stops', () => {
  const css = read('src/components/startup.css');
  const block = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(block, /\.startup\.startup-loading \.wordmark \{ opacity: 1; \}/, 'the wordmark must not freeze half-faded');
  assert.match(block, /\.startup-wave i \{ opacity: \.55;/, 'the waveform keeps a recognisable static shape');
});

test('status and background-task marks keep a static state instead of disappearing', () => {
  for (const path of ['src/components/status-mark.css', 'src/components/background-tasks.css']) {
    const css = read(path);
    const block = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
    assert.match(block, /animation: none/, `${path} must stop its loops`);
    assert.doesNotMatch(block, /display:\s*none|opacity:\s*0;/, `${path} must not hide the state indicator`);
  }
});
