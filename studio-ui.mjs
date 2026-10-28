import { createStudio, dispatch, tick, projectOf, tabOf, employeeOf, parseContent, AGENTS } from "./studio-state.mjs?v=3";

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const P = {
  mark: '<path d="M5 4v16M5 4h7a4 4 0 0 1 0 8H5m0 0h8a4 4 0 0 1 0 8H5"/>',
  box: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 8v9l9 5 9-5V8M12 13v9M7 5.8l10 5.4"/>',
  book: '<path d="M3 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-2H3V4Zm9 3a3 3 0 0 1 3-3h6v15h-5a4 4 0 0 0-4 2"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>', right: '<path d="m9 6 6 6-6 6"/>', arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', x: '<path d="m6 6 12 12M18 6 6 18"/>', check: '<path d="m5 12 4 4L19 6"/>',
  spark: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z"/>',
  chat: '<path d="M21 11a8 8 0 0 1-8 8H7l-5 3 2-6a8 8 0 0 1 0-9 9 9 0 0 1 17 4Z"/><path d="M8 10h8M8 14h5"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v6a3 3 0 0 0 6 0v-2a10 10 0 1 0-4 8"/>',
  file: '<path d="M13 3H5v18h14V9l-6-6ZM13 3v6h6M8 13h8M8 17h6"/>',
  code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 20"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a18 18 0 0 1 0 18 18 18 0 0 1 0-18Z"/>',
  terminal: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3M12 15h5"/>',
  browser: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M7 6.5h.01M10 6.5h.01"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 7v10M18 7a8 8 0 0 1-8 8H6"/>',
  tabs: '<rect x="3" y="6" width="13" height="14" rx="2"/><path d="M8 6V4h11a2 2 0 0 1 2 2v12h-5"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  refresh: '<path d="M20 8a9 9 0 0 0-15-3L2 8m0-6v6h6M4 16a9 9 0 0 0 15 3l3-3m0 6v-6h-6"/>',
  zoomIn: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5M8 10.5h5M10.5 8v5"/>',
  zoomOut: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5M8 10.5h5"/>',
  reset: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/>',
  link: '<path d="m10 14 4-4m-6 7-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2-1 1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0"/>',
  back: '<path d="M20 12H4m6-6-6 6 6 6"/>', forward: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  inbox: '<path d="M4 4h16v16H4V4Zm0 10h4l2 3h4l2-3h4"/>',
  wrench: '<path d="M14.5 6.5a4 4 0 0 1 5 5L9 22l-4-4L15.5 7.5M6 18l-2 2"/>'
};
const icon = (name, size = 14) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.panel}</svg>`;
const initials = emp => AGENTS[emp.kind]?.glyph || "A";
const statusText = emp => emp.status === "working" ? "正在工作" : emp.status === "waiting" ? "等你回答" : "空闲";
const timeText = t => new Date(t).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });

const state = { value: createStudio() };
const reduce = action => { state.value = dispatch(state.value, action); };
const ui = { lastSig: "", dock: null, image: null, file: null, mention: null, sheet: null, attachments: new Map(), imageMap: new Map(), toastTimer: null, drag: null, zoom: { scale: 1, x: 0, y: 0 }, pendingBottom: new Set(), initialScroll: true, lastToastEmp: null };

function product(variant) {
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
const photos = [product(0), product(1)];
function issueShot() {
  const canvas = document.createElement("canvas"); canvas.width = 340; canvas.height = 530;
  const c = canvas.getContext("2d"); c.fillStyle = "#ffffff"; c.fillRect(0, 0, 340, 530);
  c.fillStyle = "#1d2a25"; c.font = "600 14px sans-serif"; c.fillText("9:41", 20, 26); c.fillText("PINECONE / 松果", 20, 69);
  c.fillStyle = "#dfe5de"; c.fillRect(0, 91, 340, 1); c.fillStyle = "#6d7b74"; c.font = "9px sans-serif"; c.fillText("A LITTLE MORE EVERYDAY", 20, 126);
  c.fillStyle = "#1d2a25"; c.font = "600 25px sans-serif"; c.fillText("分享一件好物", 20, 166); c.fillStyle = "#6d7b74"; c.font = "11px sans-serif"; c.fillText("给日常一点小小的美好。", 20, 191);
  c.fillStyle = "#1d2a25"; c.font = "12px sans-serif"; c.fillText("商品图片", 20, 231); c.fillStyle = "#e7e3d8"; c.fillRect(20, 247, 90, 90);
  c.fillStyle = "#fbeef0"; c.fillRect(123, 247, 90, 90); c.strokeStyle = "#ad454e"; c.strokeRect(123, 247, 90, 90); c.fillStyle = "#ad454e"; c.font = "10px sans-serif"; c.fillText("图片已消失", 141, 298);
  c.fillStyle = "#f5f8f4"; c.fillRect(226, 247, 90, 90); c.fillStyle = "#6d7b74"; c.font = "25px sans-serif"; c.fillText("+", 264, 300);
  c.fillStyle = "#f5f8f4"; c.fillRect(20, 404, 296, 34); c.fillStyle = "#6d7b74"; c.font = "11px sans-serif"; c.fillText("陶瓷随行杯", 30, 426);
  c.fillStyle = "#1d2a25"; c.fillRect(20, 463, 296, 35); c.fillStyle = "#ffffff"; c.fillText("保存并继续", 140, 485);
  return canvas.toDataURL("image/png");
}
const issuePicture = issueShot();
const imageSrc = (src, name = "") => src && src !== "issue" ? src : /cup|ceramic|product/.test(name) ? photos[0] : /side/.test(name) ? photos[1] : issuePicture;

const FILES = {
  "src/components/UploadGallery.tsx": [
    'import { useState } from "react";', 'import { UploadCard } from "./UploadCard";', '', 'export function UploadGallery({ images }) {',
    '  const retry = () => uploadAll(images);', '', '  return images.map((image) => (', '    <UploadCard', '      key={image.id}',
    '      src={image.previewUrl}', '      status={image.status}', '      onRetry={retry}', '    />', '  ));', '}'
  ],
  "tests/upload.test.ts": [
    'import { expect, test } from "vitest";', 'import { uploadWithFailure } from "./helpers";', '', 'test("keeps preview after a failed upload", async () => {',
    '  const image = await uploadWithFailure();', '  expect(image.status).toBe("error");', '  expect(image.previewUrl).toMatch(/^blob:/);', '});', '', 'test("retries only the failed image", async () => {',
    '  await retryOne(failed.id);', '  expect(uploadImage).toHaveBeenCalledOnce();', '});'
  ],
  "src/editor/useAutosave.ts": [
    'import { useEffect, useState } from "react";', '', 'export function useAutosave(note) {', '  const [state, setState] = useState("saved");', '', '  useEffect(() => {',
    '    const timer = setTimeout(async () => {', '      setState("saving");', '      await drafts.put(note);', '      if (!navigator.onLine) { setState("offline"); return; }',
    '      await api.save(note);', '      setState("saved");', '    }, 1000);', '    return () => clearTimeout(timer);', '  }, [note]);', '', '  return { state };', '}'
  ],
  "tests/payments/test_checkout.py": [
    'import pytest', 'from app.checkout import create_order', '', 'async def test_repeated_submit_creates_one_order(client):', '    await client.post("/checkout", json=order)',
    '    await client.post("/checkout", json=order)', '    assert await count_orders() == 1', '', 'async def test_cancel_restores_order(client):', '    order = await create_order(client)', '    await client.post(f"/orders/{order.id}/cancel")', '    assert (await get_order(order.id)).status == "cancelled"'
  ],
  "README.md": ['# 松果商城', '', '一个演示用的移动端商城项目。', '', '## 开发', '', '```bash', 'pnpm install', 'pnpm dev', '```', '', '## 检查', '', '```bash', 'pnpm test', '```']
};
const knownFiles = Object.keys(FILES);
function fileContent(path) { return FILES[path] || [`// ${path}`, "", "这是演示文件。真实版本会从项目工作目录读取内容。", "可以用对话里的路径或右侧浏览器继续检查。"]; }

