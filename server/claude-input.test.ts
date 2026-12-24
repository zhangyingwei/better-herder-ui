import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CLAUDE_INPUT_PREVIEW_CHARS,
  normalizeClaudeInput,
  parseClaudeInput,
  pastePlaceholder,
  previewClaudeInput,
  sameClaudeInput,
  type ClaudeInputState,
} from './claude-input.js';

/**
 * A frame as `herdr agent read --source visible --format ansi` draws it: a synthetic transcript
 * row, the box between Claude Code's two rules, and its mode line below. Real SGR sequences, not
 * text that looks like ANSI.
 */
const RULE = '\u001b[0m\u001b[38;2;136;136;136m' + '─'.repeat(60) + '\u001b[0m';
const FOOTER = '  \u001b[0m\u001b[38;2;255;107;128m⏵⏵ bypass permissions on\u001b[0m\u001b[38;2;153;153;153m (shift+tab to cycle)\u001b[0m';
const frame = (box: string | string[], footer = FOOTER): string => [
  '\u001b[0m\u001b[38;2;255;255;255m● \u001b[0m合成输出，不是真实对话。',
  '',
  '\u001b[0m\u001b[38;2;153;153;153m✻ Cooked for 1s · done 12:00 PM\u001b[0m',
  RULE,
  ...(Array.isArray(box) ? box : [box]),
  RULE,
  footer,
].join('\r\n');

/** A frame drawn with no color at all, as Claude Code does under NO_COLOR. */
const plainFrame = (box: string[]): string => ['', '─'.repeat(60), ...box, '─'.repeat(60), '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\r\n');

/** The NBSP Claude Code writes after the prompt (and inside padded rows). */
const NBSP = String.fromCharCode(0xa0);

test('an empty box is empty, whether the prompt is bare or followed by a NBSP', () => {
  assert.deepEqual(parseClaudeInput(frame('❯')), { kind: 'empty' });
  assert.deepEqual(parseClaudeInput(frame(`❯${NBSP}`)), { kind: 'empty' });
  assert.deepEqual(parseClaudeInput(frame('❯   ')), { kind: 'empty' });
  // Claude's own drawn cursor over the blank after the prompt is not content
  assert.deepEqual(parseClaudeInput(frame('❯ \u001b[7m \u001b[27m')), { kind: 'empty' });
});

test("a box holding only Claude's IDE pill is empty", () => {
  assert.deepEqual(parseClaudeInput(frame('❯ [⧉ 3 lines selected] ')), { kind: 'empty' });
  assert.deepEqual(parseClaudeInput(frame(`❯${NBSP}[⧉ In src/foo.ts]`)), { kind: 'empty' });
});

test('dim text in the empty box is a suggestion, never a draft or content', () => {
  const state = parseClaudeInput(frame('❯ \u001b[2mrun the tests\u001b[0m'));
  assert.deepEqual(state, { kind: 'suggestion', suggestion: 'run the tests' });
  assert.equal('content' in state, false, 'the suggestion must not be readable as content');
  // dim set in the same sequence as a 256-color foreground
  assert.deepEqual(parseClaudeInput(frame('❯ \u001b[2;38;5;8mrun the tests again\u001b[0m')), { kind: 'suggestion', suggestion: 'run the tests again' });
  // NBSP right after the prompt, as Claude draws it in some versions
  assert.deepEqual(parseClaudeInput(frame(`❯${NBSP}\u001b[0m\u001b[2m아직 진행중이야?\u001b[0m`)), { kind: 'suggestion', suggestion: '아직 진행중이야?' });
});

test('a suggestion wrapped over two rows is still a suggestion', () => {
  const screen = frame(['❯ \u001b[2mfirst grey row\u001b[0m', '  \u001b[2msecond grey row\u001b[0m']);
  assert.deepEqual(parseClaudeInput(screen), { kind: 'suggestion', suggestion: 'first grey row second grey row' });
});

test("Claude's inverse cursor on the first grey character is not a draft", () => {
  assert.deepEqual(parseClaudeInput(frame('❯ \u001b[7mr\u001b[27m\u001b[2mun the tests\u001b[22m')), { kind: 'suggestion', suggestion: 'run the tests' });
});

test("Claude's new-session tip is not a draft, with or without colors", () => {
  assert.deepEqual(parseClaudeInput(frame('❯ \u001b[2mTry "how does <filepath> work?"\u001b[0m')), { kind: 'empty' });
  assert.deepEqual(parseClaudeInput(plainFrame(['❯ Try "how does <filepath> work?"'])), { kind: 'empty' });
  // the same words under the colorless cursor Claude draws itself
  assert.deepEqual(parseClaudeInput(plainFrame(['❯ \u001b[7mT\u001b[27mry "how does <filepath> work?"'])), { kind: 'empty' });
});

