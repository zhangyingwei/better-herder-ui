import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const filename = fileURLToPath(new URL('../src/ui/primitives/popover.tsx', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({
    entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', external: ['react', 'react/jsx-runtime', 'react-dom', 'motion/react'], loader: { '.css': 'empty' },
  });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

const viewport = { width: 1000, height: 800 };
const place = (overrides: Record<string, unknown> = {}) => {
  assert.equal(typeof compiled.exports.placePopover, 'function', 'placePopover must be exported from popover');
  return compiled.exports.placePopover({
    trigger: { top: 100, bottom: 140, left: 200, right: 300, width: 100, height: 40 },
    viewport,
    width: 280,
    ...overrides,
  });
};

test('starts below the trigger when there is room', () => {
  const position = place();
  assert.equal(position.side, 'below', 'default placement is below');
  assert.equal(position.top, 148, 'top = trigger bottom + default 8px gap');
  assert.equal(position.left, 200, 'start alignment keeps the trigger left edge');
  assert.equal(position.width, 280, 'the requested width is kept');
});

test('flips above when less than 320px remains below', () => {
  const position = place({ trigger: { top: 660, bottom: 700, left: 200, right: 300, width: 100, height: 40 } });
  assert.equal(position.side, 'above', 'a trigger near the bottom flips the layer up');
  assert.equal(position.bottom, 148, 'bottom = viewport height - trigger top + gap');
  assert.equal(position.top, undefined, 'above placement does not set top');
});

test('explicit placement wins over the space check', () => {
  assert.equal(place({ placement: 'above' }).side, 'above', 'placement=above is honoured');
  assert.equal(place({ placement: 'below', trigger: { top: 700, bottom: 760, left: 10, width: 10 } }).side, 'below', 'placement=below is honoured');
});

test('start alignment clamps to the 12px gutters', () => {
  assert.equal(place({ trigger: { top: 10, bottom: 50, left: 0, width: 10 } }).left, 12, 'a trigger at the left edge keeps a 12px gutter');
  assert.equal(place({ trigger: { top: 10, bottom: 50, left: 900, width: 90 } }).left, 708, 'a trigger at the right edge clamps so the layer stays inside');
});

test('end alignment anchors the right edge and clamps it', () => {
  const nearRight = place({ align: 'end', trigger: { top: 10, bottom: 50, right: 980, left: 900, width: 80 } });
  assert.equal(nearRight.right, 20, 'end alignment uses the viewport-to-trigger right distance');
  assert.equal(nearRight.left, undefined, 'end alignment does not also set left');
  const overflow = place({ align: 'end', trigger: { top: 10, bottom: 50, right: 120, left: 20, width: 100 } });
  assert.equal(overflow.right, 708, 'end alignment clamps to the maximum usable width');
});

test('width never exceeds the viewport minus both gutters', () => {
  const position = place({ viewport: { width: 300, height: 800 }, trigger: { top: 10, bottom: 50, left: 0, width: 10 } });
  assert.equal(position.width, 276, 'width clamps to viewport - 24');
});

test('flips above when the measured layer is taller than the space below', () => {
  const trigger = { top: 400, bottom: 440, left: 200, right: 300, width: 100, height: 40 };
  assert.equal(place({ trigger }).side, 'below', 'a 320px minSpace is satisfied below');
  const measured = place({ trigger, height: 360 });
  assert.equal(measured.side, 'above', 'the actual menu height decides the side');
  assert.equal(measured.bottom, 408, 'above placement still anchors by the bottom edge');
  assert.equal(measured.maxHeight, undefined, '380px above is enough for a 360px menu');
});

test('caps a layer that fits neither side and scrolls it', () => {
  const trigger = { top: 150, bottom: 190, left: 200, right: 300, width: 100, height: 40 };
  const position = place({ trigger, height: 260, viewport: { width: 1000, height: 400 } });
  assert.equal(position.side, 'above', 'the bigger upper room wins when nothing fits');
  assert.equal(position.maxHeight, 130, 'maxHeight is the usable room above');
  const forcedBelow = place({ trigger, height: 260, viewport: { width: 1000, height: 400 }, placement: 'below' });
  assert.equal(forcedBelow.maxHeight, 190, 'an explicit side is capped instead of flipped');
});

test('custom gap and minSpace are honoured', () => {
  const position = place({
    gap: 20,
    minSpace: 100,
    trigger: { top: 600, bottom: 640, left: 200, right: 300, width: 100, height: 40 },
  });
  // 800 - 640 - 20 - 12 = 128 >= 100, so it still opens below.
  assert.equal(position.side, 'below', 'a smaller minSpace keeps the layer below');
  assert.equal(position.top, 660, 'the custom gap is applied');
});

test('a DOMRect-like trigger without bottom/right derives them', () => {
  const position = place({ trigger: { top: 100, left: 200, width: 100, height: 40 } });
  assert.equal(position.top, 148, 'bottom is derived from top + height');
  assert.equal(position.left, 200, 'left alignment still works');
});

test('desktop popover is a non-modal floating surface hidden until measured', () => {
  const html = renderToStaticMarkup(createElement(compiled.exports.Popover, {
    open: true,
    title: '模型',
    onClose: () => {},
    portal: false,
    mobile: false,
    anchor: { top: 100, bottom: 140, left: 200, width: 100, height: 40 },
  }, createElement('div', null, '选项')));
  assert.match(html, /class="ui-overlay ui-overlay--popover"/, 'desktop popovers use the popover class');
  assert.equal(html.includes('aria-modal'), false, 'desktop popovers are not modal');
  assert.match(html, /visibility:hidden/, 'the layer stays hidden until the layout effect measures it');
  assert.match(html, /aria-label="关闭对话框"/, 'desktop popovers have a close X');
});

test('caller style merges with the positioning style', () => {
  const html = renderToStaticMarkup(createElement(compiled.exports.Popover, {
    open: true,
    title: '模型',
    onClose: () => {},
    portal: false,
    mobile: false,
    anchor: { top: 100, bottom: 140, left: 200, width: 100, height: 40 },
    style: { minWidth: 210, visibility: 'visible', borderRadius: 3 },
  }, createElement('div', null, '选项')));
  assert.match(html, /min-width:210px/, 'caller style reaches the surface');
  assert.match(html, /border-radius:3px/, 'non-positional caller styles are kept');
  assert.match(html, /visibility:hidden/, 'the pre-measurement hidden state wins over caller visibility');
});

test('explicit positioning handed to calling code survives SSR untouched', () => {
  // The popover style prop is merged, not replaced: positioning (top/left) is
  // injected by the layout effect, so SSR only proves the caller extras land.
  const html = renderToStaticMarkup(createElement(compiled.exports.Popover, {
    open: true,
    title: '模型',
    onClose: () => {},
    portal: false,
    mobile: false,
    anchor: null,
    style: { top: 40, left: 30, width: 260 },
  }, createElement('div', null, '选项')));
  assert.match(html, /top:40px/, 'caller positioning style is present before measurement');
  assert.match(html, /left:30px/, 'caller left style is present before measurement');
  assert.match(html, /width:260px/, 'caller width style is present before measurement');
  assert.match(html, /visibility:hidden/, 'the layer stays hidden while unmeasured');
});

test('phone popover resolves to a sheet instead of a floating layer', () => {
  const html = renderToStaticMarkup(createElement(compiled.exports.Popover, {
    open: true,
    title: '模型',
    onClose: () => {},
    portal: false,
    mobile: true,
    anchor: { top: 100, bottom: 140, left: 200, width: 100, height: 40 },
  }, createElement('div', null, '选项')));
  assert.match(html, /class="ui-overlay ui-overlay--sheet"/, 'phone popovers use the sheet class');
  assert.equal(html.includes('ui-overlay--popover'), false, 'no floating class on phones');
  assert.match(html, /aria-modal="true"/, 'the phone sheet is modal');
  assert.match(html, />完成</, 'the phone sheet shows Done');
});
