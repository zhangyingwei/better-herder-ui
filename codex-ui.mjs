import { createAgentState, dispatch, tick, activeTaskOf, agentOf, projectGroups, runningTaskIds } from "./agent-state.mjs?v=12";

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const P = {
  pencil: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3ZM14 6l3 3"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3V7Z"/>',
  chev: '<path d="m7 10 5 5 5-5"/>', right: '<path d="m9 6 6 6-6 6"/>',
  file: '<path d="M13 3H5v18h14V9l-6-6ZM13 3v6h6"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 7v10M18 7a8 8 0 0 1-8 8H6"/>',
  terminal: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3M12 15h5"/>',
  panel: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M15 3v18"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  up: '<path d="M12 19V5m-6 6 6-6 6 6"/>', check: '<path d="m5 12 4 4L19 6"/>', x: '<path d="m6 6 12 12M18 6 6 18"/>',
  spark: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a18 18 0 0 1 0 18 18 18 0 0 1 0-18Z"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  refresh: '<path d="M20 8a9 9 0 0 0-15-3L2 8m0-6v6h6M4 16a9 9 0 0 0 15 3l3-3m0 6v-6h-6"/>',
  monitor: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.4-2.3 1a7 7 0 0 0-1.8-1L14.5 3h-4l-.3 2.1a7 7 0 0 0-1.8 1l-2.3-1-2 3.4L6 11a7 7 0 0 0 0 2l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 1.8 1l.3 2.1h4l.3-2.1a7 7 0 0 0 1.8-1l2.3 1 2-3.4-2-1.5a7 7 0 0 0 .1-1Z"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  sort: '<path d="M7 4v16m0 0-3-3m3 3 3-3M17 20V4m0 0-3 3m3-3 3 3"/>',
  back: '<path d="M19 12H5m6-6-6 6 6 6"/>', forward: '<path d="M5 12h14m-6-6 6 6-6 6"/>', archive: '<path d="M4 7h16v13H4V7ZM3 4h18v3H3V4ZM9 11h6"/>'
};
const icon = (name, size = 15) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.file}</svg>`;
const markSvg = `<svg class="codex-mark" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 11h22a7 7 0 0 1 7 7v4a7 7 0 0 1-7 7h-2.5l-5.5 6-5.5-6H13a7 7 0 0 1-7-7v-4a7 7 0 0 1 7-7Z"/><path d="m19 20 4 3-4 3M27 26h4"/></svg>`;