function renderSidebar() {
  const projects = Object.values(state.value.projects);
  $("sidebar").innerHTML = `<div class="brand">${icon("mark", 17)}</div>${projects.map(project => {
    const unread = Object.values(project.employees).some(emp => emp.unread);
    return `<button class="project-rail-btn ${project.id === state.value.activeProject ? "active" : ""}" data-project-switch="${project.id}" title="${esc(project.name)}" aria-label="${esc(project.name)}">${icon(project.id === "notes" ? "book" : "box", 18)}${unread ? '<i class="rail-dot"></i>' : ""}</button>`;
  }).join("")}<div class="rail-sep"></div><button class="rail-icon" data-new-tab title="新建 Tab" aria-label="新建 Tab">${icon("plus", 16)}</button><div class="rail-bottom"><button class="rail-icon" data-open-projects title="切换项目" aria-label="切换项目">${icon("layers", 16)}</button><button class="rail-icon" data-theme title="切换明暗主题" aria-label="切换明暗主题">${icon("sun", 15)}</button></div>`;
}
function presenceAvatars(employees) {
  return employees.slice(0, 4).map(emp => `<span class="mini-avatar ${emp.kind}">${initials(emp)}</span>`).join("");
}
function renderTopbar() {
  const project = projectOf(state.value), tab = tabOf(state.value);
  const all = Object.values(project.employees);
  const working = all.filter(emp => emp.status === "working").length;
  $("topbar").innerHTML = `
    <button class="mobile-project" data-open-projects><span class="project-glyph">${icon(project.id === "notes" ? "book" : "box", 15)}</span><span class="project-name">${esc(project.name)}</span>${icon("chevron", 11)}</button>
    <span class="project-glyph" style="display:grid" id="desktop-project-icon">${icon(project.id === "notes" ? "book" : "box", 16)}</span>
    <div class="project-meta"><span class="project-name">${esc(project.name)}</span><span class="project-root">${esc(project.root)}</span></div>
    <span class="branch-chip">${icon("branch", 11)}${esc(tab.branch)}</span>
    <span class="presence-stack">${presenceAvatars(all)}</span>
    <span class="presence-text">${all.length} 位员工${working ? ` · ${working} 人在工作` : ""}</span>
    <div class="top-actions"><button class="button primary" data-new-employee>${icon("plus", 13)}<span>新员工</span></button><button class="icon-btn" data-new-tab title="新建 Tab" aria-label="新建 Tab">${icon("tabs", 15)}</button><button class="icon-btn" data-theme title="切换明暗主题" aria-label="切换明暗主题">${icon("sun", 15)}</button></div>`;
}
function renderTabs() {
  const project = projectOf(state.value);
  $("tabbar").innerHTML = `${project.tabs.map(tab => {
    const emps = tab.employeeIds.map(id => project.employees[id]).filter(Boolean);
    const unread = emps.reduce((sum, emp) => sum + emp.unread, 0);
    return `<button class="tab ${tab.id === project.activeTab ? "active" : ""}" data-tab="${tab.id}">${icon("tabs", 13)}<span class="tab-title">${esc(tab.title)}</span><span class="tab-emps">${presenceAvatars(emps.slice(0, 3))}</span>${unread ? `<span class="tab-unread">${unread}</span>` : ""}</button>`;
  }).join("")}<button class="tab-add" data-new-tab title="新建 Tab" aria-label="新建 Tab">${icon("plus", 15)}</button><div class="tabbar-right"><span class="presence-text">${project.tabs.length} Tab</span><button class="icon-btn" data-new-employee title="新员工" aria-label="新员工">${icon("plus", 15)}</button></div>`;
}
function renderSwitcher() {
  const project = projectOf(state.value), tab = tabOf(state.value);
  $("emp-switcher").innerHTML = tab.employeeIds.map(id => project.employees[id]).filter(Boolean).map(emp => `<button class="emp-chip ${tab.active === emp.id ? "active" : ""}" data-focus-employee="${emp.id}"><span class="avatar ${emp.kind}" style="width:16px;height:16px;border-radius:5px;font-size:6.5px">${initials(emp)}<i class="presence ${emp.status}"></i></span>${esc(emp.name)}${emp.unread ? `<span class="badge">${emp.unread}</span>` : ""}</button>`).join("");
}
function renderRich(text) {
  return parseContent(text).map(part => {
    if (part.kind === "text") return esc(part.text);
    if (part.kind === "url") return `<button class="inline-url" data-open-url="${esc(part.url)}">${icon("globe", 10)}${esc(part.text)}</button>`;
    if (part.kind === "image") return `<button class="inline-path" data-open-image-path="${esc(part.path)}">${icon("image", 10)}${esc(part.text)}</button>`;
    return `<button class="inline-path" data-open-path="${esc(part.path)}" data-line="${part.line || ""}">${icon("file", 10)}${esc(part.text)}</button>`;
  }).join("");
}
function renderThinking(msg) {
  if (!msg.thinking?.length) return "";
  return `<details class="thinking"><summary>${icon("spark", 11)}思考过程<span class="seconds">${msg.thinking.length} 步</span></summary><div class="thinking-body">${msg.thinking.map(line => `<div>${icon("chevron", 9)}<span>${esc(line)}</span></div>`).join("")}</div></details>`;
}
function renderTools(msg) {
  if (!msg.tools?.length) return "";
  return `<div class="tools">${msg.tools.map(tool => `<div class="tool">${icon(tool.name === "Bash" || tool.name === "python" ? "terminal" : tool.name === "Browser" ? "browser" : "wrench", 11)}<span class="tool-name">${esc(tool.name)}</span>${tool.arg.startsWith("http") ? `<button class="tool-arg" data-open-url="${esc(tool.arg)}" title="${esc(tool.arg)}">${esc(tool.arg)}</button>` : /[\/]\w+\.\w+/.test(tool.arg) ? `<button class="tool-arg" data-open-path="${esc(tool.arg.split(" ")[0])}" title="${esc(tool.arg)}">${esc(tool.arg)}</button>` : `<span class="tool-arg" title="${esc(tool.arg)}">${esc(tool.arg)}</span>`}<span class="tool-state ${tool.status === "fail" ? "fail" : ""}">${tool.status === "passed" ? esc(tool.output || "passed") : tool.status === "done" ? "done" : esc(tool.status || "")}</span></div>`).join("")}</div>`;
}
function renderMessage(emp, msg) {
  if (msg.role === "system" || msg.welcome) return `<div class="system-note">${esc(msg.text)}</div>`;
  if (msg.role === "user") {
    const attachments = (msg.attachments || []).map((att, index) => {
      const key = `${msg.id}-${index}`;
      if (att.kind === "image") {
        const src = imageSrc(att.src, att.name);
        ui.imageMap.set(key, { src, name: att.name });
        return `<button class="attach-thumb" data-image-key="${key}" aria-label="查看 ${esc(att.name)}"><img src="${src}" alt="${esc(att.name)}"><span class="zoom-hint">打开图片</span></button>`;
      }
      return `<button class="file-pill" data-open-path="${esc(att.name)}">${icon("file", 11)}<span>${esc(att.name)}</span></button>`;
    }).join("");
    return `<div class="user-row"><div class="user-meta">${msg.via ? `<span>${icon("at", 9)} 由 ${esc(msg.via.name)} 转交</span>` : "你"}<time>${timeText(msg.at)}</time></div><div class="user-bubble">${renderRich(msg.text)}${msg.queued ? `<span class="queued-tag">下一轮处理</span>` : ""}</div>${attachments ? `<div class="user-attachments">${attachments}</div>` : ""}</div>`;
  }
  return `<div class="agent-row"><span class="avatar ${emp.kind}">${initials(emp)}</span><div class="agent-main"><div class="agent-meta">${esc(emp.name)}<span class="agent-chip ${emp.kind}">${AGENTS[emp.kind].name}</span><time>${timeText(msg.at)}</time></div>${renderThinking(msg)}${renderTools(msg)}<div class="answer">${renderRich(msg.text)}</div>${(msg.files || []).map(file => `<div class="files"><button class="file-pill" data-open-path="${esc(file.path)}" data-line="${file.line || ""}">${icon("file", 11)}<span>${esc(file.path)}${file.line ? `:${file.line}` : ""}</span></button></div>`).join("")}${(msg.links || []).length ? `<div class="links">${msg.links.map(link => `<button class="link-pill" data-open-url="${esc(link.url)}">${icon("globe", 11)}<span>${esc(link.label || link.url)}</span></button>`).join("")}</div>` : ""}</div></div>`;
}
function renderLive(emp) {
  const run = emp.run;
  if (!run) return "";
  const steps = run.steps.map((step, index) => `<div class="live-step ${index < run.stage ? "" : index === run.stage ? "current" : "pending"}">${index < run.stage ? icon("check", 10) : index === run.stage ? '<i class="spinner"></i>' : icon("clock", 10)}<span>${esc(step)}</span></div>`).join("");
  return `<div class="live"><div class="live-head"><i class="spinner"></i>正在工作 · ${esc(run.steps[run.stage] || run.steps[0])}</div>${steps}<div class="live-step" style="opacity:.6">${icon("info", 9)}过程会实时出现在这里</div></div>`;
}
function renderComposer(emp) {
  const mention = ui.mention?.source === emp.id && ui.mention.target ? employeeOf(state.value, ui.mention.target) : null;
  const attachments = ui.attachments.get(emp.id) || [];
  return `<div class="composer-wrap">
    ${mention ? `<div class="mention-target">${icon("at", 11)}<span>这条发给 ${esc(mention.name)} · ${esc(tabOf(state.value).title)}</span><button data-clear-mention aria-label="取消 @">${icon("x", 10)}</button></div>` : ""}
    ${attachments.length ? `<div class="composer-pending">${attachments.map((att, index) => att.kind === "image" ? `<button class="pending-thumb" data-image-key="pending-${emp.id}-${index}" aria-label="查看附件"><img src="${att.src}" alt="${esc(att.name)}"><span class="remove" data-remove-attachment="${index}" data-emp="${emp.id}">${icon("x", 8)}</span></button>` : `<span class="file-pill">${icon("file", 10)}<span>${esc(att.name)}</span><span class="remove" data-remove-attachment="${index}" data-emp="${emp.id}">${icon("x", 8)}</span></span>`).join("")}</div>` : ""}
    <form class="composer-box" data-composer="${emp.id}"><textarea id="draft-${emp.id}" data-draft="${emp.id}" rows="1" placeholder="${emp.status === "working" ? "追加要求，这一轮结束后继续…" : `给 ${esc(emp.name)} 发消息，输入 @ 叫上其他员工…`}" aria-label="给 ${esc(emp.name)} 发消息">${esc(emp.draft)}</textarea><div class="composer-tools"><button type="button" class="icon-btn" data-mention-open="${emp.id}" title="叫上其他员工" aria-label="叫上其他员工">${icon("at", 14)}</button><button type="button" class="icon-btn" data-attach="${emp.id}" title="添加图片或文件" aria-label="添加图片或文件">${icon("plus", 15)}</button><span class="composer-hint">${emp.status === "working" ? "正在执行，发送会排队" : "Enter 发送 · Shift+Enter 换行"}</span><button class="send-btn" type="submit">${emp.status === "working" ? "追加" : "发送"}${icon("arrow", 10)}</button></div></form>
  </div>`;
}
function renderEmployee(emp, active) {
  const tab = tabOf(state.value);
  return `<section class="employee ${active ? "active" : ""}" data-employee="${emp.id}" aria-label="${esc(emp.name)} 的会话">
    <header class="employee-head"><span class="avatar ${emp.kind}">${initials(emp)}<i class="presence ${emp.status}"></i></span><span class="employee-id"><strong>${esc(emp.name)}</strong><span class="employee-role">${esc(emp.role)}</span></span><span class="agent-chip ${emp.kind}">${AGENTS[emp.kind].name}</span><span class="employee-status ${emp.status}"><i class="dot"></i>${statusText(emp)}</span><span class="employee-actions"><button class="icon-btn" data-new-employee title="在这个 Tab 加一位员工" aria-label="在这个 Tab 加一位员工">${icon("plus", 13)}</button><button class="icon-btn" data-mention-open="${emp.id}" title="叫上其他员工" aria-label="叫上其他员工">${icon("at", 13)}</button><button class="icon-btn" data-focus-employee="${emp.id}" title="聚焦这个员工" aria-label="聚焦这个员工">${icon("chevron", 13)}</button></span></header>
    <div class="chat" data-scroll="${emp.id}"><div class="day">今天 · ${esc(tab.title)}</div>${emp.messages.map(msg => renderMessage(emp, msg)).join("")}${renderLive(emp)}${emp.queue.length ? `<div class="queue-note">${icon("clock", 10)}还有 ${emp.queue.length} 条待处理</div>` : ""}</div>
    ${renderComposer(emp)}
  </section>`;
}
function renderStage() {
  const tab = tabOf(state.value), project = projectOf(state.value);
  const employees = tab.employeeIds.map(id => project.employees[id]).filter(Boolean);
  $("stage").innerHTML = employees.length ? employees.map(emp => renderEmployee(emp, tab.active === emp.id)).join("") : `<div class="empty-tab"><span class="empty-icon">${icon("chat", 20)}</span><h2>这个 Tab 还没有员工</h2><p>选择 Claude Code、Codex 或 Python 开始一段会话。也可以先新建 Tab，再安排员工。</p><button class="button primary" data-new-employee>${icon("plus", 13)}添加员工</button></div>`;
}
function localPreview() {
  return `<div class="local-preview"><div class="preview-phone"><div class="preview-status"><span>9:41</span><span>${icon("globe", 9)}</span></div><div class="preview-nav">PINECONE <span style="font-weight:400;color:var(--muted)">松果商城</span></div><div class="preview-body"><p class="preview-eyebrow">A LITTLE MORE EVERYDAY</p><h2>分享一件好物</h2><p class="desc">给日常一点小小的美好。</p><div class="preview-label">商品图片<span>2 / 9</span></div><div class="preview-grid"><div class="cell"><img src="${photos[0]}" alt="第一张上传图片"></div><div class="cell failed"><img src="${photos[1]}" alt="第二张上传图片"><span class="retry-badge">重试</span></div><div class="cell add-cell">添加</div></div><p class="preview-foot">支持 JPG、PNG，每张不超过 10 MB<br>第一张图片作为商品封面</p><div class="preview-save">保存并继续</div></div></div></div>`;
}
function renderDock() {
  if (!ui.dock) { $("dock").hidden = true; $("dock").innerHTML = ""; return; }
  const local = /localhost|127\.0\.0\.1/.test(ui.dock.url);
  $("dock").hidden = false;
  $("dock").innerHTML = `<header class="dock-head">${icon("browser", 14)}<span class="dock-title">${local ? "本地上传页" : "页面预览"}</span><button class="icon-btn" data-close-dock title="关闭浏览器" aria-label="关闭浏览器">${icon("x", 14)}</button></header><div class="browser-bar"><span class="browser-dots"><i></i><i></i><i></i></span><span class="browser-nav"><button disabled aria-label="后退">${icon("back", 12)}</button><button disabled aria-label="前进">${icon("forward", 12)}</button><button data-refresh-dock aria-label="刷新">${icon("refresh", 12)}</button></span><span class="address">${icon("lock", 9)}<span>${esc(ui.dock.url)}</span></span></div><div class="dock-body">${local ? localPreview() : `<div class="external-page"><p class="domain">${esc(new URL(ui.dock.url).hostname)}</p><h2>${esc(new URL(ui.dock.url).hostname)}</h2><p>这是演示浏览器。真实版本在这里打开项目内网或本机地址，用于直接查看运行效果。</p><div class="mock-lines"><i></i><i></i><i></i><i></i></div></div>`}</div><div class="dock-note">${icon("lock", 11)}<span>浏览器和当前会话同处一个项目环境，可访问 localhost 或内网地址。演示中展示的是上传页。</span></div>`;
}
function render() {
  const scrolls = new Map();
  document.querySelectorAll("[data-scroll]").forEach(node => scrolls.set(node.dataset.scroll, node.scrollTop));
  const active = document.activeElement;
  const focus = active?.id ? { id: active.id, start: active.selectionStart ?? null, end: active.selectionEnd ?? null } : null;
  ui.imageMap.clear();
  renderSidebar(); renderTopbar(); renderTabs(); renderSwitcher(); renderStage(); renderDock();
  scrolls.forEach((top, key) => { const node = document.querySelector(`[data-scroll="${key}"]`); if (node) node.scrollTop = top; });
  if (ui.initialScroll) {
    document.querySelectorAll("[data-scroll]").forEach(node => { node.scrollTop = node.scrollHeight; });
    ui.initialScroll = false;
  }
  ui.pendingBottom.forEach(id => { const node = document.querySelector(`[data-scroll="${id}"]`); if (node) node.scrollTop = node.scrollHeight; });
  ui.pendingBottom.clear();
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
  const project = projectOf(state.value), tab = tabOf(state.value);
  const emps = Object.values(project.employees).map(emp => [emp.id, emp.status, emp.run?.stage ?? -1, emp.messages.length, emp.queue.length, emp.unread]);
  return JSON.stringify({ p: state.value.activeProject, t: project.activeTab, a: tab.active, emps, dock: !!ui.dock });
}
function toast(message, targetEmployee = null) {
  $("toast").innerHTML = `${esc(message)}${targetEmployee ? `<button data-toast-employee="${targetEmployee}">切过去</button>` : ""}`;
  $("toast").hidden = false; clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => { $("toast").hidden = true; }, 5200);
}

