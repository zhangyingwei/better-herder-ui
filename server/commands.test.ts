import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverCommands } from './commands.js';
import { commandOffered, commandForm } from '../shared/commands.js';

async function write(path: string, content: string): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, content);
}

async function restoreEnv(t: TestContext, key: string, value: string | undefined): Promise<void> {
  const previous = process.env[key];
  process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

test('Claude discovery merges builtins, project commands and skills', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bh-claude-commands-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const project = join(root, 'project');
  const config = join(home, '.claude');
  await restoreEnv(t, 'CLAUDE_CONFIG_DIR', config);
  await write(join(config, 'commands', 'commit.md'), '---\ndescription: User commit\n---\nCommit the changes.');
  await write(join(config, 'commands', 'deploy', 'prod.md'), '---\ndescription: Deploy production\n---\nDeploy.');
  await write(join(config, 'commands', 'hidden.md'), '---\ndescription: Hidden\nuser-invocable: false\n---\nHidden.');
  await write(join(config, 'skills', 'reviewer', 'SKILL.md'), '---\ndescription: Review carefully\n---\nReview.');
  await write(join(config, 'skills', 'context', 'SKILL.md'), '---\ndescription: Custom context skill\n---\nContext.');
  await write(join(project, '.claude', 'commands', 'commit.md'), '---\ndescription: Project commit\n---\nCommit.');
  await write(join(project, '.claude', 'skills', 'project-helper', 'SKILL.md'), '---\ndescription: Help this project\n---\nHelp.');
  const plugin = join(config, 'plugins', 'cache', 'demo');
  await write(join(config, 'settings.json'), JSON.stringify({ enabledPlugins: { 'demo@market': true } }));
  await write(join(config, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'demo@market': [{ installPath: plugin }] } }));
  await write(join(plugin, 'commands', 'demo-cmd.md'), '---\ndescription: Plugin command\n---\nRun.');
  await write(join(plugin, 'skills', 'demo-skill', 'SKILL.md'), '---\ndescription: Plugin skill\n---\nSkill.');

  const commands = await discoverCommands('claude', project, home);
  const byName = new Map(commands.map(command => [command.name, command]));
  assert.equal(byName.get('compact')?.source, 'builtin');
  assert.equal(commandOffered(byName.get('compact')!), true);
  assert.equal(byName.get('config')?.visibility, 'terminal');
  assert.equal(commandOffered(byName.get('config')!), false);
  assert.equal(byName.get('model')?.forms?.[0]?.interaction, 'dialog');
  assert.equal(commandOffered(byName.get('model')!), false);
  assert.deepEqual({ name: byName.get('commit')?.name, origin: byName.get('commit')?.origin, description: byName.get('commit')?.description }, { name: 'commit', origin: 'project', description: 'Project commit' });
  assert.equal(byName.get('deploy:prod')?.origin, 'user');
  assert.equal(byName.get('deploy:prod')?.description, 'Deploy production');
  assert.equal(byName.get('reviewer')?.source, 'skill');
  assert.equal(byName.get('project-helper')?.source, 'skill');
  assert.equal(byName.get('demo:demo-cmd')?.origin, 'plugin');
  assert.equal(byName.get('demo:demo-skill')?.source, 'skill');
  assert.equal(byName.get('context')?.source, 'skill', 'a skill replaces a builtin of the same name');
  assert.equal(byName.has('hidden'), false);
});

test('Pi discovery lists prompt templates and skill commands from user and project', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bh-pi-commands-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const project = join(root, 'project');
  const agentDir = join(home, '.pi', 'agent');
  await restoreEnv(t, 'PI_CODING_AGENT_DIR', agentDir);
  await write(join(agentDir, 'prompts', 'fix.md'), '---\ndescription: Fix failing tests\nargument-hint: "[focus]"\n---\nFix them.');
  await write(join(agentDir, 'skills', 'helper', 'SKILL.md'), '---\ndescription: Helpful skill\n---\nHelp.');
  await write(join(agentDir, 'trust.json'), JSON.stringify({ [project]: true }));
  await write(join(project, '.pi', 'prompts', 'ship.md'), '---\ndescription: Ship it\n---\nShip.');
  await write(join(project, '.pi', 'skills', 'project-skill', 'SKILL.md'), '---\ndescription: Project skill\n---\nProject.');

  const commands = await discoverCommands('pi', project, home);
  const byName = new Map(commands.map(command => [command.name, command]));
  assert.equal(byName.get('compact')?.source, 'builtin');
  assert.equal(commandOffered(byName.get('compact')!), true);
  assert.deepEqual({ source: byName.get('fix')?.source, origin: byName.get('fix')?.origin, hint: byName.get('fix')?.argumentHint }, { source: 'prompt', origin: 'user', hint: '[focus]' });
  assert.equal(byName.get('ship')?.origin, 'project');
  assert.equal(byName.get('skill:helper')?.source, 'skill');
  assert.equal(byName.get('skill:project-skill')?.source, 'skill');
  assert.equal(byName.get('model')?.forms?.[0]?.interaction, 'dialog');
  const untrusted = join(root, 'untrusted');
  await write(join(untrusted, '.pi', 'prompts', 'hidden.md'), '---\ndescription: Hidden project template\n---\nHidden.');
  const other = await discoverCommands('pi', untrusted, home);
  assert.equal(other.some(command => command.name === 'hidden'), false, 'project templates wait for Pi trust');
});

