import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as files from './files.js';
import type { FilePreview } from '../shared/types.js';

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'better-herder-preview-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const outside = join(base, 'outside');
  await Promise.all([mkdir(root), mkdir(outside)]);
  await writeFile(join(outside, 'secret.png'), '<html>private</html>');
  return { base, root, outside };
}

function api() {
  assert.equal(typeof files.getFilePreview, 'function', 'exports getFilePreview');
  assert.equal(typeof files.readProjectAsset, 'function', 'exports readProjectAsset');
  assert.equal(typeof files.readProjectSiteFile, 'function', 'exports readProjectSiteFile');
  return files;
}

async function rejectsSafely(action: () => Promise<unknown>, status: number, ...privatePaths: string[]) {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof files.FileServiceError);
    assert.equal(error.statusCode, status);
    assert.ok(error.message.length);
    for (const path of privatePaths) assert.ok(!error.message.includes(path), error.message);
    assert.equal((error as NodeJS.ErrnoException).path, undefined);
    assert.equal(error.cause, undefined);
    return true;
  });
}

function box(type: string, data: Buffer) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + data.length);
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, data]);
}

function ftyp(brand: string, compatible = brand) {
  return box('ftyp', Buffer.concat([Buffer.from(brand), Buffer.alloc(4), Buffer.from(compatible)]));
}

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const wav = Buffer.alloc(46);
wav.write('RIFF'); wav.writeUInt32LE(38, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(2, 40);

test('preview APIs are exported', () => { api(); });

for (const [name, kind, mime, content, language] of [
  ['sample.ts', 'text', 'text/plain', 'const 文本 = "你好";\n', 'typescript'],
  ['README.md', 'markdown', 'text/markdown', '# 标题\n', 'markdown'],
  ['page.HTML', 'html', 'text/html', '<!doctype html><html><body>hello</body></html>', 'html'],
  ['page.htm', 'html', 'text/html', '<p>fragment</p>', 'html'],
  ['settings.json', 'text', 'application/json', '{"enabled":true}', 'json'],
  ['LICENSE', 'text', 'text/plain', 'Copyright\n', 'plaintext'],
  ['empty.txt', 'text', 'text/plain', '', 'plaintext'],
] as const) {
  test(`previews ${name} as UTF-8 ${kind}`, async t => {
    const { root } = await fixture(t);
    await writeFile(join(root, name), content);
    assert.deepEqual(await api().getFilePreview(root, name), {
      path: name, kind, mime, size: Buffer.byteLength(content), content, language, encoding: 'utf-8',
    });
    const asset = await api().readProjectAsset(root, name);
    assert.equal(asset.mime, mime);
    assert.equal(asset.buffer.toString(), content);
  });
}

const media: [string, FilePreview['kind'], string, Buffer][] = [
  ['image.PNG', 'image', 'image/png', png],
  ['image.jpg', 'image', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...Buffer.from('JFIF\0'), 0xff, 0xd9])],
  ['image.jpeg', 'image', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0, 4, 0, 0, 0xff, 0xd9])],
  ['image.gif', 'image', 'image/gif', gif],
  ['image.webp', 'image', 'image/webp', Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')],
  ['image.bmp', 'image', 'image/bmp', Buffer.concat([Buffer.from('BM'), Buffer.alloc(52)])],
  ['image.avif', 'image', 'image/avif', ftyp('avif')],
  ['image.ico', 'image', 'image/x-icon', Buffer.from([0, 0, 1, 0, 1, 0, ...Array(16).fill(0)])],
  ['image.svg', 'image', 'image/svg+xml', Buffer.from('\uFEFF<?xml version="1.0"?>\n<!-- image --><svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>')],
  ['document.pdf', 'pdf', 'application/pdf', Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF')],
  ['audio.mp3', 'audio', 'audio/mpeg', Buffer.from([0xff, 0xfb, 0x90, 0x64, ...Array(413).fill(0)])],
  ['tagged.mp3', 'audio', 'audio/mpeg', Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x64, ...Array(413).fill(0)])],
  ['audio.wav', 'audio', 'audio/wav', wav],
  ['audio.m4a', 'audio', 'audio/mp4', ftyp('M4A ', 'isom')],
  ['audio.ogg', 'audio', 'audio/ogg', Buffer.concat([Buffer.from('OggS'), Buffer.alloc(22), Buffer.from([1, 19]), Buffer.from('OpusHead'), Buffer.alloc(11)])],
  ['audio.flac', 'audio', 'audio/flac', Buffer.concat([Buffer.from('fLaC'), Buffer.from([0x80, 0, 0, 34]), Buffer.alloc(34)])],
  ['video.mp4', 'video', 'video/mp4', ftyp('isom', 'mp42')],
  ['video.webm', 'video', 'video/webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84, ...Buffer.from('webm')])],
  ['video.mov', 'video', 'video/quicktime', ftyp('qt  ')],
  ['classic.mov', 'video', 'video/quicktime', box('moov', Buffer.alloc(8))],
];