/* ---------- 图片查看器 ---------- */
function applyZoom() {
  const img = document.querySelector("#image-viewer .image-stage img");
  if (img) img.style.transform = `translate(${ui.zoom.x}px, ${ui.zoom.y}px) scale(${ui.zoom.scale})`;
  const label = document.querySelector(".image-zoom");
  if (label) label.textContent = `${Math.round(ui.zoom.scale * 100)}%`;
}
function openImage(src, name) {
  ui.image = { src, name };
  ui.zoom = { scale: 1, x: 0, y: 0 };
  $("image-viewer").innerHTML = `<header class="image-top">${icon("image", 15)}<span class="image-name">${esc(name)}</span><div class="image-tools"><button data-zoom-out aria-label="缩小">${icon("zoomOut", 15)}</button><span class="image-zoom">100%</span><button data-zoom-in aria-label="放大">${icon("zoomIn", 15)}</button><button data-zoom-reset aria-label="重置">${icon("reset", 15)}</button><button data-close-image aria-label="关闭">${icon("x", 16)}</button></div></header><div class="image-stage"><img src="${src}" alt="${esc(name)}" draggable="false"></div><div class="image-foot">滚轮缩放 · 拖动平移 · 双击重置</div>`;
  $("image-viewer").hidden = false;
  applyZoom();
}
function closeImage() { $("image-viewer").hidden = true; $("image-viewer").innerHTML = ""; ui.image = null; }
function openImagePath(path) {
  openImage(/issue|upload/.test(path) ? issuePicture : /cup|ceramic/.test(path) ? photos[0] : photos[1], path.split("/").at(-1));
}

