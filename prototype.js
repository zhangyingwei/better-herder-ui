(() => {
  "use strict";

  const paths = {
    brand: '<path d="M5 4v16M5 12h7a4 4 0 0 0 0-8H5m0 8h8a4 4 0 0 1 0 8H5"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/>',
    "chevron-down": '<path d="m7 10 5 5 5-5"/>',
    "chevron-right": '<path d="m9 6 6 6-6 6"/>',
    box: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 5v9l9 5 9-5V8M12 13v9M7 5.8l10 5.4"/>',
    book: '<path d="M4 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-2H4V4Zm9 3a3 3 0 0 1 3-3h5v15h-4a4 4 0 0 0-4 2"/>',
    server: '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01M11 6.5h6M11 17.5h6"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>',
    moon: '<path d="M20.8 13a9 9 0 0 1-9.8-9.8A9 9 0 1 0 20.8 13Z"/>',
    branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 7v10M18 7a8 8 0 0 1-8 8H6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    layout: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M10 3v18M10 9h11"/>',
    diff: '<path d="M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3M8 8h8M12 4v8M8 17h8"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3V7Z"/>',
    play: '<rect x="3" y="4" width="18" height="15" rx="2"/><path d="m10 8 6 4-6 4V8ZM8 22h8"/>',
    history: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7M12 7v5l3 2"/>',
    terminal: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3M12 15h5"/>',
    message: '<path d="M21 11a8 8 0 0 1-8 8H7l-5 3 2-6a8 8 0 0 1 0-9 9 9 0 0 1 17 4Z"/><path d="M8 10h8M8 14h5"/>',
    spark: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z"/>',
    at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v6a3 3 0 0 0 6 0v-2a10 10 0 1 0-4 8"/>',
    "arrow-up": '<path d="m6 11 6-6 6 6M12 5v14"/>',
    "arrow-left": '<path d="m10 5-7 7 7 7M3 12h18"/>',
    "arrow-right": '<path d="m14 5 7 7-7 7M3 12h18"/>',
    lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
    expand: '<path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5"/>',
    x: '<path d="m6 6 12 12M18 6 6 18"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    file: '<path d="M13 3H5v18h14V9l-6-6ZM13 3v6h6M8 13h8M8 17h6"/>',
    code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 20"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m21 15-5-5L5 21"/>',
    phone: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4M10 5h4"/>',
    desktop: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 22h8M12 17v5"/>',
    refresh: '<path d="M20 8a9 9 0 0 0-15-3L2 8m0-6v6h6M4 16a9 9 0 0 0 15 3l3-3m0 6v-6h-6"/>',
    external: '<path d="M14 3h7v7M21 3 10 14M10 3H4a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-6"/>',
    search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
    battery: '<rect x="2" y="7" width="17" height="10" rx="2"/><path d="M22 10v4M5 10h11v4H5z"/>',
    wifi: '<path d="M3 8a14 14 0 0 1 18 0M6 12a9 9 0 0 1 12 0M9 16a4 4 0 0 1 6 0M12 20h.01"/>',
    bag: '<path d="M4 7h16v14H4V7ZM8 7V5a4 4 0 0 1 8 0v2"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a18 18 0 0 1 0 18 18 18 0 0 1 0-18Z"/>',
    circle: '<circle cx="12" cy="12" r="8"/>',
    download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6"/>',
    command: '<path d="M8 8h8v8H8zM8 8H5a3 3 0 1 1 3-3v3Zm8 0V5a3 3 0 1 1 3 3h-3Zm0 8h3a3 3 0 1 1-3 3v-3Zm-8 0v3a3 3 0 1 1-3-3h3Z"/>',
    dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'
  };
  const icon = (name, size = 15) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.file}</svg>`;
  const $ = (id) => document.getElementById(id);
  const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  const hydrateIcons = (root = document) => root.querySelectorAll("[data-icon]").forEach((node) => { node.innerHTML = icon(node.dataset.icon, node.closest(".brand-mark") ? 18 : 15); });
  const storage = {
    get(key, fallback) { try { const item = localStorage.getItem(`better-herdr-prototype:${key}`); return item === null ? fallback : JSON.parse(item); } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(`better-herdr-prototype:${key}`, JSON.stringify(value)); } catch { /* 浏览器禁用存储时，原型继续使用内存状态。 */ } }
  };
  const rememberedTheme = storage.get("theme", null);
  if (rememberedTheme === "light" || rememberedTheme === "dark") document.documentElement.dataset.theme = rememberedTheme;

  function makeProductPhoto(variant) {
    const canvas = document.createElement("canvas");
    canvas.width = 600; canvas.height = 600;
    const ctx = canvas.getContext("2d");
    const backgrounds = [["#d8d3e5", "#eeebf4"], ["#e5ddd0", "#f3eee6"], ["#cedbd3", "#e7eee8"]];
    const colors = backgrounds[variant % 3];
    const ground = ctx.createLinearGradient(0, 0, 600, 600);
    ground.addColorStop(0, colors[1]); ground.addColorStop(1, colors[0]);
    ctx.fillStyle = ground; ctx.fillRect(0, 0, 600, 600);
    ctx.fillStyle = colors[0]; ctx.beginPath(); ctx.moveTo(0, 480); ctx.lineTo(600, 330); ctx.lineTo(600, 600); ctx.lineTo(0, 600); ctx.fill();
    ctx.save(); ctx.translate(300, 320); ctx.rotate(variant === 1 ? -.2 : .12);
    ctx.shadowColor = "#625a4938"; ctx.shadowBlur = 27; ctx.shadowOffsetX = 24; ctx.shadowOffsetY = 33;
    ctx.fillStyle = "#f7f3e9";
    ctx.beginPath(); ctx.ellipse(7, 125, 112, 27, 0, 0, Math.PI * 2); ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.lineWidth = 28; ctx.strokeStyle = "#f1ede1";
    ctx.beginPath(); ctx.ellipse(108, 4, 55, 63, .06, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = "#d7d0c4"; ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(110, 4, 44, 49, 0, 0, Math.PI * 2); ctx.stroke();
    const mug = ctx.createLinearGradient(-106, 0, 106, 0);
    mug.addColorStop(0, "#e1d9cb"); mug.addColorStop(.34, "#fbf8ef"); mug.addColorStop(.72, "#f3eee3"); mug.addColorStop(1, "#ded5c7");
    ctx.fillStyle = mug; ctx.beginPath(); ctx.moveTo(-105, -90); ctx.bezierCurveTo(-104, -5, -97, 105, -82, 121); ctx.bezierCurveTo(-35, 154, 48, 152, 88, 120); ctx.bezierCurveTo(105, 94, 110, -3, 110, -90); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#faf6ec"; ctx.beginPath(); ctx.ellipse(2, -90, 108, 36, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#d3c4ae"; ctx.beginPath(); ctx.ellipse(2, -91, 93, 26, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = variant === 2 ? "#a1ac8c" : "#8d6751"; ctx.beginPath(); ctx.ellipse(2, -85, 87, 20, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#ffffff55"; ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(-9, -88, 55, 10, -.03, .2, 2.9); ctx.stroke();
    ctx.fillStyle = "#928475"; ctx.font = "500 12px sans-serif"; ctx.textAlign = "center"; ctx.fillText("P I N E C O N E", 0, 38);
    ctx.restore();
    ctx.save(); ctx.translate(variant === 2 ? 105 : 475, 470); ctx.rotate(-.4);
    ctx.fillStyle = "#b4bd9c"; ctx.beginPath(); ctx.ellipse(0, 0, 45, 12, -.4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#9ca986"; ctx.beginPath(); ctx.ellipse(25, -25, 35, 10, -1, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#929d7c"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(-35, 38); ctx.lineTo(40, -50); ctx.stroke(); ctx.restore();
    return canvas.toDataURL("image/png");
  }
  const photos = [0, 1, 2].map(makeProductPhoto);
  function makeScreenshot() {
    const canvas = document.createElement("canvas"); canvas.width = 390; canvas.height = 650;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 390, 650);
    ctx.fillStyle = "#263149"; ctx.font = "600 17px sans-serif"; ctx.fillText("9:41", 23, 30);
    ctx.font = "600 17px sans-serif"; ctx.fillText("PINECONE / 松果", 23, 81);
    ctx.fillStyle = "#e6eaf1"; ctx.fillRect(0, 104, 390, 1);
    ctx.fillStyle = "#798397"; ctx.font = "11px sans-serif"; ctx.fillText("A LITTLE MORE EVERYDAY", 23, 147);
    ctx.fillStyle = "#263149"; ctx.font = "600 30px sans-serif"; ctx.fillText("分享一件好物", 23, 193);
    ctx.fillStyle = "#798397"; ctx.font = "13px sans-serif"; ctx.fillText("给日常一点小小的美好。", 23, 221);
    ctx.fillStyle = "#263149"; ctx.font = "14px sans-serif"; ctx.fillText("商品图片", 23, 268);
    ctx.fillStyle = "#eae7f2"; ctx.fillRect(23, 284, 106, 106); ctx.fillRect(142, 284, 106, 106);
    ctx.fillStyle = "#ebeef3"; ctx.fillRect(261, 284, 106, 106);
    ctx.strokeStyle = "#c75b68"; ctx.lineWidth = 2; ctx.strokeRect(141, 283, 108, 108);
    ctx.fillStyle = "#c75b68"; ctx.font = "12px sans-serif"; ctx.fillText("上传失败", 170, 342);
    ctx.fillStyle = "#798397"; ctx.font = "12px sans-serif"; ctx.fillText("上传失败后图片消失，也无法重试", 23, 428);
    ctx.fillStyle = "#263149"; ctx.font = "14px sans-serif"; ctx.fillText("商品名称", 23, 477);
    ctx.fillStyle = "#f3f5f9"; ctx.fillRect(23, 491, 344, 43);
    ctx.fillStyle = "#798397"; ctx.font = "13px sans-serif"; ctx.fillText("陶瓷随行杯", 37, 518);
    ctx.fillStyle = "#263149"; ctx.fillRect(23, 570, 344, 43);
    ctx.fillStyle = "#ffffff"; ctx.font = "14px sans-serif"; ctx.fillText("保存并继续", 153, 596);
    return canvas.toDataURL("image/png");
  }
  const screenshot = makeScreenshot();

  const uploaderCode = [
    'import { useUpload } from "./useUpload";',
    'import { ImagePreview } from "./ImagePreview";',
    '',
    'export function Uploader() {',
    '  const { files, addFiles, retry } = useUpload();',
    '',
    '  return (',
    '    <div className="upload-gallery">',
    '      {files.map((file) => (',
    '        <ImagePreview',
    '          key={file.id}',
    '          src={file.previewUrl}',
    '          status={file.status}',
    '          onRetry={() => retry(file.id)}',
    '        />',
    '      ))}',
    '      <AddImageButton onSelect={addFiles} />',
    '    </div>',
    '  );',
    '}'
  ];
  const uploadHook = [
    'import { useState } from "react";',
    '',
    'export function useUpload() {',
    '  const [files, setFiles] = useState([]);',
    '',
    '  async function upload(file) {',
    '    updateFile(file.id, { status: "uploading" });',
    '    try {',
    '      const result = await uploadImage(file.raw);',
    '      updateFile(file.id, {',
    '        status: "success",',
    '        url: result.url,',
    '      });',
    '    } catch {',
    '      updateFile(file.id, { status: "error" });',
    '      // Keep the local preview for a retry.',
    '    }',
    '  }',
    '',
    '  const retry = (id) => {',
    '    const file = files.find((item) => item.id === id);',
    '    if (file) return upload(file);',
    '  };',
    '',
    '  return { files, addFiles, retry };',
    '}'
  ];
  const testCode = [
    'import { expect, test } from "vitest";',
    'import { renderHook } from "@testing-library/react";',
    '',
    'test("keeps a preview after upload failure", async () => {',
    '  const { result } = renderHook(() => useUpload());',
    '  await result.current.addFiles([mockImage]);',
    '',
    '  expect(result.current.files[0].status).toBe("error");',
    '  expect(result.current.files[0].previewUrl)',
    '    .toMatch(/^blob:/);',
    '});',
    '',
    'test("retries only the selected image", async () => {',
    '  await upload.retry("image-2");',
    '  expect(uploadImage).toHaveBeenCalledTimes(1);',
    '});'
  ];
  const diffUploader = [
    ["context", 8, 8, '    <div className="upload-gallery">'],
    ["context", 9, 9, '      {files.map((file) => ('],
    ["context", 10, 10, '        <ImagePreview'],
    ["context", 11, 11, '          key={file.id}'],
    ["removed", 12, "", '          src={file.url}'],
    ["added", "", 12, '          src={file.previewUrl}'],
    ["added", "", 13, '          status={file.status}'],
    ["added", "", 14, '          onRetry={() => retry(file.id)}'],
    ["context", 13, 15, '        />'],
    ["context", 14, 16, '      ))}'],
    ["context", 15, 17, '      <AddImageButton onSelect={addFiles} />'],
    ["context", 16, 18, '    </div>']
  ];
  const diffHook = [
    ["context", 11, 11, '        status: "success",'],
    ["context", 12, 12, '        url: result.url,'],
    ["context", 13, 13, '      });'],
    ["context", 14, 14, '    } catch {'],
    ["removed", 15, "", '      removeFile(file.id);'],
    ["added", "", 15, '      updateFile(file.id, { status: "error" });'],
    ["added", "", 16, '      // Keep the local preview for a retry.'],
    ["context", 16, 17, '    }'],
    ["context", 17, 18, '  }'],
    ["added", "", 19, ''],
    ["added", "", 20, '  const retry = (id) => {'],
    ["added", "", 21, '    const file = files.find((item) => item.id === id);'],
    ["added", "", 22, '    if (file) return upload(file);'],
    ["added", "", 23, '  };']
  ];
  const projects = {
    shop: {
      id: "shop", name: "松果商城", desc: "让好东西，被看见。", icon: "box", path: "~/projects/pinecone-shop", branch: "feat/upload-experience", state: "2 个会话推进中", dot: "blue", url: "localhost:3000 / publish", sessions: [
        { id: "upload", title: "移动端上传体验", agent: "开发助手", status: "等待你检查", dot: "green" },
        { id: "tests", title: "支付回归测试", agent: "测试助手", status: "正在检查", dot: "blue" },
        { id: "review", title: "首页交互调整", agent: "开发助手", status: "已完成", dot: "green" }
      ],
      files: [
        { name: "Uploader.tsx", path: "src/components/Uploader.tsx", folder: "src/components", kind: "code", mark: "M", code: uploaderCode, diff: diffUploader },
        { name: "useUpload.ts", path: "src/hooks/useUpload.ts", folder: "src/hooks", kind: "code", mark: "M", code: uploadHook, diff: diffHook },
        { name: "upload.test.ts", path: "tests/upload.test.ts", folder: "tests", kind: "code", mark: "A", code: testCode, diff: testCode.map((line, i) => ["added", "", i + 1, line]) },
        { name: "upload.css", path: "src/styles/upload.css", folder: "src/styles", kind: "code", mark: "M", code: ['.upload-gallery {', '  display: grid;', '  grid-template-columns: repeat(3, minmax(0, 1fr));', '  gap: 12px;', '}', '', '.upload-image {', '  aspect-ratio: 1;', '  border-radius: 12px;', '  overflow: hidden;', '}'], diff: [["removed", 3, "", '  grid-template-columns: repeat(3, 120px);'], ["added", "", 3, '  grid-template-columns: repeat(3, minmax(0, 1fr));'], ["context", 4, 4, '  gap: 12px;']] },
        { name: "mobile-upload.png", path: "screenshots/mobile-upload.png", folder: "screenshots", kind: "image", image: screenshot },
        { name: "ceramic-cup.png", path: "public/images/ceramic-cup.png", folder: "public/images", kind: "image", image: photos[0] },
        { name: "README.md", path: "README.md", folder: "", kind: "markdown" }
      ]
    },
    notes: {
      id: "notes", name: "拾光笔记", desc: "把零散想法，慢慢写下来。", icon: "book", path: "~/projects/daylight-notes", branch: "feat/editor-autosave", state: "有一个问题需要你回答", dot: "amber", url: "localhost:3001 / notes", sessions: [
        { id: "editor", title: "编辑器自动保存", agent: "开发助手", status: "需要你回答", dot: "amber" },
        { id: "search", title: "全文搜索优化", agent: "开发助手", status: "正在处理", dot: "blue" }
      ],
      files: [
        { name: "Editor.tsx", path: "src/Editor.tsx", folder: "src", kind: "code", mark: "M", code: ['import { useAutosave } from "./useAutosave";', '', 'export function Editor({ note }) {', '  const { content, saveState, update } = useAutosave(note);', '', '  return (', '    <article>', '      <SaveIndicator state={saveState} />', '      <TextEditor value={content} onChange={update} />', '    </article>', '  );', '}'], diff: [["removed", 5, "", '  const [content, setContent] = useState(note.content);'], ["added", "", 5, '  const { content, saveState, update } = useAutosave(note);'], ["added", "", 9, '  <SaveIndicator state={saveState} />']] },
        { name: "useAutosave.ts", path: "src/useAutosave.ts", folder: "src", kind: "code", mark: "A", code: ['export function useAutosave(note) {', '  const save = useDebounce(async (content) => {', '    await notes.update(note.id, { content });', '  }, 1000);', '', '  return { content, saveState, update };', '}'], diff: [["added", "", 1, 'export function useAutosave(note) {'], ["added", "", 2, '  const save = useDebounce(persist, 1000);'], ["added", "", 3, '  return { content, saveState, update };'], ["added", "", 4, '}']] },
        { name: "README.md", path: "README.md", folder: "", kind: "markdown" }
      ]
    },
    gateway: {
      id: "gateway", name: "服务网关", desc: "让服务之间的连接更可靠。", icon: "server", path: "~/projects/service-gateway", branch: "fix/request-timeout", state: "验证已完成", dot: "green", url: "localhost:8080 / health", sessions: [
        { id: "timeout", title: "请求超时排查", agent: "开发助手", status: "等待你检查", dot: "green" },
        { id: "logs", title: "日志格式整理", agent: "开发助手", status: "已完成", dot: "green" }
      ],
      files: [
        { name: "proxy.py", path: "gateway/proxy.py", folder: "gateway", kind: "code", mark: "M", code: ['import httpx', '', 'async def forward(request):', '    timeout = httpx.Timeout(30.0, connect=5.0)', '    async with httpx.AsyncClient(timeout=timeout) as client:', '        return await client.send(request)', '', 'async def health():', '    return {"status": "ok", "service": "gateway"}'], diff: [["removed", 4, "", '    timeout = httpx.Timeout(5.0)'], ["added", "", 4, '    timeout = httpx.Timeout(30.0, connect=5.0)'], ["context", 5, 5, '    async with httpx.AsyncClient(timeout=timeout) as client:'], ["context", 6, 6, '        return await client.send(request)']] },
        { name: "test_proxy.py", path: "tests/test_proxy.py", folder: "tests", kind: "code", mark: "A", code: ['async def test_slow_upstream_is_not_cancelled():', '    response = await gateway.get("/slow")', '    assert response.status_code == 200', '', 'async def test_connect_timeout():', '    response = await gateway.get("/unreachable")', '    assert response.status_code == 504'], diff: [["added", "", 1, 'async def test_slow_upstream_is_not_cancelled():'], ["added", "", 2, '    response = await gateway.get("/slow")'], ["added", "", 3, '    assert response.status_code == 200']] },
        { name: "README.md", path: "README.md", folder: "", kind: "markdown" }
      ]
    }
  };

  const state = { project: "shop", session: "upload", view: "workbench", material: "preview", selectedFile: "Uploader.tsx", diffFile: "Uploader.tsx", device: "mobile", split: false, sessions: {}, preferences: {}, pending: new Set(), terminal: false, modalImage: null, retryDone: false, attachments: [] };
  const project = () => projects[state.project];
  const session = () => project().sessions.find((item) => item.id === state.session) || project().sessions[0];
  const sessionKey = () => `${state.project}:${state.session}`;
  const sessionData = (key = sessionKey()) => state.sessions[key] || (state.sessions[key] = { extra: [], draft: storage.get(`draft:${key}`, ""), context: null, attachments: [], scroll: 0 });
  const changedFiles = () => project().files.filter((file) => file.mark);
  const now = () => new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  function toast(text) { $("toast").textContent = text; $("toast").hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => { $("toast").hidden = true; }, 3200); }

  function messageShell(who, time, content, user = false) {
    return `<article class="message"><div class="message-heading"><span class="avatar${user ? "" : " agent"}">${user ? "我" : icon("spark", 13)}</span>${escape(who)}<time>${escape(time)}</time></div><div class="${user ? "user-content" : "assistant-content"}">${content}</div></article>`;
  }
  function workLog(rows, time = "1m 42s") {
    return `<details class="work-log"><summary>${icon("chevron-right", 12)}<span>查看执行过程</span><span class="log-time">${time}</span></summary><div class="log-items">${rows.map((row) => `<div class="log-row">${icon("check", 11)}${escape(row)}</div>`).join("")}</div></details>`;
  }
  function fileReference(name) { return `<button class="file-reference" data-open-file="${escape(name)}">${icon(name.endsWith("png") ? "image" : "code", 11)}${escape(name)}</button>`; }
  function resultRow(text) { return `<div class="result-row">${icon("check", 12)}<span>${text}</span></div>`; }
  function initialMessages() {
    if (state.project === "shop" && state.session === "upload") return `
      ${messageShell("你", "14:32", `<p>手机端上传图片的体验有点问题。失败后图片直接没了，也没办法重试。帮我改一下，顺便看看小屏幕上的布局。</p><button class="message-picture" data-image="screenshot"><img src="${screenshot}" alt="移动端上传问题截图"><span>mobile-upload.png</span>${icon("external", 11)}</button>`, true)}
      ${messageShell("开发助手", "14:32", `<p>我先检查上传流程和图片预览，保留失败图片，并加上单张重试。</p>${workLog(["读取 Uploader.tsx 和 useUpload.ts", "保留本地图片预览，添加重试状态", "调整小屏幕图片网格", "运行上传相关测试：3 项通过"])}<p>已经调整好了，可以在右边直接试一下。</p><div class="result-list">${resultRow("上传失败后保留缩略图，点一下就能重试。")}${resultRow("只重传失败的图片，不会重复上传其他图片。")}${resultRow("图片网格随屏幕宽度调整，不再挤出页面。")}</div>${fileReference("Uploader.tsx")}${fileReference("useUpload.ts")}<div class="review-nudge">${icon("diff", 17)}<p>4 个文件有改动，上传相关测试已通过</p><button data-action="review">看看改动${icon("arrow-right", 12)}</button></div>`)}
    `;
    if (state.project === "shop" && state.session === "tests") return `${messageShell("你", "14:25", "<p>检查一下支付流程，重点看订单超时和重复点击支付的情况。</p>", true)}${messageShell("测试助手", "14:26", `<p>订单超时和重复提交的检查已完成，正在检查取消支付后的订单状态。</p>${workLog(["订单超时返回正确提示", "重复点击没有生成重复订单", "取消支付后的恢复流程检查中"], "3m 18s")}<p>这是演示中的另一个并行会话。你可以随时切回上传体验，会保留原来的草稿和阅读位置。</p>`)}`;
    if (state.project === "shop" && state.session === "review") return `${messageShell("你", "13:50", "<p>把首页商品卡片的点击区域做大一点，手机上有点难点。</p>", true)}${messageShell("开发助手", "13:54", `<p>已经把整个商品卡片设为点击区域，并保留了收藏按钮的独立操作。</p><div class="result-list">${resultRow("商品图片、名称和留白区域都可以进入详情。")}${resultRow("收藏操作不会同时跳转商品详情。")}</div><p>可以继续告诉我需要调整的地方。</p>`)}`;
    if (state.project === "notes" && state.session === "editor") return `${messageShell("你", "14:10", "<p>给编辑器加上自动保存，写东西时不要总担心内容丢了。</p>", true)}${messageShell("开发助手", "14:16", `<p>自动保存和保存状态提示已经接好，还需要确认一个使用习惯：</p><p><strong>停止输入多久后保存比较合适？</strong></p><div class="result-list"><button class="outline-button" data-choice="停下 1 秒后保存">停下 1 秒后保存</button><button class="outline-button" data-choice="停下 3 秒后保存">停下 3 秒后保存</button></div><p class="subtle">演示问题，可以直接点选，也可以在下面补充要求。</p>${fileReference("Editor.tsx")}`)}`;
    if (state.project === "notes" && state.session === "search") return `${messageShell("你", "14:05", "<p>搜索结果里把命中的文字高亮，并显示它所在的段落。</p>", true)}${messageShell("开发助手", "14:09", `<p>正在调整搜索结果的内容片段和高亮方式。这是拾光笔记的另一个会话，与编辑器会话分别保留上下文。</p>`)}`;
    if (state.project === "gateway") return `${messageShell("你", "13:32", "<p>看看为什么部分请求会在 5 秒后失败，上游服务其实还在正常执行。</p>", true)}${messageShell("开发助手", "13:41", `<p>问题出在超时设置：连接和读取共用了 5 秒限制。</p>${workLog(["检查网关请求转发配置", "拆分连接超时与读取超时", "补充慢请求与连接失败测试"], "4m 12s")}<p>已拆开配置：<strong>连接超时 5 秒，读取超时 30 秒。</strong></p><div class="result-list">${resultRow("慢请求可以在限制内正常返回。")}${resultRow("连接不上游时仍然快速返回错误。")}</div>${fileReference("proxy.py")}<div class="review-nudge">${icon("diff", 17)}<p>修改和测试结果已准备好</p><button data-action="review">检查修改${icon("arrow-right", 12)}</button></div>`)}`;
    return `<div class="empty-session"><span class="project-emblem">${icon("message", 22)}</span><h2>在 ${escape(project().name)} 继续开发</h2><p>发一个要求，附一张图，或者选一段代码一起讨论。</p><button class="suggestion" data-suggestion="先看一下这个项目的结构，帮我梳理接下来可以做什么。">先看看项目结构${icon("arrow-right", 12)}</button></div>`;
  }
  function renderChat(restore = false) {
    const data = sessionData();
    $("session-title").textContent = session().title;
    $("composer-agent-name").textContent = session().agent;
    $("agent-state").innerHTML = state.pending.has(sessionKey()) ? '<i class="dot blue"></i>演示回复中' : `<i class="dot ${session().dot}"></i>${escape(session().status)}`;
    $("session-strip").innerHTML = project().sessions.map((item) => `<button class="session-chip ${item.id === state.session ? "active" : ""}" data-session="${escape(item.id)}"><i class="dot ${item.dot}"></i>${escape(item.title)}</button>`).join("");
    $("chat-scroll").innerHTML = `<div class="day-separator">今天 · ${escape(project().name)} · 演示会话</div>${initialMessages()}${data.extra.map((message) => message.user ? messageShell("你", message.time, `${message.context ? `<div class="reference-bar">${icon("at", 12)}${escape(message.context)}</div>` : ""}<p>${escape(message.text)}</p>${(message.attachments || []).map((attachment) => `<button class="message-picture" data-upload-image="${escape(attachment.id)}">${attachment.url ? `<img src="${attachment.url}" alt="${escape(attachment.name)}">` : icon("file", 18)}<span>${escape(attachment.name)}</span></button>`).join("")}`, true) : messageShell("开发助手 · 演示回复", message.time, `<p>${escape(message.text).replace(/\n/g, "<br>")}</p>${message.finished ? '<div class="subtle" style="margin-top:8px">交互演示，未连接 Herdr，也未修改实际文件。</div>' : '<span class="typing-indicator"><i></i><i></i><i></i></span>'}`)).join("")}`;
    $("message-input").value = data.draft;
    $("send-button").disabled = state.pending.has(sessionKey());
    renderContext();
    if (restore) $("chat-scroll").scrollTop = data.scroll;
  }
  function saveSession() {
    const data = sessionData(); data.scroll = $("chat-scroll").scrollTop; data.draft = $("message-input").value;
    storage.set(`draft:${sessionKey()}`, data.draft);
  }
  function renderContext() {
    const data = sessionData();
    $("composer-context").innerHTML = `${data.context ? `<span class="context-chip">${icon("at", 11)}<span>${escape(data.context)}</span><button data-action="clear-context" aria-label="移除引用">${icon("x", 11)}</button></span>` : ""}${data.attachments.map((item) => `<span class="context-chip">${icon(item.url ? "image" : "file", 11)}<span>${escape(item.name)}</span><button data-remove-attachment="${escape(item.id)}" aria-label="移除附件">${icon("x", 11)}</button></span>`).join("")}`;
  }

  function renderProject() {
    const item = project();
    $("project-tabs").innerHTML = Object.values(projects).map((p) => `<button class="project-tab ${p.id === state.project ? "active" : ""}" data-project="${escape(p.id)}">${icon(p.icon, 14)}${escape(p.name)}<i class="dot ${p.dot}"></i></button>`).join("");
    $("project-trigger-label").textContent = matchMedia("(max-width: 760px)").matches ? item.name : "项目";
    $("project-name").textContent = item.name;
    $("project-desc").textContent = item.desc;
    $("project-branch").textContent = item.branch;
    $("project-emblem").innerHTML = icon(item.icon, 22);
    $("project-running").textContent = item.state;
    $("status-path").textContent = item.path;
    $("change-count").textContent = changedFiles().length;
    $("material-change-count").textContent = changedFiles().length;
    renderChat(true); renderMaterial(); renderNav();
  }
  function switchProject(id) {
    if (!projects[id]) return;
    saveSession();
    state.preferences[state.project] = { session: state.session, selectedFile: state.selectedFile, diffFile: state.diffFile, material: state.material, view: state.view };
    state.project = id;
    const saved = state.preferences[id];
    Object.assign(state, saved || { session: project().sessions[0].id, selectedFile: project().files[0].name, diffFile: project().files[0].name, material: "preview", view: "workbench" });
    closeModal(); renderProject();
  }
  function switchSession(id) { saveSession(); state.session = id; renderChat(true); }
  function renderNav() {
    document.querySelectorAll("[data-view]").forEach((el) => el.classList.toggle("active", el.dataset.view === state.view));
    document.querySelectorAll("[data-material]").forEach((el) => el.classList.toggle("active", el.dataset.material === state.material));
    const isPhone = matchMedia("(max-width: 760px)").matches;
    $("workspace").classList.toggle("full-mode", state.view !== "workbench" && !isPhone);
    $("workspace").classList.toggle("mobile-material", state.view !== "workbench" && isPhone);
  }
  function setView(view) {
    state.view = view;
    if (view !== "workbench") state.material = view;
    renderNav(); renderMaterial();
  }
  function setMaterial(material) { state.material = material; if (state.view !== "workbench") state.view = material; renderNav(); renderMaterial(); }
  function fileList(mode) {
    let lastFolder = null;
    return `<aside class="file-list"><div class="file-list-label">${icon(mode === "changes" ? "diff" : "folder", 11)}${mode === "changes" ? `${changedFiles().length} 个文件有改动` : "项目文件"}</div>${(mode === "changes" ? changedFiles() : project().files).map((file) => {
      const folder = file.folder !== lastFolder && file.folder ? `<div class="folder-row">${icon("chevron-down", 10)}${icon("folder", 11)}${escape(file.folder)}</div>` : "";
      lastFolder = file.folder;
      return `${folder}<button class="file-item ${file.name === (mode === "changes" ? state.diffFile : state.selectedFile) ? "active" : ""}" data-file="${escape(file.name)}" data-file-mode="${mode}">${icon(file.kind === "image" ? "image" : file.kind === "code" ? "code" : "file", 13)}<span class="file-name">${escape(file.name)}</span>${file.mark ? `<span class="change-mark ${file.mark === "A" ? "add" : ""}">${file.mark}</span>` : ""}</button>`;
    }).join("")}</aside>`;
  }
  function syntax(line) {
    const pieces = String(line).split(/("[^"\n]*"|'[^'\n]*'|\/\/.*$|#.*$|\b(?:import|from|export|function|const|return|async|await|if|try|catch|def|with|as|class|assert)\b)/g);
    return pieces.map((part) => {
      if (/^(\/\/|#)/.test(part)) return `<span class="code-comment">${escape(part)}</span>`;
      if (/^["']/.test(part)) return `<span class="code-string">${escape(part)}</span>`;
      if (/^(import|from|export|function|const|return|async|await|if|try|catch|def|with|as|class|assert)$/.test(part)) return `<span class="code-key">${escape(part)}</span>`;
      return escape(part);
    }).join("");
  }
  function renderFiles() {
    const file = project().files.find((item) => item.name === state.selectedFile) || project().files[0];
    const detail = file.kind === "image" ? `<div class="image-stage"><button data-image-src="file" aria-label="放大图片"><img src="${file.image}" alt="${escape(file.name)}"></button></div><div class="diff-foot"><span>PNG · 演示图片</span><button data-action="quote">${icon("at", 12)}引用到会话</button></div>` : file.kind === "markdown" ? `<article class="markdown-file"><h2>${escape(project().name)}</h2><p>${escape(project().desc)}</p><h3>本地开发</h3><p>安装依赖后运行开发服务，在预览中查看页面。</p><h3>项目结构</h3><ul><li>src / 页面与组件</li><li>tests / 功能验证</li><li>public / 图片与静态资源</li></ul><h3>当前工作</h3><p>${escape(session().title)}。相关交流、文件和修改可以在工作台中一起查看。</p></article>` : `<div class="code-scroll">${file.code.map((line, index) => `<div class="code-line"><span class="code-number">${index + 1}</span><code>${syntax(line) || " "}</code></div>`).join("")}</div><div class="diff-foot"><span>只读查看 · ${file.code.length} 行</span><button data-action="quote">${icon("at", 12)}引用到会话</button></div>`;
    return `<div class="file-workbench">${fileList("files")}<div class="file-detail"><div class="file-detail-header">${icon(file.kind === "image" ? "image" : "file", 12)}<span>${escape(file.path)}</span><button class="icon-btn" data-action="quote" title="引用到会话" aria-label="引用到会话">${icon("at", 12)}</button></div>${detail}</div></div>`;
  }
  function diffLine(row, side = "both") {
    const [type, oldNum, newNum, text] = row;
    const sign = type === "added" ? "+" : type === "removed" ? "−" : " ";
    return `<div class="diff-line ${type === "context" ? "" : type}" data-diff-line="${escape(newNum || oldNum)}" title="点击引用这一行">${side !== "new" ? `<span class="diff-num">${oldNum}</span>` : ""}${side !== "old" ? `<span class="diff-num">${newNum}</span>` : ""}<span class="diff-sign">${sign}</span><code>${syntax(text) || " "}</code></div>`;
  }
  function renderChanges() {
    const file = project().files.find((item) => item.name === state.diffFile) || changedFiles()[0];
    if (!file) return '<div class="empty-session"><h2>还没有改动</h2><p>新的修改会显示在这里。</p></div>';
    const rows = file.diff || [];
    const added = rows.filter((row) => row[0] === "added").length;
    const removed = rows.filter((row) => row[0] === "removed").length;
    const diff = state.split ? `<div class="diff-split"><div>${rows.filter((row) => row[0] !== "added").map((row) => diffLine(row, "old")).join("")}</div><div>${rows.filter((row) => row[0] !== "removed").map((row) => diffLine(row, "new")).join("")}</div></div>` : rows.map((row) => diffLine(row)).join("");
    return `<div class="material-toolbar">${icon("branch", 12)}<span>工作区改动</span><span style="color:var(--line)">/</span><span class="mono">${escape(project().branch)}</span><div class="segment" style="margin-left:auto"><button data-diff-mode="unified" class="${!state.split ? "active" : ""}">统一</button><button data-diff-mode="split" class="${state.split ? "active" : ""}">并排</button></div></div><div class="file-workbench">${fileList("changes")}<div class="file-detail"><div class="diff-scroll"><div class="diff-caption">${icon("code", 12)}<span>${escape(file.name)}</span><span><b style="color:var(--success);font-weight:400">+${added}</b> <b style="color:var(--danger);font-weight:400">−${removed}</b></span></div><div class="diff-hunk">@@ ${file.name === "Uploader.tsx" ? "−8,9 +8,11" : "相关代码修改"} @@</div>${diff}</div><div class="diff-foot"><span>点一行代码，带上位置继续聊</span><button data-action="quote-diff">${icon("message", 12)}讨论修改</button></div></div></div>`;
  }
  function shopPreview() {
    return `<div class="device ${state.device === "desktop" ? "desktop" : ""}"><div class="device-status"><span>9:41</span><span>${icon("wifi", 12)}${icon("battery", 14)}</span></div><div class="shop-bar"><span class="shop-wordmark">PINECONE <small>/ 松果</small></span>${icon("bag", 15)}</div><div class="shop-content"><p class="shop-eyebrow">A LITTLE MORE EVERYDAY</p><h2>分享一件好物</h2><p class="shop-description">给日常一点小小的美好。</p><div class="shop-label">商品图片<span>${state.retryDone ? "3" : "2"} / 9</span></div><div class="upload-gallery"><button class="upload-image" data-image="product0"><img src="${photos[0]}" alt="陶瓷随行杯正面"><span class="cover-label">封面</span></button><button class="upload-image ${state.retryDone ? "" : "failed-thumb"}" data-action="retry-upload"><img src="${photos[1]}" alt="陶瓷随行杯侧面">${state.retryDone ? "" : `<span class="retry-overlay">${icon("refresh", 15)}轻点重试</span>`}</button><button class="upload-add" data-action="preview-upload">${icon("plus", 19)}添加图片</button></div><p class="upload-note">支持 JPG、PNG，每张不超过 10 MB<br>第一张图片将作为商品封面</p><label class="shop-label" for="product-title">商品名称</label><input class="shop-input" id="product-title" value="陶瓷随行杯 · 奶油白" aria-label="演示商品名称"><button class="shop-save" data-action="save-product">保存并继续${state.retryDone ? " ✓" : ""}</button></div><div class="home-indicator"></div></div>`;
  }
  function notesPreview() {
    return `<div class="device desktop" style="max-width:520px"><div class="shop-bar"><span class="shop-wordmark">DAYLIGHT <small>/ 拾光</small></span>${icon("book", 16)}</div><div class="shop-content" style="padding:28px"><p class="shop-eyebrow">OCTOBER 27, 2026</p><h2>给自己留一点空白</h2><p class="shop-description" style="margin-top:10px">草稿 · 自动保存演示</p><div style="height:1px;background:var(--line);margin:22px 0"></div><label for="note-editor" class="subtle">在下面写点什么，试试保存状态</label><textarea id="note-editor" style="width:100%;min-height:210px;resize:vertical;border:0;background:transparent;line-height:2.2;font-size:13px;padding:10px 0">今天整理了一下工作桌。\n\n发现真正需要的东西其实不多：\n一个清楚的想法，一段不被打扰的时间，\n还有一个能让我接着写下去的地方。</textarea><p class="subtle" id="note-save-state" style="display:flex;gap:5px;align-items:center">${icon("check", 12)}已保存到演示笔记</p></div></div>`;
  }
  function gatewayPreview() {
    return `<div class="device desktop" style="max-width:540px"><div class="shop-bar"><span class="shop-wordmark">GATEWAY <small>/ 开发环境</small></span><span class="status-pill"><i class="dot green"></i>Healthy</span></div><div class="shop-content" style="padding:25px"><p class="shop-eyebrow">GET / HEALTH</p><h2 style="font-family:var(--font-display)">200 OK</h2><p class="shop-description">本地服务状态 · 演示响应</p><pre style="font:12px/2 var(--font-code);background:var(--soft);border:1px solid var(--line);border-radius:7px;padding:18px;overflow:auto;margin:22px 0;color:var(--ink)">{\n  "status": "ok",\n  "service": "gateway",\n  "timeout": {\n    "connect": 5,\n    "read": 30\n  }\n}</pre><button class="outline-button" data-action="refresh-preview">${icon("refresh", 12)}重新请求</button></div></div>`;
  }
  function renderPreview() {
    const frame = state.project === "notes" ? notesPreview() : state.project === "gateway" ? gatewayPreview() : project().custom ? `<div class="empty-session"><span class="project-emblem">${icon("play", 24)}</span><h2>${escape(project().name)}</h2><p>这是新添加的演示项目。连接开发服务后，页面预览会显示在这里。</p></div>` : shopPreview();
    return `<div class="material-toolbar"><button class="icon-btn" style="width:21px;height:23px" data-action="refresh-preview" title="刷新演示预览" aria-label="刷新演示预览">${icon("refresh", 12)}</button><div class="address">${icon("lock", 10)}${escape(project().url)}</div><div class="segment"><button data-device="mobile" class="${state.device === "mobile" ? "active" : ""}" aria-label="手机预览">${icon("phone", 12)}</button><button data-device="desktop" class="${state.device === "desktop" ? "active" : ""}" aria-label="桌面预览">${icon("desktop", 12)}</button></div><button class="icon-btn" style="width:22px" data-action="expand" title="放大预览" aria-label="放大预览">${icon("expand", 13)}</button></div><div class="preview-canvas">${frame}</div><div class="preview-foot">${icon("circle", 9)}可交互的演示页面<span>·</span><button data-action="quote-preview">${icon("message", 11)}带着当前页面继续聊</button></div>`;
  }
  function renderMaterial() {
    const labels = { preview: "页面预览", changes: "项目改动", files: "项目文件" };
    $("material-header").dataset.viewLabel = labels[state.material] || "项目材料";
    $("material-subtitle").innerHTML = state.material === "preview" ? '<i class="dot green"></i>演示预览' : state.material === "changes" ? `${changedFiles().length} files changed` : "只读浏览";
    $("material-content").innerHTML = state.material === "changes" ? renderChanges() : state.material === "files" ? renderFiles() : renderPreview();
    document.querySelectorAll("[data-material]").forEach((el) => el.classList.toggle("active", el.dataset.material === state.material));
  }

  function closeModal() { $("overlay").hidden = true; $("overlay").innerHTML = ""; }
  function modal(title, content, footer = "", className = "") {
    $("overlay").innerHTML = `<section class="dialog ${className}" role="dialog" aria-modal="true" aria-label="${escape(title)}"><div class="dialog-header">${escape(title)}<button class="icon-btn" data-action="close-modal" aria-label="关闭窗口">${icon("x", 15)}</button></div>${content}${footer ? `<div class="dialog-footer">${footer}</div>` : ""}</section>`;
    $("overlay").hidden = false;
  }
  function projectOptions(query = "") {
    return Object.values(projects).filter((item) => `${item.name} ${item.path}`.toLowerCase().includes(query.toLowerCase())).map((item) => `<button class="project-option ${item.id === state.project ? "selected" : ""}" data-project="${escape(item.id)}"><span class="project-emblem">${icon(item.icon, 20)}</span><div><div class="option-name">${escape(item.name)}</div><div class="option-meta mono">${escape(item.path)}</div></div><span class="option-status"><i class="dot ${item.dot}"></i>${item.id === state.project ? "当前项目" : escape(item.state)}</span></button>`).join("") || '<div class="form-body"><p>没有找到项目。可以添加一个演示项目。</p></div>';
  }
  function openProjects() {
    modal("切换项目", `<div class="project-search">${icon("search", 17)}<input id="project-search-input" placeholder="搜索项目名称或目录…" aria-label="搜索项目" autocomplete="off"></div><div class="project-options" id="project-options">${projectOptions()}</div>`, `<button data-action="add-project">${icon("plus", 13)}添加项目</button><span>切换时保留当前草稿和位置</span>`);
    $("project-search-input").focus();
  }
  function openImage(src, name) { state.modalImage = { src, name }; modal(name, `<div class="image-stage"><img src="${src}" alt="${escape(name)}"></div>`, `<button data-action="quote-image">${icon("message", 13)}带着这张图继续聊</button><span>图片预览</span>`, "lightbox"); }
  function quote(text) {
    sessionData().context = text;
    renderContext();
    if (matchMedia("(max-width: 760px)").matches || state.view !== "workbench") setView("workbench");
    closeModal(); $("message-input").focus();
    toast("已带入当前会话，补充你的想法后发送");
  }
  function quoteCurrent() {
    if (state.material === "changes") quote(`${project().files.find((file) => file.name === state.diffFile)?.path || state.diffFile} · 当前改动`);
    else if (state.material === "files") quote(project().files.find((file) => file.name === state.selectedFile)?.path || state.selectedFile);
    else quote(`页面预览 · ${project().name} · ${state.device === "mobile" ? "手机尺寸" : "桌面尺寸"}`);
  }
  function openSessions() {
    modal("项目会话", `<div class="project-options">${project().sessions.map((item) => `<button class="project-option ${item.id === state.session ? "selected" : ""}" data-modal-session="${escape(item.id)}"><span class="avatar agent">${icon("message", 16)}</span><div><div class="option-name">${escape(item.title)}</div><div class="option-meta">${escape(item.agent)}</div></div><span class="option-status"><i class="dot ${item.dot}"></i>${escape(item.status)}</span></button>`).join("")}</div>`, `<button data-action="new-session">${icon("plus", 13)}新建会话</button><span>仅显示当前项目</span>`);
  }
  function newSession() {
    modal("新建项目会话", `<form class="form-body" id="new-session-form"><label for="new-session-name">这次准备做什么？<input id="new-session-name" required placeholder="例如：调整首页商品卡片" autocomplete="off"></label><p>会话属于 ${escape(project().name)}。这个原型会在本地创建演示会话。</p><button class="primary-button" type="submit">创建会话${icon("arrow-right", 13)}</button></form>`);
    $("new-session-name").focus();
  }
  function sendMessage(text = null) {
    const key = sessionKey();
    if (state.pending.has(key)) return;
    const data = sessionData(key);
    const content = (text === null ? $("message-input").value : text).trim();
    if (!content && !data.attachments.length) { $("message-input").focus(); return; }
    data.extra.push({ user: true, text: content, time: now(), context: data.context, attachments: [...data.attachments] });
    data.context = null; data.attachments = []; data.draft = ""; storage.set(`draft:${key}`, "");
    const reply = { user: false, text: "", time: now(), finished: false }; data.extra.push(reply);
    state.pending.add(key); renderChat(); $("chat-scroll").scrollTop = $("chat-scroll").scrollHeight;
    const answer = /保存|1 秒|3 秒/.test(content) ? `收到，按“${content}”继续调整，并保留保存中的状态提示和失败重试入口。\n你现在可以继续切换项目，这里的会话会保留。` : /图片|截图|图|间距|布局/.test(content) ? "收到，我会结合附带的页面或图片检查这处体验。\n这个原型展示了：查看材料 → 带入会话 → 补充要求的操作过程。你可以继续打开文件或 diff，试试带着具体位置讨论。" : /代码|修改|diff|重试|上传/.test(content) ? "收到，已经把你的要求和引用内容留在这个项目会话里。\n可以打开右边的改动，点击一行代码，把具体位置一起带入讨论。其他项目的会话会独立保留。" : "收到，已经把你的补充留在当前项目会话中。\n你可以切换项目、查看文件和图片，或在 diff 中选一行继续讨论。这里用演示回复展示消息追加和上下文引用的体验。";
    let offset = 0;
    const timer = setInterval(() => {
      offset = Math.min(answer.length, offset + 4); reply.text = answer.slice(0, offset);
      if (offset >= answer.length) { reply.finished = true; state.pending.delete(key); clearInterval(timer); }
      if (sessionKey() === key) {
        const scroll = $("chat-scroll"); const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 100;
        const draft = $("message-input").value; const position = scroll.scrollTop;
        renderChat(); $("message-input").value = draft;
        if (nearBottom) scroll.scrollTop = scroll.scrollHeight; else scroll.scrollTop = position;
      }
    }, 65);
  }

  document.addEventListener("click", (event) => {
    const diffRow = event.target.closest("[data-diff-line]");
    if (diffRow) {
      quote(`${project().files.find((file) => file.name === state.diffFile)?.path || state.diffFile}:${diffRow.dataset.diffLine} · 当前修改`);
      return;
    }
    const button = event.target.closest("button");
    if (!button) { if (event.target === $("overlay")) closeModal(); return; }
    const d = button.dataset;
    if (d.project) { switchProject(d.project); return; }
    if (d.view) { setView(d.view); return; }
    if (d.material) { setMaterial(d.material); return; }
    if (d.session) { switchSession(d.session); return; }
    if (d.modalSession) { switchSession(d.modalSession); closeModal(); return; }
    if (d.file) { if (d.fileMode === "changes") state.diffFile = d.file; else state.selectedFile = d.file; renderMaterial(); return; }
    if (d.openFile) { state.selectedFile = d.openFile; setMaterial("files"); if (matchMedia("(max-width: 760px)").matches) setView("files"); return; }
    if (d.diffLine) { quote(`${project().files.find((file) => file.name === state.diffFile)?.path || state.diffFile}:${d.diffLine} · 当前修改`); return; }
    if (d.diffMode) { state.split = d.diffMode === "split"; renderMaterial(); return; }
    if (d.device) { state.device = d.device; renderMaterial(); return; }
    if (d.image) {
      const src = d.image === "screenshot" ? screenshot : photos[Number(d.image.slice(-1)) || 0];
      openImage(src, d.image === "screenshot" ? "mobile-upload.png" : "ceramic-cup.png"); return;
    }
    if (d.imageSrc) { const file = project().files.find((item) => item.name === state.selectedFile); if (file?.image) openImage(file.image, file.name); return; }
    if (d.uploadImage) { const item = state.attachments.find((attachment) => attachment.id === d.uploadImage); if (item?.url) openImage(item.url, item.name); else toast("附件已附在演示消息中"); return; }
    if (d.removeAttachment) { sessionData().attachments = sessionData().attachments.filter((item) => item.id !== d.removeAttachment); renderContext(); return; }
    if (d.choice) { sendMessage(d.choice); return; }
    if (d.suggestion) { $("message-input").value = d.suggestion; $("message-input").focus(); return; }
    switch (d.action) {
      case "projects": openProjects(); break;
      case "close-modal": closeModal(); break;
      case "sessions": openSessions(); break;
      case "new-session": newSession(); break;
      case "back-chat": setView("workbench"); break;
      case "review": setMaterial("changes"); if (matchMedia("(max-width: 760px)").matches) setView("changes"); toast("点一行修改，可以带着代码位置继续讨论"); break;
      case "expand": setView(state.view === "workbench" ? state.material : "workbench"); break;
      case "quote": quoteCurrent(); break;
      case "quote-diff": quote(`${project().files.find((file) => file.name === state.diffFile)?.path || state.diffFile} · 工作区改动`); break;
      case "quote-preview": quote(`页面预览 · ${project().name} · ${state.device === "mobile" ? "手机尺寸" : "桌面尺寸"}`); break;
      case "quote-image": if (state.modalImage) quote(`图片 · ${state.modalImage.name}`); break;
      case "clear-context": sessionData().context = null; renderContext(); break;
      case "attach": $("attachment-input").click(); break;
      case "preview-upload": $("preview-upload-input").click(); break;
      case "retry-upload":
        if (state.retryDone) { openImage(photos[1], "ceramic-cup-side.png"); break; }
        state.retryDone = true; renderMaterial(); toast("演示图片已重试成功，其他图片保持不变"); break;
      case "save-product": toast("已保存演示商品信息"); break;
      case "refresh-preview": renderMaterial(); toast("演示预览已刷新"); break;
      case "terminal": state.terminal = !state.terminal; $("terminal-drawer").hidden = !state.terminal; if (state.terminal) $("terminal-input").focus(); break;
      case "theme": {
        const dark = document.documentElement.dataset.theme === "dark" || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
        document.documentElement.dataset.theme = dark ? "light" : "dark"; storage.set("theme", dark ? "light" : "dark"); break;
      }
      case "notifications":
        modal("项目动态", `<button class="notice-row" data-project="notes"><small>拾光笔记 · 2 分钟前</small><strong>编辑器自动保存，需要你确认保存时机</strong><p>点开项目，直接回答后继续推进。</p></button><button class="notice-row" data-project="gateway"><small>服务网关 · 8 分钟前</small><strong>请求超时修复，等待检查修改</strong><p>连接超时与读取超时已拆分，演示测试已完成。</p></button><div class="form-body"><p>以上均为演示动态。项目在后台各自推进，只有点击才会切换当前项目。</p></div>`); break;
      case "activity":
        modal(`${project().name} · 最近进展`, `<div class="form-body"><p>以下是当前项目的演示进展。</p><div class="log-row">${icon("check", 14)}${escape(session().title)}：已补充实现和相关验证</div><div class="log-row">${icon("file", 14)}${changedFiles().length} 个文件有改动，可在改动视图检查</div><div class="log-row">${icon("message", 14)}${project().sessions.length} 个会话分别保留交流记录</div><button class="primary-button" data-action="activity-changes">查看项目改动${icon("arrow-right", 13)}</button></div>`); break;
      case "activity-changes": closeModal(); setView("changes"); break;
      case "add-project":
        modal("添加演示项目", `<form class="form-body" id="add-project-form"><label for="add-project-name">项目名称<input id="add-project-name" required placeholder="例如：我的个人网站" autocomplete="off"></label><label for="add-project-path">项目目录<input id="add-project-path" placeholder="~/projects/my-website" autocomplete="off"></label><p>用于体验项目切换。这里不会读取本机目录，也不会创建真实文件。</p><button class="primary-button" type="submit">添加项目${icon("plus", 13)}</button></form>`); $("add-project-name").focus(); break;
      case "about":
        modal("Better Herdr UI", `<div class="form-body"><h2 style="font:750 24px var(--font-display);letter-spacing:-1px">A little closer to the work.</h2><p>围绕项目组织的代理开发工作台。</p><p>当前是临时交互原型，包含三个演示项目。可以切换项目和会话、发消息、查看文件、放大图片、阅读 diff，并将当前内容带入交流。</p><p>所有消息、执行结果和项目状态都是演示数据。尚未连接 Herdr，没有调用模型，也不会操作你的真实项目。</p><button class="primary-button" data-action="close-modal">开始体验${icon("arrow-right", 13)}</button></div>`); break;
      default: break;
    }
  });

  document.addEventListener("submit", (event) => {
    if (event.target.id === "composer-form") { event.preventDefault(); sendMessage(); }
    if (event.target.id === "new-session-form") {
      event.preventDefault(); const name = $("new-session-name").value.trim(); if (!name) return;
      saveSession(); const id = `demo-${Date.now()}`;
      project().sessions.push({ id, title: name, agent: "开发助手", status: "准备就绪", dot: "green" });
      state.session = id; closeModal(); setView("workbench"); renderChat(); $("message-input").focus();
    }
    if (event.target.id === "add-project-form") {
      event.preventDefault(); const name = $("add-project-name").value.trim(); if (!name) return;
      const id = `project-${Date.now()}`; const directory = $("add-project-path").value.trim() || "~/projects/new-project";
      projects[id] = { id, name, desc: "新的开发现场", icon: "folder", path: directory, branch: "main", state: "准备就绪", dot: "green", url: "尚未连接开发服务", custom: true, sessions: [{ id: "start", title: "开始开发", agent: "开发助手", status: "准备就绪", dot: "green" }], files: [{ name: "README.md", path: "README.md", folder: "", kind: "markdown" }] };
      switchProject(id); toast("已添加演示项目");
    }
    if (event.target.id === "terminal-form") {
      event.preventDefault(); const command = $("terminal-input").value.trim(); if (!command) return;
      const output = command === "help" ? "可用演示命令：git status、ls、pwd、clear\n此终端不会执行真实命令。" : command === "ls" ? project().files.map((item) => item.path).join("\n") : command === "pwd" ? project().path : command.startsWith("git status") ? `On branch ${project().branch}\n\nChanges in this demo:\n${changedFiles().map((item) => `  ${item.mark}  ${item.path}`).join("\n") || "  no changes"}` : "演示终端未执行此命令。输入 help 查看可用示例。";
      if (command === "clear") $("terminal-output").textContent = ""; else $("terminal-output").textContent += `\n\n❯ ${command}\n${output}`;
      $("terminal-input").value = ""; $("terminal-output").scrollTop = $("terminal-output").scrollHeight;
    }
  });
  document.addEventListener("input", (event) => {
    if (event.target.id === "project-search-input") $("project-options").innerHTML = projectOptions(event.target.value);
    if (event.target.id === "message-input") { sessionData().draft = event.target.value; storage.set(`draft:${sessionKey()}`, event.target.value); }
    if (event.target.id === "note-editor") {
      $("note-save-state").textContent = "正在保存演示笔记…"; clearTimeout(state.noteTimer);
      state.noteTimer = setTimeout(() => { const label = $("note-save-state"); if (label) label.innerHTML = `${icon("check", 12)}已保存到演示笔记`; }, 1000);
    }
  });
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); openProjects(); }
    if (event.key === "Escape") { if (!$("overlay").hidden) closeModal(); else if (state.terminal) { state.terminal = false; $("terminal-drawer").hidden = true; } }
    if (event.target.id === "message-input" && event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendMessage(); }
  });
  $("attachment-input").addEventListener("change", async (event) => {
    const targetData = sessionData();
    for (const file of event.target.files) {
      if (file.size > 5 * 1024 * 1024) { toast("原型支持 5 MB 以内的附件，请选择较小的文件"); continue; }
      const attachment = { id: `attachment-${Date.now()}-${Math.random().toString(36).slice(2)}`, name: file.name, url: null };
      if (file.type.startsWith("image/")) attachment.url = await new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => resolve(null); reader.readAsDataURL(file); });
      targetData.attachments.push(attachment); state.attachments.push(attachment);
    }
    event.target.value = ""; renderContext();
  });
  $("preview-upload-input").addEventListener("change", async (event) => {
    const file = event.target.files[0]; if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast("请选择 5 MB 以内的演示图片"); event.target.value = ""; return; }
    const reader = new FileReader(); reader.onload = () => { photos[1] = reader.result; state.retryDone = true; renderMaterial(); toast("图片已加入本地演示预览"); }; reader.readAsDataURL(file); event.target.value = "";
  });
  matchMedia("(max-width: 760px)").addEventListener("change", () => { renderNav(); $("project-trigger-label").textContent = matchMedia("(max-width: 760px)").matches ? project().name : "项目"; });
  hydrateIcons(); renderProject();
})();
