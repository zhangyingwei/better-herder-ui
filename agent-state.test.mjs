import test from "node:test";
import assert from "node:assert/strict";
import { createAgentState, dispatch, tick, activeTaskOf, activePreview, projectGroups } from "./agent-state.mjs";

const run = (state, type, args = {}) => dispatch(state, { type, ...args });

test("左侧任务列表切换后，中间会话和右侧预览一起切换", () => {
  let state = createAgentState(0);
  assert.equal(activeTaskOf(state).title, "构建落地页");
  assert.equal(activePreview(state), "landing");
  state = run(state, "SWITCH_TASK", { id: "mnist" });
  assert.equal(activeTaskOf(state).title, "PyTorch MNIST 实验");
  assert.equal(activePreview(state), "mnist");
  assert.equal(activeTaskOf(state).messages[0].role, "user");
});

test("发送要求后显示执行过程，结束后追加 Agent 回复和改动卡片", () => {
  let state = createAgentState(0);
  const count = activeTaskOf(state).messages.length;
  state = run(state, "SEND", { text: "把标题再放大一点", now: 1000 });
  assert.equal(state.composer.draft, "");
  assert.equal(state.runs.length, 1);
  assert.equal(state.runs[0].stage, 0);
  assert.equal(activeTaskOf(state).messages.length, count + 1);
  state = tick(state, 9000);
  assert.equal(state.runs.length, 0);
  const task = activeTaskOf(state);
  assert.equal(task.messages.length, count + 2);
  assert.equal(task.messages.at(-1).role, "assistant");
  assert.ok(task.messages.at(-1).blocks.some(block => block.type === "files"));
});

test("Agent 模式和模型可以分别切换，菜单互斥关闭", () => {
  let state = createAgentState(0);
  state = run(state, "TOGGLE_MODE_MENU");
  assert.equal(state.modeMenu, true);
  state = run(state, "TOGGLE_MODEL_MENU");
  assert.equal(state.modelMenu, true);
  assert.equal(state.modeMenu, false);
  state = run(state, "SET_MODE", { mode: "Ask" });
  state = run(state, "SET_MODEL", { model: "Claude Sonnet 4.5" });
  assert.equal(state.composer.mode, "Ask");
  assert.equal(state.composer.model, "Claude Sonnet 4.5");
  assert.equal(state.modeMenu, false);
  assert.equal(state.modelMenu, false);
});

test("审查改动后应用文件会记录状态，任务摘要随之更新", () => {
  let state = createAgentState(0);
  state = run(state, "ACCEPT_FILE", { path: "app/page.tsx" });
  const files = activeTaskOf(state).messages.flatMap(message => message.blocks || []).filter(block => block.type === "files").flatMap(block => block.files);
  assert.equal(files.find(file => file.path === "app/page.tsx").applied, true);
  assert.ok(activeTaskOf(state).summary.includes("app/page.tsx"));
});

test("任务列表保留各自的摘要、统计和预览类型", () => {
  const state = createAgentState(0);
  assert.equal(state.tasks.length, 5);
  assert.equal(state.tasks.find(task => task.id === "mission").preview, "mission");
  assert.deepEqual(state.tasks.find(task => task.id === "bio").stats, [{ add: 135, del: 21 }]);
});

test("任务按项目分组，当前任务所在项目被标记且分组保留顺序", () => {
  const state = createAgentState(0);
  const groups = projectGroups(state);
  assert.deepEqual(groups.map(group => group.name), ["Acme Labs 官网", "松果商城", "研究实验"]);
  assert.equal(groups[0].active, true);
  assert.deepEqual(groups[0].tasks.map(task => task.id), ["landing", "mission"]);
  assert.deepEqual(groups[2].tasks.map(task => task.id), ["mnist", "bio"]);
  assert.equal(groups[1].tasks.length, 1);
});

test("新建线程进入空状态，发送第一条消息后成为正式线程", () => {
  let state = createAgentState(0);
  state = run(state, "CREATE_TASK", { projectId: "pinecone" });
  const task = activeTaskOf(state);
  assert.equal(task.title, "New thread");
  assert.equal(task.messages.length, 0);
  assert.equal(task.projectId, "pinecone");
  state = run(state, "SEND", { text: "给商品详情加一个分享按钮", now: 1000 });
  assert.equal(activeTaskOf(state).title, "给商品详情加一个分享按钮");
  assert.equal(activeTaskOf(state).messages.length, 1);
  assert.equal(state.runs.length, 1);
});