/* ---------- 文件查看器 ---------- */
function openFile(path, line = null) {
  ui.file = { path, line: line ? Number(line) : null };
  const files = [...new Set([...knownFiles, ...Object.values(state.value.projects).flatMap(project => Object.values(project.employees).flatMap(emp => emp.messages.flatMap(msg => (msg.files || []).map(file => file.path)))).filter(Boolean)])];
  const lines = fileContent(path);
  const rows = lines.map((text, index) => `<div class="code-row ${ui.file.line === index + 1 ? "mark" : ""}"><span class="ln">${index + 1}</span><code>${esc(text) || " "}</code></div>`).join("");
  $("overlay").innerHTML = `<section class="file-viewer" role="dialog" aria-label="${esc(path)}"><header class="file-head">${icon("file", 14)}<strong>${esc(path)}</strong>${ui.file.line ? `<span class="line-badge">:${ui.file.line}</span>` : ""}<div class="file-actions"><button class="button" data-quote-path="${esc(path)}">${icon("at", 11)}引用到会话</button><button class="icon-btn" data-close-overlay aria-label="关闭文件">${icon("x", 15)}</button></div></header><div class="file-body"><aside class="file-tree"><div class="tree-label">项目文件</div>${files.map(file => `<button class="tree-item ${file === path ? "active" : ""}" data-open-path="${esc(file)}" title="${esc(file)}">${icon("file", 11)}${esc(file.split("/").at(-1))}</button>`).join("")}</aside><div class="file-code">${rows}</div></div></section>`;
  $("overlay").hidden = false;
  document.querySelector(".code-row.mark")?.scrollIntoView({ block: "center" });
}
function closeOverlay() { $("overlay").hidden = true; $("overlay").innerHTML = ""; ui.file = null; ui.sheet = null; }

