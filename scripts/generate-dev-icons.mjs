#!/usr/bin/env node
/**
 * Regenerates the development-environment icon set in `public/dev/`.
 *
 * The development server still serves the normal goat icon for production; only
 * the manifest that a dev origin advertises points here. Keeping this as a
 * script means the badge can be re-rendered from `public/icon-512.png` whenever
 * the artwork changes instead of checking in hand-edited copies.
 *
 *   node scripts/generate-dev-icons.mjs
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const outDir = join(root, 'public', 'dev');
const regular = await readFile(join(root, 'public', 'icon-512.png'));
const maskable = await readFile(join(root, 'public', 'icon-maskable-512.png'));

// Designed with Codex: an amber rounded rectangle carrying a dark terminal
// prompt. The glyph keeps its shape at 60pt, while the amber block alone is
// enough to tell the dev build apart from the production goat.
//
// Maskable icons may be cropped to a circle of 80% of the canvas, so their
// badge must stay inside that safe circle. Icons that the OS masks itself
// (iOS touch icon, Android "any") put the badge closer to the corner, where it
// reads as a badge instead of sitting on the goat's face.
const SAFE_BADGE = { x: 532, y: 580 };
const CORNER_BADGE = { x: 632, y: 696 };

function badgeSvg({ x, y }) {
  return `
<svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
  <rect x="${x}" y="${y}" width="272" height="208" rx="48" fill="#173F33"/>
  <rect x="${x + 12}" y="${y + 12}" width="248" height="184" rx="36" fill="#F2C66D"/>
  <path d="M${x + 58} ${y + 62} L${x + 96} ${y + 100} L${x + 58} ${y + 138} M${x + 128} ${y + 138} H${x + 210}"
        fill="none" stroke="#173F33" stroke-width="24"
        stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
}

function dataUrl(buffer) {
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

/** Renders one square icon at its final pixel size; no downscaling artefacts. */
async function render(browser, { size, base, opaque, badge }) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html>
    <style>
      html, body { margin: 0; width: ${size}px; height: ${size}px; background: transparent; }
      img, svg { position: absolute; inset: 0; width: ${size}px; height: ${size}px; display: block; }
    </style>
    <img src="${dataUrl(base)}" alt="">
    ${badgeSvg(badge)}`);
  const png = await page.screenshot({ omitBackground: !opaque });
  await page.close();
  return png;
}

/** ICO with PNG payloads; every current browser and Windows reads this form. */
function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  for (const { size, data } of images) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += data.length;
  }
  return Buffer.concat([header, ...entries, ...images.map(image => image.data)]);
}

await mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
try {
  const targets = [
    { name: 'icon-192.png', size: 192, base: regular, opaque: false, badge: CORNER_BADGE },
    { name: 'icon-512.png', size: 512, base: regular, opaque: false, badge: CORNER_BADGE },
    { name: 'favicon.png', size: 256, base: regular, opaque: false, badge: CORNER_BADGE },
    // iOS draws its own mask, so the touch icon is the full-bleed square; that
    // mask is a rounded square, not the maskable circle, so a corner badge is safe.
    { name: 'apple-touch-icon.png', size: 180, base: maskable, opaque: true, badge: CORNER_BADGE },
    { name: 'icon-maskable-512.png', size: 512, base: maskable, opaque: true, badge: SAFE_BADGE },
  ];
  for (const target of targets) {
    const png = await render(browser, target);
    await writeFile(join(outDir, target.name), png);
  }
  const icoImages = [];
  for (const size of [16, 32, 48]) {
    icoImages.push({ size, data: await render(browser, { size, base: regular, opaque: false, badge: CORNER_BADGE }) });
  }
  await writeFile(join(outDir, 'favicon.ico'), buildIco(icoImages));
} finally {
  await browser.close();
}
console.log(`Better Herdr: 已生成研发图标 ${outDir}`);
