import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = process.cwd();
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
  define: { __BH_VERSION__: JSON.stringify(pkg.version) },
  plugins: [embeddedPlugin],
  logLevel: 'warning',
});

console.log(`Better Herdr: 服务端已打包到 build/server.mjs（build ${buildId}，前端 ${Object.keys(files).length} 个文件）`);