/* ---------- 对话框 ---------- */
function openSheet(title, body, foot = "") {
  ui.sheet = title;
  $("overlay").innerHTML = `<section class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header class="sheet-head">${esc(title)}<button class="icon-btn" data-close-overlay aria-label="关闭">${icon("x", 15)}</button></header><div class="sheet-body">${body}</div>${foot ? `<footer class="sheet-foot">${foot}</footer>` : ""}</section>`;
  $("overlay").hidden = false;
}
function chooseAgentCards() {
  return `<div class="agent-choices">${Object.values(AGENTS).map((agent, index) => `<label class="agent-choice"><input type="radio" name="kind" value="${agent.id}" ${index === 0 ? "checked" : ""}><span class="choice-top"><span class="mini-avatar ${agent.id}" style="width:20px;height:20px;font-size:7px;margin:0">${agent.glyph}</span>${agent.name}</span><small>${agent.id === "claude" ? "适合实现、阅读和改动代码" : agent.id === "codex" ? "适合审查、验证和独立复现" : "适合脚本、测试和数据任务"}</small></label>`).join("")}</div>`;
}
function openNewEmployee() {
  openSheet("新员工", `<form id="new-employee-form" style="display:flex;flex-direction:column;gap:10px"><label class="field">名字<input name="name" placeholder="例如：小验" autocomplete="off"></label><label class="field">负责什么<input name="role" placeholder="例如：检查首页交互" autocomplete="off"></label><div class="field">使用哪个 Agent${chooseAgentCards()}</div><div class="field">放在哪里<div class="placement"><label><input type="radio" name="placement" value="split" checked>当前 Tab 分屏</label><label><input type="radio" name="placement" value="new-tab">新建一个 Tab</label></div></div><label class="field">新 Tab 名称（选择新 Tab 时使用）<input name="title" placeholder="例如：首页检查" autocomplete="off"></label><label class="field">分支<input name="branch" placeholder="${esc(projectOf(state.value).branch)}" autocomplete="off"></label><div class="sheet-actions"><span style="font-size:9px;color:var(--muted)">员工之间可以互相 @</span><button class="button primary" type="submit">加入项目</button></div></form>`, `${icon("info", 11)}同一个 Tab 里的员工会并排出现；不同 Tab 的员工也能被 @。`);
}
function openNewTab() {
  openSheet("新建 Tab", `<form id="new-tab-form" style="display:flex;flex-direction:column;gap:10px"><label class="field">Tab 名称<input name="title" required placeholder="例如：首页改版" autocomplete="off"></label><label class="field">分支<input name="branch" placeholder="feat/home-redesign" value="feat/new-work" autocomplete="off"></label><label class="field">先加入一位员工<select name="kind"><option value="">暂时空着</option>${Object.values(AGENTS).map(agent => `<option value="${agent.id}">${agent.name}</option>`).join("")}</select></label><label class="field">员工名字（可选）<input name="name" placeholder="例如：小新" autocomplete="off"></label><div class="sheet-actions"><button class="button primary" type="submit">创建 Tab</button></div></form>`, `${icon("info", 11)}Tab 用来分开不同的工作线，员工可以跨 Tab @。`);
}
function openProjects() {
  openSheet("切换项目", `<div style="display:flex;flex-direction:column;gap:2px">${Object.values(state.value.projects).map(project => `<button class="mention-item" data-project-switch="${project.id}"><span class="avatar ${project.id === "notes" ? "claude" : "codex"}" style="background:var(--accent-soft);color:var(--accent)">${icon(project.id === "notes" ? "book" : "box", 13)}</span><span class="who"><strong>${esc(project.name)}</strong><small>${esc(project.root)}</small></span><span class="state">${project.tabs.length} Tab · ${Object.keys(project.employees).length} 员工</span></button>`).join("")}</div><button class="button" data-create-project style="align-self:flex-start">${icon("plus", 12)}新建项目</button>`, `${icon("info", 11)}项目对应 Herdr 的 Workspace，切换后保留各自的会话和草稿。`);
}
function openNewProject() {
  openSheet("新建项目", `<form id="new-project-form" style="display:flex;flex-direction:column;gap:10px"><label class="field">项目名称<input name="name" required placeholder="例如：客户后台" autocomplete="off"></label><label class="field">项目目录<input name="root" placeholder="~/projects/admin" autocomplete="off"></label><label class="field">主分支<input name="branch" value="main" autocomplete="off"></label><div class="sheet-actions"><span style="font-size:9px;color:var(--muted)">创建后就是一个 Workspace</span><button class="button primary" type="submit">创建项目</button></div></form>`, `${icon("info", 11)}新项目会获得一个空的 Tab，可以再选择 Agent 加入。`);
}

