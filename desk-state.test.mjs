import test from "node:test";
import assert from "node:assert/strict";
import { createDesk, paneIds, tabOf, reduceDesk, tickDesk } from "./desk-state.mjs";

const run = (state, type, args = {}) => reduceDesk(state, { type, ...args });

test("项目包含独立 Tab，每个 Tab 保留自己的分屏树和 Panel 焦点", () => {
  let state = createDesk(0);
  assert.deepEqual(paneIds(tabOf(state).layout), ["builder", "reviewer", "preview"]);
  state = run(state, "FOCUS", { paneId: "reviewer" });
  state = run(state, "SET_DRAFT", { paneId: "reviewer", text: "检查单张重试" });
  state = run(state, "SWITCH_TAB", { tabId: "payments" });
  assert.equal(tabOf(state).id, "payments");
  assert.equal(state.panes.payment.status, "running");
  state = run(state, "SWITCH_TAB", { tabId: "upload" });
  assert.equal(tabOf(state).focus, "reviewer");
  assert.equal(state.panes.reviewer.draft, "检查单张重试");
});

test("分屏增加真实 Panel，支持缩放、交换、隐藏和恢复且不停止进程", () => {
  let state = createDesk(0);
  state = run(state, "SPLIT", { target: "builder", kind: "terminal", axis: "y" });
  const newId = paneIds(tabOf(state).layout).find(id => !["builder", "reviewer", "preview"].includes(id));
  assert.ok(newId);
  assert.equal(state.panes[newId].kind, "terminal");
  state = run(state, "ZOOM", { paneId: "builder" });
  assert.equal(tabOf(state).zoom, "builder");
  assert.equal(paneIds(tabOf(state).layout).length, 4);
  state = run(state, "SWAP", { a: "builder", b: "preview" });
  assert.equal(paneIds(tabOf(state).layout)[0], "preview");
  state = run(state, "HIDE", { paneId: newId });
  assert.equal(paneIds(tabOf(state).layout).includes(newId), false);
  assert.equal(state.panes[newId].alive, true);
  assert.ok(tabOf(state).hidden.includes(newId));
  state = run(state, "RESTORE", { paneId: newId, target: "builder" });
  assert.ok(paneIds(tabOf(state).layout).includes(newId));
});

test("切到另一个项目后，后台 Tab 的执行继续并正确更新结果", () => {
  let state = createDesk(0);
  state = run(state, "SWITCH_PROJECT", { projectId: "notes" });
  assert.equal(state.activeProject, "notes");
  state = tickDesk(state, 12000);
  assert.equal(state.activeProject, "notes");
  assert.equal(state.panes.payment.status, "ready");
  assert.ok(state.panes.tests.output.some(line => line.includes("passed")));
});

test("审查交接绑定来源 Tab 和版本，审查结论能交回指定实现 Panel", () => {
  let state = run(createDesk(0), "REVIEW", { source: "builder", target: "reviewer", now: 0 });
  assert.equal(state.panes.reviewer.status, "running");
  assert.equal(state.panes.reviewer.inbox[0].version, 1);
  assert.equal(state.panes.reviewer.inbox[0].tabId, "upload");
  state = tickDesk(state, 6000);
  assert.equal(state.panes.reviewer.finding.version, 1);
  assert.equal(state.panes.reviewer.finding.kind, "issue");
  state = run(state, "HANDOFF", { source: "reviewer", target: "builder", now: 7000 });
  assert.equal(state.panes.builder.status, "running");
  state = tickDesk(state, 15000);
  assert.equal(state.projects.shop.version, 2);
  assert.equal(state.projects.shop.revisions[1].scope, "failed");
  assert.equal(state.projects.shop.revisions[1].source, "reviewer");
});

test("预览复现随版本变化，修正后审查旧结论标记失效并能重新审查", () => {
  let state = run(createDesk(0), "TRY_PREVIEW", { paneId: "preview" });
  assert.equal(state.panes.preview.observation.duplicate, true);
  state = run(state, "REVIEW", { source: "builder", target: "reviewer", now: 0 });
  state = tickDesk(state, 6000);
  state = run(state, "HANDOFF", { source: "reviewer", target: "builder", now: 7000 });
  state = tickDesk(state, 15000);
  assert.equal(state.panes.reviewer.status, "stale");
  assert.equal(state.panes.preview.observation, null);
  state = run(state, "TRY_PREVIEW", { paneId: "preview" });
  assert.equal(state.panes.preview.observation.duplicate, false);
  state = run(state, "REVIEW", { source: "builder", target: "reviewer", now: 16000 });
  state = tickDesk(state, 22000);
  assert.equal(state.panes.reviewer.finding.kind, "pass");
  assert.equal(state.panes.reviewer.checkedVersion, 2);
});

test("调整分屏比例受边界限制，Panel 移到新 Tab 后执行与草稿保留", () => {
  let state = run(createDesk(0), "RESIZE", { splitId: "main", ratio: 1 });
  assert.equal(tabOf(state).layout.ratio, .75);
  state = run(state, "SET_DRAFT", { paneId: "reviewer", text: "未发送的检查要求" });
  state = run(state, "MOVE_TO_TAB", { paneId: "reviewer", title: "单独审查" });
  assert.equal(tabOf(state).title, "单独审查");
  assert.deepEqual(paneIds(tabOf(state).layout), ["reviewer"]);
  assert.equal(state.panes.reviewer.draft, "未发送的检查要求");
  assert.equal(state.panes.reviewer.alive, true);
});

test("Tab 默认聚焦一处工作，只有主动对照才平铺，且模式按 Tab 记住", () => {
  let state = createDesk(0);
  assert.equal(tabOf(state).mode, "focus");
  state = reduceDesk(state, { type: "SET_MODE", mode: "split" });
  assert.equal(tabOf(state).mode, "split");
  state = reduceDesk(state, { type: "SWITCH_TAB", tabId: "payments" });
  assert.equal(tabOf(state).mode, "focus");
  state = reduceDesk(state, { type: "SWITCH_TAB", tabId: "upload" });
  assert.equal(tabOf(state).mode, "split");
  state = reduceDesk(state, { type: "SET_MODE", mode: "focus" });
  assert.equal(tabOf(state).zoom, null);
});
