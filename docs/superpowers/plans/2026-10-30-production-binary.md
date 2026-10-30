# Better Herdr 单二进制生产部署 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把当前依赖 `tsx`、`node_modules` 和启动目录的开发运行方式，改造成一个可执行文件 `better-herdr` 的生产部署方式。

**Architecture:** 用 esbuild 把 `server/bin.ts` 打成单 JS（Playwright Node 端和前端 `dist/` 内联），再用 `bun build --compile` 生成单文件。生产模式数据目录固定为 `~/.better-herdr`，首次启动从项目内 `.better-herdr` 迁移白名单文件。Chromium 按「随包 `browsers/` → Playwright 缓存 → 系统 Chrome」降级。手动运行，不内置 launchd 自启。

**Tech Stack:** TypeScript、Fastify、Playwright、esbuild、Bun 1.4、launchd。

---

## 背景与原因

现状的问题：

1. `npm start` 是 `tsx server/index.ts`，生产环境必须保留整个 `node_modules`（208 MB）和 TypeScript 运行时。
2. `staticDir` 固定为 `resolve('dist')`，二进制从其他目录启动就找不到前端。
3. 数据目录是 `resolve(cwd, '.better-herdr')`，同一个二进制在不同目录启动会产生不同 token、TLS 和偏好。
4. Playwright 的 `packageRoot` 依赖 `__dirname`，直接 bundle 后读不到 `browsers.json` 和 `package.json`。
5. 浏览器预览写死 `channel: 'chromium'`，没有 Playwright 缓存时就整块不可用。
6. 没有统一的生产入口和版本/地址查询命令。

本计划对应的修法见各任务。以下依赖**不打包、也不打算打包**：Herdr（Unix socket 服务）、Agent CLI（claude/codex/pi）、Chromium 浏览器本体。开机自启暂不做，先保证手动运行可靠。

---

## 文件结构

**新增**

- `server/embedded-static.ts` — 内联前端资源的类型与开发期占位导出。
- `server/static-assets.ts` — 把内联资源物化到数据目录、复用与清理旧版本。
- `server/data-migration.ts` — 生产模式首次启动时迁移白名单文件。
- `server/bootstrap.ts` — 在 Playwright 加载前设置 `PLAYWRIGHT_BROWSERS_PATH`。
- `server/bin.ts` — 生产入口（二进制与 `node build/server.mjs` 共用）。
- `server/main.ts` — 开发入口（`tsx`）。
- `server/cli.ts` — 参数解析与 `url` / `version` / `help` 命令。
- `scripts/build-server.mjs` — esbuild 打包服务端并内联 `dist/`。
- `scripts/build-binary.mjs` — 调用 Bun 编译单文件。
- `server/static-assets.test.ts` — 物化与清理测试。
- `server/data-migration.test.ts` — 迁移测试。
- `server/cli.test.ts` — 参数解析测试。
- `server/bootstrap.test.ts` — 浏览器路径测试。

**修改**

- `server/runtime-config.ts` — 生产模式默认 `~/.better-herdr`。
- `server/runtime-config.test.ts` — 新增生产模式用例。
- `server/index.ts` — 从顶层执行改为导出 `startServer`。
- `server/browser.ts` — Chromium 启动降级。
- `package.json` — 构建与启动脚本。
- `README.md` — 部署说明。

---

### Task 1: 内联前端资源的类型与物化