test('a truecolor foreground is not dim: its 2 is the color mode, so the row is typed', () => {
  assert.deepEqual(parseClaudeInput(frame('❯ \u001b[38;2;255;255;255mnot a suggestion\u001b[0m')), {
    kind: 'draft', content: 'not a suggestion', clearable: true,
  });
});

test('a prompt suggestion drawn in the footer muted color is a suggestion, not a draft', () => {
  // Claude Code 2.1.357 (Windows) paints the predicted prompt with the footer hint's
  // truecolor instead of SGR 2 dim; the color follows the theme, so it is read from the frame.
  const lightRule = '\u001b[0m\u001b[38;2;138;138;138m' + '─'.repeat(60) + '\u001b[0m';
  const lightFooter = '  \u001b[0m\u001b[38;2;171;0;63m⏵⏵ bypass permissions on\u001b[0m\u001b[38;2;95;95;95m (shift+tab to cycle)\u001b[0m';
  const light = [
    '\u001b[0m\u001b[38;2;95;95;95m✻ Cogitated for 21s · done 15:58\u001b[0m',
    lightRule,
    '❯ \u001b[0m\u001b[7m继\u001b[0m\u001b[38;2;95;95;95m续看 validateExcel 和 importCaseClueInfo 的具体实现\u001b[0m',
    lightRule,
    lightFooter,
  ].join('\r\n');
  assert.deepEqual(parseClaudeInput(light), {
    kind: 'suggestion', suggestion: '继续看 validateExcel 和 importCaseClueInfo 的具体实现',
  });
  // The same shape in the dark theme's muted color.
  assert.deepEqual(parseClaudeInput(frame('❯ \u001b[0m\u001b[7m继\u001b[0m\u001b[38;2;153;153;153m续看具体实现\u001b[0m')), {
    kind: 'suggestion', suggestion: '继续看具体实现',
  });
  // A truecolor draft in any other color is still typed text, never a suggestion.
  assert.deepEqual(parseClaudeInput(frame('❯ \u001b[38;2;76;76;238m/model\u001b[0m')), {
    kind: 'draft', content: '/model', clearable: true,
  });
});

test("Claude's new-session tip in the muted footer color is still an empty box", () => {
  // Windows light theme (Claude Code 2.1.357): the tip uses the same RGB(95,95,95)
  // as the footer hint, with the cursor on the first character.
  const rule = '\u001b[0m\u001b[38;2;138;138;138m' + '─'.repeat(60) + '\u001b[0m';
  const footer = '  \u001b[0m\u001b[38;2;171;0;63m⏵⏵ bypass permissions on\u001b[0m\u001b[38;2;95;95;95m (shift+tab to cycle)\u001b[0m';
  const screen = [
    '\u001b[0m\u001b[38;2;95;95;95m✻ Cogitated for 21s · done 15:58\u001b[0m',
    rule,
    '❯ \u001b[0m\u001b[7mT\u001b[0m\u001b[38;2;95;95;95mry "edit <​filepath> to…"\u001b[0m',
    rule,
    footer,
  ].join('\r\n');
  assert.deepEqual(parseClaudeInput(screen), { kind: 'empty' });
});

test('a draft keeps exactly the typed text, without the prompt, the IDE pill or the padding', () => {
  assert.deepEqual(parseClaudeInput(frame('❯ 测试草稿')), { kind: 'draft', content: '测试草稿', clearable: true });
  assert.deepEqual(parseClaudeInput(frame(`❯${NBSP}测试草稿`)), { kind: 'draft', content: '测试草稿', clearable: true });
  assert.deepEqual(parseClaudeInput(frame('❯ [⧉ 3 lines selected] 测试草稿')), { kind: 'draft', content: '测试草稿', clearable: true });
  // trailing spaces the user typed belong to the draft; the content is the trimmed text
  assert.deepEqual(parseClaudeInput(frame('❯ \u001b[38;2;255;255;255m测试草稿   \u001b[0m')), {
    kind: 'draft', content: '测试草稿', clearable: true,
  });
  // an inverse cursor over typed text is still typed text
  assert.deepEqual(parseClaudeInput(frame('❯ \u001b[7mr\u001b[27m')), { kind: 'draft', content: 'r', clearable: true });
});

test('a multi-line draft is a draft that cannot be cleared with the one-row keys', () => {
  const state = parseClaudeInput(frame(['❯ first line', '  second line']));
  assert.deepEqual(state, { kind: 'draft', content: 'first line\nsecond line', clearable: false, reason: 'multiline' });
});

