import { createDesk, reduceDesk, tickDesk, paneIds, projectOf, tabOf } from "./desk-state.mjs";

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const P = {
  mark: '<path d="M5 4v16M5 4h7a4 4 0 0 1 0 8H5m0 0h8a4 4 0 0 1 0 8H5"/>',
  tabs: '<rect x="3" y="6" width="13" height="14" rx="2"/><path d="M8 6V4h11a2 2 0 0 1 2 2v12h-5"/>',
  box: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 8v9l9 5 9-5V8M12 13v9M7 5.8l10 5.4"/>',
  book: '<path d="M3 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-2H3V4Zm9 3a3 3 0 0 1 3-3h6v15h-5a4 4 0 0 0-4 2"/>',
  down: '<path d="m7 10 5 5 5-5"/>', right: '<path d="m9 6 6 6-6 6"/>', left: '<path d="m15 6-6 6 6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', x: '<path d="m6 6 12 12M18 6 6 18"/>', check: '<path d="m5 12 4 4L19 6"/>',
  spark: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z"/>',
  chat: '<path d="M21 11a8 8 0 0 1-8 8H7l-5 3 2-6a8 8 0 0 1 0-9 9 9 0 0 1 17 4Z"/><path d="M8 10h8M8 14h5"/>',
  terminal: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3M12 15h5"/>',
  play: '<rect x="3" y="4" width="18" height="15" rx="2"/><path d="m10 8 6 4-6 4V8ZM8 22h8"/>',
  code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 20"/>',
  diff: '<path d="M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3M8 8h8M12 4v8M8 17h8"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3V7Z"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 7v10M18 7a8 8 0 0 1-8 8H6"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  zoom: '<path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5"/>',
  unzoom: '<path d="M3 8h5V3M21 8h-5V3M3 16h5v5M21 16h-5v5"/>',
  splitH: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  splitV: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18"/>',
  swap: '<path d="M4 8h13m-4-4 4 4-4 4M20 16H7m4 4-4-4 4-4"/>',
  moveOut: '<path d="M14 4h6v6M20 4l-8 8M10 5H4v15h15v-6"/>',
  minus: '<path d="M5 12h14"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  refresh: '<path d="M20 8a9 9 0 0 0-15-3L2 8m0-6v6h6M4 16a9 9 0 0 0 15 3l3-3m0 6v-6h-6"/>',
  alert: '<path d="m12 3 10 18H2L12 3ZM12 9v5M12 18h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  link: '<path d="m10 14 4-4m-6 7-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2-1 1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>',
  wifi: '<path d="M3 8a14 14 0 0 1 18 0M6 12a9 9 0 0 1 12 0M9 16a4 4 0 0 1 6 0M12 20h.01"/>',
  battery: '<rect x="2" y="7" width="17" height="10" rx="2"/><path d="M22 10v4M5 10h11v4H5z"/>',
  bag: '<path d="M4 7h16v14H4V7ZM8 7V5a4 4 0 0 1 8 0v2"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  history: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7M12 7v5l3 2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  panel: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 9h18M9 9v12"/>'
};
const icon = (name, size = 14) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.panel}</svg>`;
const engineClass = p => p.kind === "agent" ? (p.engine === "Codex" ? "codex" : "claude") : p.kind;
const engineGlyph = p => p.kind === "agent" ? (p.engine === "Codex" ? "CX" : "CC") : p.kind === "terminal" ? ">_" : p.kind === "preview" ? "◐" : "±";
const engineLabel = p => p.kind === "agent" ? p.engine : p.kind === "terminal" ? "shell" : p.kind === "preview" ? "browser" : "diff";
const statusLabel = s => ({ running: "执行中", idle: "待命", ready: "就绪", attention: "有问题", stale: "结论过期", live: "已连接", question: "待回答", stopped: "已停止" }[s] || s);
const timeText = t => new Date(t).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });

const state = { value: createDesk() };
const ui = { lastSig: "", popoverPane: null, drag: null, toastTarget: null, toastTimer: null, extraPhoto: null, pendingPane: null, reviewSource: null, handoffSource: null, handoffPreset: {}, movePane: null };
const project = () => projectOf(state.value);
const tab = () => tabOf(state.value);
const dispatch = action => { state.value = reduceDesk(state.value, action); };
const ownerOfPane = paneId => {
  for (const p of Object.values(state.value.projects)) for (const t of p.tabs) {
    if (paneIds(t.layout).includes(paneId) || t.hidden.includes(paneId)) return { project: p, tab: t };
  }
  return null;
};

function makeProduct(variant) {
  const canvas = document.createElement("canvas"); canvas.width = 420; canvas.height = 420;
  const c = canvas.getContext("2d");
  const palette = variant ? ["#e7dccb", "#f7f1e8"] : ["#d9dccd", "#eff0e8"];
  const bg = c.createLinearGradient(0, 0, 420, 420); bg.addColorStop(0, palette[1]); bg.addColorStop(1, palette[0]); c.fillStyle = bg; c.fillRect(0, 0, 420, 420);
  c.fillStyle = palette[0]; c.beginPath(); c.moveTo(0, 342); c.lineTo(420, 266); c.lineTo(420, 420); c.lineTo(0, 420); c.fill();
  c.save(); c.translate(205, 226); c.rotate(variant ? -.13 : .11);
  c.shadowColor = "#6f654433"; c.shadowBlur = 20; c.shadowOffsetX = 15; c.shadowOffsetY = 22;
  c.fillStyle = "#e4dcc9"; c.beginPath(); c.ellipse(0, 73, 76, 18, 0, 0, Math.PI * 2); c.fill(); c.shadowColor = "transparent";
  c.lineWidth = 20; c.strokeStyle = "#f2ecdf"; c.beginPath(); c.ellipse(74, -8, 35, 43, 0, 0, Math.PI * 2); c.stroke();
  const mug = c.createLinearGradient(-75, 0, 75, 0); mug.addColorStop(0, "#ded3bf"); mug.addColorStop(.35, "#fff9ef"); mug.addColorStop(.75, "#f1eadc"); mug.addColorStop(1, "#dcd1bc");
  c.fillStyle = mug; c.beginPath(); c.moveTo(-73, -66); c.bezierCurveTo(-70, 10, -66, 70, -56, 82); c.bezierCurveTo(-25, 103, 35, 103, 61, 81); c.bezierCurveTo(69, 65, 73, 5, 74, -66); c.fill();
  c.fillStyle = "#fcf7ea"; c.beginPath(); c.ellipse(0, -66, 74, 24, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = "#bdaa8e"; c.beginPath(); c.ellipse(0, -66, 64, 17, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = "#92715a"; c.beginPath(); c.ellipse(0, -62, 60, 12, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = "#8a826f"; c.font = "9px sans-serif"; c.textAlign = "center"; c.fillText("P I N E C O N E", 0, 25); c.restore();
  c.fillStyle = "#9ca781"; c.beginPath(); c.ellipse(345, 342, 33, 9, -.5, 0, Math.PI * 2); c.fill();
  c.fillStyle = "#b1ba9b"; c.beginPath(); c.ellipse(323, 366, 25, 8, .3, 0, Math.PI * 2); c.fill();
  return canvas.toDataURL("image/png");
}
const photos = [makeProduct(0), makeProduct(1)];

function filesFor(version) {
  const gallery = v2 => [
    "export function UploadGallery({ images }) {",
    v2 ? "  const retryOne = (id) => {" : "  const retry = () => uploadAll(images);",
    ...(v2 ? ["    const image = images.find((item) => item.id === id);", "    if (image?.status === \"error\") uploadImage(image);", "  };", ""] : [""]),
    "  return images.map((image) => (",
    "    <ImageCard",
    "      key={image.id}",
    "      src={image.previewUrl}",
    "      status={image.status}",
    v2 ? "      onRetry={() => retryOne(image.id)}" : "      onRetry={retry}",
    "    />",
    "  ));",
    "}"
  ].join("\n");
  const tests = v2 => [
    'test("keeps preview after a failed upload", async () => {',
    "  const image = await uploadWithFailure();",
    '  expect(image.previewUrl).toMatch(/^blob:/);',
    "});",
    ...(v2 ? ["", 'test("retries only the failed image", async () => {', "  await retryOne(failed.id);", "  expect(uploadImage).toHaveBeenCalledOnce();", "  expect(uploadImage).toHaveBeenCalledWith(failed);", "});"] : [])
  ].join("\n");
  const beforeGallery = version === 1 ? [
    "export function UploadGallery({ images }) {",
    "  const retry = () => uploadAll(images);",
    "",
    "  return images.map((image) => (",
    "    <ImageCard",
    "      key={image.id}",
    "      src={image.url}",
    "      onRetry={retry}",
    "    />",
    "  ));",
    "}"
  ].join("\n") : gallery(version > 2);
  const beforeTests = version === 1 ? "" : tests(version > 2);
  return [
    { name: "UploadGallery.tsx", path: "src/components/UploadGallery.tsx", before: beforeGallery, after: gallery(version > 1) },
    { name: "upload.test.ts", path: "tests/upload.test.ts", before: beforeTests, after: tests(version > 1) }
  ];
}
function diffRows(before, after) {
  const a = before.split("\n"), b = after.split("\n");
  const dp = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const rows = []; let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) rows.push({ kind: "", old: ++i, next: ++j, text: a[i - 1] });
    else if (i < a.length && (j >= b.length || dp[i + 1][j] >= dp[i][j + 1])) rows.push({ kind: "remove", old: ++i, next: "", text: a[i - 1] });
    else rows.push({ kind: "add", old: "", next: ++j, text: b[j - 1] });
  }
  return rows;
}

function toast(message, target = null) {
  $("toast").innerHTML = `${esc(message)}${target ? `<button data-toast-switch>切过去</button>` : ""}`;
  ui.toastTarget = target;
  $("toast").hidden = false; clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => { $("toast").hidden = true; }, 5200);
}

function renderTopbar() {
  const p = project(), t = tab();
  const handoffs = state.value.handoffs.filter(item => item.projectId === p.id).length;
  $("topbar").innerHTML = `
    <div class="brand"><span class="mark">${icon("mark", 17)}</span><span>better <small>herdr</small></span></div>
    <button class="project-button" data-open-projects aria-label="切换项目">
      <span class="project-symbol">${icon(p.id === "notes" ? "book" : "box", 16)}</span>
      <span style="min-width:0"><strong>${esc(p.name)}</strong><small>${esc(p.root)}</small></span>
      ${icon("down", 11)}
    </button>
    <span class="top-divider"></span>
    <span class="branch">${icon("branch", 12)}${esc(t.branch)}</span>
    <div class="top-right">
      <span class="demo-tag">多 Tab · 多 Panel · 模拟</span>
      <button class="handoff-button" data-open-handoffs title="交接记录">${icon("history", 13)}<span>交接 ${handoffs}</span></button>
      <button class="icon-button" data-theme title="切换明暗主题" aria-label="切换明暗主题">${icon("sun", 15)}</button>
    </div>`;
}
function statusesOf(t) {
  const ids = [...paneIds(t.layout), ...t.hidden];
  const order = ["attention", "question", "running", "stale", "ready", "live", "idle", "stopped"];
  const set = new Set(ids.map(id => state.value.panes[id]?.status).filter(Boolean));
  return order.filter(s => set.has(s));
}
function renderTabs() {
  const p = project();
  const hiddenCount = tab().hidden.length;
  $("tabstrip").innerHTML = `
    ${p.tabs.map(t => {
      const dots = statusesOf(t).slice(0, 4).map(s => `<i class="pdot ${s}" title="${statusLabel(s)}"></i>`).join("");
      return `<button class="tab ${t.id === p.activeTab ? "active" : ""}" data-tab="${esc(t.id)}" title="${esc(t.title)} · ${esc(t.branch)}">
        ${icon("tabs", 14)}<span class="tab-word"><span class="tab-name">${esc(t.title)}</span><span class="tab-meta">${esc(t.branch)}</span></span><span class="dots">${dots}</span>
      </button>`;
    }).join("")}
    <button class="tab-add" data-new-tab title="新建 Tab" aria-label="新建 Tab">${icon("plus", 16)}</button>
    <div class="tabstrip-right">
      ${hiddenCount ? `<button class="strip-button" data-open-hidden>${icon("layers", 13)}<span>收起 ${hiddenCount}</span></button>` : ""}
      <button class="strip-button" data-set-mode="${tab().mode === "split" ? "focus" : "split"}">${icon(tab().mode === "split" ? "unzoom" : "splitH", 13)}<span>${tab().mode === "split" ? "聚焦" : "对照"}</span></button>
      <button class="strip-button" data-open-handoffs>${icon("history", 13)}<span>交接</span></button>
    </div>`;
}
function renderTree(node, t) {
  if (!node) return "";
  if (node.type === "pane") return renderPane(state.value.panes[node.id], t);
  return `<div class="split ${node.axis === "x" ? "horizontal" : "vertical"}">
    <div class="split-child" style="flex-grow:${node.ratio}">${renderTree(node.first, t)}</div>
    <div class="split-handle" data-handle="${esc(node.id)}" role="separator" aria-orientation="${node.axis === "x" ? "vertical" : "horizontal"}"></div>
    <div class="split-child" style="flex-grow:${1 - node.ratio}">${renderTree(node.second, t)}</div>
  </div>`;
}
function renderPane(p, t) {
  if (!p) return "";
  const focused = t.focus === p.id;
  const running = !!p.run;
  const status = running ? "running" : p.status;
  return `<section class="pane ${focused ? "focused" : ""}" data-pane="${esc(p.id)}" aria-label="${esc(p.name)} Panel">
    <header class="pane-head">
      <span class="engine ${engineClass(p)}">${engineGlyph(p)}</span>
      <span class="pane-title"><span class="pane-name">${esc(p.name)}</span><span class="pane-sub">${esc(paneSub(p))}</span></span>
      <span class="status-chip ${status}"><i class="pdot ${status}"></i>${running ? (p.role === "reviewer" ? "审查中" : "执行中") : statusLabel(status)}</span>
      <span class="pane-actions">
        ${t.mode === "split" ? `<button data-pane-action="zoom" data-pane-id="${esc(p.id)}" title="${t.zoom === p.id ? "还原" : "放大"}" aria-label="${t.zoom === p.id ? "还原 Panel" : "放大 Panel"}">${icon(t.zoom === p.id ? "unzoom" : "zoom", 13)}</button>` : ""}
        <button data-pane-menu data-pane-id="${esc(p.id)}" title="Panel 操作" aria-label="Panel 操作">${icon("more", 14)}</button>
      </span>
    </header>
    <div class="pane-body">${renderPaneBody(p)}</div>
  </section>`;
}
function paneSub(p) {
  if (p.kind === "agent") return `${p.engine} · ${p.role === "reviewer" ? "审查" : p.role === "payment" ? "回归" : p.role === "notes" ? "编辑器" : "实现"}`;
  if (p.kind === "preview") return `浏览器 · 第 ${project().version} 版`;
  if (p.kind === "diff") return `工作区 · 第 ${project().version} 版`;
  return p.role === "tests" ? "pnpm test" : p.role === "server" ? "dev server" : "zsh";
}

function renderPaneBody(p) {
  if (p.kind === "agent") return renderAgent(p);
  if (p.kind === "preview") return renderPreview(p);
  if (p.kind === "diff") return renderDiff(p);
  return renderTerminal(p);
}
function renderAgent(p) {
  const projectVersion = project().version;
  const staleBanner = p.role === "reviewer" && p.status === "stale" && p.checkedVersion !== projectVersion
    ? `<div class="stale-banner">${icon("alert", 12)}<span>第 ${p.checkedVersion} 版的结论已过期，当前是第 ${projectVersion} 版</span><button data-review-again data-pane-id="${p.id}">重新审查</button></div>` : "";
  const reviewStart = p.role === "reviewer" && !p.finding && !p.run
    ? `<div class="running-card"><div><strong>第 ${projectVersion} 版可以审查</strong><p>把当前 Tab 的改动交给这个独立审查 Panel。</p><button class="mini-button primary" style="margin-top:6px" data-review-again data-pane-id="${esc(p.id)}">${icon("spark", 11)}开始审查第 ${projectVersion} 版</button></div></div>` : "";
  return `${staleBanner}<div class="agent-stream" data-scroll="${esc(p.id)}">
    ${reviewStart}
    ${p.output.map(entry => renderEntry(p, entry)).join("")}
    ${p.run ? `<div class="running-card"><i class="spinner"></i><div><strong>${p.role === "reviewer" ? `正在独立审查第 ${p.run.payload?.version || projectVersion} 版` : p.role === "payment" ? "正在跑支付回归" : p.role === "notes" ? "正在调整自动保存" : "正在修改并验证"}</strong><p>${p.role === "reviewer" ? "阅读 diff、独立复现，不会直接改代码。" : "在后台继续执行，切走 Tab 也不会中断。"}</p></div></div>` : ""}
  </div>${composer(p)}`;
}
function renderEntry(p, entry) {
  if (entry.kind === "user") return `<div class="entry user"><div class="entry-meta"><span class="who">你</span>交给 ${esc(p.name)}<time>${timeText(entry.at)}</time></div><div class="entry-text">${esc(entry.text)}</div></div>`;
  if (entry.kind === "note" || entry.kind === "system") return `<div class="entry note"><div class="entry-text">${esc(entry.text)}</div></div>`;
  if (entry.kind === "received") {
    const source = state.value.panes[entry.source];
    const owner = ownerOfPane(entry.source);
    return `<div class="entry"><div class="handoff-card"><div class="hc">${icon("link", 11)}${esc(source?.name || "来源 Panel")} · ${esc(owner?.tab.title || "")} · 第 ${entry.version} 版</div><p>${esc(entry.text)}</p></div></div>`;
  }
  if (entry.kind === "question") {
    const answered = p.status !== "question" || !!p.run || p.output.some(item => item.kind === "result");
    return `<div class="entry"><div class="question-card"><h4>${esc(entry.text)}</h4>${answered ? `<p style="font-size:10px;color:var(--muted);margin-top:4px">已按你的选择继续处理。</p>` : `<div class="question-options">${entry.options.map(option => `<button data-answer-option="${esc(option)}" data-pane-id="${esc(p.id)}">${esc(option)}${icon("arrow", 11)}</button>`).join("")}</div>`}</div></div>`;
  }
  if (entry.kind === "finding") {
    const kind = entry.findingKind || p.finding?.kind || "issue";
    const latest = entry.version === project().version && p.checkedVersion === entry.version && !p.run;
    return `<div class="entry"><div class="finding ${kind === "pass" ? "pass" : "issue"}"><div class="finding-title">${icon(kind === "pass" ? "check" : "alert", 12)}${kind === "pass" ? "独立审查通过" : "发现一个问题"}<span class="version-chip">v${entry.version}</span></div><p>${esc(entry.text)}</p><div class="finding-path">${esc(entry.path || "")}${entry.line ? `:${entry.line}` : ""}</div><div class="finding-actions">${!latest ? `<span style="font:8px var(--mono);color:var(--muted)">历史结论</span>` : kind !== "pass" ? `<button class="mini-button primary" data-handoff-source="${esc(p.id)}">${icon("arrow", 11)}交给实现</button><button class="mini-button quiet" data-review-again data-pane-id="${esc(p.id)}">${icon("refresh", 11)}重新审查</button>` : `<button class="mini-button quiet" data-review-again data-pane-id="${esc(p.id)}">${icon("refresh", 11)}重新审查</button>`}</div></div></div>`;
  }
  if (entry.kind === "result") return renderResult(p, entry);
  return `<div class="entry note"><div class="entry-text">${esc(entry.text)}</div></div>`;
}
function renderResult(p, entry) {
  const stale = entry.version < project().version && p.role === "builder";
  const summary = entry.summary || [];
  const fileChips = p.role === "builder" && !stale ? `<div class="result-files">${filesFor(entry.version).map((file, index) => {
    const counts = diffRows(file.before, file.after).reduce((acc, row) => { if (row.kind === "add") acc.add++; if (row.kind === "remove") acc.del++; return acc; }, { add: 0, del: 0 });
    return `<button class="file-chip" data-open-file-diff="${index}" data-version="${entry.version}">${icon("code", 9)}${esc(file.name)} <b>+${counts.add}</b>${counts.del ? ` <i>−${counts.del}</i>` : ""}</button>`;
  }).join("")}</div>` : "";
  return `<div class="entry"><div class="result-card ${stale ? "stale" : ""}">
    <div class="result-head"><span class="version-chip">v${entry.version}</span><div><strong>${esc(entry.text)}</strong><small>${stale ? `已被第 ${project().version} 版替代` : p.role === "builder" ? "实现结果 · 可交给审查或预览" : "执行结果"}</small></div></div>
    ${summary.length ? `<div class="result-summary">${summary.map(text => `<div>${icon("check", 10)}${esc(text)}</div>`).join("")}</div>` : ""}
    ${fileChips}
    ${p.role === "builder" && !stale ? `<div class="result-actions"><button class="mini-button primary" data-review-source="${esc(p.id)}">${icon("spark", 11)}交给审查</button><button class="mini-button" data-focus-pane="preview">${icon("play", 11)}在预览里检查</button></div>` : ""}
  </div></div>`;
}
function openFileDiff(version, index) {
  const files = filesFor(Number(version));
  const file = files[Number(index)] || files[0];
  const rows = diffRows(file.before, file.after);
  openDialog(file.name, `<div class="diff-dialog"><div class="diff-caption">${esc(file.path)} · ${version === 1 ? "开始前 → 第 1 版" : `第 ${version - 1} 版 → 第 ${version} 版`}</div><div class="diff-view">${rows.map(row => `<div class="dline ${row.kind}" tabindex="0" role="button" data-line-handoff="${esc(file.path)}:${row.next || row.old}" data-version="${version}"><span class="ln">${row.old}</span><span class="ln">${row.next}</span><span class="sg">${row.kind === "add" ? "+" : row.kind === "remove" ? "−" : " "}</span><code>${esc(row.text) || " "}</code></div>`).join("")}</div></div>`, `${icon("info", 11)}点一行，把版本和位置交给实现或审查。`);
}
function composer(p) {
  const running = !!p.run;
  return `<form class="agent-composer" data-agent-form="${esc(p.id)}">
    <textarea id="draft-${esc(p.id)}" data-draft-pane="${esc(p.id)}" rows="1" placeholder="${p.role === "reviewer" ? "补充审查要求，或直接发消息…" : running ? "补充要求，本轮结束后继续…" : "继续给这个 Panel 发要求…"}" aria-label="发送给 ${esc(p.name)}">${esc(p.draft)}</textarea>
    <div class="composer-row"><span class="hint">${esc(p.engine)} · ${running ? "执行中" : statusLabel(p.status)}</span>${running ? `<button type="button" class="mini-button danger" data-stop-pane="${esc(p.id)}">${icon("stop", 10)}停止</button>` : ""}<button type="submit" class="send-button">发送 ${icon("arrow", 10)}</button></div>
  </form>`;
}
function renderPreview(p) {
  const pass = project().revisions.at(-1)?.scope === "failed";
  const obs = p.observation;
  return `<div class="preview-body">
    <div class="device">
      <div class="device-top"><span>9:41</span><span class="version-chip">v${project().version}</span></div>
      <div class="device-nav">PINECONE <small>松果商城</small>${icon("bag", 12)}</div>
      <div class="gallery">
        <button class="thumb" data-image="0" aria-label="查看第一张图片"><img src="${photos[0]}" alt="第一张图片"><span class="cover">封面</span><span class="ok">${icon("check", 8)}</span></button>
        <button class="thumb ${pass ? "" : "failed"}" data-try-preview aria-label="${pass ? "再试一次重试" : "重试失败图片"}"><img src="${photos[1]}" alt="第二张图片">${pass ? `<span class="ok">${icon("check", 8)}</span>` : `<span class="retry-tag">${icon("refresh", 13)}点此重试</span>`}</button>
        <button class="add-thumb" data-add-photo>${icon("plus", 14)}添加</button>
      </div>
      <p class="device-note">${pass ? "第二张图片已成功上传，第一张没有变化。" : "第二张上传失败。点它试试重试。"}</p>
    </div>
    ${obs ? `<div class="observation ${obs.duplicate ? "bad" : "good"}"><div class="observation-title">${icon(obs.duplicate ? "alert" : "check", 12)}${obs.duplicate ? `第 ${obs.version} 版复现出问题` : `第 ${obs.version} 版符合预期`}</div><p>${esc(obs.text)}</p>${obs.requests.map((req, index) => `<div class="req ${obs.duplicate && index === 1 ? "bad" : ""}">${icon("arrow", 9)}POST ${req}${obs.duplicate && index === 1 ? " · 不该出现" : " · 200"}</div>`).join("")}</div>` : ""}
    <div class="preview-actions">
      <button class="mini-button ${obs ? "" : "primary"}" data-try-preview>${icon("refresh", 11)}${pass ? "再试一次" : "重试第二张"}</button>
      ${obs ? `<button class="mini-button primary" data-handoff-source="${esc(p.id)}">${icon("chat", 11)}交给实现</button><button class="mini-button quiet" data-clear-preview>清空复现</button>` : ""}
    </div>
  </div>`;
}
function renderDiff(p) {
  const version = project().version;
  const files = filesFor(version);
  const file = files[Math.min(p.file || 0, files.length - 1)];
  const rows = diffRows(file.before, file.after);
  return `<div class="diff-body">
    <div class="diff-tabs">${files.map((f, index) => `<button class="diff-tab ${index === (p.file || 0) ? "active" : ""}" data-diff-file="${index}" data-pane-id="${esc(p.id)}">${icon("code", 10)}${esc(f.name)}</button>`).join("")}</div>
    <div class="diff-caption">${esc(file.path)} · ${version === 1 ? "开始前 → 第 1 版" : `第 ${version - 1} 版 → 第 ${version} 版`}</div>
    <div class="diff-content" data-scroll="${esc(p.id)}">${rows.map(row => `<div class="dline ${row.kind}" tabindex="0" role="button" data-line-handoff="${esc(file.path)}:${row.next || row.old}" data-version="${version}" aria-label="引用 ${esc(file.name)} 第 ${row.next || row.old} 行"><span class="ln">${row.old}</span><span class="ln">${row.next}</span><span class="sg">${row.kind === "add" ? "+" : row.kind === "remove" ? "−" : " "}</span><code>${esc(row.text) || " "}</code></div>`).join("")}</div>
    <div class="diff-foot">${icon("info", 10)}点一行，把版本和位置交给实现或审查</div>
  </div>`;
}
function renderTerminal(p) {
  return `<div class="terminal-body"><div class="terminal-output" data-scroll="${esc(p.id)}">${esc(p.output.join("\n"))}</div><form class="terminal-form" data-terminal-form="${esc(p.id)}"><span>❯</span><input id="term-${esc(p.id)}" data-terminal-draft="${esc(p.id)}" value="${esc(p.draft || "")}" placeholder="help / git status / pnpm test" autocomplete="off" spellcheck="false" aria-label="终端命令"><button type="submit" aria-label="运行演示命令">${icon("arrow", 12)}</button></form></div>`;
}
function renderMobilePanes() {
  const t = tab();
  const ids = t.zoom ? [t.zoom] : paneIds(t.layout);
  $("mobile-panes").innerHTML = ids.map(id => {
    const p = state.value.panes[id];
    const status = p.run ? "running" : p.status;
    return `<button class="pane-chip ${t.focus === id ? "active" : ""}" data-focus-pane="${esc(id)}"><i class="pdot ${status}"></i>${esc(p.name)}</button>`;
  }).join("");
}
function railSignal(p) {
  if (p.run) return p.role === "reviewer" ? `正在审查第 ${p.run.payload?.version || project().version} 版` : p.role === "payment" ? "支付回归进行中" : "正在执行，后台继续";
  if (p.role === "reviewer") {
    if (p.status === "stale") return `第 ${p.checkedVersion} 版结论已过期`;
    if (p.finding) return p.finding.kind === "pass" ? `审查通过 · 第 ${p.finding.version} 版` : `发现 1 个问题 · 第 ${p.finding.version} 版`;
    return "等待把一版改动交来";
  }
  if (p.kind === "preview") return p.observation ? (p.observation.duplicate ? "复现：成功图片被重复上传" : "已复测通过 · 可以交付") : `第 ${project().version} 版 · 等待检查`;
  if (p.role === "builder") {
    const result = [...p.output].reverse().find(item => item.kind === "result");
    if (!result) return "等待要求";
    return result.version < project().version ? `第 ${result.version} 版已被替代` : `第 ${result.version} 版 · 可交给审查或预览`;
  }
  if (p.role === "payment") return p.status === "ready" ? "支付回归完成" : "检查支付流程";
  if (p.role === "notes") return p.run ? "正在调整自动保存" : p.output.some(item => item.kind === "result") ? "离线保存已处理" : "需要你确认离线策略";
  if (p.kind === "terminal") return p.output.at(-1) || "终端待命";
  return p.kind === "diff" ? `第 ${project().version} 版改动` : "";
}
function renderRail(t) {
  const ids = paneIds(t.layout).filter(id => state.value.panes[id]);
  const handoffs = state.value.handoffs.filter(item => item.projectId === project().id).slice(-3).reverse();
  return `<aside class="rail" aria-label="本次工作的 Panel">
    <div class="rail-card"><div class="rail-head">${icon("panel", 11)}<strong>本次工作</strong><span class="count">${ids.length} Panel</span><button class="icon-button" data-set-mode="split" title="对照查看全部 Panel" aria-label="对照查看全部 Panel">${icon("splitH", 13)}</button></div>
      ${ids.map(id => {
        const p = state.value.panes[id];
        const status = p.run ? "running" : p.status;
        return `<button class="rail-item ${t.focus === id ? "active" : ""}" data-focus-pane="${esc(id)}">
          <span class="engine ${engineClass(p)}">${engineGlyph(p)}</span>
          <span class="rail-text"><span class="rail-name">${esc(p.name)}</span><span class="rail-signal">${esc(railSignal(p))}</span></span>
          <i class="pdot ${status}"></i>
        </button>`;
      }).join("")}
      <p class="rail-foot">聚焦一处工作，其他 Panel 继续在后台跑；需要对照时再并排。</p>
    </div>
    ${handoffs.length ? `<div class="rail-card"><div class="rail-head">${icon("link", 11)}<strong>最近交接</strong></div>${handoffs.map(item => `<button class="rail-handoff" data-focus-pane="${esc(item.target)}">${icon("arrow", 10)}<span>${esc(state.value.panes[item.source]?.name || item.source)} → ${esc(state.value.panes[item.target]?.name || item.target)}</span><span class="mono">v${item.version}</span></button>`).join("")}<p class="rail-foot">每次交接都带着来源 Tab、版本和位置。</p></div>` : ""}
  </aside>`;
}
function renderCanvas() {
  const t = tab();
  const focused = state.value.panes[t.focus] || state.value.panes[paneIds(t.layout)[0]];
  if (t.zoom && state.value.panes[t.zoom]) { $("canvas").innerHTML = renderPane(state.value.panes[t.zoom], t); return; }
  if (t.mode === "split") { $("canvas").innerHTML = renderTree(t.layout, t); return; }
  $("canvas").innerHTML = `<div class="stage-focus"><div class="focus-stage">${focused ? renderPane(focused, t) : ""}</div>${renderRail(t)}</div>`;
}
function renderStatusbar() {
  const p = project(), t = tab();
  const all = Object.values(state.value.panes).filter(pane => pane.alive).length;
  const running = Object.values(state.value.panes).filter(pane => pane.run).length;
  $("statusbar").innerHTML = `<span>${icon("panel", 11)}</span><span class="mono">${esc(p.root)}</span><span>·</span><span class="mono">${esc(t.directory)}</span><div class="right"><span>${p.tabs.length} Tab · ${all} Panel${running ? ` · ${running} 个在跑` : ""}</span><span>点击 Panel 聚焦 · ⌘K 切项目 · ⌘T 新 Tab</span><span class="mono">本地模拟</span></div>`;
}
function captureScrolls() {
  const map = new Map();
  document.querySelectorAll("[data-scroll]").forEach(node => map.set(node.dataset.scroll, node.scrollTop));
  return map;
}
function captureFocus() {
  const active = document.activeElement;
  if (!active || !active.id) return null;
  return { id: active.id, start: active.selectionStart ?? null, end: active.selectionEnd ?? null };
}
function render() {
  const scrolls = captureScrolls();
  const focus = captureFocus();
  renderTopbar(); renderTabs(); renderMobilePanes(); renderCanvas(); renderStatusbar();
  scrolls.forEach((top, key) => { const node = document.querySelector(`[data-scroll="${CSS.escape(key)}"]`); if (node) node.scrollTop = top; });
  if (focus) {
    const node = document.getElementById(focus.id);
    if (node) {
      node.focus({ preventScroll: true });
      if (focus.start !== null && node.setSelectionRange) { try { node.setSelectionRange(focus.start, focus.end); } catch { /* 某些输入类型不支持选区。 */ } }
    }
  }
  ui.lastSig = signature();
}
function signature() {
  const p = project(), t = tab();
  const panes = Object.values(state.value.panes).map(pane => [pane.id, pane.status, pane.run?.stage ?? -1, (pane.output || []).length, pane.version, pane.checkedVersion, pane.finding?.kind, pane.observation?.version, pane.alive]);
  return JSON.stringify({ project: state.value.activeProject, tab: p.activeTab, focus: t.focus, zoom: t.zoom, hidden: t.hidden, layout: t.layout, version: p.version, panes, handoffs: state.value.handoffs.length });
}

/* ---------- dialogs ---------- */
function closeDialog() { $("overlay").hidden = true; $("overlay").innerHTML = ""; }
function openDialog(title, body, foot = "") {
  $("overlay").innerHTML = `<section class="dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header class="dialog-head">${esc(title)}<button class="icon-button" data-close-dialog aria-label="关闭">${icon("x", 15)}</button></header><div class="dialog-body" id="dialog-body">${body}</div>${foot ? `<footer class="dialog-foot">${foot}</footer>` : ""}</section>`;
  $("overlay").hidden = false;
}
function closePopover() { $("popover").hidden = true; $("popover").innerHTML = ""; ui.popoverPane = null; }
function agentsInProject(exclude = null) {
  return Object.values(state.value.panes).filter(p => p.kind === "agent" && p.alive && ownerOfPane(p.id)?.project.id === project().id && p.id !== exclude);
}
function openProjects() {
  const list = Object.values(state.value.projects).map(p => {
    const running = p.tabs.flatMap(t => [...paneIds(t.layout), ...t.hidden]).filter(id => state.value.panes[id]?.run).length;
    return `<button class="project-option ${p.id === project().id ? "active" : ""}" data-switch-project="${p.id}"><span class="project-symbol">${icon(p.id === "notes" ? "book" : "box", 16)}</span><div><h3>${esc(p.name)}</h3><p>${esc(p.root)}</p></div><span class="right">${p.tabs.length} Tab${running ? ` · ${running} 在跑` : ""}</span></button>`;
  }).join("");
  openDialog("切换项目", `<div style="display:flex;flex-direction:column;gap:2px">${list}</div>`, `${icon("info", 11)}每个项目保留自己的 Tab、Panel 布局和草稿。`);
}
function openNewTab() {
  openDialog("新建 Tab", `<form id="new-tab-form" style="display:flex;flex-direction:column;gap:10px">
    <label class="field">Tab 名称<input name="title" placeholder="例如：首页改版" required autocomplete="off"></label>
    <label class="field">分支<input name="branch" placeholder="feat/home-redesign" value="feat/new-work" autocomplete="off"></label>
    <div class="field">第一个 Panel<div class="radio-grid">
      <label class="radio-card"><input type="radio" name="kind" value="claude" checked>Claude Code</label>
      <label class="radio-card"><input type="radio" name="kind" value="codex">Codex</label>
      <label class="radio-card"><input type="radio" name="kind" value="terminal">终端</label>
      <label class="radio-card"><input type="radio" name="kind" value="preview">页面预览</label>
    </div></div>
    <label class="radio-card"><input type="checkbox" name="withTerminal">同时开一个终端 Panel</label>
    <button class="mini-button primary" type="submit" style="justify-content:center;padding:9px">创建 Tab</button>
  </form>`, `${icon("info", 11)}新 Tab 会立即出现在顶部，并保留自己的分屏布局。`);
  $("new-tab-form").querySelector("[name=title]").focus();
}
function openSplit(paneId, axis) {
  const p = state.value.panes[paneId];
  ui.pendingPane = paneId;
  openDialog("在旁边加一个 Panel", `<form id="split-form" style="display:flex;flex-direction:column;gap:10px">
    <p style="font-size:10.5px;color:var(--muted);line-height:1.7">在「${esc(p.name)}」${axis === "x" ? "右侧" : "下方"}加入一个 Panel，两者会同时运行。</p>
    <div class="field">Panel 类型<div class="radio-grid">
      <label class="radio-card"><input type="radio" name="kind" value="claude" checked>Claude Code</label>
      <label class="radio-card"><input type="radio" name="kind" value="codex">Codex</label>
      <label class="radio-card"><input type="radio" name="kind" value="terminal">终端</label>
      <label class="radio-card"><input type="radio" name="kind" value="preview">页面预览</label>
      <label class="radio-card"><input type="radio" name="kind" value="diff">代码改动</label>
    </div></div>
    <input type="hidden" name="axis" value="${axis}">
    <input type="hidden" name="paneId" value="${esc(paneId)}">
    <button class="mini-button primary" type="submit" style="justify-content:center;padding:9px">加入 Panel</button>
  </form>`);
}
function openSwap(paneId) {
  const t = tab();
  const options = paneIds(t.layout).filter(id => id !== paneId).map(id => {
    const p = state.value.panes[id];
    return `<button class="project-option" data-swap-target="${esc(id)}" data-source-pane="${esc(paneId)}"><span class="engine ${engineClass(p)}">${engineGlyph(p)}</span><div><h3>${esc(p.name)}</h3><p>${esc(engineLabel(p))}</p></div><span class="right">${icon("swap", 12)}交换</span></button>`;
  }).join("");
  openDialog("交换位置", `<p style="font-size:10.5px;color:var(--muted)">把「${esc(state.value.panes[paneId].name)}」和另一个 Panel 交换位置。进程和内容都不受影响。</p><div style="display:flex;flex-direction:column;gap:2px">${options || "<p class='muted'>当前 Tab 没有其他 Panel。</p>"}</div>`);
}
function openMove(paneId) {
  const p = state.value.panes[paneId];
  ui.movePane = paneId;
  openDialog("移到新 Tab", `<form id="move-form" style="display:flex;flex-direction:column;gap:10px"><p style="font-size:10.5px;color:var(--muted);line-height:1.7">「${esc(p.name)}」会单独成为一个 Tab，正在跑的任务和没发出去的草稿都会保留。</p><label class="field">新 Tab 名称<input name="title" value="${esc(p.name)} · 单独" required></label><button class="mini-button primary" type="submit" style="justify-content:center;padding:9px">移出并新建 Tab</button></form>`);
  $("move-form").querySelector("input").focus();
}
function openReview(sourceId) {
  ui.reviewSource = sourceId;
  const targets = agentsInProject(sourceId).filter(p => p.role === "reviewer");
  const all = targets.length ? targets : agentsInProject(sourceId);
  openDialog("交给独立审查", `<form id="review-form" style="display:flex;flex-direction:column;gap:10px"><p style="font-size:10.5px;color:var(--muted);line-height:1.7">会把这个 Tab 的第 ${project().version} 版、diff 和分支一起交给审查 Panel。审查结果是独立结论，不会直接改代码。</p><label class="field">审查 Panel<select name="target">${all.map(p => `<option value="${p.id}">${esc(p.name)} · ${esc(p.engine)}</option>`).join("")}</select></label><button class="mini-button primary" type="submit" style="justify-content:center;padding:9px">交给审查</button></form>`);
  $("review-form").querySelector("select").focus();
}
function openHandoff(sourceId, preset = {}) {
  ui.handoffSource = sourceId;
  ui.handoffPreset = preset;
  const source = state.value.panes[sourceId];
  const targets = agentsInProject(sourceId);
  const text = preset.text || source?.finding?.text || source?.observation?.text || "";
  const context = preset.context || `${source?.name || "Panel"} · 第 ${project().version} 版`;
  openDialog("交给实现", `<form id="handoff-form" style="display:flex;flex-direction:column;gap:10px"><p style="font-size:10.5px;color:var(--muted);line-height:1.7">把问题、版本位置和刚才的操作一起交给实现 Panel。它会在这个 Tab 里继续改，其他 Panel 不受影响。</p><label class="field">交给<select name="target">${targets.map(p => `<option value="${p.id}">${esc(p.name)} · ${esc(p.engine)} · ${esc(ownerOfPane(p.id)?.tab.title || "")}</option>`).join("")}</select></label><label class="field">要说明的问题<textarea name="text" required>${esc(text)}</textarea></label><div class="handoff-card"><div class="hc">${icon("link", 10)}${esc(context)} · v${project().version}</div><p>${esc(preset.detail || source?.finding?.path || source?.observation?.text || "带上当前 Tab、版本和位置")}</p></div><button class="mini-button primary" type="submit" style="justify-content:center;padding:9px">交过去继续改</button></form>`);
  $("handoff-form").querySelector("textarea").focus();
}
function openHandoffs() {
  const rows = state.value.handoffs.filter(item => item.projectId === project().id).slice().reverse();
  openDialog("交接记录", rows.length ? rows.map(item => {
    const from = state.value.panes[item.source], to = state.value.panes[item.target];
    return `<div class="handoff-row">${icon(item.kind === "review" ? "spark" : "arrow", 12)}<span>${esc(from?.name || item.source)} <span class="arrow">→</span> ${esc(to?.name || item.target)}</span><span class="mono">v${item.version}</span><span class="mono">${timeText(item.at)}</span></div>`;
  }).join("") : `<p class="muted" style="font-size:10.5px">还没有交接。把实现结果交给审查，或把审查问题交给实现。</p>`, `${icon("info", 11)}每次交接都绑定来源 Tab、分支和版本。`);
}
function openHidden() {
  const t = tab();
  openDialog("收起的 Panel", `<div style="display:flex;flex-direction:column;gap:2px">${t.hidden.map(id => { const p = state.value.panes[id]; return `<button class="project-option" data-restore-pane="${esc(id)}"><span class="engine ${engineClass(p)}">${engineGlyph(p)}</span><div><h3>${esc(p.name)}</h3><p>${esc(engineLabel(p))} · ${statusLabel(p.status)}</p></div><span class="right">${icon("plus", 12)}恢复</span></button>`; }).join("") || "<p class='muted'>没有收起的 Panel。</p>"}</div>`, `${icon("info", 11)}收起的 Panel 仍在运行。`);
}
function openImage(src, name) {
  openDialog(name, `<div class="image-viewer"><img src="${src}" alt="${esc(name)}"></div>`, `${icon("image", 11)}演示图片`);
}
function openPaneMenu(paneId, anchor) {
  const p = state.value.panes[paneId], t = tab();
  const visible = paneIds(t.layout);
  const canHide = visible.length > 1;
  $("popover").innerHTML = `
    ${t.mode === "split" ? `<button class="menu-item" data-menu-action="zoom">${icon(t.zoom === paneId ? "unzoom" : "zoom", 13)}${t.zoom === paneId ? "还原 Panel" : "放大 Panel"}</button>` : `<button class="menu-item" data-menu-action="mode-split">${icon("splitH", 13)}对照查看全部 Panel</button>`}
    <div class="menu-sep"></div>
    <button class="menu-item" data-menu-action="split-x">${icon("splitH", 13)}向右分屏…</button>
    <button class="menu-item" data-menu-action="split-y">${icon("splitV", 13)}向下分屏…</button>
    <button class="menu-item" data-menu-action="swap">${icon("swap", 13)}交换位置…</button>
    <button class="menu-item" data-menu-action="move">${icon("moveOut", 13)}移到新 Tab…</button>
    <div class="menu-sep"></div>
    ${p.run ? `<button class="menu-item" data-menu-action="stop">${icon("stop", 13)}停止执行</button>` : ""}
    <button class="menu-item ${canHide ? "" : "muted"}" data-menu-action="hide" ${canHide ? "" : "disabled"}>${icon("minus", 13)}收起到后台</button>`;
  $("popover").dataset.paneId = paneId;
  ui.popoverPane = paneId;
  $("popover").hidden = false;
  const rect = anchor.getBoundingClientRect();
  const width = 190, height = $("popover").offsetHeight;
  $("popover").style.left = `${Math.max(8, Math.min(innerWidth - width - 8, rect.right - width))}px`;
  $("popover").style.top = `${Math.min(innerHeight - height - 8, rect.bottom + 4)}px`;
}