/* ---------- @ 员工 ---------- */
function mentionCandidates(sourceId, query = "") {
  const project = projectOf(state.value);
  const source = employeeOf(state.value, sourceId);
  return Object.values(project.employees).filter(emp => emp.id !== sourceId && (!query || emp.name.includes(query) || emp.role.includes(query)));
}
function renderMentionMenu() {
  if (!ui.mention) { $("mention-menu").hidden = true; return; }
  const project = projectOf(state.value);
  const groups = project.tabs.map(tab => {
    const emps = mentionCandidates(ui.mention.source, ui.mention.query).filter(emp => tab.employeeIds.includes(emp.id));
    if (!emps.length) return "";
    return `<div class="mention-group">${esc(tab.title)}</div>${emps.map(emp => `<button class="mention-item" data-mention-target="${emp.id}"><span class="avatar ${emp.kind}">${initials(emp)}</span><span class="who"><strong>${esc(emp.name)}<span class="agent-chip ${emp.kind}">${AGENTS[emp.kind].name}</span></strong><small>${esc(emp.role)} · ${statusText(emp)}</small></span><span class="state">${tab.id === project.activeTab && tab.active === emp.id ? "当前" : tab.title}</span></button>`).join("")}`;
  }).join("");
  $("mention-menu").innerHTML = groups || `<div class="mention-empty">没有匹配的员工。换个名字，或先新建一位员工。</div>`;
  $("mention-menu").hidden = false;
  const source = employeeOf(state.value, ui.mention.source);
  const composer = document.querySelector(`[data-employee="${source.id}"] .composer-box`);
  if (composer && matchMedia("(min-width: 761px)").matches) {
    const rect = composer.getBoundingClientRect();
    const height = $("mention-menu").offsetHeight;
    $("mention-menu").style.left = `${Math.max(8, Math.min(innerWidth - 308, rect.left))}px`;
    $("mention-menu").style.top = `${Math.max(8, rect.top - height - 6)}px`;
  }
}
function closeMention() { ui.mention = null; $("mention-menu").hidden = true; }
function selectMention(targetId) {
  const sourceId = ui.mention?.source;
  const target = employeeOf(state.value, targetId);
  if (!sourceId || !target) return;
  const textarea = document.querySelector(`[data-draft="${sourceId}"]`);
  if (textarea) {
    const before = textarea.value.slice(0, textarea.selectionStart ?? textarea.value.length);
    const after = textarea.value.slice(textarea.selectionStart ?? textarea.value.length);
    const replaced = before.replace(/@[^\s@]*$/, `@${target.name} `) + after;
    reduce({ type: "SET_DRAFT", employeeId: sourceId, text: replaced });
  }
  ui.mention = { source: sourceId, target: targetId, query: "" };
  $("mention-menu").hidden = true;
  render();
  document.querySelector(`[data-draft="${sourceId}"]`)?.focus();
}

