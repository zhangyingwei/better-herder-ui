import { prepareRuntime } from './bootstrap.js';
import { parseCli, printUrl, usage, VERSION, type CliCommand } from './cli.js';

// Must run before `./index.js` is imported: Playwright reads the browser path
// during module initialization.
prepareRuntime();

let cli: CliCommand;
try {
  cli = parseCli(process.argv.slice(2));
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
  await startServer({ production: true });
}
