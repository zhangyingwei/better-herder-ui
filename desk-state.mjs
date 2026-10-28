export const leaf = id => ({ type: "pane", id });
export const split = (axis, first, second, id, ratio = .5) => ({ type: "split", axis, first, second, id, ratio });
export function paneIds(node) {
  return node ? node.type === "pane" ? [node.id] : [...paneIds(node.first), ...paneIds(node.second)] : [];
}
export function createDesk(now = Date.now()) {
  const panes = {
    builder: { id: "builder", kind: "agent", name: "实现", engine: "Claude Code", role: "builder", status: "ready", version: 1, draft: "", inbox: [], queue: [], run: null, alive: true, output: [
      { kind: "user", text: "失败时保留图片预览，支持单张重试；已经成功的图片不要重复上传。", at: now - 240000 },
      { kind: "result", version: 1, text: "失败后保留图片预览，并把重试入口放在失败的图片上。", summary: ["失败图片保留本地预览", "增加重试入口", "单张重试还需要独立确认"], at: now - 120000 }
    ] },
    reviewer: { id: "reviewer", kind: "agent", name: "独立审查", engine: "Codex", role: "reviewer", status: "idle", checkedVersion: null, finding: null, draft: "", inbox: [], queue: [], run: null, alive: true, output: [{ kind: "note", text: "还没有审查这一版。可以把实现 Panel 的结果交过来，也可以直接发要求。", at: now - 60000 }] },
    preview: { id: "preview", kind: "preview", name: "上传页面", status: "live", observation: null, alive: true },
    payment: { id: "payment", kind: "agent", name: "支付回归", engine: "Codex", role: "payment", status: "running", draft: "", inbox: [], queue: [], run: { start: now, end: now + 9000, stage: 0, type: "payment" }, alive: true, output: [{ kind: "user", text: "检查订单超时、重复点击支付和取消支付后的订单状态。", at: now - 80000 }] },
    tests: { id: "tests", kind: "terminal", name: "回归测试", role: "tests", status: "running", draft: "", alive: true, output: ["$ pnpm test -- payments", "✓ repeated payment creates only one order", "… checking cancellation and timeout"] },
    devserver: { id: "devserver", kind: "terminal", name: "开发服务", role: "server", status: "live", draft: "", alive: true, output: ["$ pnpm dev", "VITE ready in 286 ms", "Local: http://localhost:3000/", "[hmr] upload page connected"] },
    shell: { id: "shell", kind: "terminal", name: "项目终端", role: "shell", status: "idle", draft: "", alive: true, output: ["~/projects/pinecone-shop", "输入 help 查看可执行的演示命令。"] },
    notesAgent: { id: "notesAgent", kind: "agent", name: "笔记编辑器", engine: "Claude Code", role: "notes", status: "question", draft: "", inbox: [], queue: [], run: null, alive: true, output: [{ kind: "question", text: "自动保存的基本交互已经接好。写到一半断网时，内容怎么处理？", options: ["离线保留内容，联网后自动保存", "保存失败时提醒我，让我手动重试"], at: now - 50000 }] },
    notesShell: { id: "notesShell", kind: "terminal", name: "笔记服务", role: "server", status: "live", draft: "", alive: true, output: ["$ pnpm dev", "Notes preview ready on :3001"] }
  };
  return {
    activeProject: "shop", nextId: 1, panes, handoffs: [],
    projects: {
      shop: { id: "shop", name: "松果商城", root: "~/projects/pinecone-shop", activeTab: "upload", version: 1, revisions: [{ number: 1, scope: "all", source: "builder" }], tabs: [
        { id: "upload", title: "上传体验", branch: "feat/upload", directory: "pinecone-shop", layout: split("x", leaf("builder"), split("x", leaf("reviewer"), leaf("preview"), "right", .5), "main", .38), hidden: [], focus: "builder", zoom: null, mode: "focus" },
        { id: "payments", title: "支付回归", branch: "test/payments", directory: "pinecone-shop-wt/payments", layout: split("x", leaf("payment"), leaf("tests"), "pay-main", .54), hidden: [], focus: "payment", zoom: null, mode: "focus" },
        { id: "runtime", title: "运行环境", branch: "main", directory: "pinecone-shop", layout: split("x", leaf("devserver"), leaf("shell"), "runtime-main", .55), hidden: [], focus: "shell", zoom: null, mode: "focus" }
      ] },
      notes: { id: "notes", name: "拾光笔记", root: "~/projects/daylight-notes", activeTab: "notes", version: 0, revisions: [], tabs: [
        { id: "notes", title: "编辑器", branch: "feat/autosave", directory: "daylight-notes", layout: split("x", leaf("notesAgent"), leaf("notesShell"), "notes-main", .6), hidden: [], focus: "notesAgent", zoom: null, mode: "focus" }
      ] }
    }
  };
}
export const projectOf = state => state.projects[state.activeProject];
export const tabOf = state => projectOf(state).tabs.find(tab => tab.id === projectOf(state).activeTab);
function mapTree(node, visit) {
  if (!node) return null;
  if (node.type === "pane") return visit(node);
  return visit({ ...node, first: mapTree(node.first, visit), second: mapTree(node.second, visit) });
}
function removeLeaf(node, paneId) {
  if (!node) return null;
  if (node.type === "pane") return node.id === paneId ? null : node;
  const first = removeLeaf(node.first, paneId), second = removeLeaf(node.second, paneId);
  return !first ? second : !second ? first : { ...node, first, second };
}
function ownerOf(state, paneId) {
  for (const project of Object.values(state.projects)) for (const tab of project.tabs) {
    if (paneIds(tab.layout).includes(paneId) || tab.hidden.includes(paneId)) return { project, tab };
  }
  return null;
}
function createPane(state, kind, engine = "Claude Code") {
  const id = `pane-${state.nextId++}`;
  state.panes[id] = kind === "agent"
    ? { id, kind, name: engine === "Codex" ? "审查" : "开发", engine, role: engine === "Codex" ? "reviewer" : "builder", status: "idle", draft: "", output: [], inbox: [], queue: [], run: null, alive: true }
    : kind === "preview"
      ? { id, kind, name: "页面预览", status: "live", observation: null, alive: true }
      : kind === "diff"
        ? { id, kind, name: "工作区改动", status: "ready", file: 0, alive: true }
        : { id, kind: "terminal", name: "终端", role: "shell", status: "idle", draft: "", output: ["输入 help 查看演示命令。"], alive: true };
  return id;
}
function addBeside(state, tab, paneId, target, axis = "x") {
  const ids = paneIds(tab.layout);
  if (!ids.length) tab.layout = leaf(paneId);
  else {
    const anchor = ids.includes(target) ? target : ids.at(-1);
    tab.layout = mapTree(tab.layout, node => node.type === "pane" && node.id === anchor ? split(axis, node, leaf(paneId), `split-${state.nextId++}`) : node);
  }
  tab.focus = paneId;
  tab.zoom = null;
}
function startAgent(pane, type, now, payload = null) {
  const job = { type, start: now, end: now + (type === "review" ? 4800 : 6500), stage: 0, payload };
  pane.alive = true;
  if (pane.run) pane.queue.push(job);
  else { pane.run = job; pane.status = "running"; }
}
function handoff(state, sourceId, targetId, kind, now, payload) {
  const sourceOwner = ownerOf(state, sourceId), targetOwner = ownerOf(state, targetId);
  if (!sourceOwner || !targetOwner || sourceOwner.project.id !== targetOwner.project.id) return;
  const target = state.panes[targetId];
  if (target?.kind !== "agent") return;
  const record = { id: `handoff-${state.nextId++}`, source: sourceId, target: targetId, projectId: sourceOwner.project.id, tabId: sourceOwner.tab.id, branch: sourceOwner.tab.branch, version: sourceOwner.project.version, kind, at: now, payload };
  state.handoffs.push(record);
  target.output = target.output.filter(entry => entry.kind !== "note");
  target.inbox.push(record);
  target.output.push({ kind: "received", source: sourceId, text: kind === "review" ? `收到第 ${record.version} 版改动，准备独立审查。` : (payload?.text || "收到来源 Panel 的意见和对应上下文。"), version: record.version });
  startAgent(target, kind === "review" ? "review" : "fix", now, record);
}

