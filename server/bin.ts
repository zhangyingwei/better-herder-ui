import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { prepareRuntime } from './bootstrap.js';
import { parseCli, printUrl, usage, VERSION, type CliCommand } from './cli.js';

// Must run before `./index.js` is imported: Playwright reads the browser path
// during module initialization.
prepareRuntime();

const rawArgs = process.argv.slice(2);
const openRequested = rawArgs.includes('--open');
const args = rawArgs.filter(arg => arg !== '--open');

let cli: CliCommand;
try {
  cli = parseCli(args);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error('\n' + usage());
  process.exit(1);
}

if (cli.command === 'help') {
  console.log(usage());
} else if (cli.command === 'version') {
  console.log(VERSION);
} else if (cli.command === 'url') {
  await printUrl();
} else {
  const { startServer } = await import('./index.js');
  const { url } = await startServer({ production: true, migrateFrom: appMigrationSource() });
  if (shouldOpenBrowser(openRequested)) {
    execFile('open', [url], error => {
      if (error) console.error(`Better Herdr: 无法自动打开浏览器：${error.message}`);
    });
  }
}

/**
 * Finder launches a bundle with an unrelated working directory. A `.app` kept
 * in `release/` can still find the project's existing data directory four
 * levels above the executable; anywhere else the existence check simply fails.
 */
function appMigrationSource(): string | undefined {
  if (!process.execPath.includes('.app/Contents/MacOS/')) return undefined;
  return join(dirname(process.execPath), '..', '..', '..', '..', '.better-herdr');
}

function shouldOpenBrowser(requested: boolean): boolean {
  if (process.platform !== 'darwin' || process.env.BETTER_HERDR_NO_OPEN) return false;
  return requested || process.execPath.includes('.app/Contents/MacOS/');
}
