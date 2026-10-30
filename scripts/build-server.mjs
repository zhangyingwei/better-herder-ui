import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = process.cwd();
const require = createRequire(join(root, 'package.json'));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const dist = join(root, 'dist');

if (!existsSync(join(dist, 'index.html'))) {
  throw new Error('dist/index.html 不存在，请先运行 vite build');
}

const files = {};
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else files['/' + relative(dist, path).split(sep).join('/')] = gzipSync(readFileSync(path)).toString('base64');
  }
}
walk(dist);
const buildId = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 12);

// Playwright's bundled core reads `package.json` and `browsers.json` through
// `__dirname` at module load. Inlining both and pinning `__dirname` to a
// virtual root keeps the bundle self-contained without touching node_modules.
const playwrightRoot = dirname(require.resolve('playwright-core/package.json'));
const playwrightPackage = readFileSync(join(playwrightRoot, 'package.json'), 'utf8');
const playwrightBrowsers = readFileSync(join(playwrightRoot, 'browsers.json'), 'utf8');
const banner = `
import { createRequire as __bhCreateRequire } from 'node:module';
import * as __bhPath from 'node:path';
const __bhRoot = '/__better_herdr__/playwright-core';
const __bhJson = new Map([
  [__bhPath.join(__bhRoot, 'package.json'), ${JSON.stringify(playwrightPackage)}],
  [__bhPath.join(__bhRoot, 'browsers.json'), ${JSON.stringify(playwrightBrowsers)}],
]);
const __bhRequire = __bhCreateRequire(import.meta.url);
function require(id) {
  const raw = __bhJson.get(id);
  if (raw !== undefined) return JSON.parse(raw);
  return __bhRequire(id);
}
require.resolve = __bhRequire.resolve.bind(__bhRequire);
require.cache = __bhRequire.cache;
require.main = __bhRequire.main;
require.extensions = __bhRequire.extensions;
const __dirname = __bhPath.join(__bhRoot, 'lib');
const __filename = __bhPath.join(__dirname, 'index.js');
`;

const embeddedPlugin = {
  name: 'bh-embedded-static',
  setup(build) {
    build.onResolve({ filter: /^\.\/embedded-static\.js$/ }, args => {
      if (!args.importer.endsWith(`${sep}server${sep}index.ts`)) return undefined;
      return { path: 'embedded-static', namespace: 'bh-embedded' };
    });
    build.onLoad({ filter: /.*/, namespace: 'bh-embedded' }, () => ({
      contents: `export const embeddedStatic = ${JSON.stringify({ buildId, files })};`,
      loader: 'js',
    }));
  },
};

await build({
  entryPoints: [join(root, 'server/bin.ts')],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outfile: join(root, 'build/server.mjs'),
  external: ['chromium-bidi'],
  banner: { js: banner },
  define: { __BH_VERSION__: JSON.stringify(pkg.version) },
  plugins: [embeddedPlugin],
  logLevel: 'warning',
});

console.log(`Better Herdr: 服务端已打包到 build/server.mjs（build ${buildId}，前端 ${Object.keys(files).length} 个文件）`);