**Files:**
- Create: `server/embedded-static.ts`
- Create: `server/static-assets.ts`
- Test: `server/static-assets.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { materializeStatic } from './static-assets.js';

async function temp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bh-static-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

const bundle = {
  buildId: 'build-abc123',
  files: {
    '/index.html': gzipSync('<html>ok</html>').toString('base64'),
    '/assets/app.js': gzipSync('console.log(1)').toString('base64'),
  },
};

test('materializeStatic writes the embedded files under the data directory', async t => {
  const dataDir = await temp(t);
  const dir = await materializeStatic(bundle, dataDir);
  assert.equal(dir, join(dataDir, 'static', 'build-abc123'));
  assert.equal(await readFile(join(dir, 'index.html'), 'utf8'), '<html>ok</html>');
  assert.equal(await readFile(join(dir, 'assets', 'app.js'), 'utf8'), 'console.log(1)');
});

test('materializeStatic reuses an existing build and removes older builds', async t => {
  const dataDir = await temp(t);
  const old = join(dataDir, 'static', 'build-old');
  await mkdir(old, { recursive: true });
  const first = await materializeStatic(bundle, dataDir);
  const second = await materializeStatic(bundle, dataDir);
  assert.equal(second, first);
  await assert.rejects(access(old), /ENOENT/);
});

test('materializeStatic rejects paths that escape the target directory', async t => {
  const dataDir = await temp(t);
  await assert.rejects(
    materializeStatic({ buildId: 'bad', files: { '/../escape.txt': gzipSync('x').toString('base64') } }, dataDir),
    /非法静态资源路径/,
  );
  await assert.rejects(
    materializeStatic({ buildId: '../escape', files: { '/index.html': gzipSync('x').toString('base64') } }, dataDir),
    /非法构建标识/,
  );
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test server/static-assets.test.ts`
Expected: FAIL，提示找不到 `./static-assets.js`。

- [ ] **Step 3: 写类型占位与实现**

`server/embedded-static.ts`：

```ts
/**
 * Build-time replacement: `scripts/build-server.mjs` resolves this module to a
 * virtual module that carries the gzipped `dist/` files. During development the
 * real file exports `undefined`, so the server keeps serving `dist/` from disk.
 */
export interface EmbeddedStatic {
  buildId: string;
  files: Record<string, string>;
}

export const embeddedStatic: EmbeddedStatic | undefined = undefined;
```

`server/static-assets.ts`：

```ts
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { EmbeddedStatic } from './embedded-static.js';

const BUILD_ID = /^[A-Za-z0-9._-]+$/;

function relativeFile(key: string): string {
  const relative = key.replace(/^\/+/, '');
  if (!relative || relative.split('/').some(part => part === '..' || part === '')) {
    throw new Error(`非法静态资源路径：${key}`);
  }
  return relative;
}

/**
 * Writes the embedded frontend to `dataDir/static/<buildId>` and removes older
 * builds. The directory name is derived from the embedded content, so a running
 * process can keep serving the version it started with while a new binary writes
 * its own build next to it.
 */
export async function materializeStatic(bundle: EmbeddedStatic, dataDir: string): Promise<string> {
  if (!BUILD_ID.test(bundle.buildId)) throw new Error(`非法构建标识：${bundle.buildId}`);
  const root = join(dataDir, 'static');
  const target = join(root, bundle.buildId);
  await mkdir(root, { recursive: true, mode: 0o700 });

  const entries = Object.entries(bundle.files);
  const staging = join(root, `.${bundle.buildId}.${process.pid}.tmp`);
  await rm(staging, { recursive: true, force: true });
  try {
    await mkdir(staging, { recursive: true });
    for (const [key, encoded] of entries) {
      const file = join(staging, relativeFile(key));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, gunzipSync(Buffer.from(encoded, 'base64')));
    }
    // A half-written target from a crashed process must not be reused.
    await rm(target, { recursive: true, force: true });
    await rename(staging, target);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }

  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== bundle.buildId && BUILD_ID.test(entry.name)) {
      await rm(join(root, entry.name), { recursive: true, force: true });
    }
  }
  return target;
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test server/static-assets.test.ts`
Expected: PASS，3 个用例全过。

- [ ] **Step 5: 提交**

```bash
git add server/embedded-static.ts server/static-assets.ts server/static-assets.test.ts
git commit -m "feat: 内联前端静态资源的物化与清理"
```

---

### Task 2: 生产模式默认数据目录

**Files:**
- Modify: `server/runtime-config.ts`
- Test: `server/runtime-config.test.ts`