const state = { value: createAgentState() };
const reduce = action => { state.value = dispatch(state.value, action); };
const BRANCHES = { landing: "feat/landing-page", mission: "feat/mission-control", mnist: "experiments/mnist", dashboard: "feat/dashboard-rules", bio: "feat/alignment-tools" };
const SUB_STATUS = { running: "进行中", done: "已完成", queued: "等待中", idle: "空闲" };
const ADDRESSES = { landing: "http://localhost:3000", mission: "http://localhost:3001/mission", mnist: "http://localhost:8888/notebooks/mnist.ipynb", dashboard: "http://localhost:3002/dashboard", bio: "http://localhost:4000/tools/align" };
const VIEWPORTS = [
  { value: "375x812", label: "375 × 812", width: 375, height: 812 },
  { value: "768x1024", label: "768 × 1024", width: 768, height: 1024 },
  { value: "1280x800", label: "1280 × 800", width: 1280, height: 800 },
  { value: "1440x900", label: "1440 × 900", width: 1440, height: 900 }
];
const ZOOMS = [50, 75, 100, 125, 150];
const SUGGESTIONS = [
  { emoji: "🎮", text: "Build a classic Snake game in this repo." },
  { emoji: "📄", text: "Create a one-page $pdf that summarizes this app." },
  { emoji: "✏️", text: "Create a plan for the next release." }
];
const FILE_CONTENTS = {
  "app/page.tsx": `import "./globals.css";

export default function Page() {
  return (
    <main className="landing">
      <header>Acme Labs</header>
      <section className="intro">
        <h1>Software creation is changing.</h1>
        <p>We are a group of researchers, engineers, and technologists inventing at the edge of what is useful and possible.</p>
      </section>
    </main>
  );
}
`,
  "app/globals.css": `body {
  color-scheme: light dark;
  font-family: Georgia, serif;
  line-height: 1.7;
  margin: 0;
}

.landing {
  max-width: 720px;
  margin: 0 auto;
  padding: 72px 24px;
}

.intro {
  border-top: 1px solid #d9d4c8;
  padding-top: 20px;
}
`,
  "docs/feature-prd.md": `# Mission Control — Next

## Scope

- Task priority
- Automatic retry
- Visual timeline

## Acceptance

- A failed task is retried twice before it is marked failed.
- The timeline shows every retry and its reason.
- Priority changes are reflected in the queue immediately.
`,
  "experiments/mnist.py": `import torch
from torch import nn

class MnistNet(nn.Module):
    def __init__(self):
        super().__init__()
        self.layers = nn.Sequential(
            nn.Conv2d(1, 16, 3, padding=1),
            nn.ReLU(),
            nn.MaxPool2d(2),
            nn.Flatten(),
            nn.Linear(16 * 14 * 14, 10),
        )

    def forward(self, x):
        return self.layers(x)
`,
  ".cursor/rules": `# Dashboard rules

- Import components only from components/ui.
- Use semantic color tokens.
- Never hard-code hex colors in pages.
`,
  "tools/align.py": `def align(reference, query):
    """Gotoh alignment with affine gap penalties."""
    rows, cols = len(reference), len(query)
    score = [[0] * (cols + 1) for _ in range(rows + 1)]
    for i in range(1, rows + 1):
        score[i][0] = -10 * i
    for j in range(1, cols + 1):
        score[0][j] = -10 * j
    for i in range(1, rows + 1):
        for j in range(1, cols + 1):
            match = score[i - 1][j - 1] + (2 if reference[i - 1] == query[j - 1] else -1)
            score[i][j] = max(match, score[i - 1][j] - 7, score[i][j - 1] - 7)
    return score[rows][cols]
`,
  "src/components/UploadGallery.tsx": `import { useState } from "react";

export function UploadGallery() {
  const [files, setFiles] = useState<string[]>([]);

  return (
    <section className="gallery">
      {files.map((file) => (
        <img key={file} src={file} alt="" />
      ))}
    </section>
  );
}
`,
  "src/hooks/useUpload.ts": `import { useState } from "react";

export function useUpload() {
  const [busy, setBusy] = useState(false);

  async function upload(file: File) {
    setBusy(true);
    await fetch("/api/upload", { method: "POST", body: file });
    setBusy(false);
  }

  return { busy, upload };
}
`,
  "tests/upload.test.ts": `import { describe, expect, it } from "vitest";
import { uploadFile } from "../src/lib/upload";

describe("uploadFile", () => {
  it("rejects unsupported files", async () => {
    await expect(uploadFile("notes.txt")).rejects.toThrow("unsupported");
  });
});
`,
  "README.md": `# Acme Labs

产品官网与内部工具的工作区。

## Scripts

- pnpm dev — 启动开发服务器
- pnpm test — 运行测试
`
};
const FILE_GROUPS = [
  { name: "app", files: ["app/page.tsx", "app/globals.css"] },
  { name: "src", files: ["src/components/UploadGallery.tsx", "src/hooks/useUpload.ts"] },
  { name: "tests", files: ["tests/upload.test.ts"] },
  { name: "docs", files: ["docs/feature-prd.md"] },
  { name: "experiments", files: ["experiments/mnist.py"] },
  { name: "tools", files: ["tools/align.py"] },
  { name: ".cursor", files: [".cursor/rules"] },
  { name: "", files: ["README.md"] }
];
const FILE_CHOICES = ["src/components/UploadGallery.tsx", "src/hooks/useUpload.ts", "tests/upload.test.ts", "app/page.tsx", "app/globals.css", "README.md"];
const task = () => activeTaskOf(state.value);
const project = () => state.value.projects.find(item => item.id === task().projectId) || state.value.projects[0];
function activeAgent() {
  const agents = task().agents || [];
  const id = ui.activeAgents[task().id] || agents[0]?.id;
  return agentOf(task(), id);
}
const messagesOfTask = () => activeAgent()?.messages || task().messages;
const branch = () => BRANCHES[task().id] || "main";
const ui = { openProject: task().projectId, panelOpen: true, rightTab: "browser", rightWidth: 420, viewport: "375x812", zoom: 100, selectedFile: null, sidebarOpen: false, mobileRightOpen: false, activeAgents: {}, panelSubagent: null, address: ADDRESSES[task().id] || "http://localhost:3000", invalid: false, hideSuggestions: false, lastSig: "", pendingBottom: true };

