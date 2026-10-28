const RUN_DURATION = 8500;
const blankInspection = () => ({ open: false, version: null, view: "preview" });
const makeThread = (id, scenario, phase = "draft") => ({ id, scenario, phase, draft: "", messages: [], revisions: [], run: null, inspection: blankInspection(), context: null, queue: [] });

export function createWorkspace() {
  return {
    activeProject: "shop",
    projects: {
      shop: { id: "shop", activeThread: "upload", threads: [makeThread("upload", "upload")] },
      notes: { id: "notes", activeThread: "autosave", threads: [makeThread("autosave", "notes", "question")] }
    }
  };
}

export function getThread(state, projectId = state.activeProject) {
  const project = state.projects[projectId];
  return project.threads.find(thread => thread.id === project.activeThread);
}

function uploadFiles(fixed, previous = null) {
  const original = [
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
  ].join("\n");
  const changed = [
    "export function UploadGallery({ images }) {",
    fixed ? "  const retryOne = (id) => {" : "  const retry = () => uploadAll(images);",
    ...(fixed ? ["    const image = images.find((item) => item.id === id);", "    if (image?.status === \"error\") uploadImage(image);", "  };", ""] : [""]),
    "  return images.map((image) => (",
    "    <ImageCard",
    "      key={image.id}",
    "      src={image.previewUrl}",
    "      status={image.status}",
    fixed ? "      onRetry={() => retryOne(image.id)}" : "      onRetry={retry}",
    "    />",
    "  ));",
    "}"
  ].join("\n");
  const testBefore = previous?.files.find(file => file.name === "upload.test.ts")?.after || "";
  const tests = [
    'test("keeps the preview when an upload fails", async () => {',
    "  const image = await uploadWithFailure();",
    '  expect(image.status).toBe("error");',
    '  expect(image.previewUrl).toMatch(/^blob:/);',
    "});",
    ...(fixed ? ["", 'test("retries only the failed image", async () => {', "  await retryOne(failedImage.id);", "  expect(uploadImage).toHaveBeenCalledOnce();", "  expect(uploadImage).toHaveBeenCalledWith(failedImage);", "});"] : [])
  ].join("\n");
  return [
    { name: "UploadGallery.tsx", path: "src/components/UploadGallery.tsx", before: previous?.files[0]?.after || original, after: changed },
    { name: "upload.test.ts", path: "tests/upload.test.ts", before: testBefore, after: tests }
  ];
}

function makeRevision(thread) {
  const previous = thread.revisions.at(-1);
  const number = thread.revisions.length + 1;
  if (thread.scenario === "notes") {
    const lastInstruction = thread.messages.findLast(message => ["answer", "feedback", "request"].includes(message.kind))?.text || "";
    const manual = lastInstruction.includes("手动");
    return {
      number, scenario: "notes", title: manual ? "离线时保留草稿，恢复网络后手动重试" : "离线时保留草稿，联网后继续保存", checked: false, accepted: false,
      observation: null, savePolicy: manual ? "manual" : "automatic", verification: "自动保存与离线恢复：3 项演示检查通过",
      summary: ["停止输入 1 秒后自动保存", manual ? "离线时保留草稿，联网后提供手动重试" : "离线时保留草稿，恢复网络后自动保存", "编辑器明确显示保存状态"],
      files: [{ name: "useAutosave.ts", path: "src/editor/useAutosave.ts", before: previous?.files[0]?.after || "export const save = (note) => api.save(note);", after: manual ? 'export async function save(note) {\n  await drafts.put(note);\n  if (!navigator.onLine) return "retry-required";\n  await api.save(note);\n  await drafts.remove(note.id);\n  return "saved";\n}\n// Reconnect shows a retry action instead of sending automatically.' : 'export async function save(note) {\n  await drafts.put(note);\n  if (!navigator.onLine) return "offline";\n  await api.save(note);\n  await drafts.remove(note.id);\n  return "saved";\n}' }]
    };
  }
  const fixed = number > 1;
  return {
    number, scenario: "upload", title: fixed ? "重试只处理失败的图片" : "失败后保留图片，可以再次上传", retryScope: fixed ? "failed" : "all",
    checked: false, accepted: false, observation: null,
    verification: fixed ? "预览保留、单张重试：2 项演示检查通过" : "预览保留：1 项演示检查通过；单张重试待手动检查",
    summary: fixed ? ["重试只发出一次请求", "已经成功的图片保持原样", "补上单张重试的验证"] : ["失败图片保留本地预览", "增加重试入口", "需要检查重试是否影响其他图片"],
    files: uploadFiles(fixed, previous)
  };
}

