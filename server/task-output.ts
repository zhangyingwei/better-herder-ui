import { open, lstat } from 'node:fs/promises';
import { basename, dirname, isAbsolute } from 'node:path';

const TAIL_BYTES = 64 * 1024;
const TASK_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** A background task's output is a local file named after its own ID; nothing else is readable. */
export class TaskOutputError extends Error {}

export interface TaskOutput { output: string; truncated: boolean; size: number }

function checkedPath(path: unknown, taskId: string): string {
  if (!TASK_ID.test(taskId)) throw new TaskOutputError('后台任务 ID 无效');
  if (typeof path !== 'string' || !path || path.includes('\0') || !isAbsolute(path)) throw new TaskOutputError('后台任务输出路径无效');
  if (basename(path) !== `${taskId}.output` || basename(dirname(path)) !== 'tasks') throw new TaskOutputError('后台任务输出路径无效');
  return path;
}

/** Read the tail the CLI writes; a symlink or a swapped device is refused like the project files. */
export async function readTaskOutput(path: unknown, taskId: string, limit = TAIL_BYTES): Promise<TaskOutput> {
  const target = checkedPath(path, taskId);
  const info = await lstat(target).catch(() => { throw new TaskOutputError('后台任务的输出文件已不存在'); });
  if (!info.isFile() || info.isSymbolicLink()) throw new TaskOutputError('后台任务的输出不是常规文件');
  const size = info.size;
  const cap = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), TAIL_BYTES) : TAIL_BYTES;
  const start = Math.max(0, size - cap);
  const handle = await open(target, 'r');
  try {
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    let output = buffer.subarray(0, bytesRead).toString('utf8');
    // A tail can begin inside a multibyte character; that one replacement is not part of the log.
    if (start > 0) output = output.replace(/^�+/, '');
    return { output, truncated: start > 0, size };
  } finally {
    await handle.close();
  }
}
