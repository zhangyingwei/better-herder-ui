export const FILE_TREE = ["src", "src/components", "src/components/UploadGallery.tsx", "src/components/UploadCard.tsx", "src/hooks/useUpload.ts", "tests/upload.test.ts", "package.json", "README.md"];
const FILES = {
  "src/components/UploadGallery.tsx": `import { UploadCard } from "./UploadCard";
import { useUpload } from "../hooks/useUpload";

export function UploadGallery({ images }) {
  const { retry } = useUpload();
  const retryAll = () => retry(images);

  return images.map((image) => (
    <UploadCard
      key={image.id}
      src={image.previewUrl}
      status={image.status}
      onRetry={retryAll}
    />
  ));
}
`,
  "src/components/UploadCard.tsx": `export function UploadCard({ src, status, onRetry }) {
  return (
    <div className="upload-card" data-status={status}>
      <img src={src} alt="商品图片" />
      {status === "error" && (
        <button onClick={onRetry}>重试</button>
      )}
    </div>
  );
}
`,
  "src/hooks/useUpload.ts": `import { useState } from "react";

export function useUpload() {
  const [files, setFiles] = useState([]);

  async function retry(images) {
    await Promise.all(images.map((image) => upload(image)));
  }

  async function upload(file) {
    try {
      const result = await uploadImage(file.raw);
      updateFile(file.id, { status: "success", url: result.url });
    } catch {
      updateFile(file.id, { status: "error" });
    }
  }

  return { files, retry };
}
`,
  "tests/upload.test.ts": `import { expect, test } from "vitest";
import { uploadWithFailure } from "./helpers";

test("keeps preview after a failed upload", async () => {
  const image = await uploadWithFailure();
  expect(image.status).toBe("error");
  expect(image.previewUrl).toMatch(/^blob:/);
});
`,
  "package.json": `{
  "name": "pinecone-shop",
  "private": true,
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "test": "vitest run"
  },
  "dependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  }
}
`,
  "README.md": `# 松果商城

移动端商城演示项目。

## 开发

\`\`\`bash
pnpm install
pnpm dev
\`\`\`

## 检查

\`\`\`bash
pnpm test
\`\`\`
`
};
export function fileContent(path) { return FILES[path] || ""; }
export function createCursor(now = Date.now()) {
  return {
    files: structuredClone(FILES),
    tabs: [{ id: "tab-1", path: "src/components/UploadGallery.tsx", dirty: false }],
    activeTab: "tab-1", nextId: 2,
    patches: {
      p1: { id: "p1", path: "src/components/UploadGallery.tsx", before: FILES["src/components/UploadGallery.tsx"], after: `import { UploadCard } from "./UploadCard";
import { useUpload } from "../hooks/useUpload";

export function UploadGallery({ images }) {
  const { retryOne } = useUpload();

  return images.map((image) => (
    <UploadCard
      key={image.id}
      src={image.previewUrl}
      status={image.status}
      onRetry={() => retryOne(image)}
    />
  ));
}
`, accepted: false },
      p2: { id: "p2", path: "tests/upload.test.ts", before: FILES["tests/upload.test.ts"], after: `import { expect, test } from "vitest";
import { uploadWithFailure } from "./helpers";

test("keeps preview after a failed upload", async () => {
  const image = await uploadWithFailure();
  expect(image.status).toBe("error");
  expect(image.previewUrl).toMatch(/^blob:/);
});

test("retries only the failed image", async () => {
  await retryOne(failed.id);
  expect(uploadImage).toHaveBeenCalledOnce();
});
`, accepted: false }
    },
    chat: {
      mode: "Agent", model: "Claude Sonnet 4.5", draft: "", mentions: [], run: null,
      messages: [
        { id: "m1", role: "user", at: now - 180000, text: "修复上传失败后的重试：只重试失败的那张图片，已经成功的不要重复上传。" },
        { id: "m2", role: "assistant", at: now - 120000, text: "问题在 UploadGallery：重试调用了 retry(images)，会把整组图片重新提交。我把重试改成只处理当前失败项，并补一个单张重试的测试。", patchIds: ["p1", "p2"], thinking: ["检查上传组件和 hook 的重试路径", "确认失败图片保留了本地预览", "将重试范围从整组改为单张"], tools: [{ name: "Read", arg: "src/components/UploadGallery.tsx" }, { name: "Read", arg: "src/hooks/useUpload.ts" }, { name: "Edit", arg: "src/components/UploadGallery.tsx" }, { name: "Edit", arg: "tests/upload.test.ts" }] }
      ]
    },
    terminal: { lines: ["$ pnpm test -- upload", "", " ✓ tests/upload.test.ts (2 tests) 428ms", "", " Test Files  1 passed (1)", "      Tests  2 passed (2)"], history: [] }
  };
}
export const activeTabOf = state => state.tabs.find(tab => tab.id === state.activeTab);
export function dispatch(current, action) {
  const state = structuredClone(current);
  const now = action.now ?? Date.now();
  switch (action.type) {
    case "OPEN_FILE": {
      const existing = state.tabs.find(tab => tab.path === action.path && !tab.patchId);
      if (existing) state.activeTab = existing.id;
      else {
        const id = `tab-${state.nextId++}`;
        state.tabs.push({ id, path: action.path, dirty: false });
        state.activeTab = id;
      }
      break;
    }
    case "OPEN_PATCH": {
      const patch = state.patches[action.patchId];
      if (!patch) break;
      const id = `diff-${patch.id}`;
      if (!state.tabs.some(tab => tab.id === id)) state.tabs.push({ id, path: patch.path, patchId: patch.id, dirty: false });
      state.activeTab = id;
      break;
    }
    case "CLOSE_TAB": {
      const index = state.tabs.findIndex(tab => tab.id === action.tabId);
      if (index < 0) break;
      state.tabs.splice(index, 1);
      if (state.activeTab === action.tabId) state.activeTab = state.tabs[Math.max(0, index - 1)]?.id || null;
      break;
    }
    case "SET_ACTIVE":
      if (state.tabs.some(tab => tab.id === action.tabId)) state.activeTab = action.tabId;
      break;
    case "ACCEPT_PATCH": {
      const patch = state.patches[action.patchId];
      if (!patch) break;
      state.files[patch.path] = patch.after;
      patch.accepted = true;
      const fileTab = state.tabs.find(tab => tab.path === patch.path && !tab.patchId);
      if (fileTab) fileTab.dirty = true;
      state.tabs = state.tabs.filter(tab => tab.id !== `diff-${patch.id}`);
      if (state.activeTab === `diff-${patch.id}`) state.activeTab = fileTab?.id || state.tabs[0]?.id || null;
      break;
    }
    case "ACCEPT_ALL":
      for (const patch of Object.values(state.patches)) {
        if (patch.accepted) continue;
        state.files[patch.path] = patch.after;
        patch.accepted = true;
        const fileTab = state.tabs.find(tab => tab.path === patch.path && !tab.patchId);
        if (!fileTab) state.tabs.push({ id: `tab-${state.nextId++}`, path: patch.path, dirty: true });
        else fileTab.dirty = true;
        state.tabs = state.tabs.filter(tab => tab.id !== `diff-${patch.id}`);
      }
      if (!state.tabs.some(tab => tab.id === state.activeTab)) state.activeTab = state.tabs.at(-1)?.id || null;
      break;
    case "REJECT_PATCH":
      state.tabs = state.tabs.filter(tab => tab.id !== `diff-${action.patchId}`);
      if (!state.tabs.some(tab => tab.id === state.activeTab)) state.activeTab = state.tabs[0]?.id || null;
      break;
    case "SET_DRAFT": state.chat.draft = action.text; break;
    case "SET_MODE": state.chat.mode = action.mode; break;
    case "SET_MODEL": state.chat.model = action.model; break;
    case "ADD_MENTION":
      if (!state.chat.mentions.includes(action.path)) state.chat.mentions.push(action.path);
      break;
    case "REMOVE_MENTION": state.chat.mentions = state.chat.mentions.filter(path => path !== action.path); break;
    case "SEND_CHAT": {
      const text = action.text?.trim();
      if (!text) break;
      state.chat.messages.push({ id: `m-${state.nextId++}`, role: "user", at: now, text, mentions: state.chat.mentions });
      state.chat.draft = ""; state.chat.mentions = [];
      const steps = ["读取相关文件", "确定修改位置", "生成改动"];
      state.chat.run = { start: now, end: now + 5200, steps, stage: 0 };
      break;
    }
    case "TERMINAL": {
      const command = action.command?.trim();
      if (!command) break;
      state.terminal.history.push(command);
      if (command === "clear") { state.terminal.lines = []; break; }
      state.terminal.lines.push(`$ ${command}`);
      if (command === "git status") state.terminal.lines.push("On branch feat/upload-retry", " M src/components/UploadGallery.tsx", " M tests/upload.test.ts");
      else if (command.startsWith("pnpm test") || command.startsWith("npm test")) state.terminal.lines.push("", " ✓ tests/upload.test.ts (2 tests) 512ms", "", " Test Files  1 passed (1)", "      Tests  2 passed (2)");
      else if (command === "ls") state.terminal.lines.push("src  tests  package.json  README.md");
      else if (command === "help") state.terminal.lines.push("可用命令：git status / pnpm test / ls / clear");
      else state.terminal.lines.push(`zsh: 演示终端，未执行命令：${command}`);
      break;
    }
    case "INLINE_EDIT": {
      const path = action.path;
      if (!path) break;
      const before = state.files[path];
      if (before == null) break;
      const id = `p-${state.nextId++}`;
      state.patches[id] = { id, path, before, after: `// Cursor inline edit: ${action.instruction}\n${before}`, accepted: false };
      state.tabs.push({ id: `diff-${id}`, path, patchId: id, dirty: false });
      state.activeTab = `diff-${id}`;
      break;
    }
    default: break;
  }
  return state;
}
export function tick(current, now) {
  const state = structuredClone(current);
  if (!state.chat.run) return state;
  const run = state.chat.run;
  run.stage = Math.min(run.steps.length - 1, Math.floor((now - run.start) / ((run.end - run.start) / run.steps.length)));
  if (now < run.end) return state;
  state.chat.messages.push({ id: `m-${state.nextId++}`, role: "assistant", at: now, text: "已经处理完这处修改。检查一下 diff，确认后可以应用到工作区。", thinking: ["查看了当前打开的文件和上下文", "确认改动只影响目标逻辑"], tools: [{ name: "Read", arg: "src/components/UploadGallery.tsx" }, { name: "Edit", arg: "src/components/UploadGallery.tsx" }] });
  state.chat.run = null;
  return state;
}