export function reduceDesk(current, action) {
  const state = structuredClone(current);
  if (action.type === "SWITCH_PROJECT") {
    if (state.projects[action.projectId]) state.activeProject = action.projectId;
    return state;
  }
  const project = projectOf(state);
  if (action.type === "SWITCH_TAB") {
    if (project.tabs.some(tab => tab.id === action.tabId)) project.activeTab = action.tabId;
    return state;
  }
  const tab = tabOf(state);
  const pane = state.panes[action.paneId];
  const visible = paneIds(tab.layout);
  const now = action.now ?? Date.now();
  switch (action.type) {
    case "FOCUS": if (visible.includes(action.paneId)) tab.focus = action.paneId; break;
    case "SET_MODE":
      if (action.mode === "split" || action.mode === "focus") { tab.mode = action.mode; tab.zoom = null; }
      break;
    case "SET_DRAFT": if (pane && "draft" in pane) pane.draft = action.text; break;
    case "ZOOM":
      if (visible.includes(action.paneId)) { tab.zoom = tab.zoom === action.paneId ? null : action.paneId; tab.focus = action.paneId; }
      break;
    case "UNZOOM": tab.zoom = null; break;
    case "SPLIT": {
      if (!visible.includes(action.target) || visible.length >= 6) break;
      const id = createPane(state, action.kind, action.engine);
      addBeside(state, tab, id, action.target, action.axis || "x");
      tab.mode = "split";
      break;
    }
    case "RESIZE": {
      const ratio = Math.max(.25, Math.min(.75, Number(action.ratio) || .5));
      tab.layout = mapTree(tab.layout, node => node.type === "split" && node.id === action.splitId ? { ...node, ratio } : node);
      break;
    }
    case "SWAP":
      if (visible.includes(action.a) && visible.includes(action.b)) tab.layout = mapTree(tab.layout, node => node.type === "pane" ? leaf(node.id === action.a ? action.b : node.id === action.b ? action.a : node.id) : node);
      break;
    case "HIDE":
      if (visible.includes(action.paneId) && visible.length > 1) {
        tab.layout = removeLeaf(tab.layout, action.paneId);
        tab.hidden.push(action.paneId);
        if (tab.focus === action.paneId) tab.focus = paneIds(tab.layout)[0];
        if (tab.zoom === action.paneId) tab.zoom = null;
      }
      break;
    case "RESTORE":
      if (tab.hidden.includes(action.paneId)) {
        tab.hidden = tab.hidden.filter(id => id !== action.paneId);
        addBeside(state, tab, action.paneId, action.target || tab.focus, action.axis);
      }
      break;
    case "MOVE_TO_TAB":
      if (visible.includes(action.paneId) && visible.length > 1) {
        tab.layout = removeLeaf(tab.layout, action.paneId);
        if (tab.focus === action.paneId) tab.focus = paneIds(tab.layout)[0];
        if (tab.zoom === action.paneId) tab.zoom = null;
        const id = `tab-${state.nextId++}`;
        project.tabs.push({ id, title: action.title || state.panes[action.paneId].name, branch: tab.branch, directory: tab.directory, layout: leaf(action.paneId), hidden: [], focus: action.paneId, zoom: null, mode: "focus" });
        project.activeTab = id;
      }
      break;
    case "NEW_TAB": {
      const id = `tab-${state.nextId++}`;
      const first = createPane(state, action.kind || "agent", action.engine || "Claude Code");
      const second = action.withTerminal ? createPane(state, "terminal") : null;
      project.tabs.push({ id, title: action.title?.trim() || "新的工作现场", branch: action.branch || tab.branch, directory: action.branch ? `${project.root.split("/").at(-1)}-wt/${action.branch.replaceAll("/", "-")}` : tab.directory, layout: second ? split("x", leaf(first), leaf(second), `split-${state.nextId++}`, .6) : leaf(first), hidden: [], focus: first, zoom: null, mode: "focus" });
      project.activeTab = id;
      break;
    }
    case "RENAME_TAB": if (action.title?.trim()) tab.title = action.title.trim(); break;
    case "REVIEW":
      handoff(state, action.source, action.target, "review", now, { version: project.version, files: ["UploadGallery.tsx", "upload.test.ts"] });
      break;
    case "HANDOFF": {
      const source = state.panes[action.source];
      if (!source) break;
      const payload = action.payload || source.finding || source.observation || { text: action.text || "继续处理这处问题" };
      handoff(state, action.source, action.target, "fix", now, payload);
      break;
    }
    case "SEND": {
      const text = action.text?.trim();
      if (!pane || pane.kind !== "agent" || !text) break;
      pane.output.push({ kind: "user", text }); pane.draft = "";
      const type = pane.role === "reviewer" ? "review" : pane.role === "notes" ? "notes" : pane.role === "payment" ? "payment" : "fix";
      startAgent(pane, type, now, { version: project.version, text });
      break;
    }
    case "STOP":
      if (pane?.run) { pane.run = null; pane.status = "stopped"; pane.output.push({ kind: "system", text: "这轮执行已停止，已有输出和草稿保留。" }); }
      break;
    case "TRY_PREVIEW": {
      if (pane?.kind !== "preview") break;
      const version = project.revisions.at(-1);
      const duplicate = version?.scope !== "failed";
      pane.observation = { version: project.version, duplicate, requests: duplicate ? ["image-2", "image-1"] : ["image-2"], text: duplicate ? "点击第二张重试时，第一张成功图片也被重复上传。" : "只上传第二张失败图片，第一张没有变化。" };
      break;
    }
    case "CLEAR_PREVIEW": if (pane?.kind === "preview") pane.observation = null; break;
    case "TERMINAL": {
      if (pane?.kind !== "terminal") break;
      const command = action.command?.trim(); if (!command) break;
      if (command === "clear") pane.output = [];
      else {
        pane.output.push(`❯ ${command}`);
        if (command === "help") pane.output.push("演示命令：pwd / ls / git status / pnpm test / clear。不会执行本机命令。");
        else if (command === "pwd") pane.output.push(`${project.root}/${tab.directory === project.root.split("/").at(-1) ? "" : tab.directory}`);
        else if (command === "ls") pane.output.push(project.id === "notes" ? "src/editor/  tests/  package.json" : "src/  tests/  public/  package.json");
        else if (command.startsWith("git status")) pane.output.push(`On branch ${tab.branch}`, ...(project.id === "notes" ? [" M src/editor/useAutosave.ts", " M tests/autosave.test.ts"] : [" M src/components/UploadGallery.tsx", " M tests/upload.test.ts"]));
        else if (command.includes("test")) pane.output.push(project.version > 1 ? "✓ preserves preview\n✓ retries only failed image\n2 passed · 0 failed" : "✓ preserves preview\n! single-image retry not covered\n1 passed · 1 check missing");
        else pane.output.push("此原型未执行命令。输入 help 查看可体验的命令。");
      }
      pane.draft = "";
      break;
    }
    case "SET_DIFF_FILE": if (pane?.kind === "diff") pane.file = Number(action.index) || 0; break;
    default: break;
  }
  return state;
}

