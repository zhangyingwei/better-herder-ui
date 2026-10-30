import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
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

  const staging = join(root, `.${bundle.buildId}.${process.pid}.tmp`);
  await rm(staging, { recursive: true, force: true });
  try {
    await mkdir(staging, { recursive: true });
    for (const [key, encoded] of Object.entries(bundle.files)) {
      const file = join(staging, relativeFile(key));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, gunzipSync(Buffer.from(encoded, 'base64')));
    }
    // A half-written target from a crashed process must not be reused; a
    // complete one belongs to a running process and must not be deleted.
    const complete = await stat(join(target, 'index.html')).then(facts => facts.isFile(), () => false);
    if (complete) {
      await rm(staging, { recursive: true, force: true });
    } else {
      await rm(target, { recursive: true, force: true });
      await rename(staging, target);
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }

  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== bundle.buildId && BUILD_ID.test(entry.name)) {
      await rm(join(root, entry.name), { recursive: true, force: true });
    }
  }
  return target;
}
