import type { Status } from '../shared/types';

export const STATUS_TEXT: Record<Status, string> = {
  idle: '就绪',
  running: '进行中',
  queued: '等待中',
  done: '已完成',
  error: '出错',
  cancelled: '已停止',
};

/** Normalize status values that arrive from native CLI records as well. */
export function statusLabel(status: string | undefined): string {
  if (!status) return '';
  if (status in STATUS_TEXT) return STATUS_TEXT[status as Status];
  if (/fail|error/i.test(status)) return STATUS_TEXT.error;
  if (/done|complete|success/i.test(status)) return STATUS_TEXT.done;
  if (/cancel|stop|abort/i.test(status)) return STATUS_TEXT.cancelled;
  return STATUS_TEXT.running;
}