for (const [name, kind, mime, buffer] of media) {
  test(`returns ${name} metadata and byte-exact asset`, async t => {
    const { root } = await fixture(t);
    await writeFile(join(root, name), buffer);
    assert.deepEqual(await api().getFilePreview(root, name), { path: name, kind, mime, size: buffer.length });
    assert.deepEqual(await api().readProjectAsset(root, name), { path: name, mime, size: buffer.length, buffer });
  });
}

test('image extension mismatch safely sniffs actual image MIME for preview and asset', async t => {
  const { root } = await fixture(t);
  for (const [, kind, mime, buffer] of media) {
    if (kind !== 'image') continue;
    const path = mime === 'image/png' ? 'mismatch.jpg' : 'mismatch.png';
    await writeFile(join(root, path), buffer);
    assert.deepEqual(await api().getFilePreview(root, path), { path, kind, mime, size: buffer.length });
    assert.deepEqual(await api().readProjectAsset(root, path), { path, mime, size: buffer.length, buffer });
  }
});

test('supports UTF-8 BOM but never fabricates decoding for binary or invalid text', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'bom.md'), '\uFEFF# Hello');
  assert.equal((await api().getFilePreview(root, 'bom.md')).content, '# Hello');
  for (const [name, data] of [
    ['binary.bin', Buffer.from([0, 1, 2])],
    ['invalid.txt', Buffer.from([0xc3, 0x28])],
    ['controls.txt', Buffer.from('a\x01b')],
    ['utf16.txt', Buffer.from('\uFEFF你好', 'utf16le')],
  ] as const) {
    await writeFile(join(root, name), data);
    const preview = await api().getFilePreview(root, name);
    assert.equal(preview.kind, 'unsupported');
    assert.ok(preview.reason);
    assert.equal(preview.content, undefined);
    await rejectsSafely(() => api().readProjectAsset(root, name), 415, root);
  }
});

test('rejects HTML disguised as each media type and mismatched container brands', async t => {
  const { root } = await fixture(t);
  for (const [name] of media) {
    await writeFile(join(root, name), '<!doctype html><html><script>alert(1)</script></html>');
    const preview = await api().getFilePreview(root, name);
    assert.equal(preview.kind, 'unsupported', name);
    assert.equal(preview.mime, 'application/octet-stream', name);
    assert.ok(preview.reason, name);
    await rejectsSafely(() => api().readProjectAsset(root, name), 415, root);
  }
  for (const [name, data] of [
    ['wrong.avif', ftyp('isom')], ['wrong.mp4', ftyp('avif')], ['wrong.png', wav],
    ['wrong.mp3', png], ['wrong.wav', gif], ['wrong.webm', png],
    ['wrong-audio.mp3', wav], ['wrong-video.mp4', media.find(([name]) => name === 'video.webm')![3]],
  ] as const) {
    await writeFile(join(root, name), data);
    assert.equal((await api().getFilePreview(root, name)).kind, 'unsupported');
    await rejectsSafely(() => api().readProjectAsset(root, name), 415, root);
  }
});

test('text up to 2 MiB arrives whole, larger text is paged, and media is capped at 25 MiB', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'limit.txt'), Buffer.alloc(2 * 1024 * 1024, 0x61));
  const whole = await api().getFilePreview(root, 'limit.txt');
  assert.equal(whole.size, 2 * 1024 * 1024);
  assert.equal(whole.paged, undefined);
  assert.equal(whole.content, 'a'.repeat(2 * 1024 * 1024));
  await truncate(join(root, 'limit.txt'), 2 * 1024 * 1024 + 1);
  const first = await api().getFilePreview(root, 'limit.txt');
  assert.equal(first.size, 2 * 1024 * 1024 + 1);
  assert.equal(first.paged, true);
  assert.equal(Buffer.byteLength(first.content ?? ''), 256 * 1024);
  assert.equal(first.nextOffset, 256 * 1024);
  await writeFile(join(root, 'limit.png'), png);
  await truncate(join(root, 'limit.png'), 25 * 1024 * 1024);
  assert.equal((await api().getFilePreview(root, 'limit.png')).size, 25 * 1024 * 1024);
  assert.equal((await api().readProjectAsset(root, 'limit.png')).buffer.length, 25 * 1024 * 1024);
  await rejectsSafely(() => files.readProjectFile(root, 'limit.png'), 413, root);
  await truncate(join(root, 'limit.png'), 25 * 1024 * 1024 + 1);
  await rejectsSafely(() => api().getFilePreview(root, 'limit.png'), 413, root);
  await rejectsSafely(() => api().readProjectAsset(root, 'limit.png'), 413, root);
  await rejectsSafely(() => api().readProjectAsset(root, 'limit.txt'), 413, root);
});