test("新建项目会创建项目、空线程并自动切换到新项目", () => {
  let state = createAgentState(0);
  const count = state.projects.length;
  state = run(state, "CREATE_PROJECT", { name: "支付网关", path: "~/projects/payments" });
  assert.equal(state.projects.length, count + 1);
  const project = state.projects.at(-1);
  assert.equal(project.name, "支付网关");
  assert.equal(project.path, "~/projects/payments");
  const task = activeTaskOf(state);
  assert.equal(task.projectId, project.id);
  assert.equal(task.title, "New thread");
  assert.deepEqual(task.messages, []);
  assert.equal(projectGroups(state).at(-1).active, true);
});

test("关闭项目会移除项目及其线程，并切换到剩余项目", () => {
  let state = createAgentState(0);
  state = run(state, "CLOSE_PROJECT", { projectId: "acme" });
  assert.equal(state.projects.some(project => project.id === "acme"), false);
  assert.equal(state.tasks.some(task => task.projectId === "acme"), false);
  assert.equal(state.projects.length, 2);
  assert.equal(projectGroups(state).some(group => group.active), true);
  assert.equal(activeTaskOf(state).projectId, "pinecone");
});

test("最后一个项目不能被关闭", () => {
  let state = createAgentState(0);
  state = run(state, "CLOSE_PROJECT", { projectId: "acme" });
  state = run(state, "CLOSE_PROJECT", { projectId: "pinecone" });
  const before = { projects: state.projects.length, tasks: state.tasks.length, active: state.activeTask };
  state = run(state, "CLOSE_PROJECT", { projectId: state.projects[0].id });
  assert.deepEqual({ projects: state.projects.length, tasks: state.tasks.length, active: state.activeTask }, before);
});

test("指定 Agent 发送时只写入该 Agent 的会话", () => {
  let state = createAgentState(0);
  const landing = () => state.tasks.find(task => task.id === "landing");
  const codex = () => landing().agents.find(agent => agent.id === "codex");
  const mainCount = landing().messages.length;
  const codexCount = codex().messages.length;
  state = run(state, "SEND", { text: "检查对比度", now: 1000, agentId: "codex" });
  assert.equal(landing().messages.length, mainCount);
  assert.equal(codex().messages.length, codexCount + 1);
  assert.equal(codex().status, "running");
  assert.equal(state.runs[0].agentId, "codex");
  state = tick(state, 9000);
  assert.equal(landing().messages.length, mainCount);
  assert.equal(codex().messages.length, codexCount + 2);
  assert.equal(codex().status, "done");
});

test("子代理可以单独发送消息，动态写入自己的会话", () => {
  let state = createAgentState(0);
  const landing = () => state.tasks.find(task => task.id === "landing");
  const claude = () => landing().agents.find(agent => agent.id === "claude");
  const reviewer = () => claude().subagents.find(subagent => subagent.id === "reviewer");
  const mainCount = landing().messages.length;
  const reviewerCount = reviewer().messages.length;
  state = run(state, "SEND", { text: "再检查一下按钮对比度", now: 1000, agentId: "claude", subagentId: "reviewer" });
  assert.equal(landing().messages.length, mainCount);
  assert.equal(reviewer().messages.length, reviewerCount + 1);
  assert.equal(reviewer().status, "running");
  assert.equal(claude().status, "running");
  assert.equal(state.runs[0].subagentId, "reviewer");
  state = tick(state, 9000);
  assert.equal(landing().messages.length, mainCount);
  assert.equal(reviewer().messages.length, reviewerCount + 2);
  assert.equal(reviewer().status, "done");
  assert.equal(claude().status, "done");
});

test("不同会话可以同时运行，并分别完成各自的回复", () => {
  let state = createAgentState(0);
  const landingCount = activeTaskOf(state).messages.length;
  state = run(state, "SEND", { text: "改首页", now: 1000 });
  state = run(state, "SWITCH_TASK", { id: "dashboard" });
  const dashboardCount = activeTaskOf(state).messages.length;
  state = run(state, "SEND", { text: "改仪表盘", now: 2000 });
  assert.equal(state.runs.length, 2);
  assert.deepEqual(state.runs.map(run => run.taskId).sort(), ["dashboard", "landing"]);
  state = tick(state, 8000);
  assert.equal(state.runs.length, 0);
  assert.equal(state.tasks.find(item => item.id === "landing").messages.length, landingCount + 2);
  assert.equal(state.tasks.find(item => item.id === "dashboard").messages.length, dashboardCount + 2);
});
