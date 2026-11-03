// UI acceptance against an isolated real Herdr server. Never targets the user's default session.
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { createApp } from '../../server/app.js';
const { app } = await createApp({ dataDir: resolve('.better-herdr/herdr-live-qa'), token: 'herdr-live-fixture-only', trustedRoots: [process.cwd()], previewRoots: [process.cwd()], staticDir: resolve('dist'), herdrSocket: join(homedir(), '.config/herdr/sessions/better-herdr-source-qa/herdr.sock') });
await app.listen({ port: 4311, host: '127.0.0.1' });
console.log('Herdr live QA: http://127.0.0.1:4311/#token=herdr-live-fixture-only');
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { void app.close().then(() => process.exit(0)); });
