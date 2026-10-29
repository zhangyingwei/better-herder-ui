import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { SlashCommand } from '../shared/types.js';

const filename = fileURLToPath(new URL('../shared/commands.ts', import.meta.url));
const compiled: { exports: Record<string, any> } = { exports: {} };
if (existsSync(filename)) {
  const result = await build({ entryPoints: [filename], bundle: true, write: false, platform: 'node', format: 'cjs' });
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(import.meta.url), compiled, compiled.exports,
  );
}

const rows: SlashCommand[] = [
  { name: 'compact', description: 'Compact', source: 'builtin', forms: [{ match: 'bare', interaction: 'none' }], visibility: 'offered' },
  { name: 'config', description: 'Config', source: 'builtin', forms: [{ match: 'bare', interaction: 'terminal' }], visibility: 'terminal' },
  { name: 'model', description: 'Model', source: 'builtin', forms: [{ match: 'bare', interaction: 'dialog' }, { match: 'other', interaction: 'none' }] },
  { name: 'review', description: 'Review', source: 'builtin', forms: [{ match: 'bare', interaction: 'terminal' }, { match: 'other', interaction: 'none' }], visibility: 'terminal' },
  { name: 'agents', description: 'Agents', source: 'builtin', forms: [{ match: 'bare', interaction: 'none' }], visibility: 'agent-hidden' },
  { name: 'commit', description: 'Commit', source: 'command', origin: 'user', forms: [{ match: 'bare', interaction: 'none' }], visibility: 'offered' },
];

test('commandForm distinguishes the bare form, subcommands and arguments', () => {
  const form = compiled.exports.commandForm;
  assert.equal(typeof form, 'function');
  assert.equal(form(rows[0], '').interaction, 'none');
  assert.equal(form(rows[2], '').interaction, 'dialog');
  assert.equal(form(rows[2], 'sonnet').interaction, 'none');
  assert.equal(form(rows[3], '').interaction, 'terminal');
  assert.equal(form(rows[3], 'this diff').interaction, 'none');
});

test('commandOffered hides terminal, dialog and agent-hidden rows', () => {
  const offered = compiled.exports.commandOffered;
  assert.equal(offered(rows[0]), true);
  assert.equal(offered(rows[1]), false);
  assert.equal(offered(rows[2]), false);
  assert.equal(offered(rows[3]), false);
  assert.equal(offered(rows[4]), false);
  assert.equal(offered(rows[5]), true);
});

test('parseTypedCommand requires the whole message to be the command', () => {
  const parse = compiled.exports.parseTypedCommand;
  assert.equal(typeof parse, 'function');
  assert.deepEqual(parse(rows, '/compact'), { command: rows[0], argument: '' });
  assert.deepEqual(parse(rows, '  /compact now  '), { command: rows[0], argument: 'now' });
  assert.equal(parse(rows, 'please /compact'), null);
  assert.equal(parse(rows, '/compact\nmore')?.argument, 'more');
  assert.equal(parse(rows, '/unknown'), null);
});
