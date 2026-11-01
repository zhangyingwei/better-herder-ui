import test from 'node:test';
import assert from 'node:assert/strict';
import { backgroundStatusLabel, orderBackgroundTasks } from '../src/background-tasks.js';
import type { BackgroundTaskInfo } from '../shared/types.js';

const task = (id: string, status: BackgroundTaskInfo['status'], target = 'npm run dev'): BackgroundTaskInfo => ({
  id, agentId: 'a', panelId: 'p', name: 'Bash', target, status,
});

test('running tasks come first and finished tasks keep newest-first order', () => {
  const tasks = [task('done-1', 'done'), task('running-1', 'running'), task('failed', 'error'), task('running-2', 'running')];
  assert.deepEqual(orderBackgroundTasks(tasks).map(item => item.id), ['running-2', 'running-1', 'failed', 'done-1']);
});

test('status copy covers every terminal state', () => {
  assert.equal(backgroundStatusLabel('running'), '后台运行中');
  assert.equal(backgroundStatusLabel('done'), '后台完成');
  assert.equal(backgroundStatusLabel('error'), '后台失败');
  assert.equal(backgroundStatusLabel('cancelled'), '已停止');
});
