import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeCellMetrics,
  normalizeSelectionRange,
  parseMainToWorkerMessage,
} from '../src/terminal-worker/protocol.js';

const canvas = {} as OffscreenCanvas;

test('init parses with a transferred canvas and payload', () => {
  const message = parseMainToWorkerMessage({
    type: 'init',
    canvas,
    payload: { sessionId: 's', wsUrl: 'ws://x' },
  });
  assert.equal(message?.type, 'init', 'init is accepted at the boundary');
  assert.equal(message?.type === 'init' ? message.payload.sessionId : undefined, 's', 'the payload survives');
  assert.equal(message?.type === 'init' ? message.canvas : undefined, canvas, 'the OffscreenCanvas identity survives');
});

test('init without a canvas or payload is rejected', () => {
  assert.equal(parseMainToWorkerMessage({ type: 'init', payload: { sessionId: 's' } }), null, 'a missing canvas cannot be transferred');
  assert.equal(parseMainToWorkerMessage({ type: 'init', canvas }), null, 'a missing payload is invalid');
});

test('resize validates the surface, DPR and cell metrics', () => {
  const valid = parseMainToWorkerMessage({
    type: 'resize',
    surfaceSize: { width: 800, height: 600 },
    dpr: 2,
    cellMetrics: { width: 8.4, height: 16.8, baseline: 12 },
    proposal: { cols: 90, rows: 32 },
  });
  assert.equal(valid?.type, 'resize', 'a complete resize is accepted');
  assert.equal(valid?.type === 'resize' ? valid.proposal.cols : undefined, 90, 'the proposal rides resize');
  assert.equal(parseMainToWorkerMessage({
    type: 'resize',
    surfaceSize: { width: 800, height: 600 },
    dpr: 2,
    cellMetrics: { width: 0, height: 16, baseline: 12 },
    proposal: { cols: 90, rows: 32 },
  }), null, 'a zero cell width is rejected');
  assert.equal(parseMainToWorkerMessage({ type: 'resize', surfaceSize: { width: 1, height: 1 } }), null, 'partial resize is rejected');
});

test('scroll and scroll_sync preserve ids and optional coordinates', () => {
  const scroll = parseMainToWorkerMessage({ type: 'scroll', id: 4, lines: -3, column: 2, row: 9 });
  assert.deepEqual(scroll, { type: 'scroll', id: 4, lines: -3, column: 2, row: 9 }, 'scroll keeps its full shape');
  const bare = parseMainToWorkerMessage({ type: 'scroll', id: 5, lines: 2 });
  assert.deepEqual(bare, { type: 'scroll', id: 5, lines: 2 }, 'optional coordinates are omitted, not nulled');
  assert.deepEqual(parseMainToWorkerMessage({ type: 'scroll_sync', id: 6 }), { type: 'scroll_sync', id: 6 }, 'scroll_sync carries its id');
  assert.deepEqual(parseMainToWorkerMessage({ type: 'scroll_sync' }), { type: 'scroll_sync' }, 'scroll_sync works without an id');
  assert.equal(parseMainToWorkerMessage({ type: 'scroll', id: 1 }), null, 'scroll without lines is rejected');
  assert.equal(parseMainToWorkerMessage({ type: 'scroll', id: 0, lines: 1 }), null, 'scroll ids must be positive');
  assert.equal(parseMainToWorkerMessage({ type: 'scroll_sync', id: -1 }), null, 'scroll_sync rejects a negative id');
});

test('selection ranges normalise null and word units', () => {
  assert.deepEqual(parseMainToWorkerMessage({ type: 'selection_set', range: null }), { type: 'selection_set', range: null }, 'null clears the selection');
  const range = parseMainToWorkerMessage({
    type: 'selection_set',
    range: { anchor: { column: 1, row: 2 }, focus: { column: 4, row: 2 }, unit: 'word' },
  });
  assert.deepEqual(range, {
    type: 'selection_set',
    range: { anchor: { column: 1, row: 2 }, focus: { column: 4, row: 2 }, unit: 'word' },
  }, 'word selection keeps its unit');
  assert.equal(normalizeSelectionRange({ anchor: { column: 0, row: 0 }, focus: { column: 1, row: 1 } })?.unit, undefined, 'cell selection has no unit');
  assert.equal(normalizeSelectionRange({ anchor: { column: -1, row: 0 }, focus: { column: 1, row: 1 } }), undefined, 'negative columns are rejected');
});

test('selection_copy, link_query and hover_link parse typed ids', () => {
  assert.deepEqual(parseMainToWorkerMessage({ type: 'selection_copy', requestId: 3 }), { type: 'selection_copy', requestId: 3 }, 'copy requests keep their id');
  assert.deepEqual(parseMainToWorkerMessage({ type: 'link_query', requestId: 3, col: 2, row: 4 }), { type: 'link_query', requestId: 3, col: 2, row: 4 }, 'link queries keep coordinates');
  assert.deepEqual(parseMainToWorkerMessage({ type: 'hover_link', hyperlinkId: 1, range: null }), { type: 'hover_link', hyperlinkId: 1, range: null }, 'hover may clear its range');
  assert.equal(parseMainToWorkerMessage({ type: 'link_query', requestId: 3, col: -1, row: 4 }), null, 'negative link columns are rejected');
});

test('input, focus and dispose are discriminated by type', () => {
  assert.deepEqual(parseMainToWorkerMessage({ type: 'input', data: '\x03' }), { type: 'input', data: '\x03' }, 'input preserves control bytes');
  assert.deepEqual(parseMainToWorkerMessage({ type: 'focus', focused: false }), { type: 'focus', focused: false }, 'focus state is typed');
  assert.deepEqual(parseMainToWorkerMessage({ type: 'reconnect', wsUrl: 'ws://example/new' }), { type: 'reconnect', wsUrl: 'ws://example/new' }, 'reconnect carries a fresh WS URL');
  assert.equal(parseMainToWorkerMessage({ type: 'reconnect', wsUrl: '' }), null, 'reconnect rejects an empty WS URL');
  assert.deepEqual(parseMainToWorkerMessage({ type: 'dispose' }), { type: 'dispose' }, 'dispose needs no payload');
});

test('unknown or malformed messages do not reach the worker switch', () => {
  assert.equal(parseMainToWorkerMessage(null), null, 'null is not a message');
  assert.equal(parseMainToWorkerMessage('init'), null, 'a string is not a message');
  assert.equal(parseMainToWorkerMessage({ type: 'nope' }), null, 'an unknown type is ignored');
  assert.equal(parseMainToWorkerMessage({ type: 'input', data: 4 }), null, 'input data must be a string');
});

test('cell metrics reject degenerate measurements', () => {
  assert.deepEqual(normalizeCellMetrics({ width: 8, height: 16, baseline: 12 }), { width: 8, height: 16, baseline: 12 }, 'valid metrics pass');
  assert.equal(normalizeCellMetrics({ width: 8, height: 0, baseline: 12 }), undefined, 'zero height is invalid');
  assert.equal(normalizeCellMetrics({ width: 8, height: 16, baseline: -1 }), undefined, 'a negative baseline is invalid');
  assert.equal(normalizeCellMetrics(null), undefined, 'non-objects are invalid');
});
