import { createAgentState, dispatch, tick, activeTaskOf, projectGroups, DIFFS } from "./agent-state.mjs?v=4";

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const P = {
  check: '<path d="m5 12 4 4L19 6"/>',
  file: '<path d="M13 3H5v18h14V9l-6-6ZM13 3v6h6"/>',
  doc: '<path d="M6 3h8l4 4v14H6V3Zm8 0v5h4"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  up: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  spark: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  glance: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  monitor: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>'
};
const icon = (name, size = 13) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.file}</svg>`;
const state = { value: createAgentState() };
const reduce = action => { state.value = dispatch(state.value, action); };
const ui = { address: "", invalid: false, narrow: false, diffPath: null, pendingBottom: true, lastSig: "", tasksOpen: false, openProject: "acme" };
const ADDRESSES = {
  landing: "http://localhost:3000",
  mission: "http://localhost:3001/mission",
  mnist: "http://localhost:8888/notebooks/mnist.ipynb",
  dashboard: "http://localhost:3002/dashboard",
  bio: "http://localhost:4000/tools/align"
};
const task = () => activeTaskOf(state.value);

function renderTasks() {
  $("task-count").textContent = String(state.value.tasks.length);
  $("task-list").innerHTML = projectGroups(state.value).map(group => {
    const open = ui.openProject === group.id;
    return `<section class="project-section ${open ? "open" : ""} ${group.active ? "current" : ""}"><button class="project-label" data-project-toggle="${group.id}" aria-expanded="${open}"><span class="project-avatar pa-${group.id}">${esc(group.name.slice(0, 1))}</span><span class="project-info"><span class="project-name">${esc(group.name)}</span><span class="project-path">${esc(group.path)}</span></span><span class="project-count">${group.tasks.length}</span><span class="project-toggle">${open ? icon("minus", 11) : icon("plus", 11)}</span></button>${open ? `<div class="project-tasks">${group.tasks.map(item => {
      const sub = item.stats ? `<div class="task-stats">${item.stats.map(stat => `<span>+${stat.add}</span><span>-${stat.del}</span>`).join(" ")}<span>·</span><span>${esc(item.summary)}</span></div>` : `<div class="task-sub">${esc(item.summary)}</div>`;
      return `<button class="task ${item.id === state.value.activeTask ? "active" : ""}" data-task="${item.id}"><div class="task-top"><span class="task-check">${icon("check", 9)}</span><span>${esc(item.title)}</span><span class="task-time">${esc(item.time)}</span></div>${sub}</button>`;
    }).join("")}</div>` : ""}</section>`;
  }).join("");
}
function renderBlocks(blocks) {
  return blocks.map(block => {
    if (block.type === "tool") return `<div class="tool-row">${icon("doc", 15)}<span>${esc(block.name)}</span><span class="tool-file">${esc(block.file)}</span></div>`;
    if (block.type === "thinking") return `<div class="thinking">思考 ${block.seconds} 秒</div>`;
    if (block.type === "text") return `<div class="assistant-text">${esc(block.text)}</div>`;
    if (block.type === "files") return block.files.map(file => `<button class="file-card" data-file="${esc(file.path)}"><span class="file-icon">${icon("doc", 13)}</span><span class="file-path">${esc(file.path)}</span><span class="file-stats"><span class="add">+${file.add}</span><span class="del">−${file.del}</span></span>${file.applied ? '<span class="file-applied">已应用</span>' : ""}</button>`).join("");
    return "";
  }).join("");
}
function renderRun() {
  const run = state.value.run;
  if (!run || run.taskId !== task().id) return "";
  return `<div class="run-block"><div class="run-head"><i class="spinner"></i>正在工作</div>${run.steps.map((step, index) => `<div class="run-step ${index === run.stage ? "current" : ""}">${index < run.stage ? icon("check", 10) : index === run.stage ? '<i class="spinner"></i>' : icon("clock", 10)}<span>${esc(step)}</span></div>`).join("")}</div>`;
}
function renderChat() {
  $("chat-title").textContent = task().title;
  const messages = task().messages.map(message => message.role === "user" ? `<div class="user-msg">${esc(message.text)}</div>` : renderBlocks(message.blocks)).join("");
  $("chat").innerHTML = messages + renderRun();
}
function renderComposer() {
  const composer = state.value.composer;
  const modeMenu = state.value.modeMenu ? `<div class="menus" style="left:13px;bottom:78px" role="menu">${["Agent", "Ask", "Debug"].map(mode => `<button class="menu-item" data-mode="${mode}">${mode}${composer.mode === mode ? `<span class="check">${icon("check", 11)}</span>` : ""}</button>`).join("")}</div>` : "";
  const modelMenu = state.value.modelMenu ? `<div class="menus" style="left:94px;bottom:78px" role="menu">${["Grok 4.7", "Claude Sonnet 4.5", "GPT-5", "Auto"].map(model => `<button class="menu-item" data-model="${esc(model)}">${esc(model)}${composer.model === model ? `<span class="check">${icon("check", 11)}</span>` : ""}</button>`).join("")}</div>` : "";
  $("composer-wrap").innerHTML = `${modeMenu}${modelMenu}<div class="composer"><textarea id="chat-input" rows="2" placeholder="规划、搜索、构建一切……" aria-label="给 Agent 发消息">${esc(composer.draft)}</textarea><div class="composer-row"><button class="pill" data-toggle-mode aria-label="选择模式">${icon("spark", 11)}${esc(composer.mode)}${icon("chevron", 10)}</button><button class="pill" data-toggle-model aria-label="选择模型">${esc(composer.model)}${icon("chevron", 10)}</button><button class="send-btn ${composer.draft.trim() ? "ready" : ""}" data-send aria-label="发送">${icon("up", 14)}</button></div></div>`;
}
function landingPage() {
  const projects = [
    ["2026", "Security infrastructure"], ["2026", "Semantic search"], ["2025", "Reinforcement learning"],
    ["2024", "Shadow deployment"], ["2024", "Multimodal agents"], ["2023", "Continuous delivery"], ["2023", "Intelligence platform"]
  ];
  return `<div class="page landing"><div class="inspector">Header <i>›</i> header</div><div class="page-header">Acme Labs</div><p>Software creation is changing. We are a group of researchers, engineers, and technologists inventing at the edge of what’s useful and possible.</p><p>We have much to learn, try, and build.</p><div class="rule"></div><div class="see">SEE PROJECTS</div><div class="projects">${projects.map(([year, name]) => `<div class="project-row"><span class="year">${year}</span><span class="name">${name}</span></div>`).join("")}</div></div>`;
}
function otherPage(kind) {
  if (kind === "mission") return `<div class="other-page"><p class="kicker">WORKSPACE / MISSION CONTROL</p><h1>Mission Control</h1><p>下一版会围绕任务优先级、自动重试和可视化时间线展开。当前规划已经写进 feature-prd.md，并补上了每项的验收条件。</p><div class="metric-grid"><div class="metric"><small>PLANNED</small><strong>3</strong></div><div class="metric"><small>OPEN QUESTIONS</small><strong>2</strong></div><div class="metric"><small>ESTIMATE</small><strong>1.5d</strong></div></div></div>`;
  if (kind === "mnist") return `<div class="other-page"><p class="kicker">EXPERIMENTS / MNIST</p><h1>98.7%</h1><p>测试集准确率，比上一组实验高 0.4 个百分点。日志和权重已经保存到 experiments/runs。</p><div class="bars"><i style="height:38%"></i><i style="height:52%"></i><i style="height:61%"></i><i style="height:88%"></i><i style="height:74%"></i><i style="height:92%"></i><i style="height:81%"></i></div></div>`;
  if (kind === "dashboard") return `<div class="other-page"><p class="kicker">PROJECT / DASHBOARD</p><h1>Dashboard rules</h1><p>组件只从 components/ui 引入，颜色使用语义 token，页面里禁止写死十六进制颜色。规则已经写入项目。</p><div class="metric-grid"><div class="metric"><small>RULE FILES</small><strong>1</strong></div><div class="metric"><small>RULES</small><strong>14</strong></div><div class="metric"><small>STATUS</small><strong>Active</strong></div></div></div>`;
  if (kind === "bio") return `<div class="other-page"><p class="kicker">TOOLS / BIOINFORMATICS</p><h1>Alignment toolkit</h1><p>合并了三个重复的比对实现，保留 Gotoh 的 gap 罚分逻辑，并补了空位测试。</p><div class="table"><div class="table-row"><span>2026</span><span>Gotoh alignment</span><span>+64 −8</span></div><div class="table-row"><span>2026</span><span>FASTA parser</span><span>+31 −6</span></div><div class="table-row"><span>2025</span><span>ORF finder</span><span>+40 −7</span></div></div></div>`;
  return "";
}
function renderPreview() {
  const task = activeTaskOf(state.value);
  const valid = !ui.invalid;
  $("preview-scroll").classList.toggle("narrow", ui.narrow);
  $("preview-scroll").innerHTML = valid ? (task.preview === "landing" ? landingPage() : otherPage(task.preview)) : `<div class="other-page"><p class="kicker">BROWSER</p><h1>无法访问此网站</h1><p>演示浏览器只模拟项目本机的 localhost 页面。输入 localhost 地址可以查看对应的演示预览。</p></div>`;
  $("address-input").value = ui.address;
}
function render({ bottom = false } = {}) {
  const chat = $("chat");
  const preview = $("preview-scroll");
  const chatTop = chat.scrollTop, previewTop = preview.scrollTop;
  const active = document.activeElement;
  const focus = active?.id ? { id: active.id, start: active.selectionStart ?? null, end: active.selectionEnd ?? null } : null;
  renderTasks(); renderChat(); renderComposer(); renderPreview();
  if (bottom || ui.pendingBottom) { chat.scrollTop = chat.scrollHeight; ui.pendingBottom = false; }
  else chat.scrollTop = chatTop;
  preview.scrollTop = previewTop;
  if (focus) {
    const node = document.getElementById(focus.id);
    if (node) {
      node.focus({ preventScroll: true });
      if (focus.start !== null && node.setSelectionRange) { try { node.setSelectionRange(focus.start, focus.end); } catch { /* 不支持选区的输入。 */ } }
    }
  }
  ui.lastSig = signature();
}
function signature() {
  const task = activeTaskOf(state.value);
  return JSON.stringify({ task: state.value.activeTask, run: state.value.run?.stage ?? -1, messages: task.messages.length, mode: state.value.composer.mode, model: state.value.composer.model, modeMenu: state.value.modeMenu, modelMenu: state.value.modelMenu, tasks: state.value.tasks.map(item => [item.id, item.summary, item.time]) });
}
function send() {
  const input = $("chat-input");
  const text = (input?.value ?? state.value.composer.draft).trim();
  if (!text) { input?.focus(); return; }
  reduce({ type: "SEND", text, now: Date.now() });
  ui.pendingBottom = true;
  render();
  document.getElementById("chat-input")?.focus();
}
function openDiff(path) {
  ui.diffPath = path;
  const rows = DIFFS[path] || [
    ["context", 1, 1, "// " + path],
    ["added", "", 2, "// 演示：Agent 修改了这里"],
    ["added", "", 3, "// 应用后文件会更新"]
  ];
  const add = rows.filter(row => row[0] === "added").length;
  const del = rows.filter(row => row[0] === "removed").length;
  $("overlay").innerHTML = `<section class="diff-modal" role="dialog" aria-modal="true" aria-label="审查 ${esc(path)}"><header class="diff-head">${icon("doc", 14)}<strong>${esc(path)}</strong><span class="stats"><span class="add">+${add}</span><span class="del">−${del}</span></span><button class="close" data-close-diff aria-label="关闭">${icon("x", 14)}</button></header><div class="diff-body">${rows.map(([kind, oldLine, newLine, text]) => `<div class="drow ${kind}"><span class="ln">${oldLine}</span><span class="ln">${newLine}</span><span class="sg">${kind === "added" ? "+" : kind === "removed" ? "−" : " "}</span><code>${esc(text) || " "}</code></div>`).join("")}</div><footer class="diff-foot">${icon("file", 11)}<span>只影响当前演示工作区</span><span class="spacer"></span><button class="btn" data-close-diff>取消</button><button class="btn primary" data-apply-file="${esc(path)}">应用改动</button></footer></section>`;
  $("overlay").hidden = false;
}
function closeDiff() { $("overlay").hidden = true; $("overlay").innerHTML = ""; ui.diffPath = null; }
function switchTask(id) {
  reduce({ type: "SWITCH_TASK", id });
  ui.openProject = state.value.tasks.find(item => item.id === id)?.projectId || ui.openProject;
  ui.address = ADDRESSES[id] || "http://localhost:3000";
  ui.invalid = false;
  ui.pendingBottom = true;
  closeTasksDrawer();
  render({ bottom: true });
}
function openTasksDrawer() { ui.tasksOpen = true; $("tasks-pane").classList.add("open"); $("tasks-scrim").classList.add("open"); }
function closeTasksDrawer() { ui.tasksOpen = false; $("tasks-pane").classList.remove("open"); $("tasks-scrim").classList.remove("open"); }
function openPreviewMobile() { $("preview").classList.add("mobile-open"); }
function closePreviewMobile() { $("preview").classList.remove("mobile-open"); }

document.addEventListener("click", event => {
  const menuOpen = state.value.modeMenu || state.value.modelMenu;
  if (menuOpen && !event.target.closest(".menus") && !event.target.closest("[data-toggle-mode]") && !event.target.closest("[data-toggle-model]")) {
    reduce({ type: "CLOSE_MENUS" }); render();
  }
  const target = event.target.closest("[data-task],[data-project-toggle],[data-file],[data-close-diff],[data-apply-file],[data-toggle-mode],[data-toggle-model],[data-mode],[data-model],[data-send],[data-refresh],[data-device],[data-mobile-tasks],[data-open-preview],[data-close-preview],[data-tasks-scrim]");
  if (!target) return;
  const d = target.dataset;
  if (d.task) { switchTask(d.task); return; }
  if (d.projectToggle) {
    ui.openProject = ui.openProject === d.projectToggle ? null : d.projectToggle;
    renderTasks();
    return;
  }
  if (d.file) { openDiff(d.file); return; }
  if (d.closeDiff !== undefined) { closeDiff(); return; }
  if (d.applyFile) { reduce({ type: "ACCEPT_FILE", path: d.applyFile }); closeDiff(); render(); return; }
  if (d.toggleMode !== undefined) { reduce({ type: "TOGGLE_MODE_MENU" }); render(); return; }
  if (d.toggleModel !== undefined) { reduce({ type: "TOGGLE_MODEL_MENU" }); render(); return; }
  if (d.mode) { reduce({ type: "SET_MODE", mode: d.mode }); render(); return; }
  if (d.model) { reduce({ type: "SET_MODEL", model: d.model }); render(); return; }
  if (d.send !== undefined) { send(); return; }
  if (d.refresh !== undefined) {
    $("preview-scroll").classList.add("loading");
    setTimeout(() => { $("preview-scroll").classList.remove("loading"); render(); }, 480);
    return;
  }
  if (d.device !== undefined) { ui.narrow = !ui.narrow; target.classList.toggle("active", ui.narrow); $("preview-scroll").classList.toggle("narrow", ui.narrow); return; }
  if (d.mobileTasks !== undefined) { ui.tasksOpen ? closeTasksDrawer() : openTasksDrawer(); return; }
  if (d.openPreview !== undefined) { openPreviewMobile(); return; }
  if (d.closePreview !== undefined) { closePreviewMobile(); return; }
  if (d.tasksScrim !== undefined) { closeTasksDrawer(); return; }
});
document.addEventListener("submit", event => event.preventDefault());
document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    if (!$("overlay").hidden) closeDiff();
    else if (state.value.modeMenu || state.value.modelMenu) { reduce({ type: "CLOSE_MENUS" }); render(); }
    else { closeTasksDrawer(); closePreviewMobile(); }
    return;
  }
  if (event.target.id === "chat-input" && event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
  if (event.target.id === "address-input" && event.key === "Enter") {
    ui.address = event.target.value.trim() || ADDRESSES[task().id] || "http://localhost:3000";
    ui.invalid = !/localhost|127\.0\.0\.1/.test(ui.address);
    renderPreview();
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "l") { event.preventDefault(); document.getElementById("chat-input")?.focus(); }
});
document.addEventListener("input", event => {
  if (event.target.id === "chat-input") {
    reduce({ type: "SET_DRAFT", text: event.target.value });
    event.target.style.height = "auto";
    event.target.style.height = `${Math.min(130, event.target.scrollHeight)}px`;
    const send = document.querySelector(".send-btn");
    if (send) send.classList.toggle("ready", !!event.target.value.trim());
  }
  if (event.target.id === "address-input") ui.address = event.target.value;
});
$("overlay").addEventListener("click", event => { if (event.target === $("overlay")) closeDiff(); });
$("tasks-scrim").addEventListener("click", closeTasksDrawer);
setInterval(() => {
  const before = state.value;
  state.value = tick(state.value, Date.now());
  if (signature() === ui.lastSig) return;
  const chat = $("chat");
  const nearBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 90;
  ui.pendingBottom = nearBottom;
  render();
}, 380);
ui.address = ADDRESSES[state.value.activeTask] || "http://localhost:3000";
render({ bottom: true });