test('OMP discovery merges builtins, user and project .omp commands, prompts and skills', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bh-omp-commands-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const project = join(root, 'project');
  const agentDir = join(home, '.omp', 'agent');
  await restoreEnv(t, 'PI_CODING_AGENT_DIR', agentDir);
  await write(join(agentDir, 'commands', 'review.md'), '---\ndescription: User review\n---\nReview.');
  await write(join(agentDir, 'commands', 'deploy', 'prod.md'), '---\ndescription: Deploy production\n---\nDeploy.');
  await write(join(agentDir, 'commands', 'hidden.md'), '---\ndescription: Hidden\nuser-invocable: false\n---\nHidden.');
  await write(join(agentDir, 'prompts', 'fix.md'), '---\ndescription: Fix failing tests\nargument-hint: "[focus]"\n---\nFix them.');
  await write(join(agentDir, 'skills', 'helper', 'SKILL.md'), '---\ndescription: Helpful skill\n---\nHelp.');
  await write(join(project, '.omp', 'commands', 'review.md'), '---\ndescription: Project review\n---\nReview.');
  await write(join(project, '.omp', 'prompts', 'ship.md'), '---\ndescription: Ship it\n---\nShip.');
  await write(join(project, '.omp', 'skills', 'project-skill', 'SKILL.md'), '---\ndescription: Project skill\n---\nProject.');

  const commands = await discoverCommands('omp', project, home);
  const byName = new Map(commands.map(command => [command.name, command]));
  assert.equal(byName.get('compact')?.source, 'builtin');
  assert.equal(commandOffered(byName.get('compact')!), true);
  assert.equal(byName.get('model')?.forms?.[0]?.dialog, 'omp-model');
  assert.equal(commandOffered(byName.get('model')!), false);
  assert.equal(byName.get('thinking')?.forms?.[0]?.dialog, 'omp-thinking');
  for (const name of ['settings', 'setup', 'providers', 'session', 'tree', 'branch', 'fork', 'resume', 'export', 'share', 'handoff', 'collab', 'join', 'leave', 'tools', 'todo', 'jobs', 'memory', 'mcp', 'marketplace', 'extensions', 'trust', 'login', 'reload', 'hotkeys', 'context', 'usage', 'rename']) {
    assert.equal(byName.get(name)?.visibility, 'terminal', name);
    assert.equal(commandOffered(byName.get(name)!), false, name);
  }
  assert.equal(byName.get('new')?.danger, true);
  assert.equal(byName.get('quit')?.visibility, 'agent-hidden');
  assert.equal(byName.get('quit')?.danger, true);
  // `.omp` project rows need no trust decision: OMP has no Pi trust gate.
  assert.deepEqual({ origin: byName.get('review')?.origin, description: byName.get('review')?.description }, { origin: 'project', description: 'Project review' });
  assert.equal(byName.get('deploy:prod')?.origin, 'user');
  assert.deepEqual({ source: byName.get('fix')?.source, origin: byName.get('fix')?.origin, hint: byName.get('fix')?.argumentHint }, { source: 'prompt', origin: 'user', hint: '[focus]' });
  assert.equal(byName.get('ship')?.origin, 'project');
  assert.equal(byName.get('skill:helper')?.source, 'skill');
  assert.equal(byName.get('skill:project-skill')?.origin, 'project');
  assert.equal(byName.has('hidden'), false);
});

test('Codex stays empty until its command table is ported', async () => {
  assert.deepEqual(await discoverCommands('codex', '/tmp', '/tmp'), []);
});

test('a terminal form with arguments can still be typed inline', () => {
  const command = { name: 'review', description: 'Review', source: 'builtin' as const, forms: [{ match: 'bare' as const, interaction: 'terminal' as const }, { match: 'other' as const, interaction: 'none' as const }] };
  assert.equal(commandForm(command, '')?.interaction, 'terminal');
  assert.equal(commandForm(command, 'this diff')?.interaction, 'none');
});
