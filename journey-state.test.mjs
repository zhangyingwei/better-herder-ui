import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspace, getThread, dispatch, advance, simulateRetry } from "./journey-state.mjs";

function start(state) {
  return dispatch(state, { type: "SEND", text: "修复手机图片上传失败，保留图片并支持单张重试。", now: 0 });
}
function firstResult() { return advance(start(createWorkspace()), 12000); }
function fixedResult() {
  let state = firstResult();
  state = dispatch(state, { type: "INSPECT", version: 1 });
  state = dispatch(state, { type: "TRY_RETRY" });
  state = dispatch(state, { type: "FEEDBACK", text: "只重试失败的图片，已经成功的图片不要重复上传。", now: 13000 });
  return advance(state, 25000);
}

test("发送要求后进入执行状态，执行结束才产生可检查的版本", () => {
  const initial = createWorkspace();
  let state = start(initial);
  assert.equal(getThread(state).phase, "running");
  assert.equal(getThread(initial).phase, "draft");
  assert.equal(getThread(state).messages[0].text.includes("保留图片"), true);
  assert.equal(getThread(state).revisions.length, 0);
  state = advance(state, 12000);
  assert.equal(getThread(state).phase, "review");
  assert.equal(getThread(state).revisions[0].number, 1);
  assert.equal(getThread(state).revisions[0].retryScope, "all");
});

test("切换项目不停止执行，回来保留草稿和正在检查的内容", () => {
  let state = start(createWorkspace());
  state = dispatch(state, { type: "SET_DRAFT", text: "还要留意窄屏布局" });
  state = dispatch(state, { type: "SWITCH_PROJECT", projectId: "notes" });
  state = advance(state, 12000);
  assert.equal(state.activeProject, "notes");
  assert.equal(getThread(state, "shop").phase, "review");
  state = dispatch(state, { type: "SWITCH_PROJECT", projectId: "shop" });
  state = dispatch(state, { type: "INSPECT", version: 1 });
  state = dispatch(state, { type: "SET_INSPECTION_VIEW", view: "diff" });
  state = dispatch(state, { type: "SWITCH_PROJECT", projectId: "notes" });
  state = dispatch(state, { type: "SWITCH_PROJECT", projectId: "shop" });
  assert.equal(getThread(state).draft, "还要留意窄屏布局");
  assert.equal(getThread(state).inspection.view, "diff");
  assert.equal(getThread(state).inspection.version, 1);
});

test("第一版重试会重复上传成功图片，第二版只重试失败图片", () => {
  const first = firstResult();
  const revision1 = getThread(first).revisions[0];
  const observed = simulateRetry(revision1);
  assert.deepEqual(observed.requests, ["image-1", "image-2"]);
  assert.equal(observed.duplicate, true);
  const fixed = fixedResult();
  const revisions = getThread(fixed).revisions;
  assert.equal(revisions.length, 2);
  assert.equal(revisions[0].retryScope, "all");
  assert.equal(revisions[1].retryScope, "failed");
  assert.deepEqual(simulateRetry(revisions[1]).requests, ["image-2"]);
  assert.equal(simulateRetry(revisions[1]).duplicate, false);
  assert.ok(revisions[1].files.some(file => file.after.includes("retryOne")));
});

test("反馈带上检查版本和复现记录，旧版内容保持不变", () => {
  const state = fixedResult();
  const thread = getThread(state);
  const feedback = thread.messages.find(message => message.kind === "feedback");
  assert.equal(feedback.context.version, 1);
  assert.equal(feedback.context.observation.duplicate, true);
  assert.equal(thread.phase, "review");
  assert.equal(thread.revisions[0].checked, false);
  assert.equal(thread.revisions[1].checked, false);
});

test("未检查、旧版和执行中不能完成当前工作，检查最新版后可以完成", () => {
  let state = firstResult();
  state = dispatch(state, { type: "ACCEPT" });
  assert.equal(getThread(state).phase, "review");
  state = fixedResult();
  state = dispatch(state, { type: "INSPECT", version: 1 });
  state = dispatch(state, { type: "TRY_RETRY" });
  state = dispatch(state, { type: "ACCEPT" });
  assert.equal(getThread(state).phase, "review");
  state = dispatch(state, { type: "INSPECT", version: 2 });
  state = dispatch(state, { type: "TRY_RETRY" });
  state = dispatch(state, { type: "ACCEPT" });
  assert.equal(getThread(state).phase, "done");
  assert.equal(getThread(state).acceptedVersion, 2);
  assert.equal(getThread(state).revisions[1].accepted, true);
});

test("另一个项目回答阻塞问题后独立推进并产生结果", () => {
  let state = createWorkspace();
  state = dispatch(state, { type: "SWITCH_PROJECT", projectId: "notes" });
  state = dispatch(state, { type: "ANSWER", answer: "离线保留内容，联网后自动保存", now: 0 });
  assert.equal(getThread(state).phase, "running");
  state = advance(state, 12000);
  assert.equal(getThread(state).phase, "review");
  assert.equal(getThread(state).revisions[0].scenario, "notes");
  assert.equal(getThread(state, "shop").phase, "draft");
});

test("保存方案的不同选择改变结果、预览策略和对应代码", () => {
  let state = dispatch(createWorkspace(), { type: "SWITCH_PROJECT", projectId: "notes" });
  state = dispatch(state, { type: "ANSWER", answer: "保存失败时提醒我，让我手动重试", now: 0 });
  state = advance(state, 12000);
  const result = getThread(state).revisions[0];
  assert.equal(result.savePolicy, "manual");
  assert.ok(result.summary.some(text => text.includes("手动")));
  assert.ok(result.files[0].after.includes("retry-required"));
});

test("执行时补充要求会排队，首轮结束后按顺序继续执行", () => {
  let state = start(createWorkspace());
  state = dispatch(state, { type: "SEND", text: "单张重试还要补充测试", now: 1000 });
  assert.equal(getThread(state).queue.length, 1);
  assert.equal(getThread(state).revisions.length, 0);
  state = advance(state, 12000);
  assert.equal(getThread(state).phase, "running");
  assert.equal(getThread(state).queue.length, 0);
  assert.equal(getThread(state).revisions.length, 1);
  state = advance(state, 25000);
  assert.equal(getThread(state).phase, "review");
  assert.equal(getThread(state).revisions.length, 2);
});