function begin(thread, text, now, kind, context = null) {
  thread.messages.push({ kind, text, context, at: now });
  thread.phase = "running";
  thread.run = { start: now, finish: now + RUN_DURATION, stage: 0, nextVersion: thread.revisions.length + 1 };
  thread.draft = "";
  thread.context = null;
  thread.inspection.open = false;
}

export function simulateRetry(revision) {
  const duplicate = revision.retryScope === "all";
  return {
    action: "点击第二张图片的重试按钮", requests: duplicate ? ["image-1", "image-2"] : ["image-2"], duplicate,
    summary: duplicate ? "成功图片也被重新上传，共产生 2 次请求。" : "只上传失败图片，产生 1 次请求；成功图片没有变化。"
  };
}

export function dispatch(current, action) {
  const state = structuredClone(current);
  if (action.type === "SWITCH_PROJECT") {
    if (state.projects[action.projectId]) state.activeProject = action.projectId;
    return state;
  }
  const project = state.projects[state.activeProject];
  if (action.type === "NEW_THREAD") {
    const id = action.id;
    if (!id || project.threads.some(thread => thread.id === id)) return state;
    project.threads.push(makeThread(id, project.id === "notes" ? "notes" : "upload"));
    project.activeThread = id;
    return state;
  }
  if (action.type === "SWITCH_THREAD") {
    if (project.threads.some(thread => thread.id === action.threadId)) project.activeThread = action.threadId;
    return state;
  }
  const thread = getThread(state);
  const now = action.now ?? Date.now();
  switch (action.type) {
    case "SET_DRAFT": thread.draft = action.text; break;
    case "SET_CONTEXT": thread.context = action.context; break;
    case "SEND":
    case "FEEDBACK": {
      const text = action.text?.trim();
      if (!text) break;
      const revision = thread.revisions.find(item => item.number === thread.inspection.version) || thread.revisions.at(-1);
      const isFeedback = action.type === "FEEDBACK" || thread.revisions.length > 0;
      const context = isFeedback && revision ? { version: revision.number, observation: revision.observation, reference: thread.context } : thread.context;
      if (thread.phase === "running") {
        thread.queue.push({ text, kind: "feedback", context });
        thread.draft = ""; thread.context = null;
      } else begin(thread, text, now, isFeedback ? "feedback" : "request", context);
      break;
    }
    case "CANCEL_QUEUED": thread.queue.splice(action.index, 1); break;
    case "ANSWER":
      if (thread.phase === "question" && action.answer?.trim()) begin(thread, action.answer.trim(), now, "answer");
      break;
    case "INSPECT": {
      const revision = thread.revisions.find(item => item.number === action.version);
      if (revision) thread.inspection = { open: true, version: revision.number, view: action.view || "preview" };
      break;
    }
    case "CLOSE_INSPECTION": thread.inspection.open = false; break;
    case "SET_INSPECTION_VIEW":
      if (["preview", "diff"].includes(action.view)) thread.inspection.view = action.view;
      break;
    case "TRY_RETRY": {
      const revision = thread.revisions.find(item => item.number === thread.inspection.version);
      if (revision?.scenario === "upload") {
        revision.observation = simulateRetry(revision);
        revision.checked = !revision.observation.duplicate;
      }
      break;
    }
    case "TRY_OFFLINE": {
      const revision = thread.revisions.find(item => item.number === thread.inspection.version);
      if (revision?.scenario === "notes") {
        revision.observation = { action: "离线编辑后恢复网络", summary: "离线内容已保留，联网后完成保存。", duplicate: false };
        revision.checked = true;
      }
      break;
    }
    case "MARK_CHECKED": {
      const revision = thread.revisions.find(item => item.number === thread.inspection.version);
      if (revision && !revision.observation?.duplicate && thread.phase !== "running") revision.checked = true;
      break;
    }
    case "ACCEPT": {
      const latest = thread.revisions.at(-1);
      if (thread.phase === "review" && latest?.checked && thread.inspection.version === latest.number) {
        latest.accepted = true; thread.phase = "done"; thread.acceptedVersion = latest.number;
        thread.inspection.open = false;
      }
      break;
    }
    default: break;
  }
  return state;
}

export function advance(current, now) {
  const state = structuredClone(current);
  for (const project of Object.values(state.projects)) for (const thread of project.threads) {
    if (thread.phase !== "running" || !thread.run) continue;
    thread.run.stage = Math.min(3, Math.floor((now - thread.run.start) / 2200));
    if (now >= thread.run.finish) {
      const completedAt = thread.run.finish;
      const revision = makeRevision(thread);
      thread.revisions.push(revision);
      thread.phase = "review";
      thread.run = null;
      thread.messages.push({ kind: "result", version: revision.number, at: completedAt });
      if (thread.queue.length) {
        const queued = thread.queue.shift();
        begin(thread, queued.text, now, queued.kind, queued.context);
      }
    }
  }
  return state;
}