export function tickDesk(current, now) {
  const state = structuredClone(current);
  for (const pane of Object.values(state.panes)) {
    if (!pane.run || !pane.alive) continue;
    const owner = ownerOf(state, pane.id); if (!owner) continue;
    const job = pane.run;
    job.stage = Math.max(0, Math.min(2, Math.floor((now - job.start) / ((job.end - job.start) / 3))));
    if (now < job.end) continue;
    const project = owner.project;
    pane.run = null;
    if (job.type === "review") {
      const version = job.payload?.version || project.version;
      const issue = project.revisions.find(revision => revision.number === version)?.scope !== "failed";
      pane.checkedVersion = version;
      pane.finding = { kind: issue ? "issue" : "pass", version, path: "src/components/UploadGallery.tsx", line: 2, text: issue ? "重试仍调用 uploadAll(images)，会把成功图片一起重新上传。" : "重试已限定为当前失败图片；成功图片没有重复请求。" };
      pane.status = version === project.version ? issue ? "attention" : "ready" : "stale";
      pane.output.push({ kind: "finding", findingKind: issue ? "issue" : "pass", text: pane.finding.text, version, path: pane.finding.path, line: pane.finding.line });
    } else if (job.type === "fix") {
      const number = project.version + 1;
      project.version = number;
      project.revisions.push({ number, scope: "failed", source: job.payload?.source || pane.id });
      pane.version = number; pane.status = "ready";
      pane.output.push({ kind: "result", version: number, text: "重试现在只处理指定的失败图片，已补上单张重试检查。" });
      for (const related of Object.values(state.panes)) {
        const location = ownerOf(state, related.id);
        if (location?.project.id !== project.id) continue;
        if (related.kind === "preview") related.observation = null;
        if (related.role === "reviewer" && related.checkedVersion && related.checkedVersion < number) related.status = "stale";
      }
    } else if (job.type === "payment") {
      pane.status = "ready";
      pane.output.push({ kind: "result", text: "支付回归完成：重复提交、取消恢复和超时处理均通过。" });
      const tests = state.panes.tests;
      if (tests) { tests.status = "ready"; tests.output.push("✓ cancellation restores order state", "✓ timeout returns a clear error", "3 passed · 0 failed"); }
    } else {
      pane.status = "ready";
      pane.output.push({ kind: "result", text: "离线内容保留在本机，联网后自动保存。" });
    }
    if (pane.queue.length) { pane.run = pane.queue.shift(); pane.run.start = now; pane.run.end = now + 5000; pane.status = "running"; }
  }
  return state;
}