function renderSidebar() {
  const runningIds = runningTaskIds(state.value);
  const summary = $("running-summary");
  if (summary) {
    summary.hidden = runningIds.size === 0;
    summary.innerHTML = runningIds.size ? `<i class="pulse-dot"></i>${runningIds.size} 进行中` : "";
  }
  $("thread-list").innerHTML = projectGroups(state.value).map(group => {
    const open = ui.openProject === group.id;
    const threads = group.tasks.filter(item => !(item.title === "New thread" && item.messages.length === 0 && item.id !== state.value.activeTask));
    const running = group.tasks.filter(item => runningIds.has(item.id)).length;
    const tools = `<span class="project-tools"><button data-new-session="${group.id}" title="新建会话" aria-label="在${esc(group.name)}新建会话">${icon("plus", 12)}</button><button data-project-more="${group.id}" title="项目操作" aria-label="${esc(group.name)}项目操作">${icon("more", 12)}</button></span>`;
    return `<div class="project-group ${open ? "" : "collapsed"}"><div class="project-row"><button class="project-toggle" data-project-toggle="${group.id}" aria-expanded="${open}"><span class="project-chev">${icon("chev", 12)}</span>${icon("folder", 15)}<span class="project-name">${esc(group.name)}</span><span class="project-status">${running ? `<i class="project-running" title="${running} 个会话进行中"></i>` : ""}<span class="project-count">${threads.length}</span></span></button>${tools}</div>${open ? `<div class="project-threads">${threads.map(item => {
      const isRunning = runningIds.has(item.id);
      return `<button class="thread-row ${item.id === state.value.activeTask ? "active" : ""} ${isRunning ? "running" : ""}" data-task="${item.id}"><span class="thread-check ${isRunning ? "running" : ""}">${isRunning ? '<i class="run-ring"></i>' : icon("check", 8)}</span><span class="thread-name">${esc(item.title === "New thread" ? "新会话" : item.title)}</span>${isRunning ? '<span class="thread-time running-text">进行中</span>' : `<span class="thread-time">${esc(item.time)}</span>`}</button>`;
    }).join("")}</div>` : ""}</div>`;
  }).join("");
}
function renderAgentBar() {
  const agents = task().agents || [];
  const agent = activeAgent();
  const bar = $("agent-bar");
  if (agents.length <= 1) { bar.hidden = true; bar.innerHTML = ""; return; }
  bar.hidden = false;
  bar.innerHTML = `<div class="agent-tabs" role="tablist">${agents.map(item => `<button class="agent-tab ${item.id === agent?.id ? "active" : ""}" data-agent-tab="${item.id}" role="tab" aria-selected="${item.id === agent?.id}" title="${esc(item.name)} · ${SUB_STATUS[item.status] || "空闲"}"><i class="agent-dot ${item.status || "idle"}"></i><span>${esc(item.name)}</span></button>`).join("")}</div>`;
}
function renderTopbar() {
  $("thread-title").textContent = task().title;
  $("branch-name").textContent = branch();
  const mobile = matchMedia("(max-width:960px)").matches;
  document.querySelector("[data-panel]").classList.toggle("active", mobile ? ui.mobileRightOpen : ui.panelOpen);
}
function renderBlocks(blocks) {
  return blocks.map(block => {
    if (block.type === "tool") return `<div class="tool-row">${icon("file", 14)}<span>${block.name === "读取" ? "Read" : esc(block.name)}</span><span class="tool-file">${esc(block.file)}</span></div>`;
    if (block.type === "thinking") return `<div class="thinking">Thought for ${block.seconds}s</div>`;
    if (block.type === "text") return `<div class="assistant-text">${esc(block.text)}</div>`;
    if (block.type === "files") return block.files.map(file => `<button class="file-card" data-file="${esc(file.path)}">${icon("file", 15)}<span class="file-path">${esc(file.path)}</span><span class="file-stats"><span>+${file.add}</span><span>−${file.del}</span></span>${file.applied ? '<span class="file-applied">Applied</span>' : ""}</button>`).join("");
    return "";
  }).join("");
}
function renderRunBlock(run) {
  return `<div class="run-block"><div class="run-head"><i class="spinner"></i>Working</div>${run.steps.map((step, index) => `<div class="run-step ${index === run.stage ? "current" : ""}">${index < run.stage ? icon("check", 10) : index === run.stage ? '<i class="spinner"></i>' : icon("clock", 10)}<span>${esc(step)}</span></div>`).join("")}</div>`;
}
function renderRun() {
  const agent = activeAgent();
  const run = state.value.runs?.find(run => run.taskId === task().id && (agent ? run.agentId === agent.id && !run.subagentId : !run.agentId));
  if (!run) return "";
  return renderRunBlock(run);
}
function renderThread() {
  const item = task();
  const threadMessages = messagesOfTask();
  if (threadMessages.length === 0) {
    $("thread-scroll").innerHTML = `<div class="empty-wrap"><div class="empty-hero">${markSvg}<h1>Let's build</h1><button class="project-pick" data-projects>${esc(project().name)}${icon("chev", 16)}</button></div>${ui.hideSuggestions ? "" : `<div class="explore">Explore more<button data-hide-suggest>${icon("x", 12)}</button></div><div class="suggestions">${SUGGESTIONS.map((suggestion, index) => `<button class="suggestion" data-suggest="${index}"><span class="emoji">${suggestion.emoji}</span>${esc(suggestion.text)}</button>`).join("")}</div>`}</div>`;
    $("thread").classList.add("empty");
    return;
  }
  $("thread").classList.remove("empty");
  const messages = threadMessages.map(message => message.role === "user" ? `<div class="user-msg">${esc(message.text)}</div>` : renderBlocks(message.blocks)).join("");
  $("thread-scroll").innerHTML = `<div class="thread-inner">${messages}${renderRun()}</div>`;
}
function renderComposer() {
  const composer = state.value.composer;
  $("composer-area").innerHTML = `<div class="composer-inner"><div class="composer"><textarea id="composer-input" rows="2" placeholder="Ask Codex anything, @ to add files, / for commands, $ for skills" aria-label="给 Codex 发消息">${esc(composer.draft)}</textarea><div class="composer-tools"><button class="composer-icon" data-plus title="添加文件" aria-label="添加文件">${icon("plus", 16)}</button><button class="model-pill" data-model-menu>${esc(composer.model)}${icon("chev", 10)}</button><button class="reason-pill" data-reasoning-menu>${esc(composer.reasoning)}${icon("chev", 10)}</button><button class="send ${composer.draft.trim() ? "ready" : ""}" data-send aria-label="发送">${icon("up", 15)}</button></div></div></div>`;
}
function previewPage(item) {
  if (item.preview === "landing") {
    const rows = [["2026", "Security infrastructure"], ["2026", "Semantic search"], ["2025", "Reinforcement learning"], ["2024", "Shadow deployment"], ["2024", "Multimodal agents"], ["2023", "Continuous delivery"], ["2023", "Intelligence platform"]];
    return `<div class="preview-page"><div class="inspector">Header › header</div><div class="page-header">Acme Labs</div><p>Software creation is changing. We are a group of researchers, engineers, and technologists inventing at the edge of what’s useful and possible.</p><p>We have much to learn, try, and build.</p><div class="rows">${rows.map(([year, name]) => `<div class="row"><span class="year">${year}</span><span>${name}</span></div>`).join("")}</div></div>`;
  }
  if (item.preview === "mission") return `<div class="preview-page"><p class="kicker">MISSION CONTROL / NEXT</p><h1>Mission Control</h1><p>下一版会围绕任务优先级、自动重试和可视化时间线展开。规划已经写进 feature-prd.md。</p><div class="metrics"><div class="metric"><small>PLANNED</small><strong>3</strong></div><div class="metric"><small>OPEN QUESTIONS</small><strong>2</strong></div></div></div>`;
  if (item.preview === "mnist") return `<div class="preview-page"><p class="kicker">EXPERIMENTS / MNIST</p><h1>98.7%</h1><p>测试集准确率，比上一组实验高 0.4 个百分点。</p><div class="metrics"><div class="metric"><small>ACCURACY</small><strong>98.7%</strong></div><div class="metric"><small>DELTA</small><strong>+0.4</strong></div></div></div>`;
  if (item.preview === "dashboard") return `<div class="preview-page"><p class="kicker">PROJECT / DASHBOARD</p><h1>Dashboard rules</h1><p>组件只从 components/ui 引入，颜色使用语义 token。</p><div class="metrics"><div class="metric"><small>RULES</small><strong>14</strong></div><div class="metric"><small>STATUS</small><strong>Active</strong></div></div></div>`;
  return `<div class="preview-page"><p class="kicker">TOOLS / BIOINFORMATICS</p><h1>Alignment toolkit</h1><p>合并了三个重复的比对实现，保留 Gotoh 的 gap 罚分逻辑。</p><div class="rows"><div class="row"><span class="year">2026</span><span>Gotoh alignment</span></div><div class="row"><span class="year">2026</span><span>FASTA parser</span></div></div></div>`;
}
function renderFileView(path) {
  if (!path) return `<div class="right-empty">从对话里点开一个文件，在这里只读查看。</div>`;
  const content = FILE_CONTENTS[path] || `// ${path}\n\n// 这是一个只读预览。实际产品会从项目工作区读取文件内容。\n`;
  const lines = content.replace(/\n$/, "").split("\n");
  return `<div class="file-view"><div class="file-view-head"><span class="readonly-badge">${icon("lock", 9)}只读</span><span class="file-view-path">${esc(path)}</span><span class="file-view-meta">${lines.length} 行 · UTF-8</span></div><div class="file-view-body">${lines.map((line, index) => `<div class="fline"><span class="ln">${index + 1}</span><code>${esc(line) || " "}</code></div>`).join("")}</div></div>`;
}
function renderFileTree(selected) {
  return `<aside class="file-tree"><div class="file-tree-head">项目文件</div><div class="file-tree-list">${FILE_GROUPS.map(group => `${group.name ? `<div class="tree-folder">${icon("chev", 10)}${icon("folder", 12)}<span>${esc(group.name)}</span></div>` : ""}${group.files.map(path => `<button class="tree-file ${path === selected ? "active" : ""}" data-tree-file="${esc(path)}" title="${esc(path)}">${icon("file", 11)}<span>${esc(path.split("/").pop())}</span></button>`).join("")}`).join("")}</div></aside>`;
}
function renderFileWorkspace(path) {
  const selected = path && FILE_CONTENTS[path] ? path : Object.keys(FILE_CONTENTS)[0];
  return `<div class="file-workspace">${renderFileTree(selected)}<div class="file-editor-pane">${renderFileView(selected)}</div></div>`;
}
function renderSubagentPanel() {
  const agent = activeAgent();
  const subagents = agent?.subagents || [];
  if (!subagents.length) return `<div class="right-empty">当前 Agent 没有子代理。</div>`;
  const selected = subagents.find(item => item.id === ui.panelSubagent) || subagents[0];
  const run = state.value.runs?.find(run => run.taskId === task().id && run.agentId === agent.id && run.subagentId === selected.id);
  const messages = (selected.messages || []).map(message => message.role === "user" ? `<div class="user-msg">${esc(message.text)}</div>` : renderBlocks(message.blocks)).join("");
  const list = subagents.map(item => `<button class="subagent-panel-item ${item.id === selected.id ? "active" : ""}" data-panel-subagent="${item.id}" aria-pressed="${item.id === selected.id}"><i class="subagent-dot ${item.status || "idle"}"></i><span>${esc(item.name)}</span><span class="subagent-panel-state">${SUB_STATUS[item.status] || "空闲"}</span></button>`).join("");
  return `<div class="subagent-panel"><div class="subagent-panel-list">${list}</div><div class="subagent-panel-body"><div class="subagent-panel-head"><i class="subagent-dot ${selected.status || "idle"}"></i><span class="subagent-panel-name">${esc(selected.name)}</span><span class="subagent-panel-status">${SUB_STATUS[selected.status] || "空闲"}</span>${run ? `<span class="live-badge"><i class="spinner"></i>实时</span>` : ""}</div><div class="subagent-thread" id="subagent-thread">${messages || `<div class="right-empty">暂无消息</div>`}${run ? renderRunBlock(run) : ""}</div></div></div>`;
}
function renderRight() {
  const item = task();
  const mobile = matchMedia("(max-width:960px)").matches;
  const show = mobile ? ui.mobileRightOpen : ui.panelOpen;
  if (!["file", "browser", "subagents"].includes(ui.rightTab)) ui.rightTab = "browser";
  const panel = $("right");
  if (!mobile) {
    const mainWidth = document.querySelector(".main")?.getBoundingClientRect().width || innerWidth;
    const maxRight = Math.min(720, Math.max(280, mainWidth - 420));
    ui.rightWidth = Math.max(280, Math.min(ui.rightWidth, maxRight));
    panel.style.width = `${ui.rightWidth}px`;
  } else {
    panel.style.width = "";
  }
  panel.hidden = !show;
  panel.classList.toggle("mobile-open", mobile && ui.mobileRightOpen);
  panel.setAttribute("aria-hidden", String(!show));
  if (!show) { panel.innerHTML = ""; return; }
  const subagentCount = activeAgent()?.subagents?.length || 0;
  const tabs = `<div class="right-head"><button class="right-tab ${ui.rightTab === "browser" ? "active" : ""}" data-right-tab="browser">浏览器</button><button class="right-tab ${ui.rightTab === "file" ? "active" : ""}" data-right-tab="file">文件</button><button class="right-tab ${ui.rightTab === "subagents" ? "active" : ""}" data-right-tab="subagents">子代理${subagentCount ? `<span class="count">${subagentCount}</span>` : ""}</button><button class="icon-btn right-close" data-close-right aria-label="关闭侧栏">${icon("x", 15)}</button></div>`;
  const viewport = VIEWPORTS.find(entry => entry.value === ui.viewport) || VIEWPORTS[0];
  const scale = ui.zoom / 100;
  const frameWidth = Math.round(viewport.width * scale);
  const frameHeight = Math.round(viewport.height * scale);
  const browser = `<div class="preview-address">${icon("globe", 11)}<input id="preview-url" value="${esc(ui.address)}" aria-label="预览地址" spellcheck="false"><button class="viewport-chip" data-viewport-menu title="模拟分辨率与缩放">${icon("monitor", 10)}<span>${viewport.label}</span><span class="viewport-sep">·</span><span class="viewport-zoom">${ui.zoom}%</span>${icon("chev", 8)}</button><button data-refresh-preview aria-label="刷新">${icon("refresh", 12)}</button></div><div class="browser-canvas"><div class="browser-frame" style="width:${frameWidth}px;height:${frameHeight}px"><div class="browser-page" style="width:${viewport.width}px;height:${viewport.height}px;transform:scale(${scale})">${ui.invalid ? `<div class="right-empty">无法访问此网站。这个地址由项目内网代理加载，当前只演示 localhost 项目页面。</div>` : previewPage(item)}</div></div></div>`;
  const body = ui.rightTab === "file" ? renderFileWorkspace(ui.selectedFile) : ui.rightTab === "subagents" ? renderSubagentPanel() : browser;
  $("right").innerHTML = `<div class="right-resizer" data-right-resizer title="拖动调整宽度"></div>${tabs}<div class="right-body">${body}</div>`;
  if (ui.rightTab === "subagents") {
    const scroller = $("subagent-thread");
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }
}
function render({ bottom = false } = {}) {
  const scroll = $("thread-scroll");
  const top = scroll.scrollTop;
  const active = document.activeElement;
  const focus = active?.id ? { id: active.id, start: active.selectionStart ?? null, end: active.selectionEnd ?? null } : null;
  renderSidebar(); renderTopbar(); renderAgentBar(); renderThread(); renderComposer(); renderRight();
  if (bottom || ui.pendingBottom) { scroll.scrollTop = scroll.scrollHeight; ui.pendingBottom = false; }
  else scroll.scrollTop = top;
  if (focus) {
    const node = document.getElementById(focus.id);
    if (node) {
      node.focus({ preventScroll: true });
      if (focus.start !== null && node.setSelectionRange) { try { node.setSelectionRange(focus.start, focus.end); } catch { /* 输入类型不支持选区。 */ } }
    }
  }
  ui.lastSig = signature();
}
function signature() {
  return JSON.stringify({ active: state.value.activeTask, runs: (state.value.runs || []).map(run => [run.taskId, run.agentId, run.subagentId, run.stage, run.end]), agents: state.value.tasks.map(item => [item.id, (item.agents || []).map(agent => [agent.id, agent.status, agent.messages?.length ?? 0, (agent.subagents || []).map(subagent => [subagent.id, subagent.status, subagent.messages?.length ?? 0])])]), activeAgent: activeAgent()?.id ?? null, tasks: state.value.tasks.map(item => [item.id, item.messages.length, item.title, item.summary, item.time]), model: state.value.composer.model, reasoning: state.value.composer.reasoning, panel: ui.panelOpen, tab: ui.rightTab, file: ui.selectedFile, project: ui.openProject, branch: branch() });
}
function closePopover() { $("popover").hidden = true; $("popover").innerHTML = ""; }
function openPopover(anchor, html) {
  $("popover").innerHTML = html;
  $("popover").hidden = false;
  const rect = anchor.getBoundingClientRect();
  const width = $("popover").offsetWidth, height = $("popover").offsetHeight;
  const left = Math.max(8, Math.min(innerWidth - width - 8, rect.left));
  const above = rect.top > innerHeight / 2;
  const top = above ? Math.max(8, rect.top - height - 6) : Math.min(innerHeight - height - 8, rect.bottom + 6);
  $("popover").style.left = `${left}px`;
  $("popover").style.top = `${top}px`;
}
function projectMenu() {
  return `<div class="pop-label">PROJECT</div>${state.value.projects.map(item => `<button class="pop-item" data-project-opt="${item.id}">${icon("folder", 13)}${esc(item.name)}${item.id === project().id ? `<span class="check">${icon("check", 11)}</span>` : ""}</button>`).join("")}`;
}
function projectActionsMenu(projectId) {
  const item = state.value.projects.find(project => project.id === projectId);
  if (!item) return "";
  return `<div class="pop-label">${esc(item.name)}</div><button class="pop-item" data-new-session="${item.id}">${icon("plus", 12)}新建会话</button><button class="pop-item" data-copy-project-path="${item.id}">${icon("folder", 12)}复制项目路径</button><button class="pop-item danger" data-close-project="${item.id}" ${state.value.projects.length <= 1 ? "disabled" : ""}>${icon("x", 12)}关闭项目</button>`;
}
function modelMenu() {
  return `<div class="pop-label">MODEL</div>${["GPT-5.4", "GPT-5.4-Codex", "Auto"].map(name => `<button class="pop-item" data-model-opt="${esc(name)}">${esc(name)}${name === state.value.composer.model ? `<span class="check">${icon("check", 11)}</span>` : ""}</button>`).join("")}`;
}
function viewportMenu() {
  const sizes = VIEWPORTS.map(entry => `<button class="pop-item" data-viewport-opt="${entry.value}">${icon("monitor", 11)}${entry.label}${entry.value === ui.viewport ? `<span class="check">${icon("check", 11)}</span>` : ""}</button>`).join("");
  const zooms = ZOOMS.map(zoom => `<button class="pop-item" data-zoom-opt="${zoom}">${zoom}%${zoom === ui.zoom ? `<span class="check">${icon("check", 11)}</span>` : ""}</button>`).join("");
  return `<div class="pop-label">模拟分辨率</div><div class="pop-grid">${sizes}</div><div class="pop-label">缩放比例</div><div class="pop-grid zoom-grid">${zooms}</div>`;
}
function reasoningMenu() {
  return `<div class="pop-label">REASONING</div>${["Low", "Medium", "High", "Extra high"].map(name => `<button class="pop-item" data-reasoning-opt="${esc(name)}">${esc(name)}${name === state.value.composer.reasoning ? `<span class="check">${icon("check", 11)}</span>` : ""}</button>`).join("")}`;
}
function fileMenu() {
  return `<div class="pop-label">ADD CONTEXT</div>${FILE_CHOICES.map(path => `<button class="pop-item" data-context-file="${esc(path)}">${icon("file", 12)}${esc(path)}</button>`).join("")}`;
}
function closeSidebar() { ui.sidebarOpen = false; $("sidebar").classList.remove("open"); $("side-scrim").classList.remove("open"); }
function openSidebar() { ui.sidebarOpen = true; $("sidebar").classList.add("open"); $("side-scrim").classList.add("open"); }
function switchTask(id) {
  const item = state.value.tasks.find(task => task.id === id);
  if (!item) return;
  reduce({ type: "SWITCH_TASK", id });
  ui.openProject = item.projectId;
  ui.selectedFile = null;
  ui.panelSubagent = null;
  if (ui.rightTab === "file") ui.rightTab = "browser";
  ui.address = ADDRESSES[id] || "http://localhost:3000";
  ui.invalid = false;
  ui.mobileRightOpen = false;
  ui.pendingBottom = true;
  closeSidebar();
  render({ bottom: true });
}
function newThread(projectId = project().id) {
  reduce({ type: "CREATE_TASK", projectId });
  ui.openProject = task().projectId;
  ui.panelOpen = false;
  ui.selectedFile = null;
  ui.panelSubagent = null;
  ui.rightTab = "browser";
  ui.mobileRightOpen = false;
  ui.pendingBottom = true;
  closePopover(); closeSidebar();
  render({ bottom: true });
  document.getElementById("composer-input")?.focus();
}
function closeProject(projectId) {
  const item = state.value.projects.find(project => project.id === projectId);
  if (!item || state.value.projects.length <= 1) return;
  reduce({ type: "CLOSE_PROJECT", projectId });
  if (ui.openProject === projectId) ui.openProject = task().projectId;
  ui.selectedFile = null;
  ui.panelSubagent = null;
  ui.mobileRightOpen = false;
  ui.address = ADDRESSES[task().id] || "http://localhost:3000";
  ui.invalid = false;
  ui.pendingBottom = true;
  closePopover();
  render({ bottom: true });
}
function openNewProject() {
  openSheet("新建项目", `<form class="project-form" data-project-form><label class="field"><span>项目名称</span><input id="new-project-name" name="name" placeholder="例如：支付网关" autocomplete="off"></label><label class="field"><span>本地路径</span><input id="new-project-path" name="path" value="~/projects/" placeholder="~/projects/my-project" autocomplete="off" spellcheck="false"></label><p class="form-hint">创建后会打开一个空线程，用于初始化项目。项目会显示在左侧，并按自己的线程分组。</p><div class="form-actions"><button class="btn" type="button" data-close-overlay>取消</button><button class="btn primary" type="submit">创建项目</button></div></form>`);
  $("new-project-name")?.focus();
}
function createProject() {
  const nameInput = $("new-project-name");
  if (!nameInput) return;
  const name = nameInput.value.trim();
  if (!name) { nameInput.classList.add("invalid"); nameInput.focus(); return; }
  const slug = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "project";
  const pathInput = $("new-project-path")?.value.trim() || "";
  const path = !pathInput || pathInput === "~/" || pathInput.endsWith("/") ? `~/projects/${slug}` : pathInput;
  reduce({ type: "CREATE_PROJECT", name, path });
  const created = state.value.projects.at(-1);
  ui.openProject = created.id;
  ui.panelOpen = false;
  ui.selectedFile = null;
  ui.panelSubagent = null;
  ui.rightTab = "browser";
  ui.mobileRightOpen = false;
  ui.address = "http://localhost:3000";
  ui.invalid = false;
  ui.hideSuggestions = false;
  ui.pendingBottom = true;
  closeSheet(); closePopover(); closeSidebar();
  render({ bottom: true });
  document.getElementById("composer-input")?.focus();
}
function send() {
  const input = $("composer-input");
  const text = (input?.value ?? state.value.composer.draft).trim();
  if (!text) { input?.focus(); return; }
  reduce({ type: "SEND", text, now: Date.now(), agentId: activeAgent()?.id || null });
  ui.panelOpen = true;
  ui.pendingBottom = true;
  closePopover();
  render();
  document.getElementById("composer-input")?.focus();
}
function openSheet(title, body) {
  $("overlay").innerHTML = `<section class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header class="sheet-head">${esc(title)}<button class="icon-btn" data-close-overlay aria-label="关闭">${icon("x", 15)}</button></header><div class="sheet-body">${body}</div></section>`;
  $("overlay").hidden = false;
}
function closeSheet() { $("overlay").hidden = true; $("overlay").innerHTML = ""; }

