export const AGENTS = {
  claude: { id: "claude", name: "Claude Code", short: "CC", glyph: "C", tone: "claude" },
  codex: { id: "codex", name: "Codex", short: "CX", glyph: "X", tone: "codex" },
  python: { id: "python", name: "Python", short: "PY", glyph: "Py", tone: "python" }
};
const imagePath = path => /\.(png|jpe?g|gif|webp|svg)$/i.test(path);
export function parseContent(text) {
  const pattern = /(https?:\/\/[^\s)）]+|localhost:\d+[^\s)）]*)|((?:src|tests|public|screenshots|scripts)\/[\w./@-]+\.\w+(?::\d+)?)/g;
  const parts = [];
  let cursor = 0;
  for (const match of String(text).matchAll(pattern)) {
    if (match.index > cursor) parts.push({ kind: "text", text: text.slice(cursor, match.index) });
    if (match[1]) parts.push({ kind: "url", text: match[1], url: match[1].startsWith("localhost") ? `http://${match[1]}` : match[1] });
    else {
      const [path, line] = match[2].split(":");
      parts.push({ kind: imagePath(path) ? "image" : "path", text: match[2], path, line: line ? Number(line) : null });
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push({ kind: "text", text: text.slice(cursor) });
  return parts;
}
const message = (role, at, text, extra = {}) => ({ id: `m-${Math.random().toString(36).slice(2, 9)}`, role, at, text, ...extra });
const initialEmployee = (id, kind, name, role, tabId, now, extra = {}) => ({
  id, kind, name, role, tabId, unread: 0, draft: "", status: "ready", run: null, queue: [], messages: [], ...extra
});

export function createStudio(now = Date.now()) {
  const shopEmployees = {
    "claude-upload": initialEmployee("claude-upload", "claude", "小克", "实现上传修复", "upload", now, {
      status: "ready",
      messages: [
        message("user", now - 520000, "手机端上传图片失败后，第二张图片直接消失了，也没办法重试。麻烦修一下，保留失败图片，支持单张重试。", {
          attachments: [{ kind: "image", name: "upload-issue.png", src: "issue" }]
        }),
        message("agent", now - 430000, "已经保留失败图片的本地预览，并把重试放在失败的那张图上。相关测试跑过了。", {
          thinking: ["先确认失败时是不是把 object URL 释放了。", "失败分支确实释放了预览，改成保留到重试成功或删除。"],
          tools: [
            { name: "Read", arg: "src/components/UploadGallery.tsx", status: "done" },
            { name: "Edit", arg: "src/components/UploadGallery.tsx", status: "done" },
            { name: "Bash", arg: "pnpm test -- upload", status: "passed", output: "3 passed" }
          ],
          files: [
            { path: "src/components/UploadGallery.tsx", line: 12 },
            { path: "tests/upload.test.ts", line: 5 }
          ]
        })
      ]
    }),
    "codex-review": initialEmployee("codex-review", "codex", "小审", "独立审查", "upload", now, {
      status: "waiting",
      messages: [
        message("agent", now - 260000, "第 1 版还有一个问题：点击重试时会把已经成功的图片一起重新上传。建议只处理失败的那一张。", {
          thinking: ["模拟了第二张图片的失败重试。", "请求日志里除了 image-2，还有一次 image-1 的重复上传。"],
          tools: [
            { name: "Read", arg: "src/components/UploadGallery.tsx", status: "done" },
            { name: "Browser", arg: "http://localhost:3000/publish", status: "done" }
          ],
          files: [{ path: "src/components/UploadGallery.tsx", line: 2 }],
          links: [{ url: "http://localhost:3000/publish", label: "上传页 · 本机" }]
        })
      ]
    }),
    "python-payments": initialEmployee("python-payments", "python", "小跑", "支付回归", "payments", now, {
      status: "ready",
      messages: [
        message("user", now - 610000, "跑一遍支付回归，重点看重复提交、取消支付和超时。", {}),
        message("agent", now - 540000, "支付回归完成：重复提交只生成一笔订单，取消后订单状态可恢复，超时返回明确错误。", {
          thinking: ["先读现有用例，再补一个取消后恢复的断言。"],
          tools: [
            { name: "Read", arg: "tests/payments/test_checkout.py", status: "done" },
            { name: "Bash", arg: "pytest tests/payments -q", status: "passed", output: "6 passed" }
          ],
          files: [{ path: "tests/payments/test_checkout.py", line: 18 }]
        })
      ]
    })
  };
  const notesEmployees = {
    "claude-notes": initialEmployee("claude-notes", "claude", "小记", "自动保存", "notes", now, {
      status: "waiting",
      messages: [
        message("user", now - 300000, "给编辑器加自动保存，断网时也别丢内容。", {}),
        message("agent", now - 240000, "自动保存已经接好。有一个需要你确认的问题：写到一半断网时，应该保留在本机后自动同步，还是提示失败让你手动重试？", {
          thinking: ["离线时本地草稿可以保留。", "恢复网络后的处理方式会影响保存状态文案。"],
          tools: [{ name: "Read", arg: "src/editor/useAutosave.ts", status: "done" }],
          files: [{ path: "src/editor/useAutosave.ts", line: 8 }]
        })
      ]
    })
  };
  return {
    activeProject: "shop", nextId: 1,
    projects: {
      shop: {
        id: "shop", name: "松果商城", root: "~/projects/pinecone-shop", branch: "feat/upload",
        activeTab: "upload", employees: shopEmployees,
        tabs: [
          { id: "upload", title: "上传体验", branch: "feat/upload", employeeIds: ["claude-upload", "codex-review"], active: "claude-upload" },
          { id: "payments", title: "支付回归", branch: "test/payments", employeeIds: ["python-payments"], active: "python-payments" }
        ]
      },
      notes: {
        id: "notes", name: "拾光笔记", root: "~/projects/daylight-notes", branch: "feat/autosave",
        activeTab: "notes", employees: notesEmployees,
        tabs: [{ id: "notes", title: "编辑器", branch: "feat/autosave", employeeIds: ["claude-notes"], active: "claude-notes" }]
      }
    }
  };
}
export const projectOf = state => state.projects[state.activeProject];
export const tabOf = state => projectOf(state).tabs.find(tab => tab.id === projectOf(state).activeTab);
export const employeeOf = (state, id) => Object.values(state.projects).flatMap(project => Object.values(project.employees)).find(emp => emp.id === id);
export const activeEmployee = state => projectOf(state).employees[tabOf(state).active];

function startRun(emp, text, now) {
  const steps = emp.kind === "python"
    ? ["读取相关测试与脚本", "运行 Python 检查", "整理回归结果"]
    : emp.kind === "codex"
      ? ["读取当前改动", "复现你描述的情况", "整理结论和位置"]
      : ["理解你的要求", "读取相关文件", "修改并运行验证", "整理结果"];
  emp.status = "working";
  emp.run = { start: now, end: now + 7200, steps, instruction: text, stage: 0 };
}
function replyFor(emp, run, now) {
  const instruction = run.instruction || "";
  const base = { at: now, thinking: ["根据刚才的要求检查当前实现。", "确认需要调整的位置。"], tools: [] };
  if (/审查|检查|问题/.test(instruction)) {
    return message("agent", now, "我检查了这一版，重试逻辑仍然会把成功的图片一起提交。位置在 UploadGallery.tsx 第 2 行，建议只重试当前失败项。", {
      ...base,
      tools: [{ name: "Read", arg: "src/components/UploadGallery.tsx", status: "done" }, { name: "Browser", arg: "http://localhost:3000/publish", status: "done" }],
      files: [{ path: "src/components/UploadGallery.tsx", line: 2 }],
      links: [{ url: "http://localhost:3000/publish", label: "上传页 · 本机" }]
    });
  }
  if (emp.kind === "python") {
    return message("agent", now, "运行完成，重复提交、取消恢复和超时三类检查都通过了。", {
      ...base,
      thinking: ["先读取支付用例，确认覆盖范围。", "补充取消后的状态断言，再运行整组测试。"],
      tools: [{ name: "Read", arg: "tests/payments/test_checkout.py", status: "done" }, { name: "Bash", arg: "pytest tests/payments -q", status: "passed", output: "6 passed" }],
      files: [{ path: "tests/payments/test_checkout.py", line: 18 }]
    });
  }
  return message("agent", now, "已经按你的要求调整完成，保留了失败图片，并把重试限定在失败的那一张。上传相关测试通过。", {
    ...base,
    thinking: ["先确认失败分支为什么释放预览。", "把预览保留到重试成功或用户删除为止。"],
    tools: [
      { name: "Read", arg: "src/components/UploadGallery.tsx", status: "done" },
      { name: "Edit", arg: "src/components/UploadGallery.tsx", status: "done" },
      { name: "Bash", arg: "pnpm test -- upload", status: "passed", output: "3 passed" }
    ],
    files: [{ path: "src/components/UploadGallery.tsx", line: 12 }, { path: "tests/upload.test.ts", line: 5 }]
  });
}
export function dispatch(current, action) {
  const state = structuredClone(current);
  if (action.type === "SWITCH_PROJECT") {
    if (!state.projects[action.projectId]) return state;
    state.activeProject = action.projectId;
    const project = state.projects[action.projectId];
    const tab = project.tabs.find(item => item.id === project.activeTab);
    project.employees[tab.active].unread = 0;
    return state;
  }
  if (action.type === "CREATE_PROJECT") {
    const id = `project-${state.nextId++}`;
    const tabId = `tab-${state.nextId++}`;
    state.projects[id] = {
      id, name: action.name?.trim() || "新的项目", root: action.root?.trim() || "~/projects/new-project", branch: action.branch?.trim() || "main",
      activeTab: tabId, employees: {}, tabs: [{ id: tabId, title: "开始", branch: action.branch?.trim() || "main", employeeIds: [], active: null }]
    };
    state.activeProject = id;
    return state;
  }
  const project = projectOf(state);
  if (action.type === "SWITCH_TAB") {
    if (!project.tabs.some(tab => tab.id === action.tabId)) return state;
    project.activeTab = action.tabId;
    const tab = tabOf(state);
    tab.active = action.employeeId || tab.active;
    if (project.employees[tab.active]) project.employees[tab.active].unread = 0;
    return state;
  }
  if (action.type === "FOCUS_EMPLOYEE") {
    const owner = Object.values(state.projects).find(p => p.employees[action.employeeId]);
    if (!owner) return state;
    const tab = owner.tabs.find(t => t.employeeIds.includes(action.employeeId));
    if (!tab) return state;
    state.activeProject = owner.id; owner.activeTab = tab.id; tab.active = action.employeeId;
    owner.employees[action.employeeId].unread = 0;
    return state;
  }
  const employee = project.employees[action.employeeId];
  if (action.type === "SET_DRAFT" && employee) { employee.draft = action.text; return state; }
  if (action.type === "SEND" && employee) {
    const text = String(action.text || "").trim();
    if (!text && !(action.attachments || []).length) return state;
    const now = action.now ?? Date.now();
    const msg = message("user", now, text, { attachments: action.attachments || [], via: action.via || null, mention: action.mention || null });
    if (employee.status === "working") {
      msg.queued = true;
      employee.messages.push(msg);
      employee.queue.push({ text, attachments: action.attachments || [], via: action.via || null, at: now, messageId: msg.id });
    } else { employee.messages.push(msg); startRun(employee, text, now); }
    employee.draft = "";
    return state;
  }
  if (action.type === "CREATE_EMPLOYEE") {
    const now = action.now ?? Date.now();
    const id = `emp-${state.nextId++}`;
    const kind = AGENTS[action.kind] ? action.kind : "claude";
    const name = (action.name || "").trim() || (kind === "claude" ? "小克" : kind === "codex" ? "小审" : "小跑");
    const tabId = action.placement === "new-tab" ? `tab-${state.nextId++}` : project.activeTab;
    const emp = initialEmployee(id, kind, name, (action.role || "").trim() || "新的工作", tabId, now, {
      status: "ready",
      messages: [message("system", now, `${name} 已加入 ${project.name}。可以开始安排工作，或在别的会话里 @${name}。`, { welcome: true })]
    });
    project.employees[id] = emp;
    if (action.placement === "new-tab") {
      project.tabs.push({ id: tabId, title: (action.title || "").trim() || "新的工作现场", branch: (action.branch || "").trim() || project.branch, employeeIds: [id], active: id });
      project.activeTab = tabId;
    } else {
      const tab = tabOf(state); tab.employeeIds.push(id); tab.active = id;
    }
    return state;
  }
  if (action.type === "CREATE_TAB") {
    const id = `tab-${state.nextId++}`;
    project.tabs.push({ id, title: (action.title || "").trim() || "新的工作现场", branch: (action.branch || "").trim() || project.branch, employeeIds: [], active: null });
    project.activeTab = id;
    return state;
  }
  return state;
}
export function tick(current, now) {
  const state = structuredClone(current);
  for (const project of Object.values(state.projects)) for (const emp of Object.values(project.employees)) {
    if (!emp.run) continue;
    emp.run.stage = Math.min(emp.run.steps.length - 1, Math.floor((now - emp.run.start) / ((emp.run.end - emp.run.start) / emp.run.steps.length)));
    if (now < emp.run.end) continue;
    const run = emp.run;
    emp.messages.push(replyFor(emp, run, emp.run.end));
    emp.run = null;
    if (emp.queue.length) {
      const next = emp.queue.shift();
      const queuedMessage = emp.messages.find(item => item.id === next.messageId);
      if (queuedMessage) queuedMessage.queued = false;
      startRun(emp, next.text, now);
    } else emp.status = "ready";
    const activeTab = project.tabs.find(tab => tab.id === project.activeTab);
    const isLooking = state.activeProject === project.id && activeTab?.active === emp.id;
    if (!isLooking && emp.status !== "working") emp.unread += 1;
  }
  return state;
}