/* ---------- events ---------- */
document.addEventListener("click", event => {
  const menuButton = event.target.closest("[data-pane-menu]");
  if (menuButton) {
    event.stopPropagation();
    if (ui.popoverPane === menuButton.dataset.paneId) closePopover(); else openPaneMenu(menuButton.dataset.paneId, menuButton);
    return;
  }
  if (!event.target.closest("#popover")) closePopover();

  const target = event.target.closest("[data-close-dialog],[data-open-projects],[data-switch-project],[data-tab],[data-new-tab],[data-open-handoffs],[data-open-hidden],[data-restore-pane],[data-set-mode],[data-pane-action],[data-menu-action],[data-review-source],[data-review-again],[data-handoff-source],[data-answer-option],[data-try-preview],[data-clear-preview],[data-diff-file],[data-swap-target],[data-focus-pane],[data-theme],[data-stop-pane],[data-line-handoff],[data-toast-switch],[data-image],[data-add-photo],[data-open-file-diff]");
  if (!target) {
    const paneEl = event.target.closest(".pane");
    if (paneEl && !event.target.closest("button,input,textarea,select,a,label")) focusPane(paneEl.dataset.pane);
    return;
  }
  const d = target.dataset;
  if (d.closeDialog !== undefined) { closeDialog(); return; }
  if (d.openProjects !== undefined) { openProjects(); return; }
  if (d.switchProject) { dispatch({ type: "SWITCH_PROJECT", projectId: d.switchProject }); closeDialog(); closePopover(); render(); return; }
  if (d.tab) { dispatch({ type: "SWITCH_TAB", tabId: d.tab }); closeDialog(); render(); return; }
  if (d.newTab !== undefined) { openNewTab(); return; }
  if (d.openHandoffs !== undefined) { openHandoffs(); return; }
  if (d.openHidden !== undefined) { openHidden(); return; }
  if (d.restorePane) { dispatch({ type: "RESTORE", paneId: d.restorePane }); closeDialog(); render(); return; }
  if (d.paneAction === "zoom") { dispatch({ type: "ZOOM", paneId: d.paneId }); render(); return; }
  if (d.paneAction === "menu") { openPaneMenu(d.paneId, target); return; }
  if (d.setMode) { dispatch({ type: "SET_MODE", mode: d.setMode }); render(); return; }
  if (d.menuAction) {
    const paneId = $("popover").dataset.paneId;
    closePopover();
    if (d.menuAction === "zoom") dispatch({ type: "ZOOM", paneId });
    else if (d.menuAction === "split-x") openSplit(paneId, "x");
    else if (d.menuAction === "split-y") openSplit(paneId, "y");
    else if (d.menuAction === "mode-split") dispatch({ type: "SET_MODE", mode: "split" });
    else if (d.menuAction === "swap") openSwap(paneId);
    else if (d.menuAction === "move") openMove(paneId);
    else if (d.menuAction === "hide") dispatch({ type: "HIDE", paneId });
    else if (d.menuAction === "stop") dispatch({ type: "STOP", paneId });
    render(); return;
  }
  if (d.reviewSource) { openReview(d.reviewSource); return; }
  if (d.reviewAgain !== undefined) {
    const reviewer = state.value.panes[d.paneId];
    const source = Object.values(state.value.panes).find(p => p.role === "builder" && ownerOfPane(p.id)?.project.id === project().id);
    dispatch({ type: "REVIEW", source: source?.id || d.paneId, target: d.paneId, now: Date.now() });
    render(); return;
  }
  if (d.handoffSource) { openHandoff(d.handoffSource); return; }
  if (d.answerOption) {
    dispatch({ type: "SEND", paneId: d.paneId, text: d.answerOption, now: Date.now() });
    render(); return;
  }
  if (d.tryPreview !== undefined) { dispatch({ type: "TRY_PREVIEW", paneId: "preview" }); render(); return; }
  if (d.clearPreview !== undefined) { dispatch({ type: "CLEAR_PREVIEW", paneId: "preview" }); render(); return; }
  if (d.diffFile !== undefined) { dispatch({ type: "SET_DIFF_FILE", paneId: d.paneId, index: d.diffFile }); render(); return; }
  if (d.swapTarget) {
    dispatch({ type: "SWAP", a: d.sourcePane, b: d.swapTarget }); closeDialog(); render(); return;
  }
  if (d.focusPane) { focusPane(d.focusPane, true); return; }
  if (d.theme !== undefined) {
    const root = document.documentElement;
    const dark = root.dataset.theme === "dark" || (!root.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
    root.dataset.theme = dark ? "light" : "dark"; return;
  }
  if (d.stopPane) { dispatch({ type: "STOP", paneId: d.stopPane }); render(); return; }
  if (d.lineHandoff) {
    const [path, line] = d.lineHandoff.split(":");
    const source = paneIds(tab().layout).find(id => state.value.panes[id]?.kind === "agent") || "builder";
    openHandoff(source, { text: `这一行（第 ${d.version} 版）需要调整：`, context: `${path}:${line}`, detail: `${path} · 第 ${d.version} 版`, path, line: Number(line), version: Number(d.version) });
    return;
  }
  if (d.toastSwitch !== undefined) {
    if (ui.toastTarget) { dispatch({ type: "SWITCH_PROJECT", projectId: ui.toastTarget.project }); dispatch({ type: "SWITCH_TAB", tabId: ui.toastTarget.tab }); }
    $("toast").hidden = true; render(); return;
  }
  if (d.image !== undefined) { openImage(photos[Number(d.image) || 0], `ceramic-cup-${Number(d.image) + 1}.png`); return; }
  if (d.openFileDiff !== undefined) { openFileDiff(d.version, d.openFileDiff); return; }
  if (d.addPhoto !== undefined) { ui.uploadFor = "preview"; $("upload").click(); return; }
});
function focusPane(paneId, rerender = false) {
  if (!state.value.panes[paneId]) return;
  if (tab().focus === paneId && !rerender) return;
  dispatch({ type: "FOCUS", paneId });
  render();
}
document.addEventListener("submit", event => {
  const form = event.target;
  if (form.matches("[data-agent-form]")) {
    event.preventDefault();
    const paneId = form.dataset.agentForm;
    const input = form.querySelector("textarea");
    const text = input.value.trim(); if (!text) { input.focus(); return; }
    dispatch({ type: "SEND", paneId, text, now: Date.now() });
    render();
    document.getElementById(`draft-${paneId}`)?.focus();
    return;
  }
  if (form.matches("[data-terminal-form]")) {
    event.preventDefault();
    const paneId = form.dataset.terminalForm;
    const input = form.querySelector("input");
    const command = input.value.trim(); if (!command) return;
    dispatch({ type: "TERMINAL", paneId, command });
    render();
    document.getElementById(`term-${paneId}`)?.focus();
    return;
  }
  if (form.id === "new-tab-form") {
    event.preventDefault();
    const data = new FormData(form);
    const kind = data.get("kind");
    dispatch({ type: "NEW_TAB", title: data.get("title"), branch: data.get("branch"), kind: kind === "claude" || kind === "codex" ? "agent" : kind, engine: kind === "codex" ? "Codex" : "Claude Code", withTerminal: data.get("withTerminal") === "on" });
    closeDialog(); render(); return;
  }
  if (form.id === "split-form") {
    event.preventDefault();
    const data = new FormData(form);
    const kind = data.get("kind");
    dispatch({ type: "SPLIT", target: data.get("paneId") || tab().focus, kind: kind === "claude" || kind === "codex" ? "agent" : kind, engine: kind === "codex" ? "Codex" : "Claude Code", axis: data.get("axis") || "x" });
    closeDialog(); render();
    toast("Panel 已加入，和原来的 Panel 同时运行"); return;
  }
  if (form.id === "move-form") {
    event.preventDefault();
    dispatch({ type: "MOVE_TO_TAB", paneId: ui.movePane || tab().focus, title: new FormData(form).get("title") });
    closeDialog(); render(); return;
  }
  if (form.id === "review-form") {
    event.preventDefault();
    const targetId = new FormData(form).get("target");
    dispatch({ type: "REVIEW", source: ui.reviewSource || tab().focus, target: targetId, now: Date.now() });
    closeDialog(); render();
    toast("已交给独立审查，切走 Tab 也不会中断"); return;
  }
  if (form.id === "handoff-form") {
    event.preventDefault();
    const data = new FormData(form);
    const sourceId = ui.handoffSource;
    const source = state.value.panes[sourceId];
    const preset = ui.handoffPreset || {};
    const payload = { text: data.get("text"), version: project().version, path: preset.path || source?.finding?.path, line: preset.line || source?.finding?.line, observation: source?.observation };
    dispatch({ type: "HANDOFF", source: sourceId, target: data.get("target"), now: Date.now(), payload });
    closeDialog(); render();
    toast("已交给实现，来源 Tab 和检查记录一起带过去"); return;
  }
});
$("overlay").addEventListener("click", event => { if (event.target === $("overlay")) closeDialog(); });
document.addEventListener("focusin", event => {
  const paneEl = event.target.closest(".pane");
  if (paneEl && !ui.drag && tab().focus !== paneEl.dataset.pane) { dispatch({ type: "FOCUS", paneId: paneEl.dataset.pane }); }
});
document.addEventListener("input", event => {
  const paneId = event.target.dataset.draftPane;
  if (paneId) {
    dispatch({ type: "SET_DRAFT", paneId, text: event.target.value });
    event.target.style.height = "auto"; event.target.style.height = `${Math.min(88, event.target.scrollHeight)}px`;
  }
  const termId = event.target.dataset.terminalDraft;
  if (termId) dispatch({ type: "SET_DRAFT", paneId: termId, text: event.target.value });
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") { closePopover(); if (!$("overlay").hidden) closeDialog(); return; }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); openProjects(); }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "t") { event.preventDefault(); openNewTab(); }
  if ((event.key === "Enter" || event.key === " ") && event.target.matches("[data-line-handoff]")) { event.preventDefault(); event.target.click(); }
});
/* resize */
document.addEventListener("pointerdown", event => {
  const handle = event.target.closest("[data-handle]");
  if (!handle) return;
  event.preventDefault();
  const split = handle.parentElement;
  const first = split.querySelector(":scope > .split-child");
  if (!first) return;
  const horizontal = split.classList.contains("horizontal");
  const rect = split.getBoundingClientRect();
  ui.drag = { handle, split, first, horizontal, rect, id: handle.dataset.handle, ratio: null };
  handle.setPointerCapture?.(event.pointerId);
  handle.classList.add("dragging");
  document.body.classList.add(horizontal ? "resizing-x" : "resizing-y");
});
document.addEventListener("pointermove", event => {
  if (!ui.drag) return;
  const { rect, horizontal, first } = ui.drag;
  const ratio = horizontal ? (event.clientX - rect.left) / rect.width : (event.clientY - rect.top) / rect.height;
  ui.drag.ratio = Math.max(.25, Math.min(.75, ratio));
  first.style.flexGrow = String(ui.drag.ratio);
});
document.addEventListener("pointerup", () => {
  if (!ui.drag) return;
  const { handle, id, ratio } = ui.drag;
  handle.classList.remove("dragging");
  document.body.classList.remove("resizing-x", "resizing-y");
  ui.drag = null;
  if (ratio !== null) dispatch({ type: "RESIZE", splitId: id, ratio });
  render();
});
$("upload").addEventListener("change", event => {
  const file = event.target.files[0]; if (!file) return;
  if (file.size > 4 * 1024 * 1024) { toast("演示图片请控制在 4 MB 以内"); event.target.value = ""; return; }
  const reader = new FileReader();
  reader.onload = () => { ui.extraPhoto = { name: file.name, src: reader.result }; render(); toast("演示图片已加入预览"); };
  reader.readAsDataURL(file); event.target.value = "";
});

/* tick */
function tick() {
  if (ui.drag) return;
  const before = state.value;
  const now = Date.now();
  state.value = tickDesk(before, now);
  const completed = [];
  for (const [id, pane] of Object.entries(state.value.panes)) {
    if (before.panes[id]?.run && !pane.run) {
      const owner = ownerOfPane(id);
      if (owner && (owner.project.id !== state.value.activeProject || owner.tab.id !== project().activeTab)) completed.push({ id, pane, owner });
    }
  }
  if (signature() === ui.lastSig) return;
  render();
  if (completed.length) {
    const { pane, owner } = completed[0];
    const label = owner.tab.title === pane.name ? `${owner.tab.title} 有新结果` : `${owner.tab.title} · ${pane.name} 有新结果`;
    toast(label, { project: owner.project.id, tab: owner.tab.id });
  }
}
setInterval(tick, 450);
render();
