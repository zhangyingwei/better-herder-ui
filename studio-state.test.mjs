import test from "node:test";
import assert from "node:assert/strict";
import { createStudio, dispatch, tick, tabOf, employeeOf, parseContent } from "./studio-state.mjs";

const reduce = (state, type, args = {}) => dispatch(state, { type, ...args });

test("消息里的文件路径、图片路径和 URL 都能被识别", () => {
  const parts = parseContent("看 src/components/UploadGallery.tsx:12、screenshots/upload.png，再打开 http://localhost:3000/publish 和 https://example.com");
  assert.deepEqual(parts.filter(p => p.kind !== "text").map(p => [p.kind, p.text]), [
    ["path", "src/components/UploadGallery.tsx:12"],
    ["image", "screenshots/upload.png"],
    ["url", "http://localhost:3000/publish"],
    ["url", "https://example.com"]
  ]);
  assert.equal(parts.find(p => p.kind === "path").line, 12);
});

test("向员工发消息后进入工作状态，完成后产生带工具过程的回复", () => {
  let state = createStudio(0);
  const before = employeeOf(state, "claude-upload").messages.length;
  state = reduce(state, "SEND", { employeeId: "claude-upload", text: "再补一个单张重试的测试", now: 1000 });
  const emp = employeeOf(state, "claude-upload");
  assert.equal(emp.status, "working");
  assert.equal(emp.messages.length, before + 1);
  state = tick(state, 9000);
  const done = employeeOf(state, "claude-upload");
  assert.equal(done.status, "ready");
  assert.equal(done.messages.length, before + 2);
  const reply = done.messages.at(-1);
  assert.equal(reply.role, "agent");
  assert.ok(reply.tools.some(tool => tool.name === "Bash"));
  assert.ok(reply.files.some(file => file.path.includes("UploadGallery")));
});

test("跨 Tab 的 @ 指令送达目标员工，并切换过去看到执行", () => {
  let state = createStudio(0);
  state = reduce(state, "SEND", { employeeId: "python-payments", text: "把支付回归再跑一遍，重点看取消支付", via: { employeeId: "claude-upload", name: "小克" }, now: 1000 });
  assert.equal(employeeOf(state, "python-payments").status, "working");
  assert.equal(employeeOf(state, "python-payments").messages.at(-1).via.name, "小克");
  state = reduce(state, "FOCUS_EMPLOYEE", { employeeId: "python-payments" });
  assert.equal(state.activeProject, "shop");
  assert.equal(tabOf(state).id, "payments");
  assert.equal(tabOf(state).active, "python-payments");
});

test("后台员工完成会留下未读，切回该 Tab 后清除", () => {
  let state = createStudio(0);
  state = reduce(state, "SEND", { employeeId: "python-payments", text: "跑回归", now: 1000 });
  state = reduce(state, "SWITCH_TAB", { tabId: "upload" });
  state = tick(state, 9000);
  assert.equal(employeeOf(state, "python-payments").unread, 1);
  assert.equal(employeeOf(state, "python-payments").status, "ready");
  state = reduce(state, "SWITCH_TAB", { tabId: "payments" });
  assert.equal(employeeOf(state, "python-payments").unread, 0);
});

test("新建员工可以分屏加入当前 Tab，也可以单独开一个 Tab", () => {
  let state = createStudio(0);
  state = reduce(state, "CREATE_EMPLOYEE", { kind: "codex", name: "小验", role: "验证首页", placement: "split", now: 1000 });
  assert.equal(tabOf(state).employeeIds.length, 3);
  assert.equal(state.projects.shop.employees[tabOf(state).active].name, "小验");
  state = reduce(state, "CREATE_EMPLOYEE", { kind: "python", name: "小算", role: "数据整理", placement: "new-tab", title: "数据抽查", branch: "chore/data-check", now: 2000 });
  assert.equal(tabOf(state).title, "数据抽查");
  assert.equal(tabOf(state).employeeIds.length, 1);
  assert.equal(state.projects.shop.employees[tabOf(state).active].kind, "python");
});

test("员工工作时追加消息会排队，结束后按顺序继续处理", () => {
  let state = createStudio(0);
  state = reduce(state, "SEND", { employeeId: "claude-upload", text: "先跑现有测试", now: 1000 });
  state = reduce(state, "SEND", { employeeId: "claude-upload", text: "再加一个单张重试的用例", now: 2000 });
  assert.equal(employeeOf(state, "claude-upload").queue.length, 1);
  state = tick(state, 9000);
  assert.equal(employeeOf(state, "claude-upload").status, "working");
  assert.equal(employeeOf(state, "claude-upload").queue.length, 0);
  state = tick(state, 18000);
  assert.equal(employeeOf(state, "claude-upload").status, "ready");
});

test("不同项目保留各自的 Tab、员工和未读状态", () => {
  let state = createStudio(0);
  state = reduce(state, "SWITCH_PROJECT", { projectId: "notes" });
  assert.equal(state.activeProject, "notes");
  assert.equal(tabOf(state).title, "编辑器");
  assert.equal(tabOf(state).active, "claude-notes");
  state = reduce(state, "SWITCH_PROJECT", { projectId: "shop" });
  assert.equal(state.activeProject, "shop");
  assert.equal(tabOf(state).title, "上传体验");
});

test("从项目列表创建新项目后进入空的 Workspace，可以再安排员工", () => {
  let state = createStudio(0);
  state = reduce(state, "CREATE_PROJECT", { name: "新的客户后台", root: "~/projects/admin", branch: "main" });
  assert.equal(state.projects[state.activeProject].name, "新的客户后台");
  assert.equal(tabOf(state).title, "开始");
  assert.equal(tabOf(state).employeeIds.length, 0);
  state = reduce(state, "CREATE_EMPLOYEE", { kind: "claude", name: "小新", placement: "split" });
  assert.equal(tabOf(state).employeeIds.length, 1);
  assert.equal(state.projects[state.activeProject].employees[tabOf(state).active].name, "小新");
});