test('a pasted-text or image placeholder is a draft that must be handled in the terminal', () => {
  assert.deepEqual(parseClaudeInput(frame('❯ \u001b[2m[Pasted text #1 +12 lines]\u001b[0m')), {
    kind: 'draft', content: '[Pasted text #1 +12 lines]', clearable: false, reason: 'placeholder',
  });
  assert.deepEqual(parseClaudeInput(frame('❯ [Image #1]')), {
    kind: 'draft', content: '[Image #1]', clearable: false, reason: 'placeholder',
  });
});

test('a paste placeholder keeps the row count the send path can compare', () => {
  // `+3 lines` means four rows in all, matching a message plus its attachment references.
  assert.deepEqual(pastePlaceholder('[Pasted text #1 +3 lines]'), { text: '[Pasted text #1 +3 lines]', lines: 4 });
  // A one-row paste carries no count, and other rows are not a placeholder at all.
  assert.deepEqual(pastePlaceholder('[Pasted text #2]'), { text: '[Pasted text #2]' });
  assert.equal(pastePlaceholder('[Image #1]'), null);
  assert.equal(pastePlaceholder('before [Pasted text #1 +3 lines] after'), null);
  assert.equal(pastePlaceholder(''), null);
});

test('bash mode is never offered for clearing', () => {
  assert.deepEqual(parseClaudeInput(frame('❯ !ls -la')), { kind: 'draft', content: '!ls -la', clearable: false, reason: 'bash' });
});

test('a dim fragment inside typed text refuses to tell suggestion from draft: not clearable', () => {
  assert.deepEqual(parseClaudeInput(frame('❯ \u001b[2m아직\u001b[0m 진행중')), {
    kind: 'draft', content: '아직 진행중', clearable: false, reason: 'unknown',
  });
});

test('without colors any non-empty box is a draft, and is not offered for clearing', () => {
  assert.deepEqual(parseClaudeInput(plainFrame(['❯ 测试草稿'])), {
    kind: 'draft', content: '测试草稿', clearable: false, reason: 'unknown',
  });
});

test('a dim hint row under the input is not part of the draft', () => {
  const state = parseClaudeInput(frame(['❯ 测试草稿', '  \u001b[2m? for shortcuts\u001b[0m']));
  assert.deepEqual(state, { kind: 'draft', content: '测试草稿', clearable: true });
});

test('an empty screen is its own state, not a missing box', () => {
  assert.deepEqual(parseClaudeInput(''), { kind: 'none', reason: 'empty-screen' });
  assert.deepEqual(parseClaudeInput('\r\n  \r\n\t\r\n'), { kind: 'none', reason: 'empty-screen' });
  assert.deepEqual(parseClaudeInput('\u001b[0m\u001b[2K\r\n\u001b[?25l\r\n'), { kind: 'none', reason: 'empty-screen' });
});

test('a non-empty screen without an input box is unreadable, never a free box', () => {
  const transcript = '\u001b[0m\u001b[38;2;255;255;255m● \u001b[0m只有转写内容\n\n✻ Worked for 1s';
  assert.deepEqual(parseClaudeInput(transcript), { kind: 'unreadable', reason: 'no-box' });
  // two rules around a region whose first row is not the prompt: transcript, not the box
  assert.deepEqual(parseClaudeInput(['────────────────', '● 引用块', '────────────────'].join('\r\n')), {
    kind: 'unreadable', reason: 'no-box',
  });
});

test('a box clipped by the pane (top rule scrolled off) is unreadable', () => {
  assert.deepEqual(parseClaudeInput(['✻ Worked for 1s', '❯ 测试草稿', RULE, FOOTER].join('\r\n')), {
    kind: 'unreadable', reason: 'clipped',
  });
});

test('a box with cursor movement or a dangling escape is unreadable', () => {
  assert.deepEqual(parseClaudeInput(frame('❯ 测试\u001b[2K草稿')), { kind: 'unreadable', reason: 'ansi' });
  assert.deepEqual(parseClaudeInput(frame('❯ 测试\u001b[1;1H草稿')), { kind: 'unreadable', reason: 'ansi' });
  assert.deepEqual(parseClaudeInput(frame('❯ 测试\u001b')), { kind: 'unreadable', reason: 'ansi' });
  assert.deepEqual(parseClaudeInput(frame('❯ 测试\r草稿')), { kind: 'unreadable', reason: 'ansi' });
});

test('a named session labels the rule of its box', () => {
  const labeled = '──── my-session ─';
  const screen = ['✻ Worked for 1s', RULE, '❯ 测试草稿', labeled, FOOTER].join('\r\n');
  assert.deepEqual(parseClaudeInput(screen), { kind: 'draft', content: '测试草稿', clearable: true });
});

test('ANSI noise outside the box (OSC title, charset, resets) does not change the read', () => {
  const noise = '\u001b]0;窗口标题\u0007\u001b(B\u001b[0m';
  const screen = [noise + '● 合成输出', RULE, '❯ \u001b[38;2;255;255;255m测试草稿\u001b[0m', RULE, FOOTER].join('\r\n');
  assert.deepEqual(parseClaudeInput(screen), { kind: 'draft', content: '测试草稿', clearable: true });
});