test('paged text chunks rejoin into the file without splitting UTF-8 characters', async t => {
  const { root } = await fixture(t);
  const body = '你好，世界 12345\n'.repeat(100_000);
  await writeFile(join(root, 'big.txt'), body);
  let content = '', offset: number | undefined, chunks = 0;
  let last: FilePreview | undefined;
  do {
    last = await api().getFilePreview(root, 'big.txt', undefined, offset);
    assert.equal(last.paged, true);
    assert.ok(Buffer.byteLength(last.content ?? '') <= 256 * 1024, 'a chunk stays within its byte budget');
    content += last.content ?? '';
    offset = last.nextOffset;
    chunks++;
  } while (offset !== undefined);
  assert.ok(chunks > 1, 'the fixture spans several chunks');
  assert.equal(content, body);
  assert.equal(last?.size, Buffer.byteLength(body));
  await rejectsSafely(() => api().getFilePreview(root, 'big.txt', undefined, -1), 400, root);
  await rejectsSafely(() => api().getFilePreview(root, 'big.txt', undefined, 1.5), 400, root);
  await writeFile(join(root, 'pixel.png'), png);
  await rejectsSafely(() => api().getFilePreview(root, 'pixel.png', undefined, 0), 400, root);
});

test('parent-relative previews are decided by the preview scope, not the project boundary', async t => {
  const { root, outside } = await fixture(t);
  await mkdir(join(root, 'sub'));
  await writeFile(join(root, 'sub', 'inside.txt'), 'inside');
  await writeFile(join(outside, 'outside.txt'), 'outside');
  // A `..` that stays inside the project is ordinary path normalization.
  assert.equal((await api().getFilePreview(root, 'sub/../sub/inside.txt')).content, 'inside');
  // Leaving the project is denied by "project" and by roots that do not cover the target.
  await rejectsSafely(() => api().getFilePreview(root, '../outside/outside.txt'), 403);
  await rejectsSafely(() => api().getFilePreview(root, '../outside/outside.txt', { scope: 'roots', allowedRoots: [] }), 403);
  // The same path follows the widened scope.
  assert.equal((await api().getFilePreview(root, '../outside/outside.txt', { scope: 'roots', allowedRoots: [outside] })).content, 'outside');
  assert.equal((await api().getFilePreview(root, '../outside/outside.txt', { scope: 'any', allowedRoots: [] })).content, 'outside');
});

test('parent-relative previews still reject symlinks escaping an allowed root', async t => {
  const { base, root, outside } = await fixture(t);
  await symlink(outside, join(root, 'linked-outside'), 'dir');
  await writeFile(join(outside, 'secret.txt'), 'private');
  await rejectsSafely(() => api().getFilePreview(root, '../outside/secret.txt', { scope: 'roots', allowedRoots: [root] }), 403, base);
  await rejectsSafely(() => api().getFilePreview(root, 'linked-outside/secret.txt'), 403, base);
});

test('site reads keep bytes intact and pick a browser MIME from the extension', async t => {
  const { root } = await fixture(t);
  const html = '<!doctype html><script>window.ok = true</script>';
  await writeFile(join(root, 'page.html'), html);
  await writeFile(join(root, 'app.js'), 'window.ok = true;');
  await writeFile(join(root, 'app.css'), 'body { color: red }');
  await writeFile(join(root, 'data.json'), '{"ok":true}');
  await writeFile(join(root, 'pixel.png'), png);
  await writeFile(join(root, 'raw.bin'), Buffer.from([0, 1, 2]));
  assert.deepEqual(await api().readProjectSiteFile(root, 'page.html'), {
    path: 'page.html', mime: 'text/html; charset=utf-8', size: Buffer.byteLength(html), buffer: Buffer.from(html),
  });
  assert.equal((await api().readProjectSiteFile(root, 'app.js')).mime, 'text/javascript; charset=utf-8');
  assert.equal((await api().readProjectSiteFile(root, 'app.css')).mime, 'text/css; charset=utf-8');
  assert.equal((await api().readProjectSiteFile(root, 'data.json')).mime, 'application/json');
  assert.deepEqual((await api().readProjectSiteFile(root, 'pixel.png')).buffer, png);
  assert.equal((await api().readProjectSiteFile(root, 'pixel.png')).mime, 'image/png');
  assert.equal((await api().readProjectSiteFile(root, 'raw.bin')).mime, 'application/octet-stream');
});

