import type { BackgroundTask, BackgroundTaskInfo } from '../shared/types';

/** Running tasks first, then finished ones, newest first inside each group. */
export function orderBackgroundTasks(tasks: BackgroundTaskInfo[]): BackgroundTaskInfo[] {
  return [...tasks.filter(task => task.status === 'running').reverse(), ...tasks.filter(task => task.status !== 'running').reverse()];
}

export function backgroundStatusLabel(status: BackgroundTask['status']): string {
  return status === 'running' ? '后台运行中' : status === 'error' ? '后台失败' : status === 'cancelled' ? '已停止' : '后台完成';
}
