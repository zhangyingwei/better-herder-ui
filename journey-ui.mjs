import { createWorkspace, getThread, dispatch, advance } from "./journey-state.mjs";

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const paths = {
  mark: '<path d="M5 4v16M5 4h7a4 4 0 0 1 0 8H5m0 0h8a4 4 0 0 1 0 8H5"/>',
  box: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 8v9l9 5 9-5V8M12 13v9M7 5.8l10 5.4"/>',
  book: '<path d="M3 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-2H3V4Zm9 3a3 3 0 0 1 3-3h6v15h-5a4 4 0 0 0-4 2"/>',
  down: '<path d="m7 10 5 5 5-5"/>', right: '<path d="m9 6 6 6-6 6"/>', arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>', back: '<path d="M20 12H4m6-6-6 6 6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', x: '<path d="m6 6 12 12M18 6 6 18"/>', check: '<path d="m5 12 4 4L19 6"/>',
  chat: '<path d="M21 11a8 8 0 0 1-8 8H7l-5 3 2-6a8 8 0 0 1 0-9 9 9 0 0 1 17 4Z"/><path d="M8 10h8M8 14h5"/>',
  spark: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3V7Z"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 7v10M18 7a8 8 0 0 1-8 8H6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  file: '<path d="M13 3H5v18h14V9l-6-6ZM13 3v6h6M8 13h8M8 17h6"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 20"/>',
  play: '<rect x="3" y="4" width="18" height="15" rx="2"/><path d="m10 8 6 4-6 4V8ZM8 22h8"/>',
  retry: '<path d="M20 8a9 9 0 0 0-15-3L2 8m0-6v6h6M4 16a9 9 0 0 0 15 3l3-3m0 6v-6h-6"/>',
  wifi: '<path d="M3 8a14 14 0 0 1 18 0M6 12a9 9 0 0 1 12 0M9 16a4 4 0 0 1 6 0M12 20h.01"/>',
  battery: '<rect x="2" y="7" width="17" height="10" rx="2"/><path d="M22 10v4M5 10h11v4H5z"/>',
  bag: '<path d="M4 7h16v14H4V7ZM8 7V5a4 4 0 0 1 8 0v2"/>',
  up: '<path d="m6 11 6-6 6 6M12 5v14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  link: '<path d="m10 14 4-4m-6 7-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2-1 1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0"/>',
  alert: '<path d="m12 3 10 18H2L12 3ZM12 9v5M12 18h.01"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>'
};
const icon = (name, size = 15) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.file}</svg>`;
const info = {
  shop: { name: "松果商城", icon: "box", folder: "pinecone-shop", branch: "feat/image-upload", title: "修复手机端图片上传", context: "手机选了两张图，第二张上传失败后就消失了。想重试，只能重新选择，第一张成功的图片也要再传一次。", note: "我想保留失败的图片，直接点它重试。", request: "失败时保留图片预览，支持单张重试；已经成功的图片不要重复上传。", agent: "开发助手" },
  notes: { name: "拾光笔记", icon: "book", folder: "daylight-notes", branch: "feat/autosave", title: "给编辑器加上自动保存", context: "写笔记时经常忘记保存，切页面后才发现内容没了。希望停下输入后自动保存，也能看清现在有没有保存成功。", note: "已经确认自动保存的基本交互，还剩一个需要你决定的问题。", request: "断网时保留我的内容，恢复网络后继续保存。", agent: "开发助手" }
};
const phaseLabels = { draft: "准备开始", running: "正在处理", question: "需要你回答", review: "等你检查", done: "已检查完成" };
const phaseClasses = { draft: "", running: "working", question: "waiting", review: "ready", done: "done" };
const phases = ["检查原来的实现", "调整行为和相关代码", "验证这次修改", "整理结果，准备给你检查"];
const store = { get(key, fallback) { try { return JSON.parse(localStorage.getItem(`better-herdr-journey:${key}`)) ?? fallback; } catch { return fallback; } }, set(key, value) { try { localStorage.setItem(`better-herdr-journey:${key}`, JSON.stringify(value)); } catch { /* 草稿存储不可用时保留内存状态。 */ } } };
let state = createWorkspace();
let lastKey = "shop:upload";
const ui = { threads: new Map(), feedback: false, feedbackText: "", diffFile: 0, offline: false, modalFile: null, lastSignature: "", follow: true };
const key = () => `${state.activeProject}:${getThread(state).id}`;
const thread = () => getThread(state);
const meta = () => info[state.activeProject];
function local() { if (!ui.threads.has(key())) ui.threads.set(key(), { scroll: 0, draft: "", file: 0, feedback: false, feedbackText: "", attachment: null }); return ui.threads.get(key()); }
for (const project of Object.values(state.projects)) for (const item of project.threads) item.draft = store.get(`draft:${project.id}:${item.id}`, "");
state.projects.shop.threads[0].draft ||= info.shop.request;
const preferredTheme = store.get("theme", null);
if (["light", "dark"].includes(preferredTheme)) document.documentElement.dataset.theme = preferredTheme;

function productImage(variant) {
  const canvas = document.createElement("canvas"); canvas.width = 420; canvas.height = 420;
  const ctx = canvas.getContext("2d");
  const palette = variant ? ["#e8ddcc", "#f6f0e7"] : ["#d8dbce", "#eff0e8"];
  const bg = ctx.createLinearGradient(0, 0, 420, 420); bg.addColorStop(0, palette[1]); bg.addColorStop(1, palette[0]); ctx.fillStyle = bg; ctx.fillRect(0, 0, 420, 420);
  ctx.fillStyle = palette[0]; ctx.beginPath(); ctx.moveTo(0, 340); ctx.lineTo(420, 265); ctx.lineTo(420, 420); ctx.lineTo(0, 420); ctx.fill();
  ctx.save(); ctx.translate(205, 225); ctx.rotate(variant ? -.13 : .11);
  ctx.shadowColor = "#6f654434"; ctx.shadowBlur = 20; ctx.shadowOffsetX = 15; ctx.shadowOffsetY = 22;
  ctx.fillStyle = "#e4dcc9"; ctx.beginPath(); ctx.ellipse(0, 73, 76, 18, 0, 0, Math.PI * 2); ctx.fill(); ctx.shadowColor = "transparent";
  ctx.lineWidth = 20; ctx.strokeStyle = "#f2ecdf"; ctx.beginPath(); ctx.ellipse(74, -8, 35, 43, 0, 0, Math.PI * 2); ctx.stroke();
  const mug = ctx.createLinearGradient(-75, 0, 75, 0); mug.addColorStop(0, "#ded3bf"); mug.addColorStop(.35, "#fff9ef"); mug.addColorStop(.75, "#f1eadc"); mug.addColorStop(1, "#dcd1bc");
  ctx.fillStyle = mug; ctx.beginPath(); ctx.moveTo(-73, -66); ctx.bezierCurveTo(-70, 10, -66, 70, -56, 82); ctx.bezierCurveTo(-25, 103, 35, 103, 61, 81); ctx.bezierCurveTo(69, 65, 73, 5, 74, -66); ctx.fill();
  ctx.fillStyle = "#fcf7ea"; ctx.beginPath(); ctx.ellipse(0, -66, 74, 24, 0, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#bdaa8e"; ctx.beginPath(); ctx.ellipse(0, -66, 64, 17, 0, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#92715a"; ctx.beginPath(); ctx.ellipse(0, -62, 60, 12, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#8a826f"; ctx.font = "9px sans-serif"; ctx.textAlign = "center"; ctx.fillText("P I N E C O N E", 0, 25); ctx.restore();
  ctx.fillStyle = "#9ca781"; ctx.beginPath(); ctx.ellipse(345, 340, 33, 9, -.5, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#b1ba9b"; ctx.beginPath(); ctx.ellipse(323, 364, 25, 8, .3, 0, Math.PI * 2); ctx.fill();
  return canvas.toDataURL("image/png");
}
const pictures = [productImage(0), productImage(1)];
function issueImage() {
  const canvas = document.createElement("canvas"); canvas.width = 340; canvas.height = 530;
  const ctx = canvas.getContext("2d"); ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 340, 530);
  ctx.fillStyle = "#253247"; ctx.font = "600 14px sans-serif"; ctx.fillText("9:41", 20, 26); ctx.fillText("PINECONE / 松果", 20, 69);
  ctx.fillStyle = "#e5e9ef"; ctx.fillRect(0, 91, 340, 1); ctx.fillStyle = "#758195"; ctx.font = "9px sans-serif"; ctx.fillText("A LITTLE MORE EVERYDAY", 20, 126);
  ctx.fillStyle = "#253247"; ctx.font = "600 25px sans-serif"; ctx.fillText("分享一件好物", 20, 166); ctx.fillStyle = "#758195"; ctx.font = "11px sans-serif"; ctx.fillText("给日常一点小小的美好。", 20, 191);
  ctx.fillStyle = "#253247"; ctx.font = "12px sans-serif"; ctx.fillText("商品图片", 20, 231); ctx.fillStyle = "#e4dfd6"; ctx.fillRect(20, 247, 90, 90);
  ctx.fillStyle = "#fcf0f0"; ctx.fillRect(123, 247, 90, 90); ctx.strokeStyle = "#b65a64"; ctx.strokeRect(123, 247, 90, 90); ctx.fillStyle = "#b65a64"; ctx.font = "10px sans-serif"; ctx.fillText("图片已消失", 141, 298);
  ctx.fillStyle = "#f5f6f8"; ctx.fillRect(226, 247, 90, 90); ctx.fillStyle = "#758195"; ctx.font = "25px sans-serif"; ctx.fillText("+", 264, 300);
  ctx.fillStyle = "#253247"; ctx.font = "12px sans-serif"; ctx.fillText("商品名称", 20, 392); ctx.fillStyle = "#f5f6f8"; ctx.fillRect(20, 404, 296, 34); ctx.fillStyle = "#758195"; ctx.font = "11px sans-serif"; ctx.fillText("陶瓷随行杯", 30, 426);
  ctx.fillStyle = "#253247"; ctx.fillRect(20, 463, 296, 35); ctx.fillStyle = "#ffffff"; ctx.fillText("保存并继续", 140, 485);
  return canvas.toDataURL("image/png");
}
const issuePicture = issueImage();
function tag(item) { return `<span class="tag ${phaseClasses[item.phase]}"><i class="dot"></i>${phaseLabels[item.phase]}</span>`; }
function title(item = thread()) { return item.title || info[state.activeProject].title; }
function statusFor(projectId) {
  const items = state.projects[projectId].threads;
  return items.find(item => item.phase === "question") || items.find(item => item.phase === "review") || items.find(item => item.phase === "running") || items.at(-1);
}
function toast(text, projectId = null) {
  $("toast").innerHTML = `${esc(text)}${projectId ? `<button data-switch="${esc(projectId)}">切过去</button>` : ""}`;
  $("toast").hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => { $("toast").hidden = true; }, 5000);
}
function renderSidebar() {
  const project = state.projects[state.activeProject];
  const others = Object.keys(info).filter(id => id !== state.activeProject);
  $("sidebar").innerHTML = `<div class="wordmark"><span class="mark">${icon("mark", 18)}</span><span>better <small>herdr</small></span></div><button class="project-switch" data-action="projects"><span class="project-symbol">${icon(meta().icon, 18)}</span><div><strong>${esc(meta().name)}</strong><span class="sub">${esc(meta().folder)}</span></div><span class="chevron">${icon("down", 13)}</span></button><button class="new-work" data-action="new-thread">${icon("plus", 14)}<span>新会话</span></button><div class="side-label"><span>正在做的事</span><span>${project.threads.length}</span></div><nav class="thread-list" aria-label="项目会话">${project.threads.map(item => `<button class="thread-item ${item.id === project.activeThread ? "active" : ""}" data-thread="${esc(item.id)}">${icon(item.phase === "done" ? "check" : "chat", 14)}<div><span class="thread-name">${esc(item.title || meta().title)}</span><span class="thread-meta">${tag(item)}</span></div></button>`).join("")}</nav><div class="project-background"><h3>其他项目</h3>${others.map(id => `<button class="background-project" data-switch="${id}">${icon(info[id].icon, 13)}${esc(info[id].name)}${tag(statusFor(id))}</button>`).join("")}</div><div class="side-footer"><i class="dot"></i>本地流程模拟<button class="icon-button" data-action="theme" title="切换明暗主题" aria-label="切换明暗主题">${icon("sun", 13)}</button></div>`;
  const pending = others.some(id => ["review", "question"].includes(statusFor(id).phase));
  $("topbar").innerHTML = `<button class="mobile-project" data-action="projects"><span class="project-symbol">${icon(meta().icon, 16)}</span>${esc(meta().name)}${icon("down", 11)}</button><div class="breadcrumbs"><span>${esc(meta().name)}</span>${icon("right", 11)}<strong>${esc(title())}</strong></div><div class="right"><span class="branch-label">${icon("branch", 12)}${esc(meta().branch)}</span><span class="prototype-label">流程原型 · 模拟执行</span><button class="icon-button mobile-work-button" data-action="threads" title="当前项目的会话" aria-label="当前项目的会话" style="display:none">${icon("chat", 15)}</button><button class="icon-button" data-action="files" title="查看项目文件" aria-label="查看项目文件">${icon("folder", 16)}</button><button class="icon-button project-pocket ${pending ? "has-update" : ""}" data-action="projects" title="切换项目" aria-label="切换项目">${icon("layers", 16)}</button></div>`;
}
function formatTime(timestamp) { return new Date(timestamp).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }); }
function contextLabel(context) {
  if (!context) return "";
  if (typeof context === "string") return context;
  return context.name || context.reference?.name || context.reference || `检查第 ${context.version} 版${context.observation ? " · 已附操作记录" : ""}`;
}
function userMessage(message) {
  return `<article class="message"><div class="message-meta"><span class="avatar">我</span>你<time>${formatTime(message.at)}</time></div><div class="message-body"><div class="request">${message.context ? `<button class="context-reference" data-reference-version="${message.context.version || ""}" data-reference-name="${esc(contextLabel(message.context))}">${icon("link", 12)}${esc(contextLabel(message.context))}</button>` : ""}<p>${esc(message.text)}</p></div></div></article>`;
}
function resultMessage(message) {
  const revision = thread().revisions.find(item => item.number === message.version);
  const old = message.version !== thread().revisions.at(-1)?.number;
  return `<article class="message"><div class="message-meta"><span class="avatar">${icon("spark", 13)}</span>开发助手<time>${formatTime(message.at)}</time></div><div class="message-body"><p>${revision.number === 1 ? "结果准备好了。你可以直接试一下，再决定是否需要调整。" : "按你刚才的反馈修了一版，上一版的检查记录也保留着。"}</p><div class="result-card ${old ? "old" : ""}"><div class="result-title"><span class="result-icon">${icon(revision.accepted ? "check" : "play", 18)}</span><div><h3>${esc(revision.title)}</h3><p>${revision.files.length} 个文件变化${revision.accepted ? " · 你已检查通过" : " · 可直接检查"}</p></div><span class="version-label">v${revision.number}</span></div><div class="result-summary">${revision.summary.map(text => `<div>${icon("check", 12)}${esc(text)}</div>`).join("")}</div><div class="result-test">${icon("check", 12)}${esc(revision.verification)}</div><div class="result-actions"><button class="button ${old ? "" : "primary"}" data-inspect="${revision.number}">${old ? "回看这一版" : revision.accepted ? "回看结果" : "打开检查"}${icon("arrow", 13)}</button><button class="text-button" data-inspect="${revision.number}" data-inspect-view="diff">${icon("code", 12)}看具体修改</button></div></div></div></article>`;
}
function runBlock() {
  const run = thread().run;
  return `<div class="run-block"><div class="run-title"><i class="spinner"></i>${phases[run.stage] || phases[3]}</div><p class="run-description">在这个项目里继续执行，你可以先去处理其他项目。</p><details class="run-details"><summary>${icon("right", 11)}查看执行细节</summary><div class="execution">${phases.slice(0, run.stage + 1).map((text, index) => `<div>${icon(index < run.stage ? "check" : "clock", 11)}${esc(text)}</div>`).join("")}<div>${icon("info", 11)}原型在本地模拟执行，不操作真实项目</div></div></details></div>`;
}
function renderConversation() {
  const item = thread();
  let content = `<div class="work-heading"><div><h1>${esc(title())}</h1><p>${esc(meta().name)}<span class="muted"> · </span>同一件事的交流、结果和检查记录都留在这里</p></div>${tag(item)}</div><div class="date-label">今天</div>`;
  if (!item.messages.length) {
    content += `<div class="intro-scene"><div><p>${esc(meta().context)}</p><p class="intro-note">${esc(meta().note)}</p></div>${state.activeProject === "shop" ? `<button class="issue-image" data-action="issue-image" title="查看原始截图"><img src="${issuePicture}" alt="原始上传问题截图"><span class="image-hover">查看问题截图</span></button>` : `<span class="project-symbol" style="width:65px;height:65px;border-radius:16px;align-self:center;margin:auto">${icon("book", 27)}</span>`}</div>`;
    if (item.phase === "question") content += `<article class="message"><div class="message-meta"><span class="avatar">${icon("spark", 13)}</span>开发助手</div><div class="message-body"><p>保存状态和自动保存已经接好。有一个会影响实际使用的情况需要你确定。</p><div class="question-box"><h3>写到一半断网了，应该怎么处理？</h3><p>可以先保存在本机，联网后再同步；也可以直接提示保存失败。</p><div class="question-options"><button data-answer="离线保留内容，联网后自动保存">离线保留内容，联网后自动保存${icon("arrow", 13)}</button><button data-answer="保存失败时提醒我，让我手动重试">保存失败时提醒我，让我手动重试${icon("arrow", 13)}</button></div></div></div></article>`;
  }
  content += item.messages.map(message => message.kind === "result" ? resultMessage(message) : userMessage(message)).join("");
  if (item.phase === "running") content += runBlock();
  if (item.queue.length) content += item.queue.map((queued, index) => `<div class="queue-note">${icon("clock", 12)}<span>下轮继续：${esc(queued.text)}</span><button class="icon-button" data-cancel-queue="${index}" title="撤回这条待发消息" aria-label="撤回这条待发消息">${icon("x", 11)}</button></div>`).join("");
  if (item.phase === "done") content += `<div class="done-panel">${icon("check", 19)}<div><strong>这次修改已经检查完成</strong><p>第 ${item.acceptedVersion} 版保留在这段记录中。没有提交、合并或发布代码。</p><button class="text-button" data-inspect="${item.acceptedVersion}">回看结果${icon("right", 12)}</button></div></div>`;
  $("conversation-content").innerHTML = content;
}
function renderComposer() {
  const item = thread();
  const placeholder = item.phase === "running" ? "补充要求，下一轮接着处理…" : item.phase === "review" ? "继续讨论，或者打开结果，直接指出哪里要改…" : item.phase === "done" ? "还有新想法？可以接着说…" : item.phase === "question" ? "也可以直接说明你的想法…" : "描述想做的修改，或者附上问题截图…";
  const label = item.phase === "running" ? "下轮继续" : item.phase === "draft" ? "发送并开始" : "发送";
  const context = item.context ? contextLabel(item.context) : "";
  $("composer-wrap").innerHTML = `<button class="new-reply" id="new-reply" data-action="jump-bottom" hidden>${icon("down", 12)}有新进展</button><div class="composer-inner">${context ? `<div class="composer-context">${icon("link", 12)}<span>${esc(context)}</span><button class="icon-button" data-action="clear-context" aria-label="移除引用">${icon("x", 12)}</button></div>` : ""}<form class="composer-box" id="composer-form"><textarea id="message-input" aria-label="当前会话的要求或补充" rows="2" placeholder="${esc(placeholder)}">${esc(item.draft)}</textarea><div class="composer-bottom"><button type="button" class="icon-button" data-action="attach" aria-label="附加图片" title="附加问题截图">${icon("plus", 17)}</button><span class="agent-label">${icon("spark", 12)}开发助手<span class="muted">· ${item.phase === "running" ? "执行中" : "当前项目"}</span></span><button class="button primary small submit" type="submit" id="send-button">${label}${icon(item.phase === "running" ? "clock" : "up", 13)}</button></div></form><p class="send-hint">${item.phase === "running" ? "补充内容会在这一轮结束后继续处理，可随时撤回" : "Enter 发送 · Shift + Enter 换行 · ⌘ K 切项目"}</p></div>`;
}
function activeRevision() { return thread().revisions.find(item => item.number === thread().inspection.version); }
function getDiff(before, after) {
  const a = before.split("\n"), b = after.split("\n");
  const dp = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const rows = []; let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { rows.push({ kind: "", old: ++i, next: ++j, text: a[i - 1] }); }
    else if (i < a.length && (j >= b.length || dp[i + 1][j] >= dp[i][j + 1])) { rows.push({ kind: "remove", old: ++i, next: "", text: a[i - 1] }); }
    else { rows.push({ kind: "add", old: "", next: ++j, text: b[j - 1] }); }
  }
  return rows;
}
function diffView(revision) {
  const fileIndex = Math.min(local().file, revision.files.length - 1);
  const file = revision.files[fileIndex];
  return `<div class="diff-files">${revision.files.map((file, index) => `<button class="diff-file-tab ${index === fileIndex ? "active" : ""}" data-diff-file="${index}">${icon("code", 11)}${esc(file.name)}</button>`).join("")}</div><div class="diff-view"><div class="diff-caption">${esc(file.path)}<br>对比${revision.number === 1 ? "开始前" : `第 ${revision.number - 1} 版`} → 第 ${revision.number} 版</div><div class="diff-hunk">这一次具体改了什么</div>${getDiff(file.before, file.after).map(row => `<div class="diff-line ${row.kind}" tabindex="0" role="button" data-line="${row.next || row.old}" data-path="${esc(file.path)}" aria-label="引用 ${esc(file.name)} 第 ${row.next || row.old} 行"><span class="line-number">${row.old}</span><span class="line-number">${row.next}</span><span class="sign">${row.kind === "add" ? "+" : row.kind === "remove" ? "−" : " "}</span><code>${esc(row.text) || " "}</code></div>`).join("")}</div><div class="diff-help">点一行代码，带着对应版本和位置提出修改意见。</div>`;
}
function shopPreview(revision) {
  const tried = !!revision.observation;
  return `<div class="phone"><div class="phone-status"><span>9:41</span><span>${icon("wifi", 12)}${icon("battery", 13)}</span></div><div class="shop-nav">PINECONE <small>/ 松果</small>${icon("bag", 14)}</div><div class="shop-body"><p class="eyebrow">A LITTLE MORE EVERYDAY</p><h2>分享一件好物</h2><p class="description">给日常一点小小的美好。</p><div class="shop-label">商品图片<span>${tried ? 2 : 1} / 9</span></div><div class="image-grid"><button class="product-image" data-picture="0" title="查看已成功的图片"><img src="${pictures[0]}" alt="已成功上传的陶瓷杯图片"><span class="cover-badge">封面</span><span class="uploaded-indicator">${icon("check", 10)}</span></button><button class="product-image ${tried ? "" : "failed"}" id="retry-image" data-action="retry-image" title="${tried ? "重新演练这次重试" : "重试失败的第二张图片"}"><img src="${pictures[1]}" alt="${tried ? "重试后的第二张图片" : "上传失败的第二张图片"}">${tried ? `<span class="uploaded-indicator">${icon("check", 10)}</span>` : `<span class="retry-label">${icon("retry", 16)}点此重试</span>`}</button>${local().extraPreview ? `<button class="product-image" data-action="extra-image" title="查看添加的图片"><img src="${local().extraPreview.src}" alt="${esc(local().extraPreview.name)}"><span class="uploaded-indicator">${icon("check", 10)}</span></button>` : `<button class="product-add" data-action="preview-image" title="选择演示图片">${icon("plus", 18)}添加图片</button>`}</div><p class="shop-help">支持 JPG、PNG，每张不超过 10 MB<br>第一张图片作为商品封面</p><label class="shop-label" for="product-name">商品名称</label><input class="shop-field" id="product-name" value="陶瓷随行杯 · 奶油白" aria-label="预览中的商品名称"><button class="shop-save" data-action="preview-save">保存并继续</button></div><div class="home-line"></div></div>`;
}
function observationBlock(revision) {
  const observed = revision.observation;
  if (!observed) return `<div class="test-instruction">${icon("play", 14)}<span>${revision.scenario === "notes" ? "在笔记里写点内容，再试试断网和恢复网络。" : "试着重试第二张图片，看看第一张成功图片有没有被重复上传。"}</span></div>`;
  return `<div class="observation ${observed.duplicate ? "bad" : "good"}" id="observation"><div class="observation-title">${icon(observed.duplicate ? "alert" : "check", 14)}${observed.duplicate ? "发现一个问题" : "这次操作符合预期"}</div><p>${esc(observed.summary)}</p>${revision.scenario === "upload" ? `<div class="request-record">${icon("arrow", 11)}POST image-2 <span>200</span></div>${observed.duplicate ? `<div class="request-record"><span class="repeated">${icon("retry", 11)}</span><span class="repeated">POST image-1 · 成功图片被重复上传</span></div>` : ""}` : ""}</div>`;
}
function notesPreview() {
  const waiting = !!local().waitingManualSave;
  const status = ui.offline ? "离线中 · 内容保存在本机" : waiting ? "已联网 · 等待你重试保存" : "已保存";
  return `<div class="note-preview"><div class="note-nav">${icon("book", 15)}DAYLIGHT / 拾光</div><div class="note-content"><p class="eyebrow">TODAY'S NOTE</p><h2>给自己留一点空白</h2><textarea id="note-input" aria-label="演示笔记内容">${esc(local().noteText || "今天整理了一下工作桌。\n\n想把一些零散的想法留下来，不用再担心忘记保存。")}</textarea><div class="note-save ${ui.offline || waiting ? "offline" : ""}" id="note-save-state">${icon(ui.offline || waiting ? "clock" : "check", 12)}${status}</div></div></div><button class="button small" data-action="toggle-offline">${icon("wifi", 13)}${ui.offline ? "恢复网络，检查保存" : "模拟断开网络"}</button>${waiting && !ui.offline ? `<button class="button primary small" data-action="manual-save">重试保存${icon("retry", 12)}</button>` : ""}`;
}
function renderInspection() {
  const item = thread(), revision = activeRevision();
  const open = !!(item.inspection.open && revision);
  $("inspection").hidden = !open; $("shell").classList.toggle("inspecting", open);
  if (!open) { $("inspection").innerHTML = ""; return; }
  const latest = revision.number === item.revisions.at(-1).number;
  const feedback = local().feedback;
  const oldNotice = !latest ? `<div class="old-version-notice">正在回看第 ${revision.number} 版。当前最新是第 ${item.revisions.at(-1).number} 版。<button class="text-button" data-inspect="${item.revisions.at(-1).number}">打开最新版${icon("right", 11)}</button></div>` : "";
  const preview = `<div class="inspect-scroll"><p class="revision-note"><strong>${esc(revision.title)}</strong><br>${revision.number > 1 ? "根据上一次反馈调整，现在可以重复同样的操作确认。" : "先在下面操作一下。检查记录会跟着这一个版本保留。"}</p>${observationBlock(revision)}${revision.scenario === "notes" ? notesPreview() : shopPreview(revision)}</div>`;
  const footer = item.phase === "done" && revision.accepted ? `<div class="inspection-footer"><span class="accepted">${icon("check", 15)}你已检查通过这一版</span></div>` : `<footer class="inspection-footer">${feedback ? `<form class="feedback-form" id="feedback-form"><label class="muted" for="feedback-input" style="font-size:10px;display:block;margin-bottom:7px">哪里还需要调整？</label><textarea id="feedback-input" placeholder="说说你期望它怎样工作…" aria-label="结果修改意见">${esc(local().feedbackText)}</textarea><div class="feedback-context">${icon("link", 11)}第 ${revision.number} 版${revision.observation ? " · 自动附上刚才的操作记录" : ""}${item.context ? " · 已附代码位置" : ""}</div><div class="feedback-row"><button type="button" class="button ghost small" data-action="cancel-feedback">取消</button><button type="submit" class="button primary small">发送并继续修改${icon("arrow", 12)}</button></div></form>` : `<button class="feedback-launch" data-action="feedback">${icon("chat", 14)}${revision.observation?.duplicate ? "把这个问题交回去修改" : "这里还需要调整…"}${icon("right", 12)}</button><div class="accept-row"><span>${!latest ? "旧版保留供对照，请检查最新版。" : revision.observation?.duplicate ? "发现的问题解决后，再确认完成。" : revision.checked ? "交互已经检查，可以结束这次修改。" : "试一下效果，或自行检查后确认。"}</span>${latest && !revision.checked && !revision.observation?.duplicate ? `<button class="text-button" data-action="manual-check" style="font-size:9px">我已自行检查</button>` : ""}<button class="button ${revision.checked && latest ? "primary" : ""} small" id="accept-result" data-action="accept" ${!revision.checked || !latest || item.phase === "running" ? "disabled" : ""}>检查通过${icon("check", 12)}</button></div>`}</footer>`;
  $("inspection").innerHTML = `<header class="inspect-head"><strong>检查这次结果</strong><select class="version-picker" id="version-picker" aria-label="选择检查版本">${item.revisions.map(rev => `<option value="${rev.number}" ${rev.number === revision.number ? "selected" : ""}>第 ${rev.number} 版${rev.number === item.revisions.at(-1).number ? " · 最新" : ""}</option>`).join("")}</select><button class="icon-button" data-action="close-inspection" title="回到交流" aria-label="回到交流">${icon("x", 16)}</button></header>${oldNotice}<div class="inspect-subtitle"><div class="inspect-tabs"><button class="inspect-tab ${item.inspection.view === "preview" ? "active" : ""}" data-inspect-tab="preview">${icon("play", 13)}试一下效果</button><button class="inspect-tab ${item.inspection.view === "diff" ? "active" : ""}" data-inspect-tab="diff">${icon("code", 13)}看修改<span class="muted">${revision.files.length}</span></button></div><span>只影响演示项目</span></div>${item.inspection.view === "diff" ? diffView(revision) : preview}${footer}`;
}
function render({ bottom = false, restore = false } = {}) {
  const scroll = $("conversation-scroll");
  const position = scroll.scrollTop;
  const active = document.activeElement;
  const focus = active?.id;
  const selection = active && "selectionStart" in active ? [active.selectionStart, active.selectionEnd] : null;
  renderSidebar(); renderConversation(); renderComposer(); renderInspection();
  if (bottom) scroll.scrollTop = scroll.scrollHeight;
  else scroll.scrollTop = restore ? local().scroll : position;
  if (focus && $(focus)) {
    $(focus).focus({ preventScroll: true });
    if (selection && $(focus).setSelectionRange) $(focus).setSelectionRange(...selection);
  }
  ui.lastSignature = signature();
}
function signature() { return JSON.stringify(Object.values(state.projects).map(project => project.threads.map(item => [item.id, item.phase, item.run?.stage, item.revisions.length, item.queue.length]))); }
function act(action, options = {}) { state = dispatch(state, action); render(options); }
function remember() { local().scroll = $("conversation-scroll").scrollTop; }
function switchProject(projectId) {
  remember(); state = dispatch(state, { type: "SWITCH_PROJECT", projectId });
  lastKey = key(); ui.offline = false; closeModal(); render({ restore: true });
}
function switchThread(threadId) { remember(); state = dispatch(state, { type: "SWITCH_THREAD", threadId }); lastKey = key(); closeModal(); render({ restore: true }); }
function send(text = null, actionType = "SEND") {
  const value = (text ?? $("message-input").value).trim();
  if (!value) { $("message-input").focus(); return; }
  local().feedback = false;
  state = dispatch(state, { type: actionType, text: value, now: Date.now() });
  store.set(`draft:${key()}`, "");
  render({ bottom: true });
}
function inspect(version, view = "preview") {
  local().feedback = false; local().file = 0;
  act({ type: "INSPECT", version, view });
}
function modal(titleText, body, footer = "", className = "") {
  $("overlay").innerHTML = `<section class="dialog ${className}" role="dialog" aria-modal="true" aria-label="${esc(titleText)}"><header class="dialog-header">${esc(titleText)}<button class="icon-button" data-action="close-modal" aria-label="关闭窗口">${icon("x", 16)}</button></header>${body}${footer ? `<footer class="dialog-footer">${footer}</footer>` : ""}</section>`;
  $("overlay").hidden = false;
}
function closeModal() { $("overlay").hidden = true; $("overlay").innerHTML = ""; }
function openProjects() {
  modal("切换项目", `<div class="dialog-content project-list">${Object.keys(info).map(id => `<button class="project-option ${id === state.activeProject ? "active" : ""}" data-switch="${id}"><span class="project-symbol">${icon(info[id].icon, 19)}</span><div><h3>${esc(info[id].name)}</h3><p>${id === state.activeProject ? "当前项目" : "切换后接着处理，执行不会中断"}</p></div>${tag(statusFor(id))}</button>`).join("")}</div>`, `${icon("info", 12)}每个项目保留自己的交流、草稿和检查位置。`);
}
function openImage(src, name) {
  ui.modalFile = { name, src, kind: "image" };
  modal(name, `<div class="dialog-content image-viewer"><img src="${src}" alt="${esc(name)}"></div>`, `${icon("image", 12)}图片预览<button data-action="reference-file">带着这张图继续聊</button>`, "image-dialog");
}
function filesForProject() {
  const latest = thread().revisions.at(-1);
  return latest?.files || [{ name: state.activeProject === "shop" ? "UploadGallery.tsx" : "useAutosave.ts", path: state.activeProject === "shop" ? "src/components/UploadGallery.tsx" : "src/editor/useAutosave.ts", after: state.activeProject === "shop" ? 'export function UploadGallery({ images }) {\n  const retry = () => uploadAll(images);\n  return images.map((image) => (\n    <ImageCard src={image.url} onRetry={retry} />\n  ));\n}' : 'export const save = (note) => api.save(note);' }];
}
function openFiles() {
  const files = filesForProject();
  modal(`${meta().name} · 文件`, `<div class="dialog-content"><p class="library-description">${thread().revisions.length ? `当前会话第 ${thread().revisions.length} 版关联的文件。` : "当前演示项目的相关文件。"}打开后可以直接引用到交流。</p><div class="library-list">${files.map((file, index) => `<button class="library-item" data-library-file="${index}">${icon("code", 14)}${esc(file.path)}${icon("right", 12)}</button>`).join("")}${state.activeProject === "shop" ? `<button class="library-item" data-action="issue-image">${icon("image", 14)}screenshots/upload-issue.png${icon("right", 12)}</button><button class="library-item" data-picture="0">${icon("image", 14)}public/ceramic-cup.png${icon("right", 12)}</button>` : ""}</div></div>`);
}
function fileModal(index) {
  const file = filesForProject()[index]; if (!file) return;
  ui.modalFile = { ...file, kind: "code" };
  modal(file.name, `<div class="dialog-content"><p class="library-description mono">${esc(file.path)}</p><pre class="code-file">${esc(file.after)}</pre></div>`, `${icon("file", 12)}只读查看<button data-action="reference-file">引用到交流</button>`);
}
function quoteContext(context) {
  state = dispatch(state, { type: "SET_CONTEXT", context });
  state = dispatch(state, { type: "CLOSE_INSPECTION" });
  closeModal(); render(); $("message-input").focus();
}
function openFeedback(reference = null) {
  const revision = activeRevision();
  local().feedback = true;
  if (reference) state = dispatch(state, { type: "SET_CONTEXT", context: reference });
  if (!local().feedbackText) local().feedbackText = revision?.observation?.duplicate ? "只重试失败的第二张图片，已经成功的第一张不要重新上传。" : "";
  renderInspection(); $("feedback-input")?.focus();
}
function newThreadModal() {
  modal("在当前项目开始新会话", `<div class="dialog-content"><form id="new-thread-form"><label for="new-thread-title" class="library-description" style="display:block;margin-bottom:8px">这次准备做什么？</label><input id="new-thread-title" required placeholder="给这件事起个简短的名字" style="width:100%;border:1px solid var(--border);padding:10px;border-radius:6px;background:var(--paper)"><p class="library-description" style="margin:12px 0">这个原型用${state.activeProject === "shop" ? "上传修复" : "笔记保存"}演练完整过程，不会调用真实代理。</p><button class="button primary small" type="submit">开始会话${icon("arrow", 13)}</button></form></div>`);
  $("new-thread-title").focus();
}

