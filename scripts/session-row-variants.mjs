// Design study: three layouts for the desktop session rows, rendered on the live workbench.
// Run with: node scripts/session-row-variants.mjs
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'screenshots', 'session-rows-two-line');
mkdirSync(outDir, { recursive: true });
const token = readFileSync(join(root, '.better-herdr', 'access-token'), 'utf8').trim();
const base = 'http://127.0.0.1:5173';

// A — macOS Mail: title + right-aligned time on line 1, branch alone on line 2.
const styleA = `
@media(min-width:960px){
  .panel-row{padding:7px 9px 7px 10px;gap:9px}
  .panel-text{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:8px;row-gap:1px;min-width:0;flex:1}
  .panel-title-line{grid-column:1;grid-row:1;display:flex;align-items:center;gap:6px;min-width:0}
  .panel-title-line .panel-name{line-height:1.4}
  .panel-item.selected .panel-name{font-weight:500}
  .panel-meta{display:contents}
  .panel-meta .panel-branch{grid-column:1;grid-row:2;display:flex;align-items:center;gap:4px;flex:initial;max-width:none;padding:0;background:none;color:#8c8c82;font-family:var(--mono);font-size:calc(10.5px * var(--ui-text-scale));letter-spacing:-.2px;line-height:1.45}
  .panel-meta .panel-time,.panel-meta .running-label{grid-column:2;grid-row:1;justify-self:end;font-size:calc(10.5px * var(--ui-text-scale));font-variant-numeric:tabular-nums;line-height:1.4}
}`;

// B — Finder quiet: title on line 1; branch · time inline on line 2, both secondary.
const styleB = `
@media(min-width:960px){
  .panel-row{padding:6px 9px 6px 10px;gap:9px}
  .panel-text{gap:1px}
  .panel-title-line .panel-name{line-height:1.4}
  .panel-item.selected .panel-name{font-weight:500}
  .panel-meta{justify-content:flex-start;gap:0;line-height:1.45}
  .panel-meta .panel-branch{flex:0 1 auto;max-width:72%;padding:0;background:none;color:#8e8e84;font-family:inherit;font-size:calc(11px * var(--ui-text-scale));letter-spacing:0}
  .panel-branch + .panel-time::before,.panel-branch + .running-label::before{content:'·';margin:0 5px;color:#bcbcb0}
  .panel-meta .panel-time,.panel-meta .running-label{font-size:calc(11px * var(--ui-text-scale));color:#a1a197;font-variant-numeric:tabular-nums}
}`;

// C — Tidy two-column metadata: branch left, time right, no mono, tertiary time.
const styleC = `
@media(min-width:960px){
  .panel-row{padding:6px 9px 6px 10px;gap:9px}
  .panel-text{gap:2px}
  .panel-title-line .panel-name{line-height:1.4}
  .panel-item.selected .panel-name{font-weight:500}
  .panel-meta{justify-content:space-between;gap:10px;line-height:1.4}
  .panel-meta .panel-branch{flex:1 1 auto;min-width:0;max-width:none;padding:0;background:none;color:#8f8f85;font-family:inherit;font-size:calc(10.5px * var(--ui-text-scale));letter-spacing:0}
  .panel-meta .panel-time,.panel-meta .running-label{font-size:calc(10.5px * var(--ui-text-scale));font-variant-numeric:tabular-nums}
}`;

const browser = await chromium.launch({ headless: true });
const errors = [];
try {
  async function shot(name, css) {
    const page = await browser.newPage({ viewport: { width: 1180, height: 760 }, deviceScaleFactor: 2 });
    page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
    await page.addInitScript(value => localStorage.setItem('better-herdr-token', value), token);
    await page.route('**/api/state', async route => {
      const response = await route.fetch();
      const body = await response.json();
      const branches = ['feat/session-rows-two-line', 'main', 'fix/streaming-render', null];
      (body.panels ?? []).forEach((panel, index) => {
        panel.branch = branches[index % branches.length];
        panel.title = index % 2 === 0 ? panel.title : `${panel.title} 一段比较长的会话标题用来验证两行布局的截断`;
      });
      await route.fulfill({ status: response.status(), contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.locator('.topbar h1').waitFor({ timeout: 20000 });
    await page.addStyleTag({ content: css || '/* live styles */' });
    await page.waitForTimeout(500);
    // The sidebar region, at 2x for typography review.
    await page.screenshot({ path: join(outDir, `${name}.png`), clip: { x: 0, y: 0, width: 300, height: 650 } });
    await page.close();
  }

  await shot('variant-a-mail', styleA);
  await shot('variant-b-finder', styleB);
  await shot('variant-c-columns', styleC);
  await shot('final-sidebar', '');
  console.log('shots:', outDir);
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
} finally {
  await browser.close();
}