- [ ] **Step 1: 写失败测试**

在 `server/runtime-config.test.ts` 末尾追加：

```ts
test('production mode defaults to the home data directory', async t => {
  const cwd = await temp(t);
  const home = await temp(t);
  const config = resolveRuntimeConfig({}, cwd, { production: true, home });
  assert.equal(config.dataDir, join(home, '.better-herdr'));
  assert.equal(config.certPath, join(home, '.better-herdr', 'tls', 'server.crt'));
  assert.equal(config.keyPath, join(home, '.better-herdr', 'tls', 'server.key'));
});

test('an explicit data directory still wins in production mode', async t => {
  const cwd = await temp(t);
  const home = await temp(t);
  const config = resolveRuntimeConfig({ BETTER_HERDR_DATA: 'custom' }, cwd, { production: true, home });
  assert.equal(config.dataDir, join(cwd, 'custom'));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test server/runtime-config.test.ts`
Expected: FAIL，`resolveRuntimeConfig` 不接受第三个参数或仍返回 cwd 数据目录。

- [ ] **Step 3: 实现**

`server/runtime-config.ts` 改动：

```ts
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface RuntimeConfigOptions {
  /** Production builds keep data outside the launch directory. */
  production?: boolean;
  /** Injectable for tests. */
  home?: string;
}

export function resolveRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  options: RuntimeConfigOptions = {},
): RuntimeConfig {
  const dataDir = env.BETTER_HERDR_DATA
    ? resolve(cwd, env.BETTER_HERDR_DATA)
    : options.production
      ? join(options.home ?? homedir(), '.better-herdr')
      : resolve(cwd, '.better-herdr');
  // ...其余不变
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test server/runtime-config.test.ts`
Expected: PASS，原有 6 个用例加新增 2 个全过。

- [ ] **Step 5: 提交**

```bash
git add server/runtime-config.ts server/runtime-config.test.ts
git commit -m "feat: 生产模式固定 home 数据目录"
```

---

### Task 3: 首次启动迁移现有数据

**Files:**
- Create: `server/data-migration.ts`
- Test: `server/data-migration.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateDataDir } from './data-migration.js';

async function temp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bh-migrate-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

test('migrateDataDir copies only runtime credentials and preferences', async t => {
  const source = join(await temp(t), '.better-herdr');
  const target = join(await temp(t), '.better-herdr');
  await mkdir(join(source, 'tls'), { recursive: true });
  await mkdir(join(source, 'backups'), { recursive: true });
  await mkdir(join(source, 'qa-project'), { recursive: true });
  await writeFile(join(source, 'access-token'), 'token-value');
  await writeFile(join(source, 'settings.json'), '{}');
  await writeFile(join(source, 'ui-preferences.json'), '{}');
  await writeFile(join(source, 'push-vapid.json'), '{}');
  await writeFile(join(source, 'push-subscriptions.json'), '[]');
  await writeFile(join(source, 'tls', 'server.crt'), 'cert');
  await writeFile(join(source, 'tls', 'server.key'), 'key');
  await writeFile(join(source, 'backups', 'old.sqlite'), 'x');
  await writeFile(join(source, 'server.log'), 'x');

  assert.equal(await migrateDataDir(source, target), true);
  assert.equal(await readFile(join(target, 'access-token'), 'utf8'), 'token-value');
  assert.equal(await readFile(join(target, 'tls', 'server.key'), 'utf8'), 'key');
  await assert.rejects(access(join(target, 'backups')), /ENOENT/);
  await assert.rejects(access(join(target, 'qa-project')), /ENOENT/);
  await assert.rejects(access(join(target, 'server.log')), /ENOENT/);
});

test('migrateDataDir never overwrites an existing data directory', async t => {
  const source = join(await temp(t), '.better-herdr');
  const target = join(await temp(t), '.better-herdr');
  await mkdir(source, { recursive: true });
  await mkdir(target, { recursive: true });
  await writeFile(join(source, 'access-token'), 'old');
  await writeFile(join(target, 'access-token'), 'new');
  assert.equal(await migrateDataDir(source, target), false);
  assert.equal(await readFile(join(target, 'access-token'), 'utf8'), 'new');
});

test('migrateDataDir is a no-op when the source does not exist', async t => {
  const target = join(await temp(t), 'missing-target');
  assert.equal(await migrateDataDir(join(await temp(t), 'missing-source'), target), false);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test server/data-migration.test.ts`
