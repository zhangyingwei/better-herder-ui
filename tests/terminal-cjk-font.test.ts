import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * The renderer draws through `CanvasRenderingContext2D` on the main thread and
 * through `OffscreenCanvasRenderingContext2D` inside the glyph rasterizer. Both
 * prototypes must apply the same MiSans weight calibration, and neither may
 * touch Latin cells or a phone stack without MiSans.
 */
class RecordingContext {
  font = '';
  calls: Array<{ text: string; font: string }> = [];
  fillText(text: string, _x: number, _y: number): void {
    this.calls.push({ text, font: this.font });
  }
}
class OffscreenRecordingContext extends RecordingContext {}

Object.defineProperty(globalThis, 'CanvasRenderingContext2D', { configurable: true, value: RecordingContext });
Object.defineProperty(globalThis, 'OffscreenCanvasRenderingContext2D', { configurable: true, value: OffscreenRecordingContext });

const { installTerminalCjkFont } = await import('../src/components/terminal-cjk-font.js');
installTerminalCjkFont();

function drawnFont(Context: typeof RecordingContext, font: string, text: string): { font: string; after: string } {
  const context = new Context();
  context.font = font;
  context.fillText(text, 0, 0);
  return { font: context.calls.at(-1)?.font ?? '', after: context.font };
}

const STACK = '14px "MiSans Terminal", "MiSans VF", "PingFang SC"';

test('CanvasRenderingContext2D calibrates normal and bold CJK cells', () => {
  assert.equal(
    drawnFont(RecordingContext, STACK, '中文').font,
    '14px "MiSans Terminal"',
    'CJK falls back to a single MiSans family at the calibrated normal weight',
  );
  assert.equal(
    drawnFont(RecordingContext, `bold ${STACK}`, '中文').font,
    '14px "MiSans Terminal Bold"',
    'the bold keyword maps to the 450 alias',
  );
  assert.equal(
    drawnFont(RecordingContext, `700 ${STACK}`, '中文').font,
    '14px "MiSans Terminal Bold"',
    'an explicit 700 weight maps to the 450 alias too',
  );
  assert.equal(
    drawnFont(RecordingContext, `600 ${STACK}`, '中文').font,
    '14px "MiSans Terminal Bold"',
    'weights 600-900 are bold for Canvas',
  );
  assert.equal(
    drawnFont(RecordingContext, `400 ${STACK}`, '中文').font,
    '14px "MiSans Terminal"',
    'the normal 400 weight is not treated as bold',
  );
});

test('Latin cells keep the original stack and weight', () => {
  assert.equal(
    drawnFont(RecordingContext, `700 ${STACK}`, 'ascii').font,
    `700 ${STACK}`,
    'Latin keeps the renderer stack instead of collapsing to MiSans',
  );
});

test('a phone stack without MiSans is untouched', () => {
  const phone = '14px "PingFang SC", sans-serif';
  assert.equal(drawnFont(RecordingContext, phone, '中文').font, phone, 'phones must keep the native face');
});

test('the patched font is restored after each draw', () => {
  const result = drawnFont(RecordingContext, `700 ${STACK}`, '中文');
  assert.equal(result.after, `700 ${STACK}`, 'fillText must not leak the calibrated font to the next cell');
});

test('OffscreenCanvasRenderingContext2D gets the same calibration', () => {
  assert.equal(
    drawnFont(OffscreenRecordingContext, STACK, '中文').font,
    '14px "MiSans Terminal"',
    'the offscreen glyph rasterizer must agree with the main-thread renderer',
  );
  assert.equal(
    drawnFont(OffscreenRecordingContext, `bold ${STACK}`, '中文').font,
    '14px "MiSans Terminal Bold"',
    'offscreen bold cells use the 450 alias',
  );
  const phone = '14px "PingFang SC"';
  assert.equal(drawnFont(OffscreenRecordingContext, phone, '中文').font, phone, 'offscreen phone stacks are untouched');
});
