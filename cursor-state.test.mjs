import test from "node:test";
import assert from "node:assert/strict";
import { createCursor, dispatch, tick, activeTabOf } from "./cursor-state.mjs";

const run = (state, type, args = {}) => dispatch(state, { type, ...args });

test("打开文件复用已有 Tab，关闭后回到相邻 Tab", () => {
  let state = createCursor(0);
  state = run(state, "OPEN_FILE", { path: "src/hooks/useUpload.ts" });
  assert.equal(state.tabs.length, 2);
  assert.equal(activeTabOf(state).path, "src/hooks/useUpload.ts");
  state = run(state, "OPEN_FILE", { path: "src/hooks/useUpload.ts" });
  assert.equal(state.tabs.length, 2);
  state = run(state, "CLOSE_TAB", { tabId: state.activeTab });
  assert.equal(state.tabs.length, 1);
  assert.equal(activeTabOf(state).path, "src/components/UploadGallery.tsx");
});

test("审查 diff 后应用补丁会更新文件、标记未保存并关闭 diff", () => {
  let state = createCursor(0);
  state = run(state, "OPEN_PATCH", { patchId: "p1" });
  assert.equal(activeTabOf(state).patchId, "p1");
  state = run(state, "ACCEPT_PATCH", { patchId: "p1" });
  assert.ok(state.files["src/components/UploadGallery.tsx"].includes("retryOne"));
  assert.equal(state.tabs.some(tab => tab.patchId === "p1"), false);
  assert.equal(state.tabs.find(tab => tab.path === "src/components/UploadGallery.tsx").dirty, true);
});

test("全部应用会同时写入多个文件并保持 Tab 存在", () => {
  let state = createCursor(0);
  state = run(state, "ACCEPT_ALL");
  assert.ok(state.files["tests/upload.test.ts"].includes("retries only the failed image"));
  assert.equal(state.tabs.filter(tab => tab.patchId).length, 0);
  assert.equal(state.tabs.every(tab => tab.dirty), true);
});

test("发送 Agent 要求后进入执行，结束后追加回复", () => {
  let state = createCursor(0);
  const before = state.chat.messages.length;
  state = run(state, "SEND_CHAT", { text: "再补一个失败重试的测试", now: 1000 });
  assert.equal(state.chat.run.stage, 0);
  assert.equal(state.chat.messages.length, before + 1);
  state = tick(state, 8000);
  assert.equal(state.chat.run, null);
  assert.equal(state.chat.messages.length, before + 2);
  assert.equal(state.chat.messages.at(-1).role, "assistant");
});

test("内联编辑会生成新的 diff，接受后写入目标文件", () => {
  let state = createCursor(0);
  state = run(state, "INLINE_EDIT", { path: "src/components/UploadCard.tsx", instruction: "把重试按钮改成 loading 状态" });
  assert.ok(Object.values(state.patches).some(patch => patch.after.includes("Cursor inline edit")));
  assert.ok(state.tabs.some(tab => tab.patchId));
  const patch = Object.values(state.patches).find(item => item.after.includes("Cursor inline edit"));
  state = run(state, "ACCEPT_PATCH", { patchId: patch.id });
  assert.ok(state.files["src/components/UploadCard.tsx"].includes("Cursor inline edit"));
});

test("终端命令产生演示输出，clear 清空", () => {
  let state = createCursor(0);
  state = run(state, "TERMINAL", { command: "git status" });
  assert.ok(state.terminal.lines.some(line => line.includes("feat/upload-retry")));
  state = run(state, "TERMINAL", { command: "clear" });
  assert.equal(state.terminal.lines.length, 0);
});