Expected: FAIL，找不到 `./data-migration.js`。

- [ ] **Step 3: 实现**

```ts
import { chmod, cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FILES = [
  'access-token',
  'settings.json',
  'ui-preferences.json',
  'push-subscriptions.json',
  'push-vapid.json',
];

/**
 * Production builds default to `~/.better-herdr`. The first production start
 * from a project that already has `.better-herdr` adopts the credentials, TLS
 * pair and preferences so devices keep their sessions and HTTPS keeps working.
 * Backups, QA projects and logs deliberately stay behind.
 */
export async function migrateDataDir(source: string, target: string): Promise<boolean> {
  const sourceStat = await stat(source).catch(() => undefined);
  if (!sourceStat?.isDirectory()) return false;
  const existing = await readdir(target).catch(() => []);
  if (existing.length > 0) return false;

  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const name of FILES) {
    const body = await readFile(join(source, name)).catch(() => undefined);
    if (body === undefined) continue;
    await writeFile(join(target, name), body, { mode: 0o600 });
  }
  const tls = join(source, 'tls');
  if ((await stat(tls).catch(() => undefined))?.isDirectory()) {
    await cp(tls, join(target, 'tls'), { recursive: true });
    await chmod(join(target, 'tls'), 0o700);
  }
  return true;
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test server/data-migration.test.ts`
Expected: PASS，3 个用例全过。

- [ ] **Step 5: 提交**

```bash
git add server/data-migration.ts server/data-migration.test.ts
git commit -m "feat: 生产模式迁移现有数据目录"
```

---

### Task 4: Chromium 启动降级

**Files:**
- Modify: `server/browser.ts`
- Test: `server/browser.test.ts`

- [ ] **Step 1: 写失败测试**

在 `server/browser.test.ts` 末尾追加（沿用文件里已有的导入风格）：

```ts
test('launchChromium falls back to the system Chrome when bundled Chromium is missing', async () => {
  const calls: string[] = [];
  const fake = async (options: { channel?: string }) => {
    calls.push(options.channel ?? '');
    if (options.channel === 'chromium') throw new Error('missing chromium');
    return { ok: true } as never;
  };
  const browser = await launchChromium(fake as never, { headless: true });
  assert.deepEqual(calls, ['chromium', 'chrome']);
  assert.deepEqual(browser, { ok: true });
});

test('launchChromium reports the original error when both channels fail', async () => {
  const fake = async (options: { channel?: string }) => {
    throw new Error(`no ${options.channel}`);
  };
  await assert.rejects(launchChromium(fake as never, { headless: true }), /no chromium/);
});
```

补齐导入：`import { launchChromium } from './browser.js';`（若文件已有 `BrowserService` 导入则合并）。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test server/browser.test.ts`
Expected: FAIL，`launchChromium` 未导出。

- [ ] **Step 3: 实现**

在 `server/browser.ts` 的 `BrowserService` 之前加入：

```ts
/**
 * Playwright's bundled Chromium is optional in a self-contained deployment.
 * `chromium` covers both the Playwright cache and a `browsers/` directory next
 * to the executable; `chrome` is the last resort so preview keeps working on a
 * machine that only has Google Chrome installed.
 */
