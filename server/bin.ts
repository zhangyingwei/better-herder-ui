import { execFile } from 'node:child_process';
import { appMigrationSource, shouldOpenBrowser } from './app-bundle.js';
import { parseCli, printUrl, usage, VERSION, type CliCommand } from './cli.js';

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