/* ---------- 发送 ---------- */
function send(employeeId) {
  const emp = employeeOf(state.value, employeeId);
  if (!emp) return;
  const textarea = document.querySelector(`[data-draft="${employeeId}"]`);
  const text = (textarea?.value ?? emp.draft).trim();
  const attachments = ui.attachments.get(employeeId) || [];
  if (!text && !attachments.length) { textarea?.focus(); return; }
  const mention = ui.mention?.source === employeeId && ui.mention.target ? employeeOf(state.value, ui.mention.target) : null;
  const target = mention && mention.id !== employeeId ? mention : emp;
  const cross = target.id !== emp.id;
  const wasWorking = target.status === "working";
  if (cross) {
    reduce({ type: "SEND", employeeId: target.id, text, attachments, via: { employeeId: emp.id, name: emp.name }, now: Date.now() });
    reduce({ type: "SET_DRAFT", employeeId: emp.id, text: "" });
    ui.attachments.delete(emp.id);
    closeMention();
    reduce({ type: "FOCUS_EMPLOYEE", employeeId: target.id });
    ui.pendingBottom.add(target.id);
    render();
    toast(wasWorking ? `已交给 ${target.name}，会在当前任务结束后处理` : `已交给 ${target.name} · ${tabOf(state.value).title}`);
  } else {
    reduce({ type: "SEND", employeeId: emp.id, text, attachments, now: Date.now() });
    ui.attachments.delete(emp.id);
    closeMention();
    ui.pendingBottom.add(emp.id);
    render();
    document.querySelector(`[data-draft="${emp.id}"]`)?.focus();
    if (wasWorking) toast("已排队，会在当前任务结束后继续");
  }
}

