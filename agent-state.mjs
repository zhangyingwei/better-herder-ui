const tool = (name, file) => ({ type: "tool", name, file });
const think = seconds => ({ type: "thinking", seconds });
const text = value => ({ type: "text", text: value });
const files = list => ({ type: "files", files: list });
const task = (id, title, time, summary, extra = {}) => ({ id, title, time, summary, status: "done", messages: [], preview: id, ...extra });

export function createAgentState(now = Date.now()) {
  return {
    activeTask: "landing", nextId: 1, modeMenu: false, modelMenu: false, reasoningMenu: false, runs: [],
    projects: [
      { id: "acme", name: "Acme Labs 官网", path: "~/projects/acme-site" },
      { id: "pinecone", name: "松果商城", path: "~/projects/pinecone-shop" },
      { id: "research", name: "研究实验", path: "~/projects/research" }
    ],
    composer: { mode: "Agent", model: "GPT-5.4", reasoning: "High", draft: "" },
    tasks: [
      task("landing", "构建落地页", "now", "完成。字体会在 head 中预加载…", { projectId: "acme",
        agents: [
          { id: "claude", name: "Claude Code", status: "done", subagents: [
            { id: "reviewer", name: "Reviewer", status: "done", messages: [
              { id: "rv1", role: "user", at: now - 80000, text: "检查落地页的响应式和可访问性。" },
              { id: "rv2", role: "assistant", at: now - 60000, blocks: [
                tool("读取", "app/page.tsx"),
                think(4),
                text("移动端 375px 下标题没有溢出；按钮对比度 4.6:1，已达到 AA。")
              ] }
            ] },
            { id: "test-writer", name: "Test writer", status: "queued", messages: [
              { id: "tw1", role: "user", at: now - 50000, text: "为上传组件补两个边界用例。" },
              { id: "tw2", role: "assistant", at: now - 40000, blocks: [
                tool("读取", "tests/upload.test.ts"),
                think(3),
                text("用例已经补好，等待主 Agent 合并。")
              ] }
            ] }
          ] },
          { id: "codex", name: "Codex", status: "idle", subagents: [
            { id: "browser-qa", name: "Browser QA", status: "queued", messages: [
              { id: "bq1", role: "user", at: now - 30000, text: "检查 375 × 812 视口。" },
              { id: "bq2", role: "assistant", at: now - 20000, blocks: [
                tool("打开", "http://localhost:3000"),
                think(2),
                text("首屏没有横向滚动，字体在 100% 缩放下可读。")
              ] }
            ] }
          ], messages: [
            { id: "cu1", role: "user", at: now - 180000, text: "检查移动端的字号和间距。" },
            { id: "ca1", role: "assistant", at: now - 150000, blocks: [
              tool("读取", "app/globals.css"),
              think(3),
              text("移动端标题和正文的字号已经检查，没有溢出。建议把首屏段落的行高从 1.8 调到 1.75。"),
              files([{ path: "app/globals.css", add: 4, del: 2 }])
            ] }
          ] },
          { id: "python", name: "Python", status: "idle", subagents: [], messages: [
            { id: "pu1", role: "user", at: now - 120000, text: "跑一次 Lighthouse。" },
            { id: "pa1", role: "assistant", at: now - 100000, blocks: [
              tool("运行", "lighthouse --mobile"),
              think(4),
              text("Lighthouse 完成：性能 96，可访问性 100，最佳实践 100，SEO 100。")
            ] }
          ] }
        ],
        messages: [
          { id: "u1", role: "user", at: now - 200000, text: "根据附加文档制作一个介绍我们业务的落地页" },
          { id: "a1", role: "assistant", at: now - 120000, blocks: [
            tool("读取", "about-acme.md"),
            tool("读取", "brand-guidelines.pdf"),
            think(6),
            text("我会创建一个极简、以衬线字体为主的落地页，契合你的品牌调性。"),
            files([{ path: "app/page.tsx", add: 52, del: 0 }, { path: "app/globals.css", add: 18, del: 0 }]),
            text("完成。字体会在 head 中预加载，关键 CSS 已内联，我还添加了 color-scheme meta 标签，这样深色模式就能立即渲染而不会闪烁。首次绘制时间为 280ms。")
          ] }
        ]
      }),
      task("mission", "规划 Mission Control", "now", "已在 `feature-prd.md` 中记录下一版范围", {
        stats: [{ add: 20, del: 3 }], projectId: "acme",
        messages: [
          { id: "u2", role: "user", at: now - 90000, text: "规划 Mission Control 的下一个版本。" },
          { id: "a2", role: "assistant", at: now - 60000, blocks: [
            tool("读取", "docs/mission-control.md"),
            think(4),
            text("我把下一版拆成三块：任务优先级、自动重试和可视化时间线。三项都写进了 feature-prd.md，并标注了验收条件。"),
            files([{ path: "docs/feature-prd.md", add: 20, del: 3 }])
          ] }
        ]
      }),
      task("mnist", "PyTorch MNIST 实验", "10m", "PyTorch MNIST 实验", { projectId: "research",
        messages: [
          { id: "u3", role: "user", at: now - 600000, text: "跑一下 MNIST，把准确率记下来。" },
          { id: "a3", role: "assistant", at: now - 580000, blocks: [
            tool("读取", "experiments/mnist.py"),
            think(5),
            text("训练完成，测试集准确率 98.7%，比上一组实验高 0.4 个百分点。日志和权重已经保存。"),
            files([{ path: "experiments/mnist.py", add: 6, del: 1 }])
          ] }
        ]
      }),
      task("dashboard", "为仪表盘设置 Cursor 规则", "30m", "为仪表盘设置 Cursor 规则", { projectId: "pinecone",
        messages: [
          { id: "u4", role: "user", at: now - 1800000, text: "给仪表盘项目加一份 Cursor 规则，约束组件和样式。" },
          { id: "a4", role: "assistant", at: now - 1750000, blocks: [
            tool("读取", "AGENTS.md"),
            think(3),
            text("规则已经补上：组件只从 `components/ui` 引入，颜色使用语义 token，禁止在页面里写死十六进制颜色。"),
            files([{ path: ".cursor/rules", add: 14, del: 0 }])
          ] }
        ]
      }),
      task("bio", "生物信息学工具", "45m", "生物信息学工具", { projectId: "research",
        stats: [{ add: 135, del: 21 }],
        messages: [
          { id: "u5", role: "user", at: now - 2700000, text: "整理序列比对工具，把重复实现合并。" },
          { id: "a5", role: "assistant", at: now - 2600000, blocks: [
            tool("读取", "tools/align.py"),
            think(7),
            text("合并了三个重复的比对实现，保留了 Gotoh 的 gap 罚分逻辑，并补了针对空位的测试。"),
            files([{ path: "tools/align.py", add: 135, del: 21 }])
          ] }
        ]
      })
    ]
  };
}
export const activeTaskOf = state => state.tasks.find(task => task.id === state.activeTask);
export const agentOf = (task, agentId) => task?.agents?.find(agent => agent.id === agentId) || null;
export const subagentOf = (agent, subagentId) => agent?.subagents?.find(subagent => subagent.id === subagentId) || null;
const messagesOf = (task, agentId) => agentOf(task, agentId)?.messages || task.messages;
export function projectGroups(state) {
  const active = activeTaskOf(state);
  return state.projects.map(project => ({ ...project, active: active?.projectId === project.id, tasks: state.tasks.filter(task => task.projectId === project.id) }));
}
export const activePreview = (state) => activeTaskOf(state).preview;
export function dispatch(current, action) {
  const state = structuredClone(current);
  const task = activeTaskOf(state);
  const now = action.now ?? Date.now();
  switch (action.type) {
    case "SWITCH_TASK":
      if (state.tasks.some(item => item.id === action.id)) { state.activeTask = action.id; state.modeMenu = false; state.modelMenu = false; state.reasoningMenu = false; }
      break;
    case "CREATE_TASK": {
      const source = activeTaskOf(state);
      const id = `task-${state.nextId++}`;
      state.tasks.unshift({ id, title: "New thread", time: "now", summary: "", status: "done", messages: [], preview: source?.preview || "landing", projectId: action.projectId || source?.projectId || "acme", stats: [] });
      state.activeTask = id;
      state.composer.draft = "";
      break;
    }
    case "CREATE_PROJECT": {
      const name = action.name?.trim() || "未命名项目";
      const id = `project-${state.nextId++}`;
      const taskId = `task-${state.nextId++}`;
      state.projects.push({ id, name, path: action.path?.trim() || "~/projects/untitled" });
      state.tasks.unshift({ id: taskId, title: "New thread", time: "now", summary: "", status: "done", messages: [], preview: "landing", projectId: id, stats: [] });
      state.activeTask = taskId;
      state.composer.draft = "";
      break;
    }
    case "CLOSE_PROJECT": {
      if (state.projects.length <= 1 || !state.projects.some(project => project.id === action.projectId)) break;
      const removedTaskIds = new Set(state.tasks.filter(task => task.projectId === action.projectId).map(task => task.id));
      state.projects = state.projects.filter(project => project.id !== action.projectId);
      state.tasks = state.tasks.filter(task => task.projectId !== action.projectId);
      if (removedTaskIds.has(state.activeTask)) {
        const nextProject = state.projects[0];
        state.activeTask = state.tasks.find(task => task.projectId === nextProject?.id)?.id || state.tasks[0]?.id;
        state.composer.draft = "";
      }
      if (state.runs) state.runs = state.runs.filter(run => !removedTaskIds.has(run.taskId));
      break;
    }
    case "SET_DRAFT": state.composer.draft = action.text; break;
    case "SET_TASK_PROJECT": task.projectId = action.projectId; break;
    case "SET_MODE": state.composer.mode = action.mode; state.modeMenu = false; break;
    case "SET_MODEL": state.composer.model = action.model; state.modelMenu = false; break;
    case "SET_REASONING": state.composer.reasoning = action.reasoning; state.reasoningMenu = false; break;
    case "TOGGLE_REASONING_MENU": state.reasoningMenu = !state.reasoningMenu; state.modeMenu = false; state.modelMenu = false; break;
    case "TOGGLE_MODE_MENU": state.modeMenu = !state.modeMenu; state.modelMenu = false; state.reasoningMenu = false; break;
    case "TOGGLE_MODEL_MENU": state.modelMenu = !state.modelMenu; state.modeMenu = false; state.reasoningMenu = false; break;
    case "CLOSE_MENUS": state.modeMenu = false; state.modelMenu = false; state.reasoningMenu = false; break;
    case "SEND": {
      const value = action.text?.trim();
      if (!value) break;
      const agent = agentOf(task, action.agentId);
      const subagent = subagentOf(agent, action.subagentId);
      const messages = subagent?.messages || messagesOf(task, action.agentId);
      messages.push({ id: `m-${state.nextId++}`, role: "user", at: now, text: value });
      if (task.title === "New thread") task.title = value.trim().slice(0, 40);
      task.time = "now"; task.summary = value.slice(0, 42);
      if (subagent) subagent.status = "running";
      if (agent) agent.status = "running";
      state.composer.draft = "";
      state.runs.push({ taskId: task.id, agentId: agent?.id || null, subagentId: subagent?.id || null, start: now, end: now + 5600, stage: 0, steps: ["读取当前页面与上下文", "规划修改", "更新 app/page.tsx", "整理结果"] });
      break;
    }
    case "ACCEPT_FILE": {
      const block = task.messages.flatMap(message => message.blocks || []).find(block => block.type === "files" && block.files.some(file => file.path === action.path));
      const file = block?.files.find(item => item.path === action.path);
      if (file) { file.applied = true; task.summary = `已应用 ${action.path}`; }
      break;
    }
    default: break;
  }
  return state;
}
export function tick(current, now) {
  const state = structuredClone(current);
  if (!state.runs?.length) return state;
  const finished = [];
  for (const run of state.runs) {
    run.stage = Math.min(run.steps.length - 1, Math.floor((now - run.start) / ((run.end - run.start) / run.steps.length)));
    if (now >= run.end) finished.push(run);
  }
  for (const run of finished) {
    const task = state.tasks.find(item => item.id === run.taskId);
    if (task) {
      const agent = agentOf(task, run.agentId);
      const subagent = subagentOf(agent, run.subagentId);
      const messages = subagent?.messages || messagesOf(task, run.agentId);
      messages.push({ id: `m-${state.nextId++}`, role: "assistant", at: now, blocks: [
        tool("读取", "app/page.tsx"),
        think(3),
        text("已经按你的要求更新了页面，关键样式和内容一起改好了。可以在右侧预览，或打开改动文件检查。"),
        files([{ path: "app/page.tsx", add: 8, del: 2 }])
      ] });
      if (subagent) subagent.status = "done";
      if (agent) agent.status = "done";
      task.time = "now"; task.summary = "完成。页面已更新，可在右侧预览。";
    }
  }
  state.runs = state.runs.filter(run => !finished.includes(run));
  return state;
}
export const activeRuns = state => state.runs || [];
export const runningTaskIds = state => new Set(activeRuns(state).map(run => run.taskId));
export const DIFFS = {
  "app/page.tsx": [
    ["context", 1, 1, 'import "./globals.css";'],
    ["context", 2, 2, 'export default function Page() {'],
    ["removed", 3, "", "  return <main className=\"page\">"],
    ["added", "", 3, "  return <main className=\"landing\">"],
    ["context", 4, 4, "    <header>Acme Labs</header>"],
    ["added", "", 5, "    <section className=\"intro\">"],
    ["added", "", 6, "      Software creation is changing."],
    ["added", "", 7, "    </section>"],
    ["removed", 5, "", "  </main>"],
    ["added", "", 8, "  </main>"]
  ],
  "app/globals.css": [
    ["context", 1, 1, "body {"],
    ["added", "", 2, "  color-scheme: light dark;"],
    ["context", 2, 3, "  font-family: Georgia, serif;"],
    ["added", "", 4, "  line-height: 1.7;"],
    ["context", 3, 5, "}"]
  ]
};
