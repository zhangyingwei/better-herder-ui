import test from 'node:test';
import assert from 'node:assert/strict';
import { cloneMermaidSvg, isMermaidLanguage, mermaidErrorText } from '../src/mermaid-render.js';

test('mermaid language matching is case-insensitive and ignores surrounding spaces', () => {
  assert.equal(isMermaidLanguage('mermaid'), true, 'lowercase mermaid matches');
  assert.equal(isMermaidLanguage('Mermaid'), true, 'mixed-case mermaid matches');
  assert.equal(isMermaidLanguage(' mermaid '), true, 'surrounding spaces are ignored');
  assert.equal(isMermaidLanguage('ts'), false, 'other languages stay code blocks');
  assert.equal(isMermaidLanguage(''), false, 'an empty language never matches');
});

test('mermaid error messages collapse to one bounded line', () => {
  assert.equal(mermaidErrorText(new Error('\u001b[31mParse error on line 2:\u001b[0m\nExpecting something')), '语法有误（第 2 行）', 'a parse error names its line in the interface language');
  assert.equal(mermaidErrorText(new Error('  ')), '图表语法有误', 'a blank error still explains itself');
  assert.equal(mermaidErrorText(new Error('Unknown diagram type\n  foo')), 'Unknown diagram type foo', 'other errors collapse whitespace to one line');
  const long = mermaidErrorText(new Error('x'.repeat(300)));
  assert.equal(long.length, 158, 'long errors are truncated to one bounded line');
  assert.ok(long.endsWith('…'), 'the truncation is marked');
  assert.equal(mermaidErrorText('plain string'), 'plain string', 'string errors are kept');
  assert.equal(mermaidErrorText(null), '图表语法有误', 'unknown errors fall back');
});

test('preview SVG copies receive a fresh id everywhere', () => {
  const svg = '<svg id="bh-mermaid-9"><style>#bh-mermaid-9 .node{}</style><g marker-end="url(#bh-mermaid-9_arrow)"></g></svg>';
  const copy = cloneMermaidSvg(svg);
  assert.notEqual(copy, svg, 'the preview copy differs from the source');
  assert.doesNotMatch(copy, /bh-mermaid-9/, 'the old id is fully replaced');
  assert.match(copy, /<svg id="bh-mermaid-\d+"/, 'the copy keeps an SVG id');
  assert.match(copy, /url\(#bh-mermaid-\d+_arrow\)/, 'references follow the new id');
  assert.equal(cloneMermaidSvg('<svg></svg>'), '<svg></svg>', 'an SVG without an id passes through');
});