document.addEventListener("click", event => {
  const line = event.target.closest("[data-line]");
  if (line) { openFeedback({ name: `${line.dataset.path}:${line.dataset.line}`, version: activeRevision().number }); return; }
  const button = event.target.closest("button");
  if (!button) { if (event.target === $("overlay")) closeModal(); return; }
  const data = button.dataset;
  if (data.switch) { switchProject(data.switch); return; }
  if (data.thread) { switchThread(data.thread); return; }
  if (data.inspect) { inspect(Number(data.inspect), data.inspectView || "preview"); return; }
  if (data.inspectTab) { act({ type: "SET_INSPECTION_VIEW", view: data.inspectTab }); return; }
  if (data.answer) { act({ type: "ANSWER", answer: data.answer, now: Date.now() }, { bottom: true }); return; }
  if (data.diffFile !== undefined) { local().file = Number(data.diffFile); renderInspection(); return; }
  if (data.libraryFile !== undefined) { fileModal(Number(data.libraryFile)); return; }
  if (data.picture !== undefined) { openImage(pictures[Number(data.picture)], "ceramic-cup.png"); return; }
  if (data.cancelQueue !== undefined) { act({ type: "CANCEL_QUEUED", index: Number(data.cancelQueue) }); return; }
  if (data.referenceVersion) { inspect(Number(data.referenceVersion)); return; }
  if (data.referenceName) {
    const message = thread().messages.find(item => contextLabel(item.context) === data.referenceName);
    if (message?.context?.src) openImage(message.context.src, message.context.name);
    else {
      const fileIndex = filesForProject().findIndex(file => file.path === data.referenceName || file.name === data.referenceName);
      if (fileIndex >= 0) fileModal(fileIndex);
      else if (data.referenceName === "upload-issue.png") openImage(issuePicture, data.referenceName);
      else if (data.referenceName === "ceramic-cup.png") openImage(pictures[0], data.referenceName);
      else modal("引用内容", `<div class="dialog-content"><p class="library-description">${esc(data.referenceName)}</p><p>这条引用保留在当前交流中。</p></div>`);
    }
    return;
  }
  switch (data.action) {
    case "projects": openProjects(); break;
    case "threads": modal(`${meta().name} · 会话`, `<div class="dialog-content project-list">${state.projects[state.activeProject].threads.map(item => `<button class="project-option" data-thread="${esc(item.id)}">${icon("chat", 16)}<div><h3>${esc(item.title || meta().title)}</h3></div>${tag(item)}</button>`).join("")}</div>`, `当前项目内的会话<button data-action="new-thread">新会话</button>`); break;
    case "new-thread": newThreadModal(); break;
    case "close-modal": closeModal(); break;
    case "close-inspection": act({ type: "CLOSE_INSPECTION" }); break;
    case "files": openFiles(); break;
    case "issue-image": openImage(issuePicture, "upload-issue.png"); break;
    case "preview-image":
      local().choosePreviewImage = true;
      $("attachment").click();
      break;
    case "extra-image": if (local().extraPreview) openImage(local().extraPreview.src, local().extraPreview.name); break;
    case "reference-file": if (ui.modalFile) quoteContext({ name: ui.modalFile.path || ui.modalFile.name, type: ui.modalFile.kind }); break;
    case "clear-context": act({ type: "SET_CONTEXT", context: null }); break;
    case "attach": $("attachment").click(); break;
    case "retry-image": act({ type: "TRY_RETRY" }); break;
    case "preview-save": {
      const revision = activeRevision();
      if (!revision.observation) { toast("第二张图片尚未重试，请先处理上传失败"); break; }
      toast("预览中的演示商品已保存"); break;
    }
    case "feedback": openFeedback(); break;
    case "cancel-feedback": local().feedback = false; renderInspection(); break;
    case "manual-check": act({ type: "MARK_CHECKED" }); break;
    case "accept": act({ type: "ACCEPT" }, { bottom: true }); break;
    case "toggle-offline":
      ui.offline = !ui.offline;
      if (!ui.offline) {
        if (activeRevision().savePolicy === "manual") local().waitingManualSave = true;
        else state = dispatch(state, { type: "TRY_OFFLINE" });
      }
      renderInspection(); break;
    case "manual-save":
      local().waitingManualSave = false;
      state = dispatch(state, { type: "TRY_OFFLINE" });
      renderInspection(); break;
    case "theme": {
      const dark = document.documentElement.dataset.theme === "dark" || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
      document.documentElement.dataset.theme = dark ? "light" : "dark"; store.set("theme", dark ? "light" : "dark"); break;
    }
    case "jump-bottom": $("conversation-scroll").scrollTop = $("conversation-scroll").scrollHeight; $("new-reply").hidden = true; break;
    default: break;
  }
});
document.addEventListener("submit", event => {
  if (event.target.id === "composer-form") { event.preventDefault(); send(); }
  if (event.target.id === "feedback-form") {
    event.preventDefault(); const text = $("feedback-input").value.trim();
    if (!text) { $("feedback-input").focus(); return; }
    local().feedback = false; local().feedbackText = "";
    send(text, "FEEDBACK");
  }
  if (event.target.id === "new-thread-form") {
    event.preventDefault(); const name = $("new-thread-title").value.trim(); if (!name) return;
    remember(); state = dispatch(state, { type: "NEW_THREAD", id: `work-${Date.now()}` });
    thread().title = name; closeModal(); render({ restore: true }); $("message-input").focus();
  }
});
document.addEventListener("input", event => {
  if (event.target.id === "message-input") {
    state = dispatch(state, { type: "SET_DRAFT", text: event.target.value }); store.set(`draft:${key()}`, event.target.value);
  }
  if (event.target.id === "feedback-input") local().feedbackText = event.target.value;
  if (event.target.id === "note-input") {
    local().noteText = event.target.value;
    if (ui.offline) return;
    $("note-save-state").textContent = "正在保存…"; clearTimeout(ui.noteTimer);
    ui.noteTimer = setTimeout(() => { if ($("note-save-state")) $("note-save-state").innerHTML = `${icon("check", 12)}已保存`; }, 600);
  }
});
document.addEventListener("change", event => {
  if (event.target.id === "version-picker") inspect(Number(event.target.value), thread().inspection.view);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    if (!$("overlay").hidden) closeModal(); else if (thread().inspection.open) act({ type: "CLOSE_INSPECTION" });
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); openProjects(); }
  if (event.target.id === "message-input" && event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
  if (event.key === "Enter" && event.target.matches("[data-line]")) event.target.click();
});
$("attachment").addEventListener("change", event => {
  const file = event.target.files[0]; if (!file) return;
  if (file.size > 5 * 1024 * 1024) { toast("请选择 5 MB 以内的图片或文件"); event.target.value = ""; return; }
  const ownerKey = key();
  const reader = new FileReader();
  const choosingPreview = local().choosePreviewImage;
  local().choosePreviewImage = false;
  reader.onload = () => {
    const attachment = { name: file.name, src: file.type.startsWith("image/") ? reader.result : null };
    if (choosingPreview) {
      if (!attachment.src) { toast("商品图片请选择图片文件"); return; }
      ui.threads.get(ownerKey).extraPreview = attachment;
      if (key() === ownerKey) renderInspection();
    } else {
      ui.threads.get(ownerKey).attachment = attachment;
      if (key() === ownerKey) quoteContext({ name: file.name, type: file.type.startsWith("image/") ? "image" : "file", src: attachment.src });
    }
  };
  reader.readAsDataURL(file); event.target.value = "";
});
$("conversation-scroll").addEventListener("scroll", () => {
  const node = $("conversation-scroll"); ui.follow = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
  if (ui.follow && $("new-reply")) $("new-reply").hidden = true;
  local().scroll = node.scrollTop;
}, { passive: true });
setInterval(() => {
  const previous = state;
  state = advance(state, Date.now());
  const currentSignature = signature();
  if (currentSignature === ui.lastSignature) return;
  for (const id of Object.keys(info)) {
    const before = getThread(previous, id), after = getThread(state, id);
    if (before.phase === "running" && after.phase === "review" && id !== state.activeProject) toast(`${info[id].name}有新结果，等你检查`, id);
  }
  const before = getThread(previous), after = thread();
  const resultArrived = before.phase === "running" && after.phase === "review";
  const follow = ui.follow;
  render({ bottom: resultArrived && follow });
  if (resultArrived && !follow && $("new-reply")) $("new-reply").hidden = false;
}, 300);
render();