test('a real herdr frame: source, desensitization and the empty box it reads', () => {
  // Captured read-only with (Herdr 0.9.3, Claude Code on the panes listed by `herdr agent list`):
  //   herdr agent read wY:p64 --source visible --format ansi
  // The transcript rows (the user's conversation and tool output) were replaced with the synthetic
  // text in the file; the status row, both rules, the `❯` row and the mode line are the bytes
  // Claude Code actually drew. Nothing real from that conversation is kept.
  const ansi = readFileSync(new URL('./fixtures/claude-input/visible-empty-box.ansi', import.meta.url), 'utf8');
  assert.match(ansi, /\u001b\[38;2;136;136;136m─{10,}/, 'the fixture keeps real SGR-colored rules');
  assert.ok(ansi.includes(`❯${NBSP}`), 'the fixture keeps the real prompt row, NBSP included');
  assert.deepEqual(parseClaudeInput(ansi), { kind: 'empty' });
});

test('sameClaudeInput tolerates the TUI wrap, trailing spaces and NBSP', () => {
  assert.equal(sameClaudeInput('测试草稿   ', '测试草稿'), true);
  assert.equal(sameClaudeInput(`❯${NBSP}测试${NBSP}草稿`, '测试 草稿'), true);
  assert.equal(sameClaudeInput('❯ [⧉ 3 lines selected] 测试草稿', '测试草稿'), true);
  assert.equal(sameClaudeInput('\u001b[2m❯\u001b[0m \u001b[38;2;255;255;255m测试草稿\u001b[0m', '测试草稿'), true);
  // a wrap between words leaves one space (or the row break)
  assert.equal(sameClaudeInput('the quick\nbrown fox', 'the quick brown fox'), true);
  // a wrap inside a Chinese word joins with nothing
  assert.equal(sameClaudeInput('测试\n草稿', '测试草稿'), true);
});

test('sameClaudeInput refuses empty input and different text', () => {
  assert.equal(sameClaudeInput('', ''), false);
  assert.equal(sameClaudeInput('❯', ''), false);
  assert.equal(sameClaudeInput('❯ ', ''), false);
  assert.equal(sameClaudeInput('❯', '测试草稿'), false);
  assert.equal(sameClaudeInput('abc', 'abd'), false);
  assert.equal(sameClaudeInput('a', 'ab'), false);
  assert.equal(sameClaudeInput('hello', 'hello world'), false);
  assert.equal(sameClaudeInput('hello world', 'hello'), false, 'extra box text is not a match');
  // wrapping tolerance is not whitespace-blindness: a space the user typed still counts
  assert.equal(sameClaudeInput('ab', 'a b'), false);
});

test('normalizeClaudeInput strips the prompt, the IDE pill, ANSI and NBSP', () => {
  assert.equal(normalizeClaudeInput(`  ❯ [⧉ In src/a.ts] \u001b[2m测试\u001b[0m${NBSP} 草稿 `), '测试 草稿');
  assert.equal(normalizeClaudeInput('❯\n  second line\n\n'), 'second line');
  assert.equal(normalizeClaudeInput('❯'), '');
});

test('previewClaudeInput is one trimmed line of at most 160 characters', () => {
  assert.equal(previewClaudeInput('❯ [⧉ 2 lines selected] 测试\n草稿'), '测试 草稿');
  assert.equal(previewClaudeInput('❯ \u001b[2mrun\u001b[0m  the\ttests'), 'run the tests');

  const exact = '字'.repeat(CLAUDE_INPUT_PREVIEW_CHARS);
  assert.equal(previewClaudeInput(exact), exact);

  const long = previewClaudeInput('字'.repeat(300));
  assert.equal(Array.from(long).length, CLAUDE_INPUT_PREVIEW_CHARS);
  assert.equal(long.endsWith('…'), true);

  const emoji = previewClaudeInput('😀'.repeat(200));
  assert.equal(Array.from(emoji).length, CLAUDE_INPUT_PREVIEW_CHARS);
  assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])/.test(emoji), false, 'no surrogate pair was split');
});

test('the parsed state type is the closed set the send path switches on', () => {
  const states: ClaudeInputState[] = [
    { kind: 'empty' },
    { kind: 'suggestion', suggestion: 'x' },
    { kind: 'draft', content: 'x', clearable: true },
    { kind: 'draft', content: 'x', clearable: false, reason: 'multiline' },
    { kind: 'unreadable', reason: 'ansi' },
    { kind: 'none', reason: 'empty-screen' },
  ];
  assert.equal(states.length, 6);
});