/* ---------- 事件 ---------- */
document.addEventListener("click", event => {
  const menu = $("mention-menu");
  if (!event.target.closest("#mention-menu") && !event.target.closest("[data-mention-open]") && !event.target.closest("[data-draft]") && ui.mention && !ui.mention.target) closeMention();
  const target = event.target.closest("[data-project-switch],[data-create-project],[data-tab],[data-new-tab],[data-new-employee],[data-close-overlay],[data-close-dock],[data-open-projects],[data-theme],[data-open-path],[data-open-image-path],[data-open-url],[data-image-key],[data-close-image],[data-zoom-in],[data-zoom-out],[data-zoom-reset],[data-mention-open],[data-mention-target],[data-clear-mention],[data-remove-attachment],[data-attach],[data-quote-path],[data-focus-employee],[data-toast-employee],[data-refresh-dock]");
  if (!target) {
    const panel = event.target.closest(".employee");
    if (panel && !event.target.closest("button,input,textarea,select,a,label,details,summary")) {
      const tab = tabOf(state.value);
      if (tab.active !== panel.dataset.employee) { reduce({ type: "FOCUS_EMPLOYEE", employeeId: panel.dataset.employee }); render(); }
    }
    return;
  }
  const d = target.dataset;
  if (d.projectSwitch) { closeMention(); reduce({ type: "SWITCH_PROJECT", projectId: d.projectSwitch }); closeOverlay(); ui.initialScroll = true; render(); return; }
  if (d.tab) { reduce({ type: "SWITCH_TAB", tabId: d.tab }); ui.pendingBottom.add(tabOf(state.value).active); render(); return; }
  if (d.createProject !== undefined) { openNewProject(); return; }
  if (d.newTab !== undefined) { openNewTab(); return; }
  if (d.newEmployee !== undefined) { openNewEmployee(); return; }
  if (d.openProjects !== undefined) { openProjects(); return; }
  if (d.closeOverlay !== undefined) { closeOverlay(); return; }
  if (d.dock !== undefined) { return; }
  if (d.closeDock !== undefined) { ui.dock = null; render(); return; }
  if (d.refreshDock !== undefined) { render(); toast("演示浏览器已刷新"); return; }
  if (d.theme !== undefined) {
    const root = document.documentElement;
    const dark = root.dataset.theme === "dark" || (!root.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
    root.dataset.theme = dark ? "light" : "dark"; return;
  }
  if (d.openPath) { openFile(d.openPath, d.line || null); return; }
  if (d.openImagePath) { openImagePath(d.openImagePath); return; }
  if (d.openUrl) { ui.dock = { url: d.openUrl }; render(); return; }
  if (d.imageKey) { const img = d.imageKey.startsWith("pending-") ? pendingImage(d.imageKey) : ui.imageMap.get(d.imageKey); if (img) openImage(img.src, img.name); return; }
  if (d.closeImage !== undefined) { closeImage(); return; }
  if (d.zoomIn !== undefined) { ui.zoom.scale = Math.min(4, ui.zoom.scale * 1.25); applyZoom(); return; }
  if (d.zoomOut !== undefined) { ui.zoom.scale = Math.max(.3, ui.zoom.scale / 1.25); applyZoom(); return; }
  if (d.zoomReset !== undefined) { ui.zoom = { scale: 1, x: 0, y: 0 }; applyZoom(); return; }
  if (d.mentionOpen) {
    const sourceId = d.mentionOpen;
    ui.mention = { source: sourceId, target: null, query: "" };
    renderMentionMenu();
    document.querySelector(`[data-draft="${sourceId}"]`)?.focus();
    return;
  }
  if (d.mentionTarget) { selectMention(d.mentionTarget); return; }
  if (d.clearMention !== undefined) { if (ui.mention) ui.mention.target = null; closeMention(); render(); return; }
  if (d.removeAttachment !== undefined) {
    const list = ui.attachments.get(d.emp) || [];
    list.splice(Number(d.removeAttachment), 1);
    ui.attachments.set(d.emp, list); render(); return;
  }
  if (d.attach) { ui.attachFor = d.attach; $("upload").click(); return; }
  if (d.quotePath) {
    const active = tabOf(state.value).active;
    reduce({ type: "SET_DRAFT", employeeId: active, text: `${employeeOf(state.value, active)?.draft || ""} ${d.quotePath}`.trim() });
    closeOverlay(); render(); document.querySelector(`[data-draft="${active}"]`)?.focus(); return;
  }
  if (d.focusEmployee) { reduce({ type: "FOCUS_EMPLOYEE", employeeId: d.focusEmployee }); ui.pendingBottom.add(d.focusEmployee); render(); return; }
  if (d.toastEmployee) { reduce({ type: "FOCUS_EMPLOYEE", employeeId: d.toastEmployee }); ui.pendingBottom.add(d.toastEmployee); $("toast").hidden = true; render(); return; }
});
document.addEventListener("submit", event => {
  const form = event.target;
  if (form.dataset.composer) { event.preventDefault(); send(form.dataset.composer); return; }
  if (form.id === "new-employee-form") {
    event.preventDefault();
    const data = new FormData(form);
    reduce({ type: "CREATE_EMPLOYEE", kind: data.get("kind"), name: data.get("name"), role: data.get("role"), placement: data.get("placement"), title: data.get("title"), branch: data.get("branch"), now: Date.now() });
    closeOverlay(); ui.pendingBottom.add(tabOf(state.value).active); render();
    toast(`${employeeOf(state.value, tabOf(state.value).active)?.name || "新员工"} 已加入，可以直接安排工作`); return;
  }
  if (form.id === "new-project-form") {
    event.preventDefault();
    const data = new FormData(form);
    reduce({ type: "CREATE_PROJECT", name: data.get("name"), root: data.get("root"), branch: data.get("branch") });
    closeOverlay(); ui.initialScroll = true; render();
    toast("项目已创建，可以添加第一位员工"); return;
  }
  if (form.id === "new-tab-form") {
    event.preventDefault();
    const data = new FormData(form);
    reduce({ type: "CREATE_TAB", title: data.get("title"), branch: data.get("branch") });
    const kind = data.get("kind");
    if (kind) reduce({ type: "CREATE_EMPLOYEE", kind, name: data.get("name"), role: "新的工作", placement: "split", now: Date.now() });
    closeOverlay(); ui.initialScroll = true; render(); return;
  }
});
document.addEventListener("focusin", event => {
  const panel = event.target.closest(".employee");
  if (!panel) return;
  const tab = tabOf(state.value);
  if (tab.active !== panel.dataset.employee) { reduce({ type: "FOCUS_EMPLOYEE", employeeId: panel.dataset.employee }); render(); }
});
document.addEventListener("input", event => {
  const empId = event.target.dataset.draft;
  if (empId) {
    reduce({ type: "SET_DRAFT", employeeId: empId, text: event.target.value });
    event.target.style.height = "auto";
    event.target.style.height = `${Math.min(115, event.target.scrollHeight)}px`;
    const caret = event.target.selectionStart ?? event.target.value.length;
    const before = event.target.value.slice(0, caret);
    const match = before.match(/@([^\s@]*)$/);
    if (match) {
      ui.mention = { source: empId, target: ui.mention?.source === empId ? ui.mention.target : null, query: match[1] };
      renderMentionMenu();
    } else if (ui.mention?.source === empId && !ui.mention.target) $("mention-menu").hidden = true;
  }
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") { closeMention(); if (!$("overlay").hidden) closeOverlay(); else if (ui.dock) { ui.dock = null; render(); } return; }
  if (event.target.dataset.draft && event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(event.target.dataset.draft); }
});
$("upload").addEventListener("change", async event => {
  const employeeId = ui.attachFor || tabOf(state.value).active;
  const list = ui.attachments.get(employeeId) || [];
  for (const file of event.target.files) {
    if (file.size > 5 * 1024 * 1024) { toast("演示附件请控制在 5 MB 以内"); continue; }
    if (file.type.startsWith("image/")) {
      const src = await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => resolve(null); reader.readAsDataURL(file); });
      if (src) list.push({ kind: "image", name: file.name, src });
    } else list.push({ kind: "file", name: file.name });
  }
  ui.attachments.set(employeeId, list);
  event.target.value = "";
  render();
});
function pendingImage(key) {
  const match = key.match(/^pending-(.+)-(\d+)$/);
  if (!match) return null;
  const att = (ui.attachments.get(match[1]) || [])[Number(match[2])];
  return att?.kind === "image" ? { src: att.src, name: att.name } : null;
}
$("overlay").addEventListener("click", event => { if (event.target === $("overlay")) closeOverlay(); });
document.addEventListener("pointerdown", event => {
  if (!event.target.closest("#image-viewer .image-stage") || !ui.image) return;
  ui.drag = { x: event.clientX, y: event.clientY, ox: ui.zoom.x, oy: ui.zoom.y };
  document.querySelector(".image-stage").classList.add("dragging");
});
document.addEventListener("pointermove", event => {
  if (!ui.drag || !ui.image) return;
  ui.zoom.x = ui.drag.ox + (event.clientX - ui.drag.x);
  ui.zoom.y = ui.drag.oy + (event.clientY - ui.drag.y);
  applyZoom();
});
document.addEventListener("pointerup", () => { if (ui.drag) { ui.drag = null; document.querySelector(".image-stage")?.classList.remove("dragging"); } });
document.addEventListener("wheel", event => {
  if (!ui.image || !event.target.closest("#image-viewer .image-stage")) return;
  event.preventDefault();
  ui.zoom.scale = Math.max(.3, Math.min(4, ui.zoom.scale * (event.deltaY < 0 ? 1.12 : .89)));
  applyZoom();
}, { passive: false });
document.addEventListener("dblclick", event => { if (ui.image && event.target.closest("#image-viewer .image-stage")) { ui.zoom = { scale: 1, x: 0, y: 0 }; applyZoom(); } });
setInterval(() => {
  const before = state.value;
  state.value = tick(state.value, Date.now());
  if (signature() === ui.lastSig) return;
  const finished = Object.values(state.value.projects).flatMap(project => Object.values(project.employees)).filter(emp => {
    const prev = Object.values(before.projects).flatMap(p => Object.values(p.employees)).find(item => item.id === emp.id);
    return prev?.run && !emp.run && emp.status === "ready";
  });
  render();
  const visible = tabOf(state.value);
  const outside = finished.find(emp => !(state.value.activeProject === Object.values(state.value.projects).find(p => p.employees[emp.id])?.id && visible.employeeIds.includes(emp.id) && visible.active === emp.id));
  if (outside) toast(`${outside.name} 完成了工作`, outside.id);
}, 420);
render();