export async function launchChromium(
  launch: (options: Parameters<typeof chromium.launch>[0] & { channel?: 'chromium' | 'chrome' }) => Promise<Browser>,
  options: Parameters<typeof chromium.launch>[0],
): Promise<Browser> {
  try {
    return await launch({ ...options, channel: 'chromium' });
  } catch (error) {
    try {
      return await launch({ ...options, channel: 'chrome' });
    } catch {
      throw error;
    }
  }
}
```

把 `startBrowser` 中的：

```ts
const browser = await chromium.launch({
  channel: 'chromium',
  headless: true,
  timeout: NAV_TIMEOUT,
  ...(server ? { ... } : {}),
});
```

改为：

```ts
const browser = await launchChromium(chromium.launch.bind(chromium), {
  headless: true,
  timeout: NAV_TIMEOUT,
  ...(server ? { ... } : {}),
});
```

并把 catch 中的提示改为：

```ts
console.error('Chromium 不可用：未找到 Playwright 缓存或系统 Chrome。可在二进制旁放置 browsers/ 目录，或运行 `npx playwright install chromium`。');
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test server/browser.test.ts`
Expected: PASS，新增 2 个用例与原有用例全过。

- [ ] **Step 5: 提交**

```bash
git add server/browser.ts server/browser.test.ts
git commit -m "feat: 浏览器预览降级到系统 Chrome"
```

---

### Task 5: CLI 基础命令

**Files:**
- Create: `server/cli.ts`
- Test: `server/cli.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCli, printUrl, usage } from './cli.js';

async function temp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bh-cli-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

test('parseCli defaults to serve and understands the basic commands', () => {
  assert.deepEqual(parseCli([]), { command: 'serve' });
  assert.deepEqual(parseCli(['serve']), { command: 'serve' });
  assert.deepEqual(parseCli(['url']), { command: 'url' });
  assert.deepEqual(parseCli(['--version']), { command: 'version' });
  assert.deepEqual(parseCli(['--help']), { command: 'help' });
  assert.throws(() => parseCli(['bogus']), /未知命令/);
});

test('usage mentions every command', () => {
  for (const text of ['serve', 'url', '--version', '--help']) {
    assert.match(usage(), new RegExp(text.replace(/-/g, '\\-')));
  }
});