document.addEventListener("click", event => {
  if (!event.target.closest("#popover") && !event.target.closest("[data-projects],[data-model-menu],[data-reasoning-menu],[data-plus],[data-viewport-menu]")) closePopover();
  const target = event.target.closest("[data-file],[data-tree-file],[data-panel-subagent],[data-agent-tab],[data-new-project],[data-new-session],[data-project-more],[data-copy-project-path],[data-close-project],[data-project-toggle],[data-task],[data-mobile-sidebar],[data-side-scrim],[data-projects],[data-project-opt],[data-panel],[data-model-menu],[data-model-opt],[data-reasoning-menu],[data-reasoning-opt],[data-plus],[data-context-file],[data-send],[data-suggest],[data-hide-suggest],[data-right-tab],[data-close-right],[data-close-overlay],[data-refresh-preview],[data-viewport-menu],[data-viewport-opt],[data-zoom-opt]");
  if (!target) return;
  const d = target.dataset;
  if (d.agentTab) { ui.panelSubagent = null; ui.activeAgents[task().id] = d.agentTab; ui.pendingBottom = true; render({ bottom: true }); return; }
  if (d.panelSubagent) { ui.panelSubagent = d.panelSubagent; renderRight(); return; }
  if (d.newProject !== undefined) { openNewProject(); return; }
  if (d.newSession) { newThread(d.newSession); return; }
  if (d.projectMore) { openPopover(target, projectActionsMenu(d.projectMore)); return; }
  if (d.copyProjectPath) {
    const item = state.value.projects.find(project => project.id === d.copyProjectPath);
    if (!item) return;
    closePopover();
    openSheet("项目路径", `<p class="path-text">${esc(item.path)}</p><p class="muted">可手动复制此路径。</p>`);
    try { navigator.clipboard?.writeText(item.path).catch(() => {}); } catch { /* 剪贴板不可用时保留路径文本。 */ }
    return;
  }
  if (d.closeProject) { closeProject(d.closeProject); return; }
  if (d.projectToggle) { ui.openProject = ui.openProject === d.projectToggle ? null : d.projectToggle; renderSidebar(); return; }
  if (d.task) { switchTask(d.task); return; }
  if (d.file) { ui.selectedFile = d.file; ui.rightTab = "file"; ui.panelOpen = true; if (matchMedia("(max-width:960px)").matches) ui.mobileRightOpen = true; render(); return; }
  if (d.treeFile) { ui.selectedFile = d.treeFile; ui.rightTab = "file"; render(); return; }
  if (d.mobileSidebar !== undefined) { ui.sidebarOpen ? closeSidebar() : openSidebar(); return; }
  if (d.sideScrim !== undefined) { closeSidebar(); return; }
  if (d.projects !== undefined) { openPopover(target, projectMenu()); return; }
  if (d.viewportMenu !== undefined) { openPopover(target, viewportMenu()); return; }
  if (d.viewportOpt) { ui.viewport = d.viewportOpt; closePopover(); renderRight(); return; }
  if (d.zoomOpt) { ui.zoom = Number(d.zoomOpt); closePopover(); renderRight(); return; }
  if (d.projectOpt) {
    if (task().messages.length === 0) { reduce({ type: "SET_TASK_PROJECT", projectId: d.projectOpt }); }
    else {
      const first = state.value.tasks.find(item => item.projectId === d.projectOpt);
      if (first) { switchTask(first.id); closePopover(); return; }
    }
    ui.openProject = d.projectOpt; ui.address = ADDRESSES[task().id] || ui.address; closePopover(); render(); return;
  }
  if (d.panel !== undefined) {
    if (matchMedia("(max-width:960px)").matches) ui.mobileRightOpen = !ui.mobileRightOpen;
    else ui.panelOpen = !ui.panelOpen;
    closePopover(); render(); return;
  }
  if (d.modelMenu !== undefined) { openPopover(target, modelMenu()); return; }
  if (d.modelOpt) { reduce({ type: "SET_MODEL", model: d.modelOpt }); closePopover(); render(); return; }
  if (d.reasoningMenu !== undefined) { openPopover(target, reasoningMenu()); return; }
  if (d.reasoningOpt) { reduce({ type: "SET_REASONING", reasoning: d.reasoningOpt }); closePopover(); render(); return; }
  if (d.plus !== undefined) { openPopover(target, fileMenu()); return; }
  if (d.contextFile) {
    reduce({ type: "SET_DRAFT", text: `${state.value.composer.draft}${state.value.composer.draft ? " " : ""}@${d.contextFile} ` });
    closePopover(); render(); document.getElementById("composer-input")?.focus(); return;
  }
  if (d.send !== undefined) { send(); return; }
  if (d.suggest !== undefined) {
    reduce({ type: "SET_DRAFT", text: SUGGESTIONS[Number(d.suggest)]?.text || "" });
    render(); document.getElementById("composer-input")?.focus(); return;
  }
  if (d.hideSuggest !== undefined) { ui.hideSuggestions = true; render(); return; }
  if (d.rightTab) { ui.rightTab = d.rightTab; render(); return; }
  if (d.closeRight !== undefined) { ui.mobileRightOpen = false; if (!matchMedia("(max-width:960px)").matches) ui.panelOpen = false; render(); return; }
  if (d.closeOverlay !== undefined) { closeSheet(); return; }
  if (d.refreshPreview !== undefined) { ui.invalid = false; renderRight(); return; }
});
document.addEventListener("submit", event => {
  event.preventDefault();
  if (event.target.matches("[data-project-form]")) createProject();
});
let rightDrag = null;
document.addEventListener("pointerdown", event => {
  const handle = event.target.closest("[data-right-resizer]");
  if (!handle || matchMedia("(max-width:960px)").matches) return;
  event.preventDefault();
  rightDrag = { startX: event.clientX, startWidth: $("right").getBoundingClientRect().width };
  document.body.classList.add("resizing-right");
});
document.addEventListener("pointermove", event => {
  if (!rightDrag) return;
  const mainWidth = document.querySelector(".main").getBoundingClientRect().width;
  const maxRight = Math.min(720, Math.max(280, mainWidth - 420));
  ui.rightWidth = Math.max(280, Math.min(maxRight, rightDrag.startWidth + rightDrag.startX - event.clientX));
  $("right").style.width = `${ui.rightWidth}px`;
});
function stopRightDrag() {
  if (!rightDrag) return;
  rightDrag = null;
  document.body.classList.remove("resizing-right");
}
document.addEventListener("pointerup", stopRightDrag);
document.addEventListener("pointercancel", stopRightDrag);
document.addEventListener("dblclick", event => {
  if (!event.target.closest("[data-right-resizer]")) return;
  ui.rightWidth = 420;
  renderRight();
});
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => render(), 120);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    if (!$("overlay").hidden) closeSheet();
    else if (!$("popover").hidden) closePopover();
    else if (ui.mobileRightOpen) { ui.mobileRightOpen = false; render(); }
    else if (ui.sidebarOpen) closeSidebar();
    return;
  }
  if (event.target.id === "composer-input" && event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
  if (event.target.id === "preview-url" && event.key === "Enter") {
    ui.address = event.target.value.trim() || ADDRESSES[task().id] || "http://localhost:3000";
    ui.invalid = !/localhost|127\.0\.0\.1/.test(ui.address);
    renderRight();
  }
});
document.addEventListener("input", event => {
  if (event.target.id === "new-project-name") event.target.classList.remove("invalid");
  if (event.target.id === "composer-input") {
    reduce({ type: "SET_DRAFT", text: event.target.value });
    event.target.style.height = "auto";
    event.target.style.height = `${Math.min(170, event.target.scrollHeight)}px`;
    const button = document.querySelector(".send");
    if (button) button.classList.toggle("ready", !!event.target.value.trim());
  }
  if (event.target.id === "preview-url") ui.address = event.target.value;
});
document.addEventListener("focusin", event => {
  if (event.target.id === "preview-url") return;
});
$("overlay").addEventListener("click", event => { if (event.target === $("overlay")) closeSheet(); });
$("side-scrim").addEventListener("click", closeSidebar);
setInterval(() => {
  const before = state.value;
  state.value = tick(state.value, Date.now());
  if (signature() === ui.lastSig) return;
  const scroll = $("thread-scroll");
  const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90;
  ui.pendingBottom = nearBottom;
  render();
}, 400);
ui.address = ADDRESSES[state.value.activeTask] || "http://localhost:3000";
render({ bottom: true });