test('site reads keep project boundaries, the 25 MiB cap and sanitized errors', async t => {
  const { base, root, outside } = await fixture(t);
  await writeFile(join(root, 'safe.html'), '<p>ok</p>');
  await writeFile(join(outside, 'secret.html'), '<p>private</p>');
  await symlink(join(outside, 'secret.html'), join(root, 'escape.html'));
  for (const path of ['../outside/secret.html', join(outside, 'secret.html'), 'escape.html', join(root, 'safe.html')]) {
    await rejectsSafely(() => api().readProjectSiteFile(root, path), 403, base, outside);
  }
  for (const path of ['bad\0path', '..\\outside\\secret.html', null as unknown as string]) {
    await rejectsSafely(() => api().readProjectSiteFile(root, path), 400, base);
  }
  await rejectsSafely(() => api().readProjectSiteFile(root, ''), 400, base);
  await rejectsSafely(() => api().readProjectSiteFile(root, 'missing.html'), 404, base);
  assert.equal((await api().readProjectSiteFile(root, join(outside, 'secret.html'), { scope: 'roots', allowedRoots: [outside] })).size, Buffer.byteLength('<p>private</p>'));
  await writeFile(join(root, 'big.js'), Buffer.alloc(0));
  await truncate(join(root, 'big.js'), 25 * 1024 * 1024 + 1);
  await rejectsSafely(() => api().readProjectSiteFile(root, 'big.js'), 413, base);
});

test('both preview APIs preserve boundaries and sanitized errors', async t => {
  const { base, root, outside } = await fixture(t);
  await writeFile(join(root, 'safe.png'), png);
  await writeFile(join(root, '.env'), 'private');
  await symlink(join(root, 'safe.png'), join(root, 'alias.png'));
  await symlink(join(outside, 'secret.png'), join(root, 'escape.png'));
  await symlink(outside, join(root, 'external'), 'dir');
  await symlink(join(root, '.env'), join(root, 'hidden.txt'));
  await mkdir(join(root, 'node_modules'));
  await writeFile(join(root, 'node_modules', 'secret.txt'), 'private');
  for (const read of [api().getFilePreview, api().readProjectAsset]) {
    assert.equal((await read(root, './alias.png')).path, 'alias.png');
    for (const path of ['.env', 'hidden.txt', 'node_modules/secret.txt']) {
      assert.equal((await read(root, path)).path, path);
    }
    for (const path of ['../outside/secret.png', join(outside, 'secret.png'), 'escape.png', 'external/secret.png', 'C:/secret.png']) {
      await rejectsSafely(() => read(root, path), 403, base, outside);
    }
    for (const path of ['bad\0path', '..\\outside\\secret.png', null as unknown as string]) {
      await rejectsSafely(() => read(root, path), 400, base);
    }
    await rejectsSafely(() => read(root, ''), 400, base);
    await rejectsSafely(() => read(root, 'missing.png'), 404, base);
    await rejectsSafely(() => read('relative-root', 'safe.png'), 400, base);
  }
  await rename(root, join(base, 'original'));
  await symlink(outside, root, 'dir');
  for (const read of [api().getFilePreview, api().readProjectAsset]) {
    await rejectsSafely(() => read(root, 'secret.png'), 403, base, outside);
  }
});

test('both preview APIs reject named pipes without blocking and device symlinks', { timeout: 2_000 }, async t => {
  if (process.platform === 'win32') return t.skip('POSIX special files');
  const { root } = await fixture(t);
  execFileSync('mkfifo', [join(root, 'pipe.png')]);
  await symlink('/dev/zero', join(root, 'device.png'));
  for (const read of [api().getFilePreview, api().readProjectAsset]) {
    await rejectsSafely(() => read(root, 'pipe.png'), 400, root);
    await rejectsSafely(() => read(root, 'device.png'), 403, '/dev/zero');
  }
});

test('both preview APIs sanitize unreadable file errors', async t => {
  if (process.getuid?.() === 0) return t.skip('root bypasses filesystem permissions');
  const { root } = await fixture(t);
  const path = join(root, 'private.png');
  await writeFile(path, png);
  await chmod(path, 0);
  try {
    for (const read of [api().getFilePreview, api().readProjectAsset]) {
      await rejectsSafely(() => read(root, 'private.png'), 403, root, path);
    }
  } finally { await chmod(path, 0o600); }
});