test('printUrl reads the token from an explicit data directory', async t => {
  const dataDir = await temp(t);
  await writeFile(join(dataDir, 'access-token'), 'token-123\n');
  const lines: string[] = [];
  const original = console.log;
  console.log = (line: string) => { lines.push(line); };
  t.after(() => { console.log = original; });
  await printUrl({ BETTER_HERDR_DATA: dataDir, PORT: '4319' }, process.cwd());
  assert.deepEqual(lines, ['http://127.0.0.1:4319/#token=token-123']);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --import tsx --test server/cli.test.ts`
Expected: FAIL，找不到 `./cli.js`。

- [ ] **Step 3: 实现 CLI**

`server/cli.ts`：

```ts
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { resolveRuntimeConfig } from './runtime-config.js';

declare const __BH_VERSION__: string | undefined;

export const VERSION = typeof __BH_VERSION__ === 'string' ? __BH_VERSION__ : '0.0.0-dev';

export type CliCommand =
  | { command: 'serve' }
  | { command: 'url' }
  | { command: 'version' }
  | { command: 'help' };

export function parseCli(argv: string[]): CliCommand {
  const [first] = argv;
  if (!first || first === 'serve') return { command: 'serve' };
  if (first === 'url') return { command: 'url' };
  if (first === '--version' || first === '-v') return { command: 'version' };
  if (first === '--help' || first === '-h') return { command: 'help' };
  throw new Error(`未知命令：${first}`);
}

export function usage(): string {
  return [
    '用法：better-herdr [命令]',
    '',
    '命令：',
    '  serve                      启动服务（默认）',
    '  url                        打印当前数据目录的访问地址',
    '  --version, -v              显示版本',
    '  --help, -h                 显示帮助',
  ].join('\n');
}

export async function printUrl(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Promise<void> {
  const runtime = resolveRuntimeConfig(env, cwd, { production: true });
  const token = (await readFile(join(runtime.dataDir, 'access-token'), 'utf8')).trim();
  const scheme = runtime.tlsRequested ? 'https' : 'http';
  console.log(`${scheme}://127.0.0.1:${runtime.port}/#token=${token}`);
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --import tsx --test server/cli.test.ts`
Expected: PASS，3 个用例全过。

- [ ] **Step 5: 提交**

```bash
git add server/cli.ts server/cli.test.ts
git commit -m "feat: 增加服务端基础 CLI 命令"
```

---

### Task 6: 入口拆分与启动接线

**Files:**
- Create: `server/bootstrap.ts`
- Create: `server/bin.ts`
- Create: `server/main.ts`
- Modify: `server/index.ts`

- [ ] **Step 1: 实现 bootstrap**

`server/bootstrap.ts`：

```ts
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Playwright reads `PLAYWRIGHT_BROWSERS_PATH` when its registry module loads,
 * which happens before the server module body runs. The production entry calls
 * this first, so a `browsers/` directory shipped next to the executable wins
 * over the user cache without changing the code that launches Chromium.
 */
export function prepareRuntime(env: NodeJS.ProcessEnv = process.env, execPath = process.execPath): void {
  if (env.PLAYWRIGHT_BROWSERS_PATH) return;
  const bundled = join(dirname(execPath), 'browsers');
  if (existsSync(bundled)) env.PLAYWRIGHT_BROWSERS_PATH = bundled;
}
```

- [ ] **Step 2: 把 index.ts 改为导出的启动函数**

`server/index.ts` 整体替换为：

```ts
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from './app.js';
import { resolveRuntimeConfig } from './runtime-config.js';
import { embeddedStatic } from './embedded-static.js';
import { materializeStatic } from './static-assets.js';
import { migrateDataDir } from './data-migration.js';

export interface StartServerOptions {
  /** Production keeps its data in the home directory and serves embedded assets. */
  production?: boolean;
}

export async function startServer(options: StartServerOptions = {}) {
  const runtime = resolveRuntimeConfig(process.env, process.cwd(), { production: options.production });
  const { dataDir, certPath, keyPath, port } = runtime;
  if (options.production && !process.env.BETTER_HERDR_DATA) {
    const migrated = await migrateDataDir(join(process.cwd(), '.better-herdr'), dataDir).catch(() => false);
    if (migrated) console.log(`Better Herdr: 已将现有数据迁移到 ${dataDir}`);
  }
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const tokenFile = join(dataDir, 'access-token');
  let token: string;
  try { token = (await readFile(tokenFile, 'utf8')).trim(); } catch { token = randomBytes(32).toString('hex'); await writeFile(tokenFile, token, { mode: 0o600 }); }
  await chmod(tokenFile, 0o600);
  let tls: { cert: Buffer; key: Buffer } | undefined;
  if (runtime.tlsRequested) {
    if (runtime.missingTlsFiles.length > 0) {
      console.error(`Better Herdr: HTTPS 已启用，但找不到 ${runtime.missingTlsFiles.join('、')}。请检查 BETTER_HERDR_TLS_CERT / BETTER_HERDR_TLS_KEY，或移除证书文件以使用 HTTP。`);
      process.exit(1);
    }
    try {
      tls = { cert: await readFile(certPath), key: await readFile(keyPath) };
    } catch (error) {
      console.error(`Better Herdr: 无法读取 HTTPS 证书或私钥：${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  }
  const roots = (process.env.BETTER_HERDR_ROOTS ?? [join(homedir(), 'Developer'), join(homedir(), 'projects'), process.cwd()].join(',')).split(',').map(p => resolve(p));
  const staticDir = embeddedStatic ? await materializeStatic(embeddedStatic, dataDir) : resolve('dist');
  const { app } = await createApp({ dataDir, token, tls, herdrSocket: process.env.BETTER_HERDR_SOCKET, allowedRoots: roots, staticDir, allowedOrigins: (process.env.BETTER_HERDR_ORIGINS ?? 'http://127.0.0.1:5173,http://localhost:5173').split(','), browserOrigins: (process.env.BETTER_HERDR_BROWSER_ORIGINS ?? '').split(',').filter(Boolean) });
  await app.listen({ port, host: '0.0.0.0' });
  console.log(`Better Herdr: ${tls ? 'https' : 'http'}://127.0.0.1:${port}/#token=${token}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { app.close().then(() => process.exit(0)); });
  return app;
}
```

`server/main.ts`（开发入口）：

```ts
import { startServer } from './index.js';

await startServer({ production: false });
```

`server/bin.ts`（生产入口）：

```ts
import { prepareRuntime } from './bootstrap.js';
import { parseCli, printUrl, usage, VERSION } from './cli.js';

// Must run before `./index.js` is imported: Playwright reads the browser path
// during module initialization.
prepareRuntime();

let cli;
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
```

注意：`parseCli` 抛错时要打印用法并退出 1：

```ts
let cli;
try { cli = parseCli(process.argv.slice(2)); }
catch (error) { console.error(error instanceof Error ? error.message : String(error)); console.error('\n' + usage()); process.exit(1); }
```

把 `bin.ts` 中直接用 `parseCli` 的部分改为上面的 try/catch。

- [ ] **Step 3: 更新 package.json 入口**

`package.json` 的 scripts 改为：

```json
"dev": "tsx watch server/main.ts",
"dev:web": "vite --host 127.0.0.1",
"build": "tsc --noEmit && vite build && node scripts/build-server.mjs",
"build:binary": "npm run build && node scripts/build-binary.mjs",
"start": "node build/server.mjs",
"start:dev": "tsx server/main.ts",
"test": "node --import tsx --test server/*.test.ts tests/*.test.ts",
"check": "tsc --noEmit"
```

（`build:server.mjs` 在 Task 7 创建；本任务先改脚本，构建命令在 Task 7 才可运行。）

- [ ] **Step 4: 运行类型检查**

Run: `npm run check`
Expected: PASS。若报 `embedded-static` 的类型问题，确认占位文件导出 `embeddedStatic: EmbeddedStatic | undefined`。

- [ ] **Step 5: 提交**

```bash
git add server/index.ts server/main.ts server/bin.ts server/bootstrap.ts package.json
git commit -m "feat: 拆分开发与生产入口"
```

---

### Task 7: 构建脚本

**Files:**
- Create: `scripts/build-server.mjs`
- Create: `scripts/build-binary.mjs`

- [ ] **Step 1: 写 build-server.mjs**

```js
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';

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
```

- [ ] **Step 2: 写 build-binary.mjs**

```js
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const root = process.cwd();
const args = process.argv.slice(2);
const target = args.find(arg => arg.startsWith('--target='))?.slice('--target='.length);
const outfile = join(root, 'release', 'better-herdr');

try {
  execFileSync('bun', ['--version'], { stdio: 'ignore' });
} catch {
  throw new Error('找不到 bun。请先安装 https://bun.sh/，或改用 `npm start` 运行 build/server.mjs。');
}

await mkdir(join(root, 'release'), { recursive: true });
const command = ['build', join(root, 'build/server.mjs'), '--compile', '--outfile', outfile];
if (target) command.push(`--target=${target}`);
execFileSync('bun', command, { stdio: 'inherit' });
await chmod(outfile, 0o755);
const size = (await stat(outfile)).size;
console.log(`Better Herdr: 已生成 ${outfile}（${(size / 1058576).toFixed(1)} MiB）`);
```

- [ ] **Step 3: 构建并验证 Node 产物**

Run:
```sh
npm run build
PORT=4397 BETTER_HERDR_DATA=/tmp/bh-build-test BETTER_HERDR_ROOTS=/tmp BETTER_HERDR_SOCKET=/tmp/none.sock node build/server.mjs
```

Expected: 打印 `Better Herdr: http://127.0.0.1:4397/#token=...`。另开终端：

```sh
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:4397/
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:4397/sw.js
```

Expected: 两个都输出 `200`。确认 `/tmp/bh-build-test/static/<buildId>/index.html` 存在。

- [ ] **Step 4: 编译单文件并验证**

Run: `npm run build:binary`
Expected: 生成 `release/better-herdr`，约 74 MiB。

```sh
PORT=4396 BETTER_HERDR_DATA=/tmp/bh-binary-test BETTER_HERDR_ROOTS=/tmp BETTER_HERDR_SOCKET=/tmp/none.sock ./release/better-herdr
```

Expected: 同样打印访问地址；`curl` 首页和 `sw.js` 均为 `200`。

- [ ] **Step 5: 提交**

```bash
git add scripts/build-server.mjs scripts/build-binary.mjs package.json
git commit -m "feat: 增加服务端打包与单二进制构建"
```

---

### Task 8: README 与端到端验收

**Files:**
- Modify: `README.md`

- [ ] **Step 1: 更新 README 的启动章节**

把「启动」一节替换为：

```markdown
## 启动

需要正在运行的 Herdr，以及至少一种已在本机配置好的 Agent CLI。浏览器预览还需要 Chromium：优先使用二进制同级的 `browsers/` 目录，其次使用 Playwright 缓存，最后退到系统安装的 Google Chrome；三者都没有时只禁用浏览器预览面板。

### 开发

```sh
npm install
npx playwright install chromium
npm run dev
npm run dev:web
```

### 生产（Node）

```sh
npm install
npm run build
npm start
```

`npm start` 运行 `build/server.mjs`，不依赖 `tsx`，也不再读取源码树。

### 单二进制

```sh
npm install
npm run build:binary
./release/better-herdr
```

二进制内嵌前端和 Playwright Node 端，数据目录默认 `~/.better-herdr`。首次从已有 `.better-herdr` 的项目目录启动时，会迁移访问令牌、TLS 证书、界面偏好与推送密钥。

常用命令：

```sh
./release/better-herdr url              # 打印访问地址
```

默认访问 `http://127.0.0.1:4310/`；`~/.better-herdr/tls/` 同时存在证书和私钥时自动使用 HTTPS。
```

- [ ] **Step 2: 更新配置表**

在配置表中把 `BETTER_HERDR_DATA` 的默认值改为 `开发：启动目录/.better-herdr；生产：~/.better-herdr`，并补充说明：显式设置时仍以变量为准。

- [ ] **Step 3: 全量验证**

Run:
```sh
npm run check
npm test
npm run build
npm run build:binary
```

Expected: 全部通过；`release/better-herdr` 约 74 MiB。

- [ ] **Step 4: 真实服务验收（手动）**

1. 停掉当前 4310 上的 `tsx watch`，避免 `EADDRINUSE`。
2. 从项目目录运行 `./release/better-herdr`，确认日志出现迁移提示。
3. 打开打印的地址，确认：登录态沿用、左侧项目/会话来自 Herdr、右栏浏览器可打开并截图、手机端 PWA 仍可加载。
4. `./release/better-herdr url` 输出与启动日志一致。
5. 重启终端后手动再运行一次，确认数据目录、登录态和 HTTPS 证书都保留。

- [ ] **Step 5: 提交**

```bash
git add README.md
git commit -m "docs: 补充生产与单二进制部署说明"
```

---

## 自检

- 规格覆盖：单二进制（Task 6/7）、内嵌前端（Task 1/7）、固定数据目录（Task 2）、迁移（Task 3）、Chromium 复用（Task 4）、基础 CLI（Task 5）、文档（Task 8）。开机自启按用户决定不做。
- 未包含 Herdr/Agent CLI/Chromium 本体的打包，符合已确认的边界。
- 类型一致性：`embeddedStatic`、`materializeStatic`、`migrateDataDir`、`launchChromium`、`parseCli`、`installService` 的名称在任务间保持一致。
