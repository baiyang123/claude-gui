/* 多引擎终端 —— 前端逻辑（零依赖）：Claude Code + Codex */
const $ = (sel) => document.querySelector(sel);
const els = {
  list: $("#session-list"),
  search: $("#search"),
  cwd: $("#cwd"),
  cwdList: $("#cwd-list"),
  model: $("#model"),
  engPick: $("#eng-pick"),
  handoff: $("#btn-handoff"),
  perm: $("#perm"),
  messages: $("#messages"),
  jumpBtn: $("#jump-bottom"),
  input: $("#input"),
  send: $("#btn-send"),
  attach: $("#btn-attach"),
  stop: $("#btn-stop"),
  status: $("#status-text"),
  usage: $("#usage"),
  newBtn: $("#btn-new"),
  refresh: $("#btn-refresh"),
  memoryBtn: $("#btn-memory"),
  exportBtn: $("#btn-export"),
  drawer: $("#drawer"),
  health: $("#health"),
  theme: $("#btn-theme"),
  themeLabel: $("#theme-label"),
  moreBtn: $("#btn-more"),
  toolMenu: $("#toolmenu"),
  pick: $("#btn-pick"),
  attachments: $("#attachments"),
  changesBtn: $("#btn-changes"),
  usageBtn: $("#btn-usage"),
  forkBtn: $("#btn-fork"),
  drawerTitle: $("#drawer-title"),
  drawerSub: $("#drawer-sub"),
  drawerBody: $("#drawer-body"),
  drawerSave: $("#drawer-save"),
  drawerClose: $("#drawer-close"),
  palette: $("#palette"),
  paletteInput: $("#palette-input"),
  paletteList: $("#palette-list"),
  tabbar: $("#tabbar"),
  ctx: $("#ctx"),
  ctxFill: $("#ctx-fill"),
  ctxText: $("#ctx-text"),
  cost: $("#cost"),
  compact: $("#btn-compact"),
  autoBtn: $("#btn-auto"),
  collapseBtn: $("#btn-collapse"),
  slashMenu: $("#slashmenu"),
  menuBtn: $("#btn-menu"),
  sidebarClose: $("#btn-sidebar-close"),
  scrim: $("#scrim"),
  lanBtn: $("#btn-lan"),
  planCard: $("#plancard"),
  goalBtn: $("#btn-goal"),
  goalChip: $("#btn-goal-chip"),
  goalStrip: $("#goalstrip"),
  goalStripText: $("#goalstrip-text"),
  goalStripGo: $("#goalstrip-go"),
  goalStripCancel: $("#goalstrip-cancel"),
  goalStripBreak: $("#goalstrip-break"),
  batchBtn: $("#btn-batch"),
  backupBtn: $("#btn-backup"),
  installBtn: $("#btn-install"),
  findbar: $("#findbar"),
  findInput: $("#find-input"),
  findCount: $("#find-count"),
  findPrev: $("#find-prev"),
  findNext: $("#find-next"),
  findClose: $("#find-close"),
  tree: $("#tree"),
  treeRoot: $("#tree-root"),
  treeRefresh: $("#tree-refresh"),
  filePanel: $("#file-panel"),
  sessionPanel: $("#session-panel"),
  sideTabs: document.querySelectorAll(".side-tabs button"),
  queue: $("#queue"),
  gitBtn: $("#btn-git"),
  controls: $(".controls"),
  mpSlot: $("#mp-slot"),
  mpGroup: $("#mp-group"),
  trashBtn: $("#btn-trash"),
  outline: $("#outline"),
  outlineList: $("#outline-list"),
  outlineCount: $("#outline-count"),
  outlineBtn: $("#btn-outline"),
  splitter: $("#splitter"),
  fsDown: $("#fs-down"),
  fsUp: $("#fs-up"),
  editModal: $("#editmodal"),
  editText: $("#edit-text"),
  editOk: $("#edit-ok"),
  editCancel: $("#edit-cancel"),
};

const state = {
  sessions: [],
  current: null,          // 当前会话 id
  viewSessions: new Set(),// 当前视图认领的会话 id（别的会话的事件一律不渲染）
  engine: "claude",       // 当前会话用哪个 CLI（claude / codex），新建会话时选
  busy: false,
  turn: null,             // { text, thinking, contentEl, toolCards: Map, partial:{} }
  sse: null,
  attachments: [],        // 待发送的图片
  searchMode: false,      // 侧栏是否处于全文检索结果态
  searchQuery: "",
  lastUserText: "",       // 用于"被权限拦下后重试"
  tabs: [],               // [{ id, cwd, title }]
  unread: new Set(),      // 后台会话有新输出
  busyIds: new Set(),     // 正在跑的会话
  queue: [],              // 待发送队列 [{text, images}]
  ctxLimit: 0,
  trashOpen: false,       // 侧栏是否在「归档」视图
  editIndex: -1,          // 正在编辑重发的用户消息序号
  items: [],              // 当前会话的完整消息列表（渲染窗口时用）
  loadedFrom: 0,          // 已渲染到的起始下标
  liveCache: new Map(),
  eventBuf: new Map(),
  drafts: new Map(),   // 每个会话没发出去的那半句，切回来还在原处 // 切走的会话在后台跑时攒下的事件，切回来补上（否则看着像“停了”）   // 会话 id → { turn, els }：切走时把正在跑的回合存着，切回来接着数
  stickBottom: true,      // 视图是否贴着底（用户往上翻后变 false，不再自动滚）
  autoCompact: localStorage.getItem("autoCompact") !== "0",
  collapseLong: localStorage.getItem("collapseLong") !== "0",
  lastAutoCompact: 0,
};

/* ------------------------------------------------ 主题 */
const THEMES = ["dark", "light", "system"];
const THEME_LABEL = { dark: "☾ 深色", light: "☀ 浅色", system: "◐ 跟随系统" };
const sysLight = window.matchMedia("(prefers-color-scheme: light)");

function currentThemeMode() {
  const t = localStorage.getItem("theme") || "dark";
  return THEMES.includes(t) ? t : "dark";
}

function resolvedTheme(mode) {
  return mode === "system" ? (sysLight.matches ? "light" : "dark") : mode;
}

function applyTheme(mode = currentThemeMode(), persist = true) {
  if (persist) lsSet("theme", mode);
  document.documentElement.dataset.theme = resolvedTheme(mode);
  els.themeLabel.textContent = THEME_LABEL[mode];
  els.theme.title = `主题：${THEME_LABEL[mode]}（点击切换）。当前实际渲染：${resolvedTheme(mode) === "light" ? "浅色" : "深色"}`;
}

function cycleTheme() {
  const i = THEMES.indexOf(currentThemeMode());
  applyTheme(THEMES[(i + 1) % THEMES.length]);
}

sysLight.addEventListener("change", () => {
  if (currentThemeMode() === "system") applyTheme("system", false);
});

/* ------------------------------------------------ 装成桌面应用（PWA） */
let installPrompt = null;

function initPwa() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch(() => {});

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPrompt = e;
    els.installBtn.classList.remove("hidden");
  });

  els.installBtn.addEventListener("click", async () => {
    if (!installPrompt) {
      setStatus("这个浏览器不支持一键安装，可以用 Edge 菜单「应用 → 安装此站点」");
      return;
    }
    els.installBtn.disabled = true;
    installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    installPrompt = null;
    els.installBtn.disabled = false;
    if (choice.outcome === "accepted") {
      els.installBtn.classList.add("hidden");
      setStatus("已安装：从开始菜单或桌面图标打开，就是独立窗口");
    }
  });

  window.addEventListener("appinstalled", () => {
    els.installBtn.classList.add("hidden");
    setStatus("已安装为桌面应用");
  });
}

/* ------------------------------------------------ 界面尺寸：侧栏宽度 / 字号 */
const SIDE_MIN = 220;
const SIDE_MAX = 620;
const FS_STEPS = [0.9, 1, 1.1, 1.2, 1.3];

function applySideWidth(px, persist = true) {
  const w = Math.max(SIDE_MIN, Math.min(SIDE_MAX, Math.round(px)));
  document.documentElement.style.setProperty("--side-w", w + "px");
  if (persist) lsSet("sideW", String(w));
  return w;
}

function currentFsIndex() {
  const v = Number(localStorage.getItem("fsScale") || 1);
  const i = FS_STEPS.findIndex((x) => Math.abs(x - v) < 0.001);
  return i < 0 ? 1 : i;
}

function applyFontScale(index, persist = true) {
  const i = Math.max(0, Math.min(FS_STEPS.length - 1, index));
  const v = FS_STEPS[i];
  document.documentElement.style.setProperty("--fs", String(v));
  if (persist) lsSet("fsScale", String(v));
  return v;
}

function initLayoutChrome() {
  applySideWidth(Number(localStorage.getItem("sideW") || 310), false);
  applyFontScale(currentFsIndex(), false);

  let dragging = false;
  const onMove = (e) => {
    if (!dragging) return;
    const w = applySideWidth(e.clientX);
    document.documentElement.style.setProperty("--side-w", w + "px");
  };
  const stop = () => {
    dragging = false;
    document.body.classList.remove("resizing");
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", stop);
  };
  els.splitter.addEventListener("mousedown", (e) => {
    e.preventDefault();
    dragging = true;
    document.body.classList.add("resizing");
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", stop);
  });
  els.splitter.addEventListener("dblclick", () => applySideWidth(310));

  els.fsUp.addEventListener("click", () => applyFontScale(currentFsIndex() + 1));
  els.fsDown.addEventListener("click", () => applyFontScale(currentFsIndex() - 1));
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === "=" || e.key === "+") { e.preventDefault(); applyFontScale(currentFsIndex() + 1); }
    else if (e.key === "-") { e.preventDefault(); applyFontScale(currentFsIndex() - 1); }
  });
}

/** Esc 先关大图，别直接触发中断 */
document.addEventListener(
  "keydown",
  (e) => {
    if (e.key !== "Escape") return;
    const box = document.querySelector(".lightbox.open");
    if (!box) return;
    e.preventDefault();
    e.stopPropagation();
    box.classList.remove("open");
    box.querySelector("img").src = "";
  },
  true
);

/* ------------------------------------------------ 工具函数 */
const aiName = () => (state.engine === "codex" ? "Codex" : "Claude");

/** localStorage 在隐私模式/配额满时会抛，抛了会打断整段界面流程，统一兜住 */
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }
function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }

const fmtTime = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? hm : `${d.getMonth() + 1}-${pad(d.getDate())} ${hm}`;
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function timeAgo(iso) {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const d = Date.now() - t;
  const m = Math.floor(d / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const day = Math.floor(h / 24);
  if (day < 30) return `${day} 天前`;
  return new Date(iso).toLocaleDateString("zh-CN");
}

function shortPath(p) {
  if (!p) return "";
  // Windows: C:\Users\me\proj -> ~\proj ; Linux/macOS: /home/me/proj -> ~/proj
  return p.replace(/^[A-Za-z]:\\Users\\[^\\]+/, "~").replace(/^\/(?:home|Users)\/[^/]+/, "~");
}

/* 极简 Markdown（先转义，再套结构） */
function renderMarkdown(src) {
  const codes = [];
  let text = String(src ?? "");
  text = text.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const i = codes.push(`<pre><code data-lang="${esc(lang)}">${esc(code.replace(/\n$/, ""))}</code></pre>`) - 1;
    return `\u0000CODE${i}\u0000`;
  });

  text = esc(text);
  text = text.replace(/^###### (.*)$/gm, "<h3>$1</h3>")
             .replace(/^### (.*)$/gm, "<h3>$1</h3>")
             .replace(/^## (.*)$/gm, "<h2>$1</h2>")
             .replace(/^# (.*)$/gm, "<h1>$1</h1>");
  text = text.replace(/^&gt; (.*)$/gm, "<blockquote>$1</blockquote>");
  text = text.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');

  const lines = text.split("\n");
  const out = [];
  let listType = null;
  const closeList = () => { if (listType) { out.push(`</${listType}>`); listType = null; } };
  for (const line of lines) {
    if (/^\s*[-*+] /.test(line)) {
      if (listType !== "ul") { closeList(); out.push("<ul>"); listType = "ul"; }
      out.push(`<li>${line.replace(/^\s*[-*+] /, "")}</li>`);
    } else if (/^\s*\d+\. /.test(line)) {
      if (listType !== "ol") { closeList(); out.push("<ol>"); listType = "ol"; }
      out.push(`<li>${line.replace(/^\s*\d+\. /, "")}</li>`);
    } else if (line.trim() === "") {
      closeList();
      out.push("<p></p>");
    } else {
      closeList();
      out.push(`<p>${line}</p>`);
    }
  }
  closeList();
  let html = out.join("\n").replace(/<p><\/p>/g, "");
  html = html.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codes[Number(i)]);
  return html;
}

/* ------------------------------------------------ 会话列表 */

async function loadSessions() {
  const r = await fetch("/api/sessions");
  const data = await r.json();
  state.sessions = data.sessions || [];
  state.active = new Set(data.active || []);

  const cwds = [...new Set(state.sessions.map((s) => s.cwd).filter(Boolean))];
  els.cwdList.innerHTML = cwds.map((c) => `<option value="${esc(c)}">`).join("");

  if (!els.cwd.value) {
    // 默认目录：上次用的 > 最近会话的目录 > 服务端 home（Windows 老用户兜底 D:\zs\oa）
    els.cwd.value = localStorage.getItem("lastCwd") || cwds[0] || state.defaultCwd || "";
  }
  renderList();
  renderTabs();
}

function renderList() {
  if (state.trashOpen) return;
  const q = els.search.value.trim().toLowerCase();
  const filtered = state.sessions.filter((s) => {
    if (!q) return true;
    return (s.title || "").toLowerCase().includes(q) || (s.cwd || "").toLowerCase().includes(q);
  });

  if (!filtered.length) {
    els.list.innerHTML = `<div class="group-empty">没有匹配的会话</div>`;
    return;
  }

  // 按目录分组；同一目录大小写不同也归并
  const groups = new Map();
  for (const s of filtered) {
    const key = (s.cwd || "(未知目录)").toLowerCase();
    if (!groups.has(key)) groups.set(key, { cwd: s.cwd || "(未知目录)", items: [] });
    groups.get(key).items.push(s);
  }

  // 组内按时间倒序，组间按最新活跃倒序
  const ordered = [...groups.values()].map((g) => {
    g.items.sort((a, b) => (b.lastTs || "").localeCompare(a.lastTs || ""));
    g.lastTs = g.items[0]?.lastTs || "";
    return g;
  }).sort((a, b) => (b.lastTs || "").localeCompare(a.lastTs || ""));

  const collapsed = getCollapsed();

  let html = "";
  for (const g of ordered) {
    const isCollapsed = collapsed.has(g.cwd.toLowerCase());
    const hasCurrent = g.items.some((s) => s.id === state.current);
    const dot = state.active?.size ? "" : "";
    html += `
      <div class="group ${isCollapsed ? "collapsed" : ""} ${hasCurrent ? "has-current" : ""}" data-cwd="${esc(g.cwd)}">
        <div class="group-head" title="${esc(g.cwd)}">
          <span class="chev">▾</span>
          <span class="folder">📁</span>
          <span class="gname">${esc(shortPath(g.cwd))}</span>
          <span class="gcount">${g.items.length}</span>
          <button class="gnew" title="在此目录新建会话">＋</button>
        </div>
        <div class="group-body">`;

    for (const s of g.items) {
      const active = state.current === s.id;
      // 前端自己知道的“正在跑”优先（发出去立刻亮、收到 result 立刻灭），服务端列表当补充
      const running = state.busyIds.has(s.id) || state.active?.has(s.id) ? `<span class="session-badge">● 运行中</span>` : "";
      html += `
          <div class="session ${active ? "active" : ""}" data-id="${esc(s.id)}" data-cwd="${esc(s.cwd)}" data-title="${esc(s.title || "")}">
            <div class="session-title">${s.engine === "codex" ? `<span class="eng-badge codex">Codex</span> ` : `<span class="eng-badge claude">Claude</span> `}${s.pinned ? "📌 " : ""}${esc(s.title || "(无标题会话)")}</div>
            <div class="session-meta">${timeAgo(s.lastTs)} · ${s.messages} 条${running ? " " + running : ""}</div>
            <div class="row-actions">
              
              <button data-act="rename" title="重命名">✎</button>
              <button data-act="pin" title="${s.pinned ? "取消置顶" : "置顶"}">📌</button>
              <button data-act="fork" title="分叉出新会话">⑂</button>
              <button data-act="archive" title="归档（放进「📦 归档」，随时能恢复）">📦</button>
              <button data-act="delete" title="删除（真删文件，不能恢复）">🗑</button>
            </div>
          </div>`;
    }
    html += `</div></div>`;
  }

  els.list.innerHTML = html;

  els.list.querySelectorAll(".group-head").forEach((head) => {
    const group = head.parentElement;
    head.addEventListener("click", (e) => {
      if (e.target.closest(".gnew")) return;
      const key = group.dataset.cwd.toLowerCase();
      const set = getCollapsed();
      if (set.has(key)) set.delete(key); else set.add(key);
      lsSet("collapsedGroups", JSON.stringify([...set]));
      group.classList.toggle("collapsed");
    });
  });

  els.list.querySelectorAll(".gnew").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const cwd = btn.closest(".group").dataset.cwd;
      newSessionIn(cwd);
    });
  });

  els.list.querySelectorAll(".session").forEach((el) => {
    el.addEventListener("click", (e) => {
      const act = e.target.closest("[data-act]");
      if (act) {
        e.stopPropagation();
        handleSessionAction(act.dataset.act, el.dataset.id, el.dataset.cwd, el.dataset.title, act);
        return;
      }
      openSession(el.dataset.id, el.dataset.cwd);
    });
  });
}

async function handleSessionAction(act, id, cwd, title, btn) {
  if (act === "rename") return renameSession(id, title);
  if (act === "pin") {
    const s = state.sessions.find((x) => x.id === id);
    await patchMeta(id, { pinned: !s?.pinned });
    return setStatus(s?.pinned ? "已取消置顶" : "已置顶");
  }
  if (act === "archive") { await patchMeta(id, { archived: true }); return setStatus("已归档（在「📦 归档」里，随时能恢复）"); }
  if (act === "delete") {
    const title = btn.closest(".session")?.querySelector(".session-title")?.textContent?.trim() || "这个会话";
    if (!confirm(`彻底删除《${title}》？\n\n会把 jsonl 从磁盘上删掉，删了就找不回来。\n只想从列表里收起来请用「📦 归档」。`)) return;
    btn.disabled = true;
    setStatus("正在删除…");
    const r = await fetch("/api/session-delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }).then((x) => x.json()).catch((e) => ({ error: e.message }));
    if (r.error) { btn.disabled = false; return setStatus(`删除失败：${r.error}`); }
    state.liveCache.delete(id);
    state.eventBuf.delete(id);
    state.tabs = state.tabs.filter((t) => t.id !== id);
    persistTabs();
    renderTabs();
    if (state.current === id) {
      state.current = null;
      state.turn = null;
      els.messages.innerHTML = `<div class="empty"><h1>已删除</h1><p>这个会话的文件已经删掉了。</p></div>`;
      updateCtx(null);
    }
    await loadSessions();
    return setStatus(r.removed ? "已彻底删除" : "已删除（磁盘上没有对应文件）");
  }
  if (act === "fork") {
    btn.disabled = true;
    try {
      setStatus("正在分叉…");
      const r = await fetch("/api/fork", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: id }),
      });
      const d = await r.json();
      if (d.sessionId) {
        await loadSessions();
        setStatus(`已分叉为 ${d.sessionId.slice(0, 8)}`);
      } else setStatus(`分叉失败：${d.error || "未知错误"}`);
    } catch (e) {
      setStatus(`分叉失败：${e.message}`);
    } finally {
      btn.disabled = false;
    }
  }
}

function getCollapsed() {
  try {
    return new Set(JSON.parse(localStorage.getItem("collapsedGroups") || "[]"));
  } catch {
    return new Set();
  }
}

function newSessionIn(cwd) {
  if (state.busy) return;
  state.current = null;
  state.turn = null;
  state.viewSessions = new Set();
  els.cwd.value = cwd;
  try { lsSet("lastCwd", cwd); } catch { /* 隐私模式 */ }
  const who = state.engine === "codex" ? "Codex" : "Claude";
  els.messages.innerHTML = `<div class="empty"><h1>新会话</h1><p>将在 <code>${esc(cwd)}</code> 下用 <b>${who}</b> 新建会话，输入第一条消息即可。<br><span class="dim">用哪个 CLI 在输入框上方选</span></p></div>`;
  paintEngine();
  renderList();
  els.input.focus();
}

/* ------------------------------------------------ 打开会话 */
async function openSession(id, cwd) {
  // 切走前，把没发出去的那半句留在这个会话里，别带到下一个会话去
  if (state.current && state.current !== id) {
    const draft = els.input.value;
    if (draft.trim()) state.drafts.set(state.current, draft);
    else state.drafts.delete(state.current);
  }
  // 切走前，把当前会话「正在跑的回合」（DOM + 思考/动作计数）存起来，切回来接着数
  if (state.current && state.current !== id) {
    if (state.turn) {
      state.liveCache.set(state.current, {
        turn: state.turn,
        els: [...els.messages.querySelectorAll('[data-live="1"]')],
      });
    }
    // 关键：把这些实时节点从 DOM 上摘掉。
    // renderWindow 会“保留 [data-live=1] 的节点不重画”，要是留着，
    // 它们会被原样搬进刚切过去的那个会话里——看着就是“对话被带过去了”。
    for (const el of els.messages.querySelectorAll('[data-live="1"]')) el.remove();
  }
  // 点下去就先切：「高亮 + 引擎 + 占位」立刻响应，别让人以为点了没反应
  const seq = (state.openSeq = (state.openSeq || 0) + 1);
  state.current = id;
  state.turn = null;
  state.viewSessions = new Set([id]);
  const engineHint = (state.sessions.find((s) => s.id === id) || {}).engine || "";
  if (engineHint) { state.engine = engineHint; paintEngine(); }
  state.busy = !!state.busyIds.has(id);
  paintSendMode(state.busy);
  renderList();
  const slowTimer = setTimeout(() => {
    if (seq !== state.openSeq) return;
    els.messages.innerHTML = `<div class="empty"><p>正在打开会话 ${esc(id.slice(0, 8))}…</p></div>`;
    setStatus("正在打开会话…");
  }, 120);

  let data;
  try {
    const r = await fetch(`/api/session?id=${encodeURIComponent(id)}${engineHint ? `&engine=${engineHint}` : ""}`);
    if (seq !== state.openSeq) return; // 期间又点了别的会话，这次结果作废
    if (!r.ok) throw new Error(`服务端返回 ${r.status}`);
    data = await r.json();
    if (seq !== state.openSeq) return;
  } catch (e) {
    if (seq !== state.openSeq) return;
    setStatus(`打开会话失败：${e.message}`);
    els.messages.innerHTML = `<div class="empty"><p>打开会话失败：${esc(e.message)}</p><p class="dim">再点一次这个会话，或按 ⟳ 刷新列表</p></div>`;
    return;
  } finally {
    clearTimeout(slowTimer);
  }
  state.engine = data.meta?.engine || data.engine || engineHint || state.engine; // 刚开跑的会话还没 meta，用服务端给的空壳里的 engine
  paintEngine();
  state.busy = state.busyIds.has(id);
  paintSendMode(state.busy);
  try { lsSet("lastSession", id); } catch { /* 隐私模式 */ }
  closeSidebar(); // 手机上选完会话就把侧栏收起来

  // 标签：不存在则追加
  if (!state.tabs.some((t) => t.id === id)) {
    state.tabs.push({ id, cwd: cwd || data.meta?.cwd || "", title: data.meta?.title || "" });
  }
  state.unread.delete(id);
  renderTabs();
  persistTabs();

  if (cwd) els.cwd.value = cwd;
  try { lsSet("lastCwd", els.cwd.value); } catch { /* 隐私模式 */ }

  loadPlanFor(id);
  refreshGoal(id);

  closeFind();
  const items = data.items || [];
  state.items = items;
  if (!items.length) {
    els.messages.innerHTML = `<div class="empty"><p>这个会话还没有可显示的内容。</p></div>`;
  } else {
    renderWindow(Math.max(0, items.length - HISTORY_WINDOW), true);
  }
  // 这个会话之前跑着、被切走了：把那段实时回合接回去（“思考 N 段”不从 1 重新数）
  const cachedLive = state.liveCache.get(id);
  if (cachedLive) {
    state.liveCache.delete(id);
    const from = cachedLive.turn.fromIndex;
    // 这一轮的内容已经由那块实时 DOM 呈现了，历史里同段内容别再画一遍（否则回答会出现两次）
    // from 必须是「确切的回合起点」才敢截断，起点未知（0）就宁可留着历史
    if (typeof from === "number" && from > 0 && from <= items.length) {
      state.items = items.slice(0, from);
      renderWindow(Math.max(0, state.items.length - HISTORY_WINDOW), true);
    }
    state.turn = cachedLive.turn;
    for (const el of cachedLive.els) els.messages.appendChild(el);
    // 切走这段时间里攒下的事件按顺序补放：等于“一直没走”，不会被截断成半截
    const buf = state.eventBuf.get(id);
    if (buf) {
      state.eventBuf.delete(id);
      replayQueued(id, buf.events);
    }
  } else {
    // 没有实时 DOM 可接（比如从别处发起的、或切走时还没开始出东西）：
    // 只要攒着事件，就从最后一条用户消息处重画，再把事件放一遍
    const buf = state.eventBuf.get(id);
    state.eventBuf.delete(id);
    if (buf && buf.events.length) {
      let u = -1;
      for (let i = state.items.length - 1; i >= 0; i--) {
        if (state.items[i].kind === "user") { u = i; break; }
      }
      state.turn = null;
      if (u >= 0 && u + 1 < state.items.length) {
        state.items = state.items.slice(0, u + 1);
        renderWindow(Math.max(0, state.items.length - HISTORY_WINDOW), false);
      }
      replayQueued(id, buf.events);
    }
  }
  // 有实时回合在画了，就别再顶一句“还没有可显示的内容”
  if (state.turn) els.messages.querySelector(".empty")?.remove();
  els.input.value = state.drafts.get(id) || "";
  els.input.dispatchEvent(new window.Event("input", { bubbles: true })); // 让输入框按内容重新撑高
  scrollBottom(true);
  if (data.broken > 0) showBrokenBar(id, data.broken);
  renderList();
  updateCtx(id);
  buildOutline();
  setStatus(`已打开会话 ${id.slice(0, 8)} · ${items.length} 条消息${items.length > HISTORY_WINDOW ? `（先显示最近 ${HISTORY_WINDOW} 条）` : ""}`);
}

/** 切回会话时补放后台攒的事件（静默：不弹提示、不动滚动条以外的东西） */
function replayQueued(id, events) {
  if (!events || !events.length) return;
  for (const ev of events) {
    try {
      handleClaudeEvent(id, ev);
    } catch (e) {
      console.error("replay event failed", ev?.type, e);
    }
  }
  scrollBottom(false);
}
/* 长回复默认收起，只露开头；点一下看全文 */
const COLLAPSE_LIMIT = 800;

function maybeCollapse(contentEl) {
  if (!contentEl || !state.collapseLong) return;
  const wrap = contentEl.closest(".msg");
  if (!wrap || wrap.dataset.collapsible === "1") return;
  const text = contentEl.textContent || "";
  if (text.length < COLLAPSE_LIMIT) return;

  wrap.dataset.collapsible = "1";
  contentEl.classList.add("collapsed");

  const btn = document.createElement("button");
  btn.className = "expand-btn";
  btn.type = "button";
  const label = () => (contentEl.classList.contains("collapsed")
    ? `展开全文（${text.length.toLocaleString("zh-CN")} 字）`
    : "收起");
  btn.textContent = label();
  btn.addEventListener("click", () => {
    contentEl.classList.toggle("collapsed");
    btn.textContent = label();
  });
  wrap.querySelector(".body").appendChild(btn);
}

function paintCollapseBtn() {
  els.collapseBtn.classList.toggle("on", state.collapseLong);
  els.collapseBtn.title = state.collapseLong
    ? "长回复折叠：开（超过 800 字默认收起）"
    : "长回复折叠：关（点击开启）";
}

/* 会话文件有损坏行时给个修复入口 */
function showBrokenBar(id, broken) {
  const bar = document.createElement("div");
  bar.className = "broken-bar";
  bar.innerHTML = `<span>⚠ 这个会话文件里有 <b>${broken}</b> 行读不出来（进程被强杀或断电常见），这部分内容没显示。</span>
    <button class="ghost" type="button">备份并修复</button>`;
  const btn = bar.querySelector("button");
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    btn.textContent = "修复中…";
    const r = await fetch("/api/session-repair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }).then((x) => x.json());
    if (r.error) {
      setStatus(`修复失败：${r.error}`);
      btn.disabled = false;
      btn.textContent = "备份并修复";
      return;
    }
    setStatus(`已丢掉 ${r.removed} 行损坏数据，原文件备份为 ${pathName(r.backup || "")}`);
    await openSession(id, els.cwd.value.trim());
  });
  els.messages.prepend(bar);
}

/* 长会话分段渲染：默认只画最近 HISTORY_WINDOW 条，往上翻再加载 */
const HISTORY_WINDOW = 80;
const HISTORY_STEP = 60;
let historyMode = false;
// 历史渲染的落点：平时是 #messages；「显示更早」时指向一个 fragment，只画新增那段
let renderHost = null;
const emit = (el) => (renderHost || els.messages).appendChild(el);

/** 只画 items[from, to) 这一段（落到 renderHost，默认 #messages） */
function renderItems(from, to) {
  const items = state.items || [];
  const end = Math.max(0, Math.min(to, items.length));
  // 一轮里改过的文件攒着，等这一轮结束在末尾放一张“已编辑 N 个文件”
  let turnEdits = new Map();
  const flushTurnEdits = () => {
    if (!turnEdits.size) return;
    emit(makeChangedCard(turnEdits));
    turnEdits = new Map();
  };
  for (let i = Math.max(0, from); i < end; i++) {
    const it = items[i];
    try {
      // 连续的工具调用并成一张卡（“已编辑 3 个文件 +12 -4”），单个照旧
      if (it.kind === "user" || it.kind === "summary") {
        if (it.kind === "user" && String(it.text || "").trim()) flushTurnEdits();
        appendHistoryItem(it);
      } else {
        // 一个 turn：从这条到下一个用户消息，中间的思考/命令/读文件/图片/任务输出
        // 全部叠成一段，只留最后一段回答（和较长的中间结论）露在外面
        const seg = [it];
        while (i + 1 < end && items[i + 1].kind !== "user" && items[i + 1].kind !== "summary") seg.push(items[++i]);
        renderTurn(seg, turnEdits);
      }
    } catch (e) {
      const d = document.createElement("div");
      d.className = "dim";
      d.textContent = `[渲染失败] ${it?.kind || "未知"}：${e.message}`;
      emit(d);
      console.error("appendHistoryItem failed", it, e);
    }
  }
  flushTurnEdits();
}

function makeLoadEarlierBtn(start) {
  const btn = document.createElement("button");
  btn.className = "load-earlier";
  btn.textContent = `↑ 显示更早的 ${Math.min(HISTORY_STEP, start)} 条（还有 ${start} 条未显示）`;
  btn.addEventListener("click", loadEarlier);
  return btn;
}

/**
 * 往上加载：只把新增的那 60 条插到最前面，已有 DOM 一个都不动。
 * 这样滚动条不会跳，你原来正在看的那一行还停在原处，接着往上滑就行。
 */
function loadEarlier() {
  const from = Math.max(0, state.loadedFrom || 0);
  if (from <= 0) return;
  const newStart = Math.max(0, from - HISTORY_STEP);
  const oldBtn = els.messages.querySelector(".load-earlier");

  // 锚点 = 视口里第一条还看得见的东西，加载完把它放回同一个位置
  const boxTop = els.messages.getBoundingClientRect().top;
  const anchor = [...els.messages.children].find(
    (el) => el !== oldBtn && el.getBoundingClientRect().bottom > boxTop
  );
  const anchorTop = anchor ? anchor.getBoundingClientRect().top : 0;

  const frag = document.createDocumentFragment();
  renderHost = frag;
  historyMode = true;
  try {
    renderItems(newStart, from);
  } catch (e) {
    console.error("loadEarlier failed", e);
  } finally {
    renderHost = null;
    historyMode = false;
  }

  if (oldBtn) oldBtn.remove();
  const newBtn = newStart > 0 ? makeLoadEarlierBtn(newStart) : null;
  if (newBtn) els.messages.insertBefore(newBtn, els.messages.firstChild);
  els.messages.insertBefore(frag, newBtn ? newBtn.nextSibling : els.messages.firstChild);
  state.loadedFrom = newStart;

  // 立刻对准（scroll-behavior: smooth 会把补偿动画播出来，看着就像被拽走）
  const prevBehavior = els.messages.style.scrollBehavior;
  els.messages.style.scrollBehavior = "auto";
  if (anchor && anchor.isConnected) els.messages.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
  requestAnimationFrame(() => { els.messages.style.scrollBehavior = prevBehavior; });
  updateJumpBtn();
  buildOutline();
}

function renderWindow(from, stickBottom = false) {
  const items = state.items || [];
  const start = Math.max(0, Math.min(from, items.length));
  const live = [...els.messages.querySelectorAll('[data-live="1"]')];

  renderHost = null;
  els.messages.innerHTML = "";
  if (start > 0) els.messages.appendChild(makeLoadEarlierBtn(start));

  historyMode = true;
  try {
    renderItems(start, items.length);
  } finally {
    historyMode = false;
  }

  for (const el of live) els.messages.appendChild(el);
  state.loadedFrom = start;
  if (stickBottom) scrollBottom(true);
  buildOutline();
}

/** 静默把当前会话的消息列表刷新一遍（不动 DOM，只更新分页用的数组） */
async function refreshItemsQuietly() {
  const id = state.current;
  if (!id) return;
  try {
    const r = await fetch(`/api/session?id=${encodeURIComponent(id)}${state.engine ? `&engine=${state.engine}` : ""}`);
    if (!r.ok) return;
    const d = await r.json();
    if (state.current !== id) return;
    state.items = d.items || [];
  } catch { /* 刷新失败不影响显示 */ }
}

/* ------------------------------------------------ 多标签栏 */
function renderTabs() {
  if (state.tabs.length === 0) {
    els.tabbar.classList.add("hidden");
    els.tabbar.innerHTML = "";
    return;
  }
  els.tabbar.classList.remove("hidden");
  els.tabbar.innerHTML = state.tabs.map((t) => {
    const name = t.title || sessionTitle(t.id) || t.id.slice(0, 8);
    const active = t.id === state.current;
    const unread = state.unread.has(t.id) && !active;
    const eng = (state.sessions.find((s) => s.id === t.id) || {}).engine || (t.engine || "claude");
    return `<div class="tab ${active ? "active" : ""} ${unread ? "unread" : ""}" data-id="${esc(t.id)}" title="${esc(name)}">
      <span class="dot"></span><span class="tt">${eng === "codex" ? '<span class="eng-badge codex">C</span> ' : '<span class="eng-badge claude">Cl</span> '}${esc(name)}</span><span class="x" data-close="1">✕</span>
    </div>`;
  }).join("");

  els.tabbar.querySelectorAll(".tab").forEach((el) => {
    el.addEventListener("click", async (e) => {
      const id = el.dataset.id;
      if (e.target.dataset.close) {
        closeTab(id);
        return;
      }
      if (id !== state.current) await openSession(id, state.tabs.find((t) => t.id === id)?.cwd);
    });
  });
}

function persistTabs() {
  try {
    lsSet("openTabs", JSON.stringify(state.tabs.map((t) => t.id)));
  } catch { /* ignore */ }
}

function sessionTitle(id) {
  return state.sessions.find((s) => s.id === id)?.title || "";
}

async function closeTab(id) {
  const idx = state.tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  state.tabs.splice(idx, 1);
  state.unread.delete(id);
  persistTabs();
  if (state.current === id) {
    const next = state.tabs[idx] || state.tabs[idx - 1];
    if (next) {
      await openSession(next.id, next.cwd);
    } else {
      state.current = null;
      state.turn = null;
      els.messages.innerHTML = `<div class="empty"><h1>新会话</h1><p>直接输入消息即可。</p></div>`;
      updateCtx(null);
    }
  }
  renderTabs();
}

function appendHistoryItem(it) {
  if (it.kind === "summary") {
    const d = document.createElement("div");
    d.className = "dim";
    d.style.margin = "6px 0 14px";
    d.textContent = `摘要：${it.text}`;
    emit(d);
    return;
  }
  if (it.kind === "user") return appendBubble("user", it.text, false, it.images, it.ts);
  if (it.kind === "assistant") {
    const content = appendBubble("assistant", it.text, true, [], it.ts);
    maybeCollapse(content);
    return content;
  }
  if (it.kind === "thinking") {
    emit(makeThinkingEl(it.text));
    return;
  }
  if (it.kind === "tool_use") {
    const card = makeToolCard(it);
    if (it.result) card.resultEl.innerHTML = toolResultHtml(it.result);
    emit(card.wrap);
    return;
  }
}

/** 思考过程：默认折叠，点标题才展开（思考往往很长，别顶掉回答） */
function makeThinkingEl(text) {
  const d = document.createElement("details");
  d.className = "thinking";
  const s = document.createElement("summary");
  s.innerHTML = `<span class="th-ico">💭</span><span class="th-label">思考过程</span><span class="th-count"></span>`;
  const body = document.createElement("div");
  body.className = "thinking-body";
  body.textContent = text || "";
  d.appendChild(s);
  d.appendChild(body);
  paintThinkingCount(d, text);
  return d;
}

function paintThinkingCount(d, text) {
  const n = String(text || "").length;
  const c = d.querySelector(".th-count");
  if (c) c.textContent = n ? `· ${n.toLocaleString()} 字` : "· 空";
  d.classList.toggle("empty", !n);
}

/** 这一轮的思考：作为一条「💭 思考」行进工具段里，实时更新，始终折叠 */
function ensureThinkingEl(t) {
  if (t.thinkingEl) return t.thinkingEl;
  const st = liveStack(t);
  const d = document.createElement("details");
  d.className = "thinking";
  const s = document.createElement("summary");
  s.innerHTML = `<span class="th-ico">💭</span><span class="th-label">思考中</span><span class="th-count"></span>`;
  const body = document.createElement("div");
  body.className = "thinking-body";
  d.appendChild(s);
  d.appendChild(body);
  st.body.appendChild(d);
  st.thinks = (st.thinks || 0) + 1;
  paintStack(st, !st.done);
  t.thinkingEl = d;
  return d;
}

function paintLiveThinking(t) {
  const d = ensureThinkingEl(t);
  d.querySelector(".thinking-body").textContent = t.thinking || "";
  paintThinkingCount(d, t.thinking);
  const label = d.querySelector(".th-label");
  if (label) label.textContent = t.thinkingDone ? "思考过程" : "思考中";
}
function appendBubble(role, text, markdown = false, images = [], ts = null) {
  const wrap = document.createElement("div");
  wrap.className = `msg ${role}`;
  wrap.dataset.role = role;
  if (!historyMode) wrap.dataset.live = "1";
  const when = ts || new Date().toISOString();
  wrap.dataset.ts = when;
  wrap.innerHTML = `
    <div class="avatar">${role === "user" ? "你" : "✦"}</div>
    <div class="body">
      <div class="role">${role === "user" ? "你" : aiName()}<span class="msg-time" title="${esc(when)}">${fmtTime(when)}</span></div>
      <div class="tools"></div>
      <div class="content"></div>
    </div>`;
  const content = wrap.querySelector(".content");

  for (const img of images || []) {
    const el = document.createElement("img");
    el.className = "msg-img";
    el.src = img.url || img.dataUrl || `data:${img.mediaType || "image/png"};base64,${img.data}`;
    el.alt = "粘贴的图片";
    el.title = "点开看大图";
    el.addEventListener("click", () => openImageLightbox(el.src, ""));
    content.appendChild(el);
  }

  if (text) {
    const div = document.createElement("div");
    if (markdown) div.innerHTML = renderMarkdown(text);
    else { div.style.whiteSpace = "pre-wrap"; div.textContent = text; }
    content.appendChild(div);
  }

  if (role === "user" && text) {
    wrap.dataset.text = text;
    const btn = document.createElement("button");
    btn.className = "msg-edit";
    btn.textContent = "✎ 编辑重发";
    btn.title = "从这条之前分叉，用改后的文字重发";
    btn.addEventListener("click", () => openEditModal(wrap));
    wrap.querySelector(".body").appendChild(btn);
  }

  emit(wrap);
  return content;
}

/* ------------------------------------------------ 并排 diff */
function diffRows(aText, bText) {
  const a = String(aText ?? "").split("\n");
  const b = String(bText ?? "").split("\n");
  const n = a.length, m = b.length;
  if (n * m > 250000) return null; // 太大就别算 LCS 了

  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const rows = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { rows.push({ t: "ctx", l: a[i], r: b[j] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { rows.push({ t: "del", l: a[i], r: null }); i++; }
    else { rows.push({ t: "add", l: null, r: b[j] }); j++; }
  }
  while (i < n) rows.push({ t: "del", l: a[i++], r: null });
  while (j < m) rows.push({ t: "add", l: null, r: b[j++] });
  return rows;
}

function sbsTable(rows, max = 400) {
  const shown = rows.slice(0, max);
  const body = shown.map((r) => {
    const cls = r.t === "ctx" ? "" : ` class="sbs-${r.t}"`;
    return `<tr${cls}><td class="sbs-l">${r.l == null ? "" : esc(r.l)}</td><td class="sbs-r">${r.r == null ? "" : esc(r.r)}</td></tr>`;
  }).join("");
  const more = rows.length > max ? `<tr><td colspan="2" class="sbs-more">… 还有 ${rows.length - max} 行未显示</td></tr>` : "";
  return `<div class="sbs-wrap"><table class="sbs"><thead><tr><th>旧</th><th>新</th></tr></thead><tbody>${body}${more}</tbody></table></div>`;
}

function sideBySideHtml(oldText, newText) {
  const rows = diffRows(oldText, newText);
  if (!rows) {
    return `<div class="sbs-fallback"><div class="sbs-note">改动过大，改用上下对照</div>
      <pre class="diff-block">${esc(oldText)}</pre><pre class="diff-block">${esc(newText)}</pre></div>`;
  }
  return sbsTable(rows);
}

/** git 的 unified diff 文本 -> 并排 */
function unifiedToSideBySide(diffText) {
  const lines = String(diffText ?? "").split("\n");
  const rows = [];
  for (const line of lines) {
    if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ")) continue;
    if (line.startsWith("@@")) { rows.push({ t: "hunk", l: line, r: "" }); continue; }
    if (line.startsWith("-")) rows.push({ t: "del", l: line.slice(1), r: null });
    else if (line.startsWith("+")) rows.push({ t: "add", l: null, r: line.slice(1) });
    else if (line.startsWith(" ")) rows.push({ t: "ctx", l: line.slice(1), r: line.slice(1) });
  }
  // 相邻的删除+新增合到同一行两侧
  const merged = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].t === "del" && rows[i + 1]?.t === "add") {
      merged.push({ t: "chg", l: rows[i].l, r: rows[i + 1].r });
      i++;
    } else merged.push(rows[i]);
  }
  if (!merged.length) return `<pre class="diff-block">${esc(diffText)}</pre>`;
  const html = sbsTable(merged, 600);
  return html.replace(/class="sbs-hunk"/g, 'class="sbs-hunk" colspan="2"');
}

/* ------------------------------------------------ 工具卡片 */
const TOOL_ICON = {
  Read: "📖", Write: "📝", Edit: "✏️", MultiEdit: "✏️", NotebookEdit: "📓",
  Bash: "⌘", Grep: "🔎", Glob: "🔎", WebFetch: "🌐", WebSearch: "🌐",
  TodoWrite: "☑️", Task: "🤖", Agent: "🤖", Skill: "🧩",
};
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "ApplyPatch"]);

function toolIcon(name) { return TOOL_ICON[name] || "🛠"; }

/** 文件名以上一级目录做区分，长路径不撑爆一行 */
function shortFile(p) {
  const s = String(p || "");
  if (!s) return "";
  const parts = s.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return s;
  return ".../" + parts.slice(-2).join("/");
}

function toolSummary(name, input) {
  if (!input || !Object.keys(input).length) return "";
  if (input.command) return String(input.command).slice(0, 160);
  if (input.file_path) return shortFile(input.file_path);
  if (input.notebook_path) return shortFile(input.notebook_path);
  if (input.path) return shortFile(input.path);
  if (input.pattern) return String(input.pattern).slice(0, 120);
  if (input.query) return String(input.query).slice(0, 120);
  if (input.url) return String(input.url).slice(0, 120);
  if (input.description) return String(input.description).slice(0, 120);
  if (Array.isArray(input.todos)) return `${input.todos.length} 项待办`;
  const j = JSON.stringify(input);
  return j && j !== "{}" ? j.slice(0, 120) : "";
}

/** 这次改动大致加/删了多少行（用 old_string / new_string / content 估） */
function diffStat(input) {
  if (!input) return { add: 0, del: 0 };
  const lines = (s) => (typeof s === "string" && s ? s.split("\n").length : 0);
  // codex 的 apply_patch：files 里已经是逐文件的 +N -M
  if (Array.isArray(input.files) && input.files.length) {
    return input.files.reduce((a, f) => ({ add: a.add + (f.add || 0), del: a.del + (f.del || 0) }), { add: 0, del: 0 });
  }
  if (input.old_string !== undefined || input.new_string !== undefined) {
    return { add: lines(input.new_string), del: lines(input.old_string) };
  }
  if (input.content) return { add: lines(input.content), del: 0 };
  if (typeof input.patch === "string" && input.patch) {
    let add = 0;
    let del = 0;
    for (const l of input.patch.split("\n")) {
      if (l.startsWith("+") && !l.startsWith("+++")) add++;
      else if (l.startsWith("-") && !l.startsWith("---")) del++;
    }
    return { add, del };
  }
  return { add: 0, del: 0 };
}

function makeToolCard(item) {
  const wrap = document.createElement("div");
  wrap.className = "tool";
  wrap.innerHTML = `
    <div class="tool-head">
      <span class="tool-ico">${toolIcon(item.name)}</span>
      <span class="tool-name">${esc(item.name)}</span>
      <span class="tool-sum">${esc(toolSummary(item.name, item.input))}</span>
      <span class="tool-state">${item.result ? (item.result.isError ? "失败" : "完成") : "运行中…"}</span>
    </div>
    <div class="tool-body"></div>`;
  const body = wrap.querySelector(".tool-body");
  const inputJson = JSON.stringify(item.input ?? {}, null, 2);
  body.innerHTML = toolInputHtml(item.name, item.input, inputJson);
  // 结果区先占位，后续（历史还原 / 流式）都往这里塞
  const resultEl = document.createElement("div");
  resultEl.className = "tool-result";
  body.appendChild(resultEl);
  wrap.querySelector(".tool-head").addEventListener("click", () => wrap.classList.toggle("open"));
  if (item.result?.isError) wrap.classList.add("open");
  return {
    wrap, body, resultEl,
    setResult(html) { resultEl.innerHTML = html; },
    setInput(input) {
      // 流式时先是空 input，assistant 完整消息到了再补摘要，别一直显示 {}
      const sum = wrap.querySelector(".tool-sum");
      if (sum) sum.textContent = toolSummary(item.name, input);
      body.innerHTML = toolInputHtml(item.name, input, JSON.stringify(input ?? {}, null, 2));
      body.appendChild(resultEl);
    },
  };
}

/**
 * 把连续的工具调用并成一张卡（模仿 dsh）：
 *   ✏️ 已编辑 3 个文件           +94 -23
 *      D:/a/b.txt                +32 -0
 *      ...
 */
/**
 * 一段「非回答内容」= 连续的思考 + 工具调用，整段折叠成一行（DSH 那样），
 * 点开才按原顺序铺开：💭 思考 / 🔧 工具卡；纯改文件的段只进末尾的改动卡。
 */
/**
 * 渲染「一轮」：中间的过程内容（思考 / 命令 / 读写 / 搜索 / 任务输出）合成一段，
 * 最后一段回答永远露在外面，较长的中间结论（≥300 字）也单独显示，别把正文藏了。
 */
function renderTurn(seg, turnEdits) {
  let lastAsst = -1;
  let lastAction = -1;
  for (let k = seg.length - 1; k >= 0; k--) {
    const kind = seg[k].kind;
    if (lastAsst < 0 && kind === "assistant") lastAsst = k;
    if (lastAction < 0 && (kind === "thinking" || kind === "tool_use" || kind === "tool_result")) lastAction = k;
    if (lastAsst >= 0 && lastAction >= 0) break;
  }

  // 露在外面的回答：本轮的收尾回答、够长的中间结论、以及后面已经没有动作的正文
  const visible = new Set();
  seg.forEach((it, k) => {
    if (it.kind !== "assistant") return;
    const long = String(it.text || "").length >= 300;
    if (k === lastAsst || long || k > lastAction) visible.add(k);
  });

  let group = [];
  const flush = () => {
    if (!group.length) return;
    renderRun(group, turnEdits);
    group = [];
  };
  seg.forEach((it, k) => {
    if (visible.has(k)) { flush(); appendHistoryItem(it); return; }
    if (it.kind === "tool_result") return;          // 结果已并进工具卡
    if (it.kind === "assistant") { group.push({ kind: "narration", text: it.text }); return; }
    group.push(it);
  });
  flush();
}
function renderRun(run, turnEdits) {
  const thinks = run.filter((r) => r.kind === "thinking");
  const tools = run.filter((r) => r.kind === "tool_use");
  const isEdit = (c) => EDIT_TOOLS.has(c.name) && (c.input?.file_path || c.input?.notebook_path);
  const editCalls = tools.filter(isEdit);

  // 纯改文件的调用：攒到这一轮的「已编辑 N 个文件」，不在段里重复列
  for (const c of editCalls) {
    const p = c.input.file_path || c.input.notebook_path;
    const s = diffStat(c.input);
    const prev = turnEdits.get(p) || { add: 0, del: 0 };
    turnEdits.set(p, { add: prev.add + s.add, del: prev.del + s.del });
  }

  const rest = tools.filter((c) => !isEdit(c));
  if (!thinks.length && !rest.length) return; // 整段都是改文件，交给改动卡

  const wrap = document.createElement("div");
  wrap.className = "tstack run";
  wrap.innerHTML = `
    <div class="tstack-head">
      <span class="tstack-ico">🛠</span>
      <span class="tstack-title"></span>
      <span class="tstack-caret">⌄</span>
    </div>
    <div class="tstack-body"></div>`;
  const body = wrap.querySelector(".tstack-body");

  // 按原顺序铺：思考、工具（相邻工具合成一组），改文件的跳过
  for (let k = 0; k < run.length; k++) {
    const r = run[k];
    if (r.kind === "thinking") { body.appendChild(makeThinkingEl(r.text)); continue; }
    if (r.kind === "narration") {
      const note = document.createElement("div");
      note.className = "tstack-note";
      note.textContent = r.text;
      body.appendChild(note);
      continue;
    }
    if (isEdit(r)) continue;
    const grp = [r];
    while (k + 1 < run.length && run[k + 1].kind === "tool_use" && !isEdit(run[k + 1])) grp.push(run[++k]);
    if (grp.length >= 2) {
      body.appendChild(makeToolGroup(grp));
    } else {
      const card = makeToolCard(grp[0]);
      if (grp[0].result) card.resultEl.innerHTML = toolResultHtml(grp[0].result);
      body.appendChild(card.wrap);
    }
  }

  wrap.querySelector(".tstack-title").textContent = runSummary(thinks.length, rest, editCalls);
  wrap.querySelector(".tstack-head").addEventListener("click", () => wrap.classList.toggle("open"));
  emit(wrap);
}

/** 这一段的摘要：「思考 2 段 · 读取 1 个文件 · 运行 2 条命令 · 修改 1 个文件」 */
function runSummary(thinkCount, tools, editCalls) {
  const edits = new Set(editCalls.map((c) => c.input.file_path || c.input.notebook_path));
  const reads = tools.filter((c) => c.name === "Read").length;
  const bash = tools.filter((c) => c.name === "Bash").length;
  const search = tools.filter((c) => c.name === "Grep" || c.name === "Glob").length;
  const other = tools.length - reads - bash - search;
  const parts = [];
  if (thinkCount) parts.push(`思考 ${thinkCount} 段`);
  if (reads) parts.push(`读取 ${reads} 个文件`);
  if (bash) parts.push(`运行 ${bash} 条命令`);
  if (search) parts.push(`搜索 ${search} 次`);
  if (edits.size) parts.push(`修改 ${edits.size} 个文件`);
  if (other > 0) parts.push(`${other} 次工具调用`);
  return parts.join(" · ") || "工具调用";
}
function makeToolGroup(calls) {
  const wrap = document.createElement("div");
  wrap.className = "tgroup";

  const edits = calls.filter((c) => EDIT_TOOLS.has(c.name));
  const reads = calls.filter((c) => c.name === "Read");
  const bash = calls.filter((c) => c.name === "Bash");
  const searches = calls.filter((c) => c.name === "Grep" || c.name === "Glob");

  let ico, title;
  if (edits.length) {
    const files = new Set(edits.map((c) => c.input?.file_path || c.input?.notebook_path || "?"));
    ico = "✏️";
    title = `已编辑 ${files.size} 个文件`;
    const rest = calls.length - edits.length;
    if (rest > 0) title += ` · 另 ${rest} 次调用`;
  } else if (bash.length === calls.length) {
    ico = "⌘";
    title = `运行 ${bash.length} 条命令`;
  } else if (reads.length === calls.length) {
    ico = "📖";
    title = `读取 ${new Set(reads.map((c) => c.input?.file_path || "?")).size} 个文件`;
  } else if (searches.length === calls.length) {
    ico = "🔎";
    title = `${searches.length} 次搜索`;
  } else {
    ico = "🛠";
    title = `${calls.length} 次工具调用`;
  }

  let add = 0, del = 0;
  for (const c of calls) {
    if (!EDIT_TOOLS.has(c.name)) continue;
    const s = diffStat(c.input);
    add += s.add;
    del += s.del;
  }
  const stat = add || del
    ? `<span class="tstat"><b class="tadd">+${add}</b> <b class="tdel">-${del}</b></span>`
    : "";

  const failed = calls.some((c) => c.result?.isError);

  wrap.innerHTML = `
    <div class="tgroup-head">
      <span class="tgroup-ico">${ico}</span>
      <span class="tgroup-title">${esc(title)}</span>
      ${stat}
      ${failed ? `<span class="tgroup-err">有失败</span>` : ""}
      <span class="tgroup-caret">⌄</span>
    </div>
    <div class="tgroup-body"></div>`;

  const body = wrap.querySelector(".tgroup-body");
  const MAX_ROWS = 8;
  const rows = [];
  const detailFor = (call) => {
    if (!call._detail) {
      const card = makeToolCard({ ...call, result: call.result });
      if (call.result) card.setResult(toolResultHtml(call.result));
      call._detail = card.wrap;
    }
    return call._detail;
  };

  calls.forEach((call, idx) => {
    const row = document.createElement("div");
    row.className = "tgroup-row";
    const isEdit = EDIT_TOOLS.has(call.name);
    const text = toolSummary(call.name, call.input) || call.name;
    const s = isEdit ? diffStat(call.input) : null;
    // 整组都失败时只在头部标一次，混合结果才在行上标
    const showErr = call.result?.isError && !failed;
    row.innerHTML = `
      <span class="tgroup-ico">${toolIcon(call.name)}</span>
      <span class="tname">${esc(text)}</span>
      ${s && (s.add || s.del) ? `<span class="tstat"><b class="tadd">+${s.add}</b> <b class="tdel">-${s.del}</b></span>` : ""}
      ${showErr ? `<span class="tgroup-err">失败</span>` : ""}`;
    if (idx >= MAX_ROWS) row.classList.add("tgroup-more");
    body.appendChild(row);
    rows.push({ row, call });

    // 点一行展开这次调用的完整输入/输出
    row.addEventListener("click", () => {
      const d = detailFor(call);
      if (d.parentElement === body && d.classList.contains("open")) {
        d.remove();
        return;
      }
      d.classList.add("open");
      row.after(d);
    });
  });

  // 行太多先收着，点「全部」再展开
  if (calls.length > MAX_ROWS) {
    const more = document.createElement("button");
    more.className = "tgroup-more-btn";
    more.textContent = `全部 ${calls.length} 条 ⌄`;
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      const on = wrap.classList.toggle("all");
      more.textContent = on ? "收起 ⌃" : `全部 ${calls.length} 条 ⌄`;
    });
    body.appendChild(more);
  }

  // 有改动的默认展开（文件列表就是这一段的摘要），其它先叠着
  let expanded = edits.length > 0;
  const head = wrap.querySelector(".tgroup-head");
  head.addEventListener("click", () => {
    expanded = !expanded;
    wrap.classList.toggle("open", expanded);
  });
  wrap.classList.toggle("open", expanded);
  return wrap;
}

function toolInputHtml(name, input, json) {
  if (name === "Edit" && input?.old_string !== undefined) {
    return sideBySideHtml(input.old_string, input.new_string ?? "");
  }
  if ((name === "Write" || name === "NotebookEdit") && input?.content) {
    return `<pre><code>${esc(String(input.content).slice(0, 20000))}</code></pre>`;
  }
  return `<pre><code>${esc(json.slice(0, 20000))}</code></pre>`;
}

function toolResultHtml(result) {
  const cls = result.isError ? "err" : "";
  const body = String(result.text ?? "").slice(0, 20000);
  return `<pre class="${cls}"><code>${esc(body)}</code></pre>`;
}

/* ------------------------------------------------ 发送 / 流式 */
function setStatus(t) { els.status.textContent = t; }
/** 是否还贴着底（差 24px 以内算） */
function atBottom(eps = 24) {
  const m = els.messages;
  return m.scrollHeight - m.scrollTop - m.clientHeight <= eps;
}

/**
 * 跟不跟着输出走，只看一件事：你还在不在底部。
 * 自己往上翻过（哪怕只翻了一屏）就不再拽你，改成右下角浮按钮喊你回来；
 * force=true 只给「发消息 / 打开会话 / 点回到最新」用。
 */
function scrollBottom(force = false) {
  const m = els.messages;
  if (force) state.stickBottom = true;
  if (state.stickBottom) m.scrollTop = m.scrollHeight;
  updateJumpBtn();
}

/** 离开底部太远时，右下角浮一个「回到最新」；点它或 Ctrl/⌘ + End 都能跳回去 */
function updateJumpBtn() {
  if (!els.jumpBtn) return;
  const m = els.messages;
  const far = m.scrollHeight - m.scrollTop - m.clientHeight > 220;
  els.jumpBtn.classList.toggle("hidden", !far);
}

function jumpToBottom() {
  state.stickBottom = true;
  els.messages.scrollTop = els.messages.scrollHeight;
  updateJumpBtn();
}

let jumpRaf = 0;
const scheduleJumpCheck = () => {
  if (jumpRaf) return;
  jumpRaf = requestAnimationFrame(() => {
    jumpRaf = 0;
    updateJumpBtn();
  });
};
els.jumpBtn?.addEventListener("click", jumpToBottom);
els.messages.addEventListener("scroll", () => {
  // 滚动是唯一的判据：翻上去了就别再自动跟，滚回底部就恢复
  state.stickBottom = atBottom();
  scheduleJumpCheck();
}, { passive: true });
// 流式输出一直在长高，用 MutationObserver 顺手更新，不用定时器
new MutationObserver(scheduleJumpCheck).observe(els.messages, {
  childList: true,
  subtree: true,
  characterData: true,
});

/** 一轮结束时：收起工具段，补一句「已完成，用时…」，最后放改动文件卡 */
function renderTurnFoot(turn, interrupted = false) {
  if (!turn || !turn.tools) return;
  stopTurnClock(turn);
  // 一整轮都没等到思考内容（简单问题没有 reasoning）：别留一行空的“思考中”
  if (turn.thinkingEl) {
    const body = turn.thinkingEl.querySelector(".thinking-body");
    if (!body || !body.textContent.trim()) {
      turn.thinkingEl.remove();
      turn.thinkingEl = null;
      for (const st of turn.stacks || []) if (st.thinks) st.thinks = Math.max(0, st.thinks - 1);
    }
  }
  state.liveCache.delete(state.current); // 这一轮结束了，缓存作废
  closeLiveStack(turn);
  if (turn.footDone) return;
  turn.footDone = true;

  const secs = Math.max(1, Math.round((Date.now() - (turn.startedAt || Date.now())) / 1000));
  const dur = secs >= 60 ? `${Math.floor(secs / 60)} 分 ${secs % 60} 秒` : `${secs} 秒`;

  const parts = [];
  if (turn.counts.bash) parts.push("执行了命令");
  if (turn.counts.edit) parts.push("修改了文件");
  if (turn.counts.read) parts.push("已读取文件");
  if (turn.counts.search) parts.push("搜索了代码");
  if (turn.counts.other) parts.push("调用了工具");

  const foot = document.createElement("div");
  foot.className = "turn-foot";
  foot.innerHTML = `
    <div class="turn-foot-head">${interrupted ? "■ 已中断" : parts.length ? "已完成" : "已回复"}，用时 ${dur}<span class="turn-foot-caret">⌃</span></div>
    ${parts.length ? `<div class="turn-foot-sub">▸ ${parts.join("，")}等</div>` : ""}`;

  // 原始工具卡全叠起来，只留「已完成」和改动文件卡；点这行再展开
  turn.tools.classList.add("tools-collapsed");
  const toggle = () => {
    const collapsed = turn.tools.classList.toggle("tools-collapsed");
    const caret = foot.querySelector(".turn-foot-caret");
    if (caret) caret.textContent = collapsed ? "⌃" : "⌄";
  };
  foot.querySelector(".turn-foot-head").addEventListener("click", toggle);
  const sub = foot.querySelector(".turn-foot-sub");
  if (sub) sub.addEventListener("click", toggle);
  turn.tools.appendChild(foot);

  if (turn.changed.size) turn.tools.appendChild(makeChangedCard(turn.changed));
}

/** 这一轮改了哪些文件：已编辑 N 个文件 +X -Y + 文件行（点开预览） */
function makeChangedCard(changed) {
  const entries = [...changed.entries()];
  const add = entries.reduce((n, [, s]) => n + s.add, 0);
  const del = entries.reduce((n, [, s]) => n + s.del, 0);

  const wrap = document.createElement("div");
  wrap.className = "tchanged";
  wrap.innerHTML = `
    <div class="tchanged-head">
      <span class="tchanged-ico">✏️</span>
      <span class="tchanged-title">已编辑 ${entries.length} 个文件</span>
      <span class="tstat"><b class="tadd">+${add}</b> <b class="tdel">-${del}</b></span>
    </div>
    <div class="tchanged-body"></div>`;

  const body = wrap.querySelector(".tchanged-body");
  for (const [p, s] of entries) {
    const row = document.createElement("div");
    row.className = "tchanged-row";
    row.title = p;
    row.innerHTML = `
      <span class="tname">${esc(p)}</span>
      <span class="tstat"><b class="tadd">+${s.add}</b> <b class="tdel">-${s.del}</b></span>`;
    row.addEventListener("click", () => openPreview(p));
    body.appendChild(row);
  }
  wrap.querySelector(".tchanged-head").addEventListener("click", () => wrap.classList.toggle("open"));
  wrap.classList.add("open");
  return wrap;
}

/** 拿当前会话的活回合；上一个回合属于别的会话就丢掉重开（防串台） */
function turnFor(sessionId) {
  if (state.turn && state.turn.owner && sessionId && state.turn.owner !== sessionId) {
    console.warn("[turn] 丢弃别的会话的活回合", state.turn.owner, "≠", sessionId);
    state.turn = null;
  }
  return state.turn || newTurn();
}

function newTurn() {
  const content = appendBubble("assistant", "", false);
  const wrap = content.closest(".msg");
  const roleEl = wrap.querySelector(".role");
  roleEl.textContent = `${aiName()} · 正在思考…`;
  // 改文案时别把时间戳弄丢
  const stamp = document.createElement("span");
  stamp.className = "msg-time";
  stamp.textContent = fmtTime(wrap.dataset.ts);
  stamp.title = wrap.dataset.ts || "";
  roleEl.appendChild(stamp);
  const turn = {
    owner: state.current, // 这个活回合是哪个会话的（防止别的会话的事件蹭进来）
    text: "",
    thinking: "",
    thinkingEl: null,
    thinkingDone: false,
    content,
    tools: content.parentElement.querySelector(".tools"),
    wrap,
    roleEl,
    toolCards: new Map(),
    streamed: false,
    renderTimer: null,
    // 这一轮的“非回答内容”：工具卡按段叠起来，结束时汇总
    startedAt: Date.now(),
    fromIndex: (state.items || []).length, // 这一轮从第几条开始（切回来时据此截断历史，避免重复显示）
    stacks: [],
    stack: null,
    stackOpen: false,
    changed: new Map(),
    counts: { edit: 0, read: 0, search: 0, bash: 0, other: 0 },
  };
  state.turn = turn;
  els.messages.querySelector(".empty")?.remove();
  // Codex 的思考只在整段结束时一次性送到，起手先摆一行「思考中 · 12s」，
  // 免得盯着空屏不知道它在想还是卡了（Claude 是流式的，不用占位）
  if (state.engine === "codex") {
    try { ensureThinkingEl(turn); } catch { /* ignore */ }
  }
  state.liveCache.delete(state.current); // 新一轮开始，别把上一轮的实时 DOM 再翻出来
  startTurnClock(turn);
  return turn;
}

/** 角色行后面挂个“已跑 12s / 静默 45s”，用 dataset + CSS 渲染，改文案不会把它冲掉 */
function startTurnClock(turn) {
  turn.lastEventAt = Date.now();
  const host = turn.roleEl || turn.wrap; // 挂在角色行上：attr() 才读得到
  const fmt = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`);
  turn.clock = setInterval(() => {
    if (!host.isConnected || !state.turn || state.turn !== turn) {
      clearInterval(turn.clock);
      turn.clock = null;
      return;
    }
    const now = Date.now();
    const secs = Math.floor((now - turn.startedAt) / 1000);
    const quiet = Math.floor((now - (turn.lastEventAt || turn.startedAt)) / 1000);
    if (secs < 2) return;
    // 久到一定程度的静默要能一眼看出来：可能是在长思考，也可能是卡住了
    if (turn.thinkingEl) {
      const body = turn.thinkingEl.querySelector(".thinking-body");
      const cnt = turn.thinkingEl.querySelector(".th-count");
      if (cnt && body && !body.textContent.trim()) cnt.textContent = `· ${fmt(secs)}`;
    }
    if (quiet >= 120) {
      host.dataset.elapsed = `${fmt(secs)} · 已 ${fmt(quiet)} 没新输出`;
      host.dataset.elapsedQuiet = "1";
    } else {
      host.dataset.elapsed = fmt(secs);
      delete host.dataset.elapsedQuiet;
    }
  }, 1000);
}

function stopTurnClock(turn) {
  if (!turn) return;
  if (turn.clock) clearInterval(turn.clock);
  turn.clock = null;
  const host = turn.roleEl || turn.wrap;
  if (host) {
    delete host.dataset.elapsed;
    delete host.dataset.elapsedQuiet;
  }
}

/* ---- 一轮里的工具调用：按连续段叠成一张卡，跑完给个「已完成」小尾巴 ---- */
function liveStack(turn) {
  if (turn.stackOpen && turn.stack) return turn.stack;
  const wrap = document.createElement("div");
  wrap.className = "tstack";
  wrap.innerHTML = `
    <div class="tstack-head">
      <span class="tstack-ico">🛠</span>
      <span class="tstack-title">执行中…</span>
      <span class="tstack-caret">⌄</span>
    </div>
    <div class="tstack-body"></div>`;
  turn.tools.appendChild(wrap);
  const st = {
    wrap,
    body: wrap.querySelector(".tstack-body"),
    title: wrap.querySelector(".tstack-title"),
    files: new Set(),
    edits: 0,
    ico: wrap.querySelector(".tstack-ico"),
    head: wrap.querySelector(".tstack-head"),
    count: 0,
    kinds: { edit: 0, read: 0, search: 0, bash: 0, other: 0 },
    add: 0,
    del: 0,
    recs: [],
    done: false,
  };
  st.head.addEventListener("click", () => wrap.classList.toggle("open"));
  turn.stacks.push(st);
  turn.stack = st;
  turn.stackOpen = true;
  return st;
}

function stackTitleOf(st) {
  const k = st.kinds;
  const parts = [];
  if (st.thinks) parts.push(`思考 ${st.thinks} 段`);
  if (k.edit) {
    const files = st.files?.size || k.edit;
    const times = st.edits || k.edit;
    parts.push(`已编辑 ${files} 个文件${times > files ? `（${times} 次）` : ""}`);
  } else if (k.bash && k.bash === st.count) {
    parts.push(`运行 ${k.bash} 条命令`);
  } else if (k.read && k.read === st.count) {
    parts.push(`读取 ${k.read} 个文件`);
  } else if (k.search && k.search === st.count) {
    parts.push(`${k.search} 次搜索`);
  } else if (st.count) {
    parts.push(`${st.count} 次工具调用`);
  }
  return parts.join(" · ") || "处理中";
}

function paintStack(st, running) {
  st.title.textContent = st.done ? stackTitleOf(st) : `${stackTitleOf(st)}${running ? "…" : ""}`;
  st.ico.textContent = st.thinks && !st.count ? "💭" : st.kinds.edit ? "✏️" : st.kinds.bash && st.kinds.bash === st.count ? "⌘" : st.kinds.read ? "📖" : "🛠";
  const old = st.wrap.querySelector(".tstat");
  if (old) old.remove();
  if (st.kinds.edit && (st.add || st.del)) {
    const s = document.createElement("span");
    s.className = "tstat";
    s.innerHTML = `<b class="tadd">+${st.add}</b> <b class="tdel">-${st.del}</b>`;
    st.head.insertBefore(s, st.wrap.querySelector(".tstack-caret"));
  }
}

function closeLiveStack(turn) {
  if (!turn?.stackOpen) return;
  const st = turn.stack;
  turn.stackOpen = false;
  turn.stack = null;
  st.done = true;
  paintStack(st, false);
  st.wrap.classList.remove("open"); // 都叠着，细节按需展开
}

/** 把一次工具调用记到它所在的段上 */
function applyStat(turn, st, name, input) {
  st.count++;
  if (EDIT_TOOLS.has(name)) {
    st.kinds.edit++;
    turn.counts.edit++;
    const s = diffStat(input);
    st.add += s.add;
    st.del += s.del;
    const p = input?.file_path || input?.notebook_path;
    st.edits = (st.edits || 0) + 1;
    if (p) {
      st.files.add(p);
      const prev = turn.changed.get(p) || { add: 0, del: 0 };
      turn.changed.set(p, { add: prev.add + s.add, del: prev.del + s.del });
    }
  } else if (name === "Read") {
    st.kinds.read++;
    turn.counts.read++;
  } else if (name === "Grep" || name === "Glob") {
    st.kinds.search++;
    turn.counts.search++;
  } else if (name === "Bash") {
    st.kinds.bash++;
    turn.counts.bash++;
  } else {
    st.kinds.other++;
    turn.counts.other++;
  }
}

/** 输入是流式陆续到的（先是空对象），拿到完整输入后整轮重算一遍 */
function recalcTurn(turn) {
  turn.counts = { edit: 0, read: 0, search: 0, bash: 0, other: 0 };
  turn.changed = new Map();
  for (const st of turn.stacks) {
    st.count = 0;
    st.files = new Set();
    st.edits = 0;
    st.kinds = { edit: 0, read: 0, search: 0, bash: 0, other: 0 };
    st.add = 0;
    st.del = 0;
    for (const rec of st.recs) applyStat(turn, st, rec.name, rec.input);
    paintStack(st, !st.done);
  }
}

function scheduleRender(turn) {
  if (turn.renderTimer) return;
  turn.renderTimer = setTimeout(() => {
    turn.renderTimer = null;
    turn.content.innerHTML = renderMarkdown(turn.text);
    scrollBottom();
  }, 90);
}

function ensureToolCard(turn, id, name, input) {
  if (turn.toolCards.has(id)) return turn.toolCards.get(id);
  const st = liveStack(turn);
  const card = makeToolCard({ name, input: input ?? {} });
  st.body.appendChild(card.wrap);
  const rec = { card, accum: "", name, input: input ?? {}, stack: st };
  st.recs.push(rec);
  applyStat(turn, st, name, rec.input);
  paintStack(st, true);
  turn.toolCards.set(id, rec);
  return rec;
}

function handleClaudeEvent(sessionId, ev) {
/** 后台会话的事件先攒着（上限 4000 条 / 12 个会话），切回来时按顺序补放 */
const EVENT_BUF_MAX = 4000;
const EVENT_BUF_SESSIONS = 12;
function bufferEvent(id, ev) {
  let b = state.eventBuf.get(id);
  if (!b) {
    b = { events: [], at: Date.now() };
    state.eventBuf.set(id, b);
    while (state.eventBuf.size > EVENT_BUF_SESSIONS) {
      const oldest = [...state.eventBuf.entries()].sort((a, c) => a[1].at - c[1].at)[0];
      if (!oldest || oldest[0] === id) break;
      state.eventBuf.delete(oldest[0]);
    }
  }
  b.at = Date.now();
  if (b.events.length < EVENT_BUF_MAX) b.events.push(ev);
}
  // 不是当前视图的会话（后台标签 / 刚切走 / 新建前残留的旧会话）：
  // 不渲染，但把事件攒下来——切回来时补放一遍，否则那边看着就像“停了/丢消息”
  if (sessionId && !state.viewSessions.has(sessionId)) {
    bufferEvent(sessionId, ev);
    if (ev.type === "assistant") {
      state.unread.add(sessionId);
      renderTabs();
    } else if (ev.type === "result") {
      state.busyIds.delete(sessionId);
      state.unread.add(sessionId);
      renderTabs();
      notifyDone();
    }
    return;
  }

  if (!state.current || sessionId !== state.current) return;
  if (state.turn) state.turn.lastEventAt = Date.now();

  if (ev.type === "system" && ev.subtype === "init") {
    setStatus(`会话 ${sessionId.slice(0, 8)} · 模型 ${ev.model} · 权限 ${ev.permissionMode}`);
    return;
  }

  if (ev.type === "stream_event" && ev.event) {
    const t = turnFor(sessionId);
    const inner = ev.event;
    if (inner.type === "content_block_start" && inner.content_block?.type === "tool_use") {
      t.roleEl.textContent = `${aiName()} · 正在调用工具…`;
      ensureToolCard(t, inner.content_block.id, inner.content_block.name, {});
    } else if (inner.type === "content_block_delta") {
      const d = inner.delta || {};
      if (d.type === "text_delta" && d.text) {
        t.streamed = true;
        t.text += d.text;
        if (t.thinking) t.thinkingDone = true;
        t.roleEl.textContent = `${aiName()} · 输出中…`;
        scheduleRender(t);
      } else if (d.type === "thinking_delta" && (d.thinking || d.text)) {
        t.thinking += d.thinking || d.text;
        t.roleEl.textContent = `${aiName()} · 思考中…`;
        paintLiveThinking(t);
      }
    } else if (inner.type === "content_block_stop") {
      // 工具输入累积结束，保留占位
    }
    return;
  }

  if (ev.type === "assistant") {
    const t = turnFor(sessionId);
    const blocks = ev.message?.content ?? [];
    for (const b of blocks) {
      if (b?.type === "text" && b.text) {
        // 不再因为「开始说话」就另起一张工具卡：一轮只留一段叠起来的工具，
        // 免得跑的过程中冒出好几组「已编辑文件」
        t.text = b.text;
        t.content.innerHTML = renderMarkdown(t.text);
      } else if (b?.type === "thinking" && typeof b.thinking === "string") {
        t.thinking = b.thinking;
        t.thinkingDone = true;
        paintLiveThinking(t);
        t.thinkingEl = null; // 下一段思考另起一行，和 DSH 一样按段列
        t.thinking = "";
      } else if (b?.type === "tool_use") {
        const rec = ensureToolCard(t, b.id, b.name, b.input);
        if (rec.card.setInput) rec.card.setInput(b.input);
        rec.input = b.input ?? {};
        recalcTurn(t); // 完整输入到了，重算增删行数和改动文件
      }
    }
    t.roleEl.textContent = aiName();
    scrollBottom();
    return;
  }

  if (ev.type === "user") {
    // 工具结果会以 user 消息回显
    const blocks = ev.message?.content;
    const t = state.turn;
    if (Array.isArray(blocks) && t) {
      for (const b of blocks) {
        if (b?.type === "tool_result") {
          const rec = t.toolCards.get(b.tool_use_id);
          if (rec) {
            const res = { isError: !!b.is_error, text: toolText(b.content) };
            rec.card.resultEl.innerHTML = toolResultHtml(res);
            const st = rec.card.wrap.querySelector(".tool-state");
            if (st) st.textContent = res.isError ? "失败" : "完成";
            if (res.isError) rec.card.wrap.classList.add("open");
          }
        }
      }
    }
    return;
  }

  if (ev.type === "result") {
    const u = ev.usage || {};
    const cost = ev.total_cost_usd ? ` · $${Number(ev.total_cost_usd).toFixed(4)}` : "";
    const tok = u.input_tokens != null ? ` · in ${u.input_tokens} / out ${u.output_tokens ?? 0}` : "";
    els.usage.textContent = `${ev.duration_ms ? (ev.duration_ms / 1000).toFixed(1) + "s" : ""}${tok}${cost}`;
    const ctxTokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    if (ctxTokens && state.ctxLimit) applyCtx(ctxTokens, state.ctxLimit);
    // 这一轮不是当前会话的（会话串了/后台会话结束了）：只记未读，别动界面
    if (state.turn && state.turn.owner && state.turn.owner !== sessionId) {
      state.busyIds.delete(sessionId);
      state.unread.add(sessionId);
      renderTabs();
      return;
    }
    const t = state.turn;
    if (t) {
      if (!t.streamed && !t.text && !t.toolCards.size) {
        t.text = ev.result || "（无输出）";
        t.content.innerHTML = renderMarkdown(t.text);
      }
      t.roleEl.textContent = aiName();
    }
    finishTurn();
    return;
  }
}

function toolText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (typeof b === "string" ? b : b?.text ?? "")).join("\n");
  return "";
}

function finishTurn(silent = false) {
  const finished = state.turn;
  if (finished?.tools) renderTurnFoot(finished, silent);
  state.busy = false;
  if (state.current) state.busyIds.delete(state.current);
  state.turn = null;
  els.send.disabled = false;
  els.stop.classList.add("hidden");
  paintSendMode(false);
  if (!silent) setStatus("就绪");
  loadSessions().catch(() => {});
  refreshItemsQuietly(); // 把刚落盘的内容补进 state.items，免得「显示更早」用的是旧长度
  if (!silent) notifyDone();
  if (finished?.content) maybeCollapse(finished.content);
  updateCtx(state.current).then(maybeAutoCompact);

  renderTabs();
  buildOutline();

  // 手动中断后不要把队列里的下一条直接发出去（用户以为已经停了）
  const flush = !state.suppressQueueFlush;
  state.suppressQueueFlush = false;

  // 队列里还有 → 自动发下一条
  if (state.queue.length && flush) {
    const next = state.queue.shift();
    renderQueue();
    els.input.value = next.text;
    state.attachments = next.images || [];
    renderAttachments();
    sendMessage();
  } else if (state.queue.length) {
    setStatus(`已中断 · 队列里还有 ${state.queue.length} 条，回车或点发送继续`);
  } else if (state.batch?.running) {
    // 批量排队 → 接着下一条
    if (!batchAfterTurn()) refreshGoal(state.current);
  } else if (goalState && goalState.status === "active") {
    refreshGoal(state.current);
  }
}

/** 发送键在跑的时候变成中断键（同一个位置，不用找状态栏） */
function paintSendMode(busy) {
  if (!els.send) return;
  els.send.textContent = busy ? "■" : "➤";
  els.send.classList.toggle("stopping", busy);
  els.send.title = busy ? "中断这次回答（Esc）" : "发送（Enter）";
  els.send.setAttribute("aria-label", busy ? "中断" : "发送");
}

/** 引擎相关的界面状态：codex 下模型来自 config.toml，权限档映射成沙箱 */
function paintEngine() {
  const codex = state.engine === "codex";
  document.body.classList.toggle("engine-codex", codex);
  if (els.engPick) {
    // 只有「准备新建会话」时才让人选；打开旧会话时跟着它自己的 CLI，不给选
    const picking = !state.current;
    els.engPick.classList.toggle("hidden", !picking);
    for (const b of els.engPick.querySelectorAll("[data-e]")) b.classList.toggle("on", b.dataset.e === state.engine);
  }
  if (els.model) {
    els.model.disabled = codex;
    els.model.title = codex ? "Codex 的模型在 ~/.codex/config.toml 里配置" : "模型";
  }
  if (els.perm) {
    els.perm.title = codex
      ? "权限档 → codex 沙箱：plan=只读 / auto、acceptEdits=可写 / bypass=全放行"
      : "权限档";
  }
}

/** 生成接手简报放进输入框：不换会话、不换引擎，粘到哪个 CLI 由你自己决定 */
async function handoffToOther() {
  if (state.busy) return setStatus("正在跑，等这一轮结束再交接");
  if (!state.current) return setStatus("先打开一个会话再交接");
  // 只生成简报，不切引擎、不换会话：粘到哪个 CLI 的新会话由用户决定
  const to = "";
  setStatus("正在生成接手简报…");
  let r;
  try {
    r = await fetch("/api/handoff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: state.current, to }),
    }).then((x) => x.json());
  } catch (e) {
    return setStatus(`交接失败：${e.message}`);
  }
  if (r.error) return setStatus(`交接失败：${r.error}`);

  els.input.value = r.brief;
  autoGrow();
  els.input.focus();
  setStatus(`接手简报已放进输入框${r.transcriptPath ? "（含转录路径）" : ""} · 发在当前会话，或自己粘到新会话都行`);
}
async function interruptTurn() {
  if (!state.busy && !state.turn) return;
  const id = state.current;
  state.suppressQueueFlush = true;
  setStatus("正在中断…");
  try {
    if (id) {
      const r = await fetch("/api/interrupt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: id }),
      });
      const d = await r.json().catch(() => ({}));
      if (d.stoppedGoal) refreshGoal(id);
    }
  } catch { /* 服务端没响应也把界面放开 */ }
  if (state.batch?.running) {
    state.batch.running = false;
    paintBatchStatus();
    appendSystemNote("■ 批量排队已停止");
  }
  const note = document.createElement("div");
  note.className = "dim";
  note.style.margin = "6px 0 14px";
  note.textContent = "■ 已中断";
  if (state.turn?.content) state.turn.content.appendChild(note);
  else els.messages.appendChild(note);
  finishTurn(true);
  setStatus("已中断 · 可以接着输入");
}

/* 会话刚开始时自动起个短标题（服务端有缓存，已起过名就不花钱） */

/** 刚发第一条消息时，把「开始对话」那张欢迎页撤掉 */
function clearWelcome() {
  const empty = els.messages.querySelector(".empty");
  if (empty) empty.remove();
}

async function sendMessage() {  let text = els.input.value.trim();
  const images = state.attachments.slice();
  if (!text && !images.length) return;
  state.permMuted = false; // 新的一轮，权限提示重新可以弹一次
  if (permCardEl) { permCardEl.remove(); permCardEl = null; }
  const cwd = els.cwd.value.trim();
  if (!cwd) { setStatus("请先填写工作目录"); return; }

  // /goal —— 进目标模式：这一串对话就是讨论，聊清楚后点「开始推进」
  const goalMatch = text.match(/^\/goal(?:\s+([\s\S]*))?$/);
  if (goalMatch) {
    if (goalState && ["active", "paused"].includes(goalState.status)) {
      setStatus("当前目标还在推进中，先点角标「停止」，再开新的");
      return;
    }
    const rest = (goalMatch[1] || "").trim();
    const sid = await armGoal(rest);
    if (!sid) return;
    els.input.value = "";
    autoGrow();
    if (!rest) {
      setStatus("目标模式已开启：先说说想达成什么，聊清楚后点「开始推进」");
      return;
    }
    text = rest;
  }

  // 目标在跑的时候插嘴：当前这轮不打断，下一轮带上
  if (goalState && ["active", "paused"].includes(goalState.status) && text && !text.startsWith("/")) {
    const r = await fetch("/api/goal-action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: state.current, action: "say", text }),
    }).then((x) => x.json());
    if (r.error) return setStatus(`插入失败：${r.error}`);
    els.input.value = "";
    autoGrow();
    state.attachments = [];
    renderAttachments();
    appendBubble("user", text, false, images);
    scrollBottom(true);
    appendSystemNote(
      r.paused
        ? "🎯 已记下（目标当前是暂停状态，点「继续」后第一轮就带上）"
        : "🎯 已记下，这一轮不打断，下一轮开始就带上"
    );
    setStatus("已插入补充");
    paintGoalChip(r.goal || goalState);
    return;
  }

  // 正在跑 → 加入队列，等这轮结束自动发
  if (state.busy) {
    state.queue.push({ text, images });
    els.input.value = "";
    autoGrow();
    state.attachments = [];
    renderAttachments();
    renderQueue();
    setStatus(`已加入队列（${state.queue.length} 条待发）`);
    return;
  }

  els.input.value = "";
  autoGrow();
  state.lastUserText = text;
  clearWelcome(); // 别让「开始对话」的大图标跟第一句话挤在一起
  appendBubble("user", text, false, images);
  state.attachments = [];
  renderAttachments();
  scrollBottom(true);

  state.busy = true;
  els.stop.classList.remove("hidden");
  paintSendMode(true);
  setStatus("已发送，等待响应…");
  if (batchState().running) paintBatchStatus();
  newTurn();
  askNotifyPermission();

  try {
    const r = await fetch("/api/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: state.current || undefined,
        cwd,
        text,
        model: els.model.value,
        engine: state.engine,
        permissionMode: els.perm.value,
        goalArmed: !!goalDraft,
        images: images.map((a) => ({ mediaType: a.mediaType, data: a.data })),
      }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "发送失败");
    if (data.imagesDropped > 0) {
      setStatus(`单条消息最多带 20 张图，多的 ${data.imagesDropped} 张没发出去（可以分两条发）`);
    }
    state.current = data.sessionId;
    state.viewSessions = new Set([data.sessionId]);
    state.drafts.delete(data.sessionId);
  state.busyIds.add(data.sessionId);
  // 新会话刚发出去时服务端还没有它的记录（jsonl/rollout 还没落盘），
  // 列表里也就没有这一行、“运行中”自然挂不上：补几次刷新，等它出现
  for (const d of [800, 2500, 6000]) setTimeout(() => loadSessions().catch(() => {}), d);
    paintEngine();
    if (!state.tabs.some((t) => t.id === data.sessionId)) {
      state.tabs.push({ id: data.sessionId, cwd, title: "" });
      renderTabs();
    }
    lsSet("lastCwd", cwd);
    renderList();
  } catch (e) {
    setStatus(`发送失败：${e.message}`);
    finishTurn();
  }
}

/* ------------------------------------------------ 图片（粘贴 / 拖入） */
const MAX_EDGE = 1568; // Anthropic 建议的长边上限

async function prepareImage(file) {
  const dataUrl = await new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result);
    fr.onerror = () => rej(new Error("读取文件失败"));
    fr.readAsDataURL(file);
  });
  const img = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("解码图片失败"));
    i.src = dataUrl;
  });

  let outUrl = dataUrl;
  let mediaType = file.type || "image/png";
  const longEdge = Math.max(img.width, img.height);
  if (longEdge > MAX_EDGE) {
    const scale = MAX_EDGE / longEdge;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    outUrl = canvas.toDataURL("image/jpeg", 0.88);
    mediaType = "image/jpeg";
  }

  return {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()),
    mediaType,
    data: outUrl.split(",")[1] || "",
    dataUrl: outUrl,
    w: img.width,
    h: img.height,
  };
}

async function addImageFiles(files) {
  const list = [...files].filter((f) => f && f.type && f.type.startsWith("image/"));
  if (!list.length) return;
  setStatus(`正在处理 ${list.length} 张图片…`);
  for (const f of list) {
    try {
      state.attachments.push(await prepareImage(f));
    } catch (e) {
      setStatus(`图片处理失败：${e.message}`);
    }
  }
  renderAttachments();
  if (state.attachments.length > 20) {
    setStatus(`已附加 ${state.attachments.length} 张图片，超出上限的赶不上这趟（单条最多 20 张），建议分两条发`);
  } else if (state.attachments.length) {
    setStatus(`已附加 ${state.attachments.length} 张图片，Enter 发送`);
  }
}

function renderAttachments() {
  const list = state.attachments;
  els.attachments.classList.toggle("hidden", !list.length);
  els.attachments.innerHTML = "";
  list.forEach((a, i) => {
    const box = document.createElement("div");
    box.className = "thumb";
    const img = document.createElement("img");
    img.src = a.dataUrl;
    img.alt = "待发送图片";
    img.title = "点开看大图";
    img.addEventListener("click", () => openImageLightbox(a.dataUrl, `${a.w || "?"}×${a.h || "?"}`));
    box.appendChild(img);
    const btn = document.createElement("button");
    btn.textContent = "×";
    btn.title = "移除";
    btn.addEventListener("click", () => {
      state.attachments.splice(i, 1);
      renderAttachments();
    });
    box.appendChild(btn);
    els.attachments.appendChild(box);
  });
}

/** 大图查看：点缩略图/气泡里的图都能放大，点任意处或 Esc 关闭 */
function openImageLightbox(src, caption = "") {
  let box = document.querySelector(".lightbox");
  if (!box) {
    box = document.createElement("div");
    box.className = "lightbox";
    box.innerHTML = `<img alt="放大查看" /><div class="lightbox-bar"><span class="lb-cap"></span><span class="lb-hint">点任意处或 Esc 关闭</span></div>`;
    box.addEventListener("click", () => {
      box.classList.remove("open");
      box.querySelector("img").src = "";
    });
    document.body.appendChild(box);
  }
  box.querySelector("img").src = src;
  box.querySelector(".lb-cap").textContent = caption;
  box.classList.add("open");
}

/* ------------------------------------------------ SSE */
function connectSSE() {
  if (state.sse) state.sse.close();
  const sse = new EventSource("/api/events");
  state.sse = sse;
  sse.onmessage = (m) => {
    let msg;
    try { msg = JSON.parse(m.data); } catch { return; }
    if (msg.type === "claude") handleClaudeEvent(msg.sessionId, msg.ev);
    else if (msg.type === "app/active") {
      state.active = new Set(msg.ids || []);
      renderList();
    }
    else if (msg.type === "app/init") {
      // 只在“还没有打开任何会话”时跟着它走。
      // 以前是「别的会话 init 一到、只要当前有活回合就切过去」，
      // 于是后台会话的 init 会把当前视图抢走，两边的回合就叠在一个框里了。
      if (!state.current) {
        state.current = msg.sessionId;
        state.viewSessions = new Set([msg.sessionId]);
      }
      setStatus(`会话 ${msg.sessionId.slice(0, 8)} · ${state.engine === "codex" ? "codex" : msg.model} · ${msg.permissionMode}`);
      // 回合真正开跑了：列表的“运行中”跟着亮；codex 的 rollout 有几百毫秒延迟，稍后再补一次
      loadSessions().catch(() => {});
      setTimeout(() => loadSessions().catch(() => {}), 2500);
    } else if (msg.type === "app/rekey") {
      // codex 的 thread id 是它自己生成的，第一轮跑起来之后才对得上
      const prev = msg.sessionId, next = msg.next;
      if (state.current === prev) state.current = next;
      if (state.viewSessions.has(prev)) { state.viewSessions.delete(prev); state.viewSessions.add(next); }
      const tab = state.tabs.find((t) => t.id === prev);
      if (tab) tab.id = next;
      if (state.busyIds.has(prev)) { state.busyIds.delete(prev); state.busyIds.add(next); }
      renderTabs();
      loadSessions().catch(() => {}); // 列表里的 id 也跟着换掉（“运行中”才挂得上）
      persistTabs();
    } else if (msg.type === "app/started") {
      setStatus(msg.resume ? "已恢复会话进程…" : "已创建会话进程…");
    } else if (msg.type === "app/stall") {
      // 一轮长时间没有输出：提醒一下，别让人以为还在跑
      if (msg.sessionId === state.current) {
        if (msg.killed) appendSystemNote("⏱ 这一轮太久没有任何输出，已自动中断（进程可能卡死）。再发一次会重开进程重试。");
        else appendSystemNote("⏱ 这一轮已经几分钟没有新输出了，可能卡住；等不下去就按 Esc 中断再重发。");
      }
    } else if (msg.type === "app/stderr") {
      if (/error|Error|失败/.test(msg.line)) setStatus(msg.line.slice(0, 120));
    } else if (msg.type === "app/exit") {
      if (state.busy) finishTurn();
    } else if (msg.type === "app/retry") {
      state.busy = true;
      els.stop.classList.remove("hidden");
      setStatus(`网关异常（${msg.reason}），${Math.round(msg.delay / 1000)} 秒后自动重试 ${msg.attempt}/${msg.max}…`);
      if (msg.sessionId === state.current) {
        appendSystemNote(`⚠ 请求失败（${msg.reason}），正在自动重试 ${msg.attempt}/${msg.max}…`);
      }
    } else if (msg.type === "app/permission-denied") {
      showPermissionDenied(msg);
    } else if (msg.type === "app/error") {
      setStatus(`进程错误：${msg.message}`);
    } else if (msg.type === "app/plan") {
      if (msg.sessionId === state.current) {
        showPlanCard(msg.plan);
        setStatus("计划已生成，等你批准（不批准不会动文件）");
      }
    } else if (msg.type === "app/plan-status") {
      if (msg.sessionId === state.current && msg.plan?.status !== "proposed") hidePlanCard();
    } else if (msg.type === "goal/update") {
      if (msg.sessionId === state.current) paintGoalChip(msg.goal);
      if (msg.goal?.status === "done") appendSystemNote(`🎯 目标达成：${msg.goal.reason || ""}`);
      else if (msg.goal?.status === "stopped") appendSystemNote(`🎯 目标已停：${msg.goal.reason || ""}`);
    } else if (msg.type === "goal/round") {
      if (msg.sessionId === state.current) {
        beginExternalTurn(`目标模式：第 ${msg.round}/${msg.max} 轮 · 已花 $${(msg.spent || 0).toFixed(2)}`);
      }
    } else if (msg.type === "goal/error") {
      setStatus(`目标模式出错：${msg.message}`);
    }
  };
  sse.onerror = () => setStatus("与本地服务的连接断开，正在重连…");
}

/* ------------------------------------------------ 通用抽屉：记忆 / 改动 / 用量 */
/** 抽屉别盖住输入框：上沿贴状态栏底、下沿停在 composer 上沿（尺寸变了随时重算） */
function syncDrawerInset() {
  const c = document.querySelector(".composer");
  const sb = document.querySelector(".statusbar");
  if (!c) return;
  const bottom = Math.max(0, window.innerHeight - c.getBoundingClientRect().top);
  const top = sb ? Math.max(0, sb.getBoundingClientRect().bottom) : 0;
  document.documentElement.style.setProperty("--drawer-bottom", `${Math.round(bottom)}px`);
  document.documentElement.style.setProperty("--drawer-top", `${Math.round(top)}px`);
}

function openDrawer({ title, sub = "", html = "", saveLabel = "", onSave = null }) {
  syncDrawerInset();
  els.drawerTitle.textContent = title;
  els.drawerSub.textContent = sub;
  els.drawerBody.innerHTML = html;
  if (onSave) {
    els.drawerSave.classList.remove("hidden");
    els.drawerSave.textContent = saveLabel || "保存";
    els.drawerSave.onclick = onSave;
  } else {
    els.drawerSave.classList.add("hidden");
    els.drawerSave.onclick = null;
  }
  els.drawer.classList.remove("hidden");
}
function closeDrawer() {
  els.drawer.classList.add("hidden");
}

/* 抽屉宽度：拖左边缘改，双击还原，记在 localStorage 里 */
const DRAWER_MIN_W = 320;
const drawerMaxW = () => Math.max(DRAWER_MIN_W, Math.min(window.innerWidth - 90, 1400));
const clampDrawerW = (w) => Math.max(DRAWER_MIN_W, Math.min(Math.round(w), drawerMaxW()));
function applyDrawerWidth(w) {
  document.documentElement.style.setProperty("--drawer-w", `${clampDrawerW(w)}px`);
}

function initDrawerResize() {
  const handle = document.getElementById("drawer-resize");
  if (!handle) return;

  const saved = Number(localStorage.getItem("drawerW"));
  if (saved) applyDrawerWidth(saved);

  let dragging = false, startX = 0, startW = 0;
  handle.addEventListener("pointerdown", (e) => {
    if (window.matchMedia("(max-width: 760px)").matches) return; // 手机上满宽，不用拖
    dragging = true;
    startX = e.clientX;
    startW = els.drawer.getBoundingClientRect().width;
    try { handle.setPointerCapture(e.pointerId); } catch { /* 合成事件没有真实 pointerId */ }
    document.body.classList.add("drawer-resizing");
    e.preventDefault();
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    applyDrawerWidth(startW + (startX - e.clientX)); // 往左拖变宽
  });
  const stop = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove("drawer-resizing");
    lsSet("drawerW", String(Math.round(els.drawer.getBoundingClientRect().width)));
  };
  handle.addEventListener("pointerup", stop);
  handle.addEventListener("pointercancel", stop);
  handle.addEventListener("dblclick", (e) => {
    e.preventDefault();
    localStorage.removeItem("drawerW");
    document.documentElement.style.removeProperty("--drawer-w");
  });

  // 窗口变窄时别让抽屉比屏幕还宽
  window.addEventListener("resize", () => {
    const cur = els.drawer.getBoundingClientRect().width;
    if (document.documentElement.style.getPropertyValue("--drawer-w")) applyDrawerWidth(cur);
    if (!els.drawer.classList.contains("hidden")) syncDrawerInset();
  });
}
initDrawerResize();

async function openMemory() {
  const dir = els.cwd.value.trim();
  if (!dir) return;
  const load = (file) => fetch(`/api/memory?dir=${encodeURIComponent(dir)}&file=${file}`).then((r) => r.json());
  const [agents, claude] = await Promise.all([load("AGENTS.md"), load("CLAUDE.md")]);
  const cache = { "AGENTS.md": agents, "CLAUDE.md": claude };
  let cur = "AGENTS.md";

  openDrawer({
    title: "项目记忆",
    sub: `${dir} · 两个 CLI 各读各的文件，AGENTS.md 是共用真源`,
    html: `<div class="mem-tabs">
        <button data-file="AGENTS.md" class="on">共用 AGENTS.md</button>
        <button data-file="CLAUDE.md">Claude 专属 CLAUDE.md</button>
      </div>
      <div class="mem-hint" id="mem-hint"></div>
      <textarea id="memory-text" spellcheck="false"></textarea>`,
    saveLabel: "保存",
    onSave: async () => {
      let body = document.getElementById("memory-text").value;
      // Claude 那份自动引共用记忆，避免两边各写一遍然后漂移
      if (cur === "CLAUDE.md" && String(cache["AGENTS.md"].content || "").trim() && !/(^|\n)\s*@AGENTS\.md\b/.test(body)) {
        body = "@AGENTS.md\n\n" + body;
      }
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dir, file: cur, content: body }),
      });
      const d = await res.json();
      if (d.ok) { cache[cur] = { ...cache[cur], content: body, exists: true }; }
      setStatus(d.ok ? `已保存 ${d.path}` : `保存失败：${d.error}`);
    },
  });

  const ta = document.getElementById("memory-text");
  const hint = document.getElementById("mem-hint");
  const paint = (file) => {
    cur = file;
    for (const b of document.querySelectorAll(".mem-tabs button")) b.classList.toggle("on", b.dataset.file === file);
    ta.value = cache[file].content || "";
    ta.placeholder = file === "AGENTS.md"
      ? "两个 CLI 都会读的项目约定：技术栈、目录结构、常用命令、禁止事项…"
      : "只给 Claude 的补充（会自动带上 @AGENTS.md 引用共用部分）";
    hint.textContent = file === "AGENTS.md"
      ? "Codex 直接读这个文件；Claude 通过 CLAUDE.md 里的 @AGENTS.md 读它 → 写一次，两边都生效"
      : "保存时会自动在开头加一行 @AGENTS.md，把共用记忆引过来；别在这里重复写通用约定";
  };
  for (const b of document.querySelectorAll(".mem-tabs button")) b.addEventListener("click", () => paint(b.dataset.file));
  paint("AGENTS.md");
  ta.focus();
}

async function openChanges() {
  if (!state.current) { setStatus("先打开一个会话"); return; }
  const r = await fetch(`/api/changes?id=${encodeURIComponent(state.current)}`);
  const data = await r.json();
  if (!data.files?.length) {
    openDrawer({ title: "文件改动", sub: "本会话没有文件写入/编辑记录", html: `<div class="drawer-empty">没有改动。</div>` });
    return;
  }

  const rows = data.files.map((f) => {
    const ops = f.ops.map((op) => {
      const diff = op.tool === "Write"
        ? `<pre class="diff-block"><code>${esc(String(op.content ?? "").slice(0, 4000))}</code></pre>`
        : sideBySideHtml(op.oldText ?? "", op.newText ?? "");
      const canRevert = op.snapshot === "ok" || op.snapshot === "absent";
      return `
        <div class="change-op">
          <div class="change-op-head">
            <span class="tag">${esc(op.tool)}</span>
            <span class="dim">${timeAgo(op.ts)}</span>
            <span class="spacer"></span>
            ${canRevert ? `<button class="ghost revert" data-tool="${esc(op.toolUseId)}">还原</button>` : `<span class="dim">无快照</span>`}
          </div>
          ${diff}
        </div>`;
    }).join("");

    return `
      <div class="change-file">
        <div class="change-head">
          <span class="mono">${esc(shortPath(f.path))}</span>
          <span class="dim">${f.ops.length} 次 · ${f.exists ? Math.round(f.size / 1024) + " KB" : "已不存在"}</span>
        </div>
        ${ops}
      </div>`;
  }).join("");

  openDrawer({
    title: "文件改动",
    sub: `${data.files.length} 个文件 · 改动前的快照用于还原`,
    html: `<div class="changes">${rows}</div>`,
  });

  els.drawerBody.querySelectorAll(".revert").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      const res = await fetch("/api/revert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: state.current, toolUseId: btn.dataset.tool }),
      });
      const d = await res.json();
      setStatus(d.ok ? `已还原 ${d.path}` : `还原失败：${d.error}`);
      btn.disabled = false;
      if (d.ok) openChanges();
    });
  });
}

async function openUsage() {
  const r = await fetch("/api/usage");
  const d = await r.json();
  const n = (x) => Number(x || 0).toLocaleString("zh-CN");
  const money = (x) => {
    const v = Number(x || 0);
    if (!d.priced) return "—";
    return v >= 1 ? `$${v.toFixed(2)}` : v >= 0.01 ? `$${v.toFixed(3)}` : `$${v.toFixed(4)}`;
  };
  const showCache = !!d.cacheReported;
  const avgIn = d.total.msgs ? Math.round(d.total.input / d.total.msgs) : 0;

  const table = (title, rows, keyLabel) => `
    <div class="usage-block">
      <div class="usage-title">${title}</div>
      <table class="usage-table">
        <thead><tr><th>${keyLabel}</th><th>输入</th><th>输出</th>${showCache ? "<th>缓存读</th><th>缓存写</th>" : ""}<th>花费</th><th>消息</th></tr></thead>
        <tbody>
          ${rows.map((x) => `<tr><td class="mono">${esc(x.key)}</td><td>${n(x.input)}</td><td>${n(x.output)}</td>${showCache ? `<td>${n(x.cacheRead)}</td><td>${n(x.cacheWrite)}</td>` : ""}<td class="cost">${money(x.cost)}</td><td>${n(x.msgs)}</td></tr>`).join("")}
        </tbody>
      </table>
    </div>`;

  const cacheNote = showCache
    ? ""
    : `<div class="usage-note">⚠ 网关未上报缓存用量：<code>litellm.zsquant.com</code> 既不返回 <code>cache_read_input_tokens</code>，也不返回 <code>prompt_tokens_details.cached_tokens</code>（实测两次相同长前缀请求，输入 token 全量计费）。所以这里不显示缓存列，避免误导。</div>`;

  const priceRow = d.priced
    ? `<div class="usage-note">单价来自网关 <code>/model/info</code>（美元 / 百万 token）：${
        Object.entries(d.prices || {}).map(([k, p]) => `<code>${esc(k)}</code> 入 ${(p.input * 1e6).toFixed(2)} / 出 ${(p.output * 1e6).toFixed(2)}`).join(" · ")
      }${d.unpriced?.length ? ` · 未定价模型：${d.unpriced.map(esc).join("、")}` : ""}</div>`
    : `<div class="usage-note">⚠ 拿不到单价，花费显示为「—」。${esc(d.pricingError || "")}</div>`;

  openDrawer({
    title: "用量统计",
    sub: `${d.total.sessions} 个会话 · ${n(d.total.msgs)} 条助手消息 · 平均每条输入 ${n(avgIn)} token`,
    html: `
      <div class="usage-total">
        <div><b>${n(d.total.input)}</b><span>输入 token</span></div>
        <div><b>${n(d.total.output)}</b><span>输出 token</span></div>
        ${showCache ? `<div><b>${n(d.total.cacheRead)}</b><span>缓存读</span></div><div><b>${n(d.total.cacheWrite)}</b><span>缓存写</span></div>` : `<div><b>${n(avgIn)}</b><span>平均输入/条</span></div><div><b>${n(Math.round(d.total.output / Math.max(1, d.total.msgs)))}</b><span>平均输出/条</span></div>`}
        <div class="total-cost"><b>${money(d.total.cost)}</b><span>累计花费</span></div>
      </div>
      ${priceRow}
      ${cacheNote}
      ${table("按日期", d.byDay, "日期")}
      ${table("按项目", d.byProject, "目录")}
      ${table("按模型", d.byModel, "模型")}
    `,
  });
}


/* ------------------------------------------------ 选择文件夹（调本地 Windows 对话框） */
async function pickFolder() {
  const prev = els.cwd.value.trim();
  els.pick.disabled = true;
  setStatus("请在弹出的窗口中选择文件夹…");
  try {
    const r = await fetch("/api/pick-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initial: prev }),
    });
    const d = await r.json();
    if (d.path) {
      els.cwd.value = d.path;
      lsSet("lastCwd", d.path);
      setStatus(`工作目录已设为 ${d.path}`);
    } else if (d.cancelled) {
      setStatus("已取消选择");
    } else {
      setStatus(`选择失败：${d.error || "未知错误"}`);
    }
  } catch (e) {
    setStatus(`选择失败：${e.message}`);
  } finally {
    els.pick.disabled = false;
  }
}

/* ------------------------------------------------ 导出 */
async function exportMarkdown() {
  if (!state.current) { setStatus("先打开一个会话再导出"); return; }
  const r = await fetch(`/api/session?id=${encodeURIComponent(state.current)}`);
  const data = await r.json();
  const lines = [`# ${aiName()} 会话 ${state.current}`, "", `- 目录：${data.meta?.cwd || ""}`, `- 模型：${data.meta?.model || ""}`, ""];
  for (const it of data.items || []) {
    if (it.kind === "user") lines.push(`## 用户`, "", it.text, "");
    else if (it.kind === "assistant") lines.push(`## ${aiName()}`, "", it.text, "");
    else if (it.kind === "tool_use") lines.push(`> 工具 ${it.name}: \`${toolSummary(it.name, it.input)}\``, "");
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${state.engine === "codex" ? "codex" : "claude"}-${state.current.slice(0, 8)}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ------------------------------------------------ 全文检索 */
async function runSearch() {
  const q = els.search.value.trim();
  if (q.length < 2) { setStatus("全文检索至少 2 个字符"); return; }
  state.searchMode = true;
  state.searchQuery = q;
  els.list.innerHTML = `<div class="group-empty">正在全文检索「${esc(q)}」…</div>`;
  try {
    const r = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
    const d = await r.json();
    if (!r.ok) { els.list.innerHTML = `<div class="group-empty">${esc(d.error || "检索失败")}</div>`; return; }
    renderSearchResults(d, q);
    setStatus(`「${q}」命中 ${d.results.length} 个会话`);
  } catch (e) {
    els.list.innerHTML = `<div class="group-empty">检索失败：${esc(e.message)}</div>`;
  }
}

function renderSearchResults(d, q) {
  if (!d.results.length) {
    els.list.innerHTML = `<div class="group-empty">没有命中「${esc(q)}」<br><button class="ghost" id="search-back">返回会话列表</button></div>`;
    document.getElementById("search-back")?.addEventListener("click", exitSearch);
    return;
  }
  const ql = q.toLowerCase();
  const html = d.results.map((r) => {
    const snips = r.snippets.map((s) => {
      const t = s.text;
      const i = t.toLowerCase().indexOf(ql);
      const before = i >= 0 ? t.slice(0, i) : t.slice(0, s.matchStart);
      const hit = i >= 0 ? t.slice(i, i + s.matchLen) : "";
      const after = i >= 0 ? t.slice(i + s.matchLen) : t.slice(s.matchStart + s.matchLen);
      return `<div class="snip"><span class="who">${s.role === "user" ? "你" : (s.engine === "codex" ? "Codex" : "Claude")}</span>${esc(before)}<mark>${esc(hit)}</mark>${esc(after)}</div>`;
    }).join("");
    return `
      <div class="hit" data-id="${esc(r.sessionId)}" data-cwd="${esc(r.cwd)}">
        <div class="hit-title">${esc(r.title || "(无标题)")} <span class="gcount">${r.hits}</span></div>
        <div class="hit-meta">${esc(shortPath(r.cwd))} · ${timeAgo(r.lastTs)}</div>
        ${snips}
      </div>`;
  }).join("");

  els.list.innerHTML = `<div class="group-head search-head"><span class="gname">检索「${esc(q)}」· ${d.results.length} 个会话</span><button class="gnew" id="search-back" title="返回">←</button></div>${html}`;
  document.getElementById("search-back")?.addEventListener("click", exitSearch);
  els.list.querySelectorAll(".hit").forEach((el) => {
    el.addEventListener("click", async () => {
      exitSearch();
      await openSession(el.dataset.id, el.dataset.cwd);
    });
  });
}

function exitSearch() {
  state.searchMode = false;
  state.searchQuery = "";
  els.search.value = "";
  renderList();
}

/* ------------------------------------------------ 会话操作（重命名/置顶/归档/删除/分叉） */
async function patchMeta(id, patch) {
  const r = await fetch("/api/session-meta", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, ...patch }),
  });
  await r.json();
  await loadSessions();
}

async function renameSession(id, currentTitle) {
  const t = prompt("重命名会话：", currentTitle || "");
  if (t === null) return;
  await patchMeta(id, { title: t.trim() || null });
  setStatus("已重命名");
}

async function forkCurrent() {
  if (!state.current) { setStatus("先打开一个会话"); return; }
  setStatus("正在分叉会话…");
  try {
    const r = await fetch("/api/fork", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: state.current }),
    });
    const d = await r.json();
    if (d.sessionId) {
      await loadSessions();
      await openSession(d.sessionId, d.cwd);
      setStatus(`已分叉为新会话 ${d.sessionId.slice(0, 8)}`);
    } else {
      setStatus(`分叉失败：${d.error || "未知错误"}`);
    }
  } catch (e) {
    setStatus(`分叉失败：${e.message}`);
  }
}

/* ------------------------------------------------ 命令面板 */
const COMMANDS = [
  { name: "/cost", desc: "查看本会话花费与用量" },
  { name: "/context", desc: "查看上下文占用" },
  { name: "/compact", desc: "压缩上下文（保留要点）" },
  { name: "/clear", desc: "清空当前对话上下文", confirm: true },
  { name: "/model", desc: "查看/切换模型" },
  { name: "/resume", desc: "列出可恢复的会话" },
];

let paletteIndex = 0;
function openPalette() {
  els.palette.classList.remove("hidden");
  els.paletteInput.value = "";
  paletteIndex = 0;
  renderPalette("");
  els.paletteInput.focus();
}
function closePalette() {
  els.palette.classList.add("hidden");
}
function renderPalette(filter) {
  const q = filter.toLowerCase();
  const items = COMMANDS.filter((c) => c.name.includes(q) || c.desc.includes(q));
  paletteIndex = Math.min(paletteIndex, Math.max(0, items.length - 1));
  els.paletteList.innerHTML = items.map((c, i) => `
    <div class="palette-item ${i === paletteIndex ? "active" : ""}" data-name="${esc(c.name)}">
      <span class="cmd">${esc(c.name)}</span>
      <span class="desc">${esc(c.desc)}</span>
    </div>`).join("") || `<div class="palette-item">没有匹配的命令</div>`;
  els.paletteList.querySelectorAll(".palette-item[data-name]").forEach((el) => {
    el.addEventListener("click", () => runCommand(el.dataset.name));
  });
}
function runCommand(name) {
  closePalette();
  const cmd = COMMANDS.find((c) => c.name === name);
  if (cmd?.confirm && !confirm(`确定执行 ${name}？`)) return;
  els.input.value = name;
  autoGrow();
  sendMessage();
}

/* ------------------------------------------------ 权限被拦下的提示 */
function appendSystemNote(text) {
  const div = document.createElement("div");
  div.className = "sys-note";
  div.textContent = text;
  els.messages.appendChild(div);
  scrollBottom();
}

let permCardEl = null;

function showPermissionDenied(detail) {
  // 这一轮的拦截只提示一次：确定了就别再往下叠行
  if (state.permMuted) return;
  const d = detail?.detail ?? detail ?? {};
  const toolName = d.tool_name || d.toolName || d.tool || "工具";
  const target = d.file_path || d.path || d.input?.file_path || d.input?.command || "";
  if (permCardEl) permCardEl.remove();
  const mode = els.perm.value || "auto";
  // 分类器算不出来（自定义网关 / 小模型不稳定时常见）：这不是“命令不安全”，是没判成
  const classifierFail = /classifier/i.test(String(d.decision_reason_type || ""));
  // 每一档为什么会拦、下一步该切哪档，按当前档位说清楚（auto 还被拦说明是分类器判的）
  const WHY = {
    auto: "auto 档由后台分类器判断：它认为这条操作和你说的要求对不上就会拒。",
    acceptEdits: "acceptEdits 只自动放行改文件，跑命令仍然要问；headless 没有弹窗，问不了就等于拒绝。",
    manual: "manual 档每条命令都要问；headless 没有弹窗，问不了就等于拒绝。",
    plan: "plan 档只允许只读探索，改文件、写文件一律拒。",
    bypassPermissions: "已经是 bypass 了，还拦说明是被 permissions.deny 规则或受保护路径（.git、.claude）挡的，得改设置里的规则。",
  };
  const next = mode === "bypassPermissions" ? "" : mode === "auto" || classifierFail ? "bypassPermissions" : "auto";
  const label = next === "bypassPermissions" ? "切到 bypass（跳过询问，慎用）" : "切到 auto（不自动重发）";
  const why = classifierFail
    ? "auto 档的后台分类器这次没算出结果（自定义网关 / 小模型不稳定时常见），CLI 就保守拦下了 —— 这不是说命令不安全。它自己说通常是暂时的，原样再发一次多半就过了；不想被打断就切 bypass。"
    : `${esc(WHY[mode] || "")}${next ? "要它继续，可切档后把这句话重发一遍。" : ""}`;
  const card = document.createElement("div");
  card.className = "perm-card";
  card.innerHTML = `
    <div class="perm-title">⚠ 权限拦截：<b>${esc(toolName)}</b> ${esc(String(target).slice(0, 90))}</div>
    <div class="perm-note">当前档位 <b>${esc(mode)}</b> 不允许该操作，${aiName()} 已收到拒绝。${classifierFail ? esc(why) : why}</div>
    <div class="perm-actions">
      ${next ? `<button class="primary retry">${label}</button>` : ""}
      <button class="ghost dismiss">知道了</button>
    </div>`;
  permCardEl = card;
  const done = () => {
    card.remove();
    permCardEl = null;
    state.permMuted = true; // 本轮不再弹同样的卡
  };
  card.querySelector(".dismiss").addEventListener("click", () => {
    done();
    setStatus("已忽略这条拦截（本轮不再提示）");
  });
  card.querySelector(".retry")?.addEventListener("click", () => {
    els.perm.value = next;
    lsSet("perm", next);
    syncPlanChip();
    syncPermTip();
    done();
    // 只切档，不自动重发：上一条不碰、输入框不动，避免"手一抖又跑一遍"
    setStatus(`已切到 ${next} · 这次不会自动重发，要重跑就把那句话再发一遍`);
  });
  els.messages.appendChild(card);
  scrollBottom();
  setStatus("权限被拦截，可在对话中一键切换重试");
}

/* ------------------------------------------------ 上下文用量条 */
const fmtTok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n));

function applyCtx(tokens, limit) {
  if (!limit) { els.ctx.classList.add("hidden"); return; }
  state.ctxLimit = limit;
  els.ctx.classList.remove("hidden");
  const pct = Math.min(100, Math.round((tokens / limit) * 100));
  els.ctxFill.style.width = Math.max(1, pct) + "%";
  els.ctxText.textContent = `${fmtTok(tokens)} / ${fmtTok(limit)} · ${pct}%`;
  els.ctx.classList.toggle("warn", pct >= 70 && pct < 90);
  els.ctx.classList.toggle("danger", pct >= 90);
  els.compact.title = pct >= 70 ? "上下文偏大，建议压缩" : "发送 /compact 压缩上下文";

  if (els.cost) {
    if (typeof cost === "number" && cost > 0) {
      els.cost.textContent = cost >= 1 ? `≈$${cost.toFixed(2)}` : cost >= 0.01 ? `≈$${cost.toFixed(3)}` : `≈$${cost.toFixed(4)}`;
      els.cost.title = "本会话累计花费（按网关 /model/info 单价估算）";
      els.cost.classList.remove("hidden");
    } else {
      els.cost.classList.add("hidden");
    }
  }
}

async function updateCtx(id) {
  if (!id) {
    els.ctx.classList.add("hidden");
    els.cost?.classList.add("hidden");
    return null;
  }
  try {
    const d = await (await fetch(`/api/context?id=${encodeURIComponent(id)}`)).json();
    applyCtx(d.tokens || 0, d.limit || 0, d.cost);
    return d;
  } catch {
    return null;
  }
}

/* 上下文到 80% 自动 /compact，省 token 也省心 */
function maybeAutoCompact(d) {
  if (!d || !state.autoCompact || state.busy || state.queue.length) return;
  const pct = d.percent ?? (d.limit ? Math.round((d.tokens / d.limit) * 100) : 0);
  if (pct < 80) return;
  if (Date.now() - state.lastAutoCompact < 180000) return;
  state.lastAutoCompact = Date.now();
  appendSystemNote(`上下文已用到 ${pct}%，自动压缩中（可在状态栏关掉）…`);
  compactContext(true);
}

function paintAutoBtn() {
  els.autoBtn.classList.toggle("on", state.autoCompact);
  els.autoBtn.title = state.autoCompact
    ? "自动压缩：开（上下文到 80% 自动发 /compact）"
    : "自动压缩：关（点击开启）";
}

function compactContext(auto = false) {
  if (state.busy) { setStatus("正在跑，等这轮结束再压缩"); return; }
  els.input.value = "/compact";
  autoGrow();
  sendMessage();
}

/* ------------------------------------------------ ccg：按目录直达 */
async function focusCwd(dir) {
  els.cwd.value = dir;
  lsSet("lastCwd", dir);
  // Windows 路径不区分大小写，Linux/macOS 区分（macOS 默认也不区分，但只在 Windows 上折小写最稳）
  const fold = /^[A-Za-z]:[\\/]/.test(dir) || String(dir).includes("\\");
  const norm = (p) => {
    const s = String(p || "").replace(/[\\/]+$/, "");
    return fold ? s.toLowerCase() : s;
  };
  const mine = state.sessions
    .filter((s) => norm(s.cwd) === norm(dir))
    .sort((a, b) => (b.lastTs || "").localeCompare(a.lastTs || ""));

  if (mine.length) {
    await openSession(mine[0].id, dir).catch(() => {});
    setStatus(`已定位到 ${dir} · 最近会话：${mine[0].title || mine[0].id.slice(0, 8)}`);
  } else {
    state.current = null;
    state.items = [];
    els.messages.innerHTML = `<div class="empty">
      <p>「${esc(dir)}」还没有会话记录。</p>
      <p class="dim">直接在下面输入就开始新的对话，文件都落在这个目录里。</p>
    </div>`;
    renderList();
    updateCtx(null);
    setStatus(`工作目录：${dir}`);
  }
  loadTree().catch(() => {});
  els.input.focus();
}

/* ------------------------------------------------ 斜杠命令菜单 */
const SLASH_COMMANDS = [
  { cmd: "/goal", desc: "目标模式：先聊清楚要做什么，确定后一轮轮自动推进" },
  { cmd: "/compact", desc: "压缩上下文，保留要点，省 token" },
  { cmd: "/clear", desc: "清空上下文，重新开始" },
  { cmd: "/cost", desc: "本会话花了多少" },
  { cmd: "/context", desc: "当前上下文占用" },
  { cmd: "/usage", desc: "用量与限额" },
  { cmd: "/model", desc: "切换模型" },
  { cmd: "/status", desc: "当前配置、目录、模型" },
  { cmd: "/init", desc: "为当前项目生成 CLAUDE.md" },
  { cmd: "/memory", desc: "编辑项目记忆" },
  { cmd: "/todos", desc: "查看 / 管理待办" },
  { cmd: "/review", desc: "审查当前改动" },
  { cmd: "/doctor", desc: "检查环境是否正常" },
  { cmd: "/agents", desc: "管理子代理" },
  { cmd: "/mcp", desc: "查看 MCP 服务" },
  { cmd: "/hooks", desc: "配置 hooks" },
  { cmd: "/permissions", desc: "查看权限配置" },
  { cmd: "/add-dir", desc: "把别的目录也加入工作范围" },
  { cmd: "/resume", desc: "继续某个历史会话" },
  { cmd: "/rewind", desc: "回退到之前某一步" },
  { cmd: "/export", desc: "导出当前对话" },
  { cmd: "/vim", desc: "切换 vim 编辑模式" },
  { cmd: "/help", desc: "列出所有命令" },
];

let slashMatches = [];
let slashIndex = 0;

const slashOpen = () => !els.slashMenu.classList.contains("hidden");

function slashClose() {
  els.slashMenu.classList.add("hidden");
  els.slashMenu.innerHTML = "";
  slashMatches = [];
  slashIndex = 0;
}

function slashUpdate() {
  const v = els.input.value;
  if (!v.startsWith("/") || v.includes("\n") || v.includes(" ")) return slashClose();
  const q = v.slice(1).toLowerCase();
  slashMatches = SLASH_COMMANDS.filter((c) => c.cmd.slice(1).startsWith(q));
  if (!slashMatches.length) return slashClose();
  slashIndex = 0;
  slashRender();
}

function slashRender() {
  els.slashMenu.innerHTML = slashMatches
    .map(
      (c, i) => `<button type="button" class="slash-item${i === slashIndex ? " active" : ""}" data-i="${i}">
        <code>${esc(c.cmd)}</code><span>${esc(c.desc)}</span>
      </button>`
    )
    .join("");
  els.slashMenu.classList.remove("hidden");
  els.slashMenu.querySelectorAll(".slash-item").forEach((b) => {
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      slashIndex = Number(b.dataset.i);
      slashAccept();
    });
  });
}

function slashMove(d) {
  if (!slashMatches.length) return;
  slashIndex = (slashIndex + d + slashMatches.length) % slashMatches.length;
  slashRender();
}

function slashAccept() {
  const c = slashMatches[slashIndex];
  if (!c) return;
  els.input.value = c.cmd + " ";
  slashClose();
  autoGrow();
  els.input.focus();
  els.input.setSelectionRange(els.input.value.length, els.input.value.length);
}

/* ------------------------------------------------ 手机看进度（局域网） */
async function openLanPanel() {
  const d = await (await fetch("/api/lan")).json();
  const t = (await (await fetch("/api/tunnel")).json()).tunnel || {};
  const tunnelPortal = t.running && t.url;
  const pubUrl = tunnelPortal ? `${t.url}/?token=${encodeURIComponent(d.token || "")}` : "";
  const html = `
    <div class="lan-wrap">
      <p class="dim">同一 WiFi / 局域网下，手机浏览器打开下面的地址就能看会话、发消息、看进度。</p>
      <div class="lan-row">
        <span class="lan-label">状态</span>
        <b>${d.enabled ? "已开启" : "未开启"}</b>
        <button class="ghost" id="lan-toggle">${d.enabled ? "关闭" : "开启"}</button>
      </div>
      ${
        d.enabled
          ? `
        <div class="lan-url"><code id="lan-url">${esc(d.url)}</code><button class="ghost" id="lan-copy">复制</button></div>
        <div class="lan-row"><span class="lan-label">令牌</span><code>${esc((d.token || "").slice(0, 8))}…</code>
          <button class="ghost" id="lan-rotate">更换令牌</button></div>
        <div class="lan-row"><span class="lan-label">防火墙</span>
          <button class="ghost" id="lan-fw">放行防火墙</button></div>
        <p class="dim">${esc(d.firewall)}</p>
        <p class="dim">手机打不开时先确认在同一网段；公司网络若隔离了设备互访，用不了这个功能。</p>`
          : `<p class="dim">开启后监听 <code>0.0.0.0:${d.port}</code>，只接受内网 IP + 令牌，外网访问不到。</p>`
      }

      <div class="lan-sep"></div>
      <div class="lan-row">
        <span class="lan-label">公网访问</span>
        <b>${tunnelPortal ? "已连通" : t.error ? "出错" : t.downloading ? "准备中…" : "未开启"}</b>
        <button class="ghost" id="tun-toggle" ${t.running ? "" : ""}>${tunnelPortal ? "关闭" : "开启（Cloudflare 隧道）"}</button>
      </div>
      ${
        tunnelPortal
          ? `<div class="lan-url"><code id="tun-url">${esc(pubUrl)}</code><button class="ghost" id="tun-copy">复制</button></div>
             <p class="dim">地址是临时的，重启隧道会变；手机上打不开先确认手机能上网。</p>`
          : `<p class="dim">${esc(t.error || t.note || "用 Cloudflare 快速隧道，不需要账号；首次开启会下载约 35MB 的 cloudflared。")}</p>`
      }
      <details class="lan-adv">
        <summary>自定义隧道命令（ngrok / ssh -R / frp 等）</summary>
        <p class="dim">用 <code>{port}</code> 代表本地端口，例如 <code>ssh -R 80:localhost:{port} serveo.net</code></p>
        <input id="tun-cmd" class="lan-input" placeholder="自定义命令，留空则用 Cloudflare" spellcheck="false" />
        <button class="ghost" id="tun-custom">用这个命令开启</button>
      </details>
      <p class="dim">公网地址同样要带令牌才能进；令牌可以随时更换，换完旧链接立即失效。</p>
    </div>`;
  openDrawer({ title: "手机看进度", sub: d.enabled ? `监听 ${d.ip}:${d.port}` : "局域网访问未开启", html });

  const again = () => openLanPanel();
  els.drawerBody.querySelector("#lan-toggle")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    const enabled = !d.enabled;
    const r = await fetch("/api/lan-toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    }).then((x) => x.json());
    if (r.error) setStatus(`手机访问：${r.error}`);
    else setStatus(enabled ? `手机访问已开启：${r.url}` : "手机访问已关闭");
    again();
  });
  els.drawerBody.querySelector("#lan-copy")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(d.url);
      setStatus("地址已复制，发到手机上打开即可");
    } catch {
      const code = els.drawerBody.querySelector("#lan-url");
      const r = document.createRange();
      r.selectNodeContents(code);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      setStatus("已选中地址，按 Ctrl+C 复制");
    }
  });
  els.drawerBody.querySelector("#lan-rotate")?.addEventListener("click", async () => {
    await fetch("/api/lan-rotate", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    setStatus("令牌已更换，手机上需要重新用新链接");
    again();
  });
  els.drawerBody.querySelector("#lan-fw")?.addEventListener("click", async () => {
    const r = await fetch("/api/lan-firewall", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((x) => x.json());
    setStatus(r.error || r.message || "已请求放行");
  });

  const copyText = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(`${label}已复制`);
    } catch {
      setStatus(`${label}：${text}`);
    }
  };
  els.drawerBody.querySelector("#tun-copy")?.addEventListener("click", () => copyText(pubUrl, "公网地址"));

  const runTunnel = async (body, btn) => {
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = "连接中…（首次要下载 35MB）";
    setStatus("正在建立公网隧道…");
    const r = await fetch("/api/tunnel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((x) => x.json());
    if (r.error) {
      btn.disabled = false;
      btn.textContent = old;
      setStatus(`公网访问失败：${r.error}`);
      return again();
    }
    setStatus(`公网已连通：${r.tunnel?.url || ""}`);
    again();
  };

  els.drawerBody.querySelector("#tun-toggle")?.addEventListener("click", async (e) => {
    if (tunnelPortal) {
      e.target.disabled = true;
      await fetch("/api/tunnel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "stop" }) });
      setStatus("公网隧道已关闭");
      return again();
    }
    runTunnel({ action: "start", kind: "cloudflare" }, e.target);
  });

  els.drawerBody.querySelector("#tun-custom")?.addEventListener("click", (e) => {
    const cmd = els.drawerBody.querySelector("#tun-cmd").value.trim();
    if (!cmd) return setStatus("先填命令，用 {port} 代表本地端口");
    runTunnel({ action: "start", kind: "custom", cmd }, e.target);
  });
}

/* ================================================ 计划模式 */
let currentPlan = null;

function beginExternalTurn(label) {
  // 服务端主动拉起的一轮（计划执行 / 目标循环）
  if (!state.busy) {
    state.busy = true;
    if (state.current) state.busyIds.add(state.current);
    els.stop.classList.remove("hidden");
    paintSendMode(true);
  }
  newTurn();
  if (label) setStatus(label);
}

function hidePlanCard() {
  currentPlan = null;
  els.planCard.classList.add("hidden");
  els.planCard.innerHTML = "";
}

function showPlanCard(plan) {
  if (!plan || plan.status !== "proposed") return hidePlanCard();
  currentPlan = plan;
  const isGoal = plan.kind === "goal";
  const limits = isGoal
    ? `轮次 ${plan.maxRounds > 0 ? plan.maxRounds : "不限"} · 花费 ${plan.costLimit > 0 ? "$" + plan.costLimit : "不限"}`
    : "批准后同一会话里切 auto 档执行";
  els.planCard.innerHTML = `
    <div class="plan-head">
      <span class="plan-badge">${isGoal ? "🎯 目标拆解 · 待确认" : "📋 计划待批准"}</span>
      <span class="dim">${
        isGoal
          ? `目标：${esc(plan.objective || "")} · ${limits} — 可以直接改下面的计划，确认后才开始自动推进`
          : "可以直接改下面的计划，再批准；不批准不会动任何文件"
      }</span>
    </div>
    <textarea id="plan-text" class="plan-text" spellcheck="false"></textarea>
    <div class="plan-actions">
      <button id="plan-approve" class="primary">${isGoal ? "按这个计划开始推进" : "批准并执行"}</button>
      ${isGoal ? `<button id="plan-tweak" class="ghost">再讨论一下</button>` : ""}
      <button id="plan-reject" class="ghost">放弃</button>
      ${isGoal ? "" : `<span class="dim">批准后同一会话里切 auto 档执行</span>`}
    </div>`;
  els.planCard.querySelector("#plan-text").value = plan.text || "";
  els.planCard.classList.remove("hidden");

  els.planCard.querySelector("#plan-approve").addEventListener("click", async () => {
    const text = els.planCard.querySelector("#plan-text").value.trim();
    if (!text) return setStatus("计划是空的");
    const btn = els.planCard.querySelector("#plan-approve");
    btn.disabled = true;
    btn.textContent = isGoal ? "启动中…" : "执行中…";

    if (isGoal) {
      await fetch("/api/plan-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: state.current, action: "accept", text }),
      });
      btn.disabled = false;
      btn.textContent = "按这个计划开始推进";
      return startGoalNow(text);
    }

    const r = await fetch("/api/plan-action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: state.current, action: "approve", text, model: els.model.value, permissionMode: "auto" }),
    }).then((x) => x.json());
    if (r.error) {
      btn.disabled = false;
      btn.textContent = "批准并执行";
      return setStatus(`执行失败：${r.error}`);
    }
    hidePlanCard();
    els.perm.value = "auto";
    syncPlanChip();
    appendSystemNote("✅ 计划已批准，开始执行");
    beginExternalTurn("执行计划中…");
  });

  els.planCard.querySelector("#plan-tweak")?.addEventListener("click", () => {
    hidePlanCard();
    els.input.focus();
    setStatus("接着说哪里要改 — 直接在对话里聊，聊完再点「开始推进」");
  });

  els.planCard.querySelector("#plan-reject").addEventListener("click", async () => {
    await fetch("/api/plan-action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: state.current, action: "reject" }),
    });
    hidePlanCard();
    setStatus("已放弃这份计划");
  });
}

async function loadPlanFor(id) {
  if (!id) return hidePlanCard();
  try {
    const d = await fetch(`/api/plan?id=${encodeURIComponent(id)}`).then((r) => r.json());
    if (d.plan && d.plan.status === "proposed") {
      showPlanCard(d.plan);
      // 目标讨论中的会话：刷新页面后仍能点「开始推进」
      if (d.plan.kind === "goal" && !goalDraft) {
        goalDraft = { objective: d.plan.objective || "" };
        paintGoalStrip();
      }
    } else {
      hidePlanCard();
    }
  } catch { /* ignore */ }
}

/* ================================================ 目标模式 */
let goalState = null;

function paintGoalChip(goal) {
  goalState = goal;
  const chip = els.goalChip;
  const live = goal && ["active", "paused"].includes(goal.status);
  paintGoalStrip();

  if (!live) {
    chip.classList.add("hidden");
    return;
  }
  chip.classList.remove("hidden");
  chip.classList.toggle("on", goal.status === "active");
  chip.textContent = `🎯 ${goal.rounds || 0}${goal.maxRounds > 0 ? "/" + goal.maxRounds : ""} · $${(goal.spent || 0).toFixed(2)}`;
  chip.title = `目标：${goal.objective}\n状态：${goal.status}\n轮次上限：${
    goal.maxRounds > 0 ? goal.maxRounds : "不限"
  }　花费上限：${goal.costLimit > 0 ? "$" + goal.costLimit : "不限"}`;
}

async function refreshGoal(id) {
  if (!id) return paintGoalChip(null);
  try {
    const d = await fetch(`/api/goal?id=${encodeURIComponent(id)}`).then((r) => r.json());
    paintGoalChip(d.goal);
  } catch { /* ignore */ }
}

async function openGoalPanel() {
  const id = state.current;
  const goal = id
    ? await fetch(`/api/goal?id=${encodeURIComponent(id)}`).then((r) => r.json()).then((d) => d.goal).catch(() => null)
    : null;
  // 没有在跑的目标 → 提示在对话里用 /goal 开始
  if (!goal || !["active", "paused"].includes(goal.status)) {
    return openDrawer({
      title: "目标模式",
      sub: "在对话里开始",
      html: `<div class="goal-wrap">
        <p class="dim">在输入框敲 <code>/goal 想达成的事</code> 就开始：接下来这串对话就是目标的讨论过程（只出计划、不动文件），聊清楚后点「开始推进」，它才一轮轮自己干活。</p>
        <p class="dim">轮次不限；花费到 $3 自动停；达成时它自己输出 <code>GOAL_DONE: 证据</code>。</p>
      </div>`,
    });
  }

  const limits = `轮次 ${goal.maxRounds > 0 ? `${goal.rounds || 0}/${goal.maxRounds}` : `${goal.rounds || 0}（不限）`}`;
  const html = `
    <div class="goal-wrap">
      <div class="goal-status">
        状态 <b>${esc(goal.status)}</b> · ${limits} · 已花 $${(goal.spent || 0).toFixed(3)}
        ${goal.reason ? `<br /><span class="dim">${esc(goal.reason)}</span>` : ""}
      </div>
      <label class="goal-label">目标</label>
      <div class="goal-objective-text">${esc(goal.objective || "")}</div>
      ${
        goal.planText
          ? `<label class="goal-label">执行计划</label>
             <div class="goal-objective-text goal-plan-text">${esc(goal.planText)}</div>`
          : ""
      }
      <div class="goal-actions">
        <button id="goal-pause" class="ghost">${goal.status === "active" ? "暂停" : "继续"}</button>
        <button id="goal-done" class="ghost">标记完成</button>
        <button id="goal-stop" class="danger">停止</button>
        <button id="goal-new" class="ghost">换个目标</button>
      </div>
      <p class="dim">达成时它会输出 <code>GOAL_DONE: 证据</code>；到轮次/花费上限、或连续两轮没改文件也会自动停。</p>
    </div>`;

  openDrawer({ title: "目标模式", sub: `会话 ${id.slice(0, 8)}`, html });

  const post = async (p, body) => {
    const r = await fetch(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json());
    if (r.error) setStatus(r.error);
    return r;
  };

  els.drawerBody.querySelector("#goal-pause")?.addEventListener("click", async () => {
    const r = await post("/api/goal-action", { sessionId: id, action: goal.status === "active" ? "pause" : "resume" });
    if (r.goal) { paintGoalChip(r.goal); openGoalPanel(); }
  });
  els.drawerBody.querySelector("#goal-done")?.addEventListener("click", async () => {
    const r = await post("/api/goal-action", { sessionId: id, action: "done" });
    if (r.goal) { paintGoalChip(r.goal); }
    closeDrawer();
    appendSystemNote("🎯 目标已标记完成");
  });
  els.drawerBody.querySelector("#goal-stop")?.addEventListener("click", async () => {
    const r = await post("/api/goal-action", { sessionId: id, action: "stop" });
    if (r.goal) { paintGoalChip(r.goal); }
    closeDrawer();
  });
  els.drawerBody.querySelector("#goal-new")?.addEventListener("click", () => {
    closeDrawer();
    els.input.value = "/goal ";
    els.input.focus();
    setStatus("接着写想达成什么，回车开始讨论");
  });
}

/* ================================================ 目标模式（对话里用 /goal 开始） */

function ensureSessionForAction(title = "（目标模式）") {
  if (state.current) return state.current;
  const cwd = els.cwd.value.trim();
  if (!cwd) { setStatus("先填工作目录"); return null; }
  const sid = crypto.randomUUID();
  state.current = sid;
  state.tabs.push({ id: sid, cwd, title });
  renderTabs();
  els.messages.innerHTML = "";
  return sid;
}

// 讨论中的目标；一旦「开始推进」就交给服务端的 goal 循环
let goalDraft = null;

function paintGoalStrip() {
  const live = goalState && ["active", "paused"].includes(goalState.status);
  const armed = !!goalDraft || live;
  els.goalStrip.classList.toggle("hidden", !armed);
  if (!armed) return;
  if (live) {
    const r = goalState.rounds || 0;
    const pending = (goalState.notes || []).length;
    els.goalStripText.textContent = `🎯 推进中 · 第 ${r} 轮 · $${(goalState.spent || 0).toFixed(2)}${
      pending ? ` · ${pending} 条补充待带入` : ""
    }`;
    els.goalStripGo.classList.add("hidden");
    els.goalStripBreak.classList.toggle("hidden", goalState.status !== "active");
    els.goalStripCancel.textContent = goalState.status === "active" ? "暂停" : "继续";
  } else {
    els.goalStripText.textContent = "🎯 目标讨论中 — 聊清楚了点「开始推进」";
    els.goalStripGo.classList.remove("hidden");
    els.goalStripBreak.classList.add("hidden");
    els.goalStripCancel.textContent = "取消";
  }
}

async function armGoal(rest) {
  const cwd = els.cwd.value.trim();
  if (!cwd) { setStatus("先填工作目录"); return null; }
  const sid = ensureSessionForAction();
  if (!sid) return null;
  goalDraft = { objective: (rest || "").trim(), cwd };
  paintGoalStrip();
  await fetch("/api/goal-draft", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: sid, cwd, objective: goalDraft.objective }),
  }).catch(() => {});
  return sid;
}

async function dropGoalDraft() {
  goalDraft = null;
  paintGoalStrip();
  if (!state.current) return;
  await fetch("/api/plan-action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: state.current, action: "reject" }),
  }).catch(() => {});
  hidePlanCard();
}

async function startGoalNow(planText) {
  const cwd = els.cwd.value.trim() || goalDraft?.cwd;
  const sid = state.current || (await armGoal(""));
  if (!sid || !cwd) return setStatus("先填工作目录");
  const objective = goalDraft?.objective || currentPlan?.objective || "按这轮讨论定下的计划推进";
  const text = planText || currentPlan?.text || "";
  setStatus("开始推进…");
  const r = await fetch("/api/goal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: sid,
      cwd,
      objective,
      planText: text,
      maxRounds: 0,
      costLimit: 3,
      model: els.model.value,
      permissionMode: "auto",
    }),
  }).then((x) => x.json());
  if (r.error) return setStatus(`启动失败：${r.error}`);
  goalDraft = null;
  paintGoalChip(r.goal || null);
  hidePlanCard();
  appendSystemNote("🎯 开始推进（轮次不限，花费上限 $3；随时可暂停/停止）");
  beginExternalTurn("目标推进中…");
}

/* ================================================ 批量排队 */
function batchState() {
  if (!state.batch) state.batch = { items: [], idx: 0, running: false, skipOnError: true, delay: 3000 };
  return state.batch;
}

function paintBatchStatus() {
  const b = batchState();
  if (!b.running) return;
  setStatus(`批量 ${Math.min(b.idx + 1, b.items.length)}/${b.items.length}${b.delay ? ` · 下一条 ${Math.round(b.delay / 1000)} 秒后` : ""}`);
}

/* 批量文本切分：有 `---` 独立行就按块，否则一行一条 */
function splitBatch(raw) {
  const s = String(raw || "");
  const list = (/\n\s*---\s*\n/.test(s) ? s.split(/\n\s*---\s*\n/) : s.split("\n")).map((x) => x.trim()).filter(Boolean);
  return list;
}

function openBatchPanel() {
  const b = batchState();
  const html = `
    <div class="batch-wrap">
      <p class="dim">一行一条；想发多行内容就用 <code>---</code> 单独一行分隔。按顺序跑，一条结束自动发下一条。</p>
      <textarea id="batch-text" class="batch-text" spellcheck="false" placeholder="第一个问题
第二个问题
---
第三段可以
换成多行"></textarea>
      <div class="goal-row">
        <label><input id="batch-skip" type="checkbox" ${b.skipOnError ? "checked" : ""} /> 某条失败后继续</label>
        <label>间隔 <input id="batch-delay" type="number" min="0" max="120" step="1" value="${Math.round(b.delay / 1000)}" /> 秒</label>
      </div>
      <div class="goal-actions">
        <button id="batch-start" class="primary">开始排队</button>
        ${b.running ? `<button id="batch-stop" class="danger">停止</button>` : ""}
      </div>
      <p class="dim" id="batch-hint"></p>
    </div>`;
  openDrawer({ title: "批量排队", sub: b.running ? `进行中 ${b.idx}/${b.items.length}` : "把一串问题一次排好", html });

  els.drawerBody.querySelector("#batch-start")?.addEventListener("click", () => {
    const raw = els.drawerBody.querySelector("#batch-text").value;
    const list = splitBatch(raw);
    if (!list.length) return setStatus("没有可发的内容");
    const b2 = batchState();
    b2.items = list;
    b2.idx = 0;
    b2.running = true;
    b2.skipOnError = els.drawerBody.querySelector("#batch-skip").checked;
    b2.delay = Math.max(0, Number(els.drawerBody.querySelector("#batch-delay").value) || 0) * 1000;
    closeDrawer();
    appendSystemNote(`⇉ 批量排队：${list.length} 条`);
    sendBatchItem();
  });

  els.drawerBody.querySelector("#batch-stop")?.addEventListener("click", () => {
    const b2 = batchState();
    b2.running = false;
    b2.items = [];
    b2.idx = 0;
    closeDrawer();
    setStatus("批量排队已停止");
  });
}

function sendBatchItem() {
  const b = batchState();
  if (!b.running) return;
  if (b.idx >= b.items.length) {
    b.running = false;
    appendSystemNote(`✅ 批量排队完成（${b.items.length} 条）`);
    setStatus("批量排队完成");
    return;
  }
  els.input.value = b.items[b.idx];
  autoGrow();
  paintBatchStatus();
  sendMessage();
}

function batchAfterTurn() {
  const b = batchState();
  if (!b.running) return false;
  b.idx += 1;
  if (b.idx >= b.items.length) {
    b.running = false;
    appendSystemNote(`✅ 批量排队完成（${b.items.length} 条）`);
    setStatus("批量排队完成");
    return true;
  }
  paintBatchStatus();
  const wait = b.delay;
  setTimeout(() => {
    if (!batchState().running) return;
    sendBatchItem();
  }, wait);
  return true;
}

/* ================================================ 备份 / 还原 */
function fmtSize(n) {
  if (n > 1 << 30) return (n / (1 << 30)).toFixed(1) + " GB";
  if (n > 1 << 20) return (n / (1 << 20)).toFixed(1) + " MB";
  if (n > 1 << 10) return (n / (1 << 10)).toFixed(0) + " KB";
  return n + " B";
}

async function openBackupPanel() {
  const d = await fetch("/api/backups").then((r) => r.json());
  const rows = (d.backups || [])
    .map(
      (b) => `<div class="backup-row">
        <div class="backup-main"><b>${esc(b.file)}</b><span class="dim">${new Date(b.createdAt).toLocaleString("zh-CN")} · ${fmtSize(b.size)}</span></div>
        <button class="ghost" data-restore="${esc(b.file)}">还原</button>
      </div>`
    )
    .join("") || `<div class="drawer-empty">还没有备份</div>`;

  const html = `
    <div class="backup-wrap">
      <p class="dim">备份整个 <code>${esc(d.claudeHome)}</code>（会话、设置、记忆、插件；跳过 shell-snapshots / statsig 等缓存）。还原前会自动再备份一次当前状态。</p>
      <div class="goal-actions">
        <button id="backup-now" class="primary">立即备份</button>
        <button id="backup-open" class="ghost">打开备份目录</button>
      </div>
      <div class="backup-list">${rows}</div>
    </div>`;
  openDrawer({ title: "备份 / 还原", sub: `${(d.backups || []).length} 个备份 · ${esc(d.dir)}`, html });

  els.drawerBody.querySelector("#backup-now")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    e.target.textContent = "打包中…";
    const r = await fetch("/api/backup", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((x) => x.json());
    setStatus(r.error ? r.error : `已备份 ${r.file}（${fmtSize(r.size)}）`);
    openBackupPanel();
  });

  els.drawerBody.querySelector("#backup-open")?.addEventListener("click", () => {
    fetch("/api/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: d.dir }) });
  });

  els.drawerBody.querySelectorAll("[data-restore]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const file = btn.dataset.restore;
      if (!confirm(`确定用 ${file} 覆盖当前 ~/.claude 吗？\n（会先自动备份当前状态）`)) return;
      btn.disabled = true;
      btn.textContent = "还原中…";
      const r = await fetch("/api/restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file }) }).then((x) => x.json());
      if (r.error) {
        btn.disabled = false;
        btn.textContent = "还原";
        return setStatus(`还原失败：${r.error}`);
      }
      setStatus(`已还原 ${file}（还原前已备份为 ${r.safety}）`);
      await loadSessions();
      openBackupPanel();
    });
  });
}

/* ------------------------------------------------ 会话内查找（Ctrl+F） */
let findHits = [];
let findIdx = -1;

function openFind() {
  els.findbar.classList.remove("hidden");
  els.findInput.focus();
  els.findInput.select();
  if (els.findInput.value) runFind(els.findInput.value);
}
function closeFind() {
  els.findbar.classList.add("hidden");
  clearFind();
}
function clearFind() {
  els.messages.querySelectorAll("mark.find-hit").forEach((m) => {
    const p = m.parentNode;
    p.replaceChild(document.createTextNode(m.textContent), m);
    p.normalize();
  });
  findHits = [];
  findIdx = -1;
  els.findCount.textContent = "0/0";
}
function runFind(q) {
  clearFind();
  if (!q) return;
  const ql = q.toLowerCase();
  const nodes = [];
  const w = document.createTreeWalker(els.messages, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) nodes.push(w.currentNode);

  for (const node of nodes) {
    const text = node.nodeValue || "";
    const lower = text.toLowerCase();
    let idx = lower.indexOf(ql);
    if (idx < 0) continue;

    const frag = document.createDocumentFragment();
    let cur = 0;
    while (idx >= 0) {
      if (idx > cur) frag.appendChild(document.createTextNode(text.slice(cur, idx)));
      const mark = document.createElement("mark");
      mark.className = "find-hit";
      mark.textContent = text.slice(idx, idx + q.length);
      frag.appendChild(mark);
      findHits.push(mark);
      cur = idx + q.length;
      idx = lower.indexOf(ql, cur);
    }
    if (cur < text.length) frag.appendChild(document.createTextNode(text.slice(cur)));
    node.parentNode.replaceChild(frag, node);
  }

  if (findHits.length) gotoFind(1, true);
  else els.findCount.textContent = "0/0";
}

function gotoFind(delta, absolute = false) {
  if (!findHits.length) return;
  if (absolute) {
    findIdx = 0;
  } else {
    findIdx = (findIdx + delta + findHits.length) % findHits.length;
  }
  findHits.forEach((m) => m.classList.remove("active"));
  const el = findHits[findIdx];
  el.classList.add("active");
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  els.findCount.textContent = `${findIdx + 1}/${findHits.length}`;
}

/* ------------------------------------------------ 完成通知 / 提示音 */
function askNotifyPermission() {
  try {
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
  } catch { /* ignore */ }
}

function notifyDone() {
  if (document.visibilityState === "visible") return;
  const body = (state.lastUserText || "任务完成").slice(0, 90);
  try {
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(`${aiName()} 回复完成`, { body, silent: true });
    }
  } catch { /* ignore */ }
  beep();
}

function beep() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 880;
    gain.gain.value = 0.04;
    osc.start();
    osc.stop(ctx.currentTime + 0.14);
    setTimeout(() => ctx.close().catch(() => {}), 500);
  } catch { /* ignore */ }
}

/* ------------------------------------------------ 文件树 */
function insertAtCursor(text) {
  const el = els.input;
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  el.value = el.value.slice(0, start) + text + el.value.slice(end);
  const pos = start + text.length;
  el.focus();
  el.setSelectionRange(pos, pos);
  autoGrow();
}

async function loadTree(rel = "", container = els.tree) {
  const dir = els.cwd.value.trim();
  if (!dir) {
    container.innerHTML = `<div class="tree-tip">先设置工作目录</div>`;
    return;
  }
  if (container === els.tree) els.treeRoot.textContent = shortPath(dir);
  container.innerHTML = `<div class="tree-tip">读取中…</div>`;

  let d;
  try {
    d = await (await fetch(`/api/tree?dir=${encodeURIComponent(dir)}&rel=${encodeURIComponent(rel)}`)).json();
  } catch (e) {
    container.innerHTML = `<div class="tree-tip">读取失败：${esc(e.message)}</div>`;
    return;
  }
  if (d.error) {
    container.innerHTML = `<div class="tree-tip">${esc(d.error)}</div>`;
    return;
  }
  if (!d.items?.length) {
    container.innerHTML = `<div class="tree-tip">空目录</div>`;
    return;
  }

  container.innerHTML = d.items.map((it) => `
    <div class="tree-item ${it.dir ? "dir" : ""}" data-rel="${esc(it.rel)}" data-abs="${esc(it.abs || "")}" data-dir="${it.dir ? 1 : 0}">
      <span class="ico">${it.dir ? "▸" : "·"}</span><span class="nm">${esc(it.name)}</span>
    </div>`).join("");

  container.querySelectorAll(".tree-item").forEach((el) => {
    const isDir = el.dataset.dir === "1";
    // 绝对路径服务端已经拼好（Windows 反斜杠 / Linux 正斜杠都正确）
    const abs = () => el.dataset.abs;

    // 单击延迟触发，避免双击时先插入两次 @
    el.addEventListener("click", () => {
      clearTimeout(el._clickTimer);
      el._clickTimer = setTimeout(async () => {
        if (isDir) {
          const next = el.nextElementSibling;
          if (next && next.classList.contains("tree-children")) {
            next.remove();
            el.querySelector(".ico").textContent = "▸";
            return;
          }
          const box = document.createElement("div");
          box.className = "tree-children";
          el.after(box);
          el.querySelector(".ico").textContent = "▾";
          await loadTree(el.dataset.rel, box);
        } else {
          insertAtCursor("@" + el.dataset.rel + " ");
        }
      }, 260);
    });

    el.addEventListener("dblclick", (e) => {
      e.preventDefault();
      clearTimeout(el._clickTimer);
      if (!isDir) openPreview(abs());
    });
  });
}

function switchSideTab(name) {
  els.sideTabs.forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  els.sessionPanel.classList.toggle("hidden", name !== "sessions");
  els.filePanel.classList.toggle("hidden", name !== "files");
  if (name === "files") loadTree();
}

/* ------------------------------------------------ 消息队列 */
function renderQueue() {
  if (!state.queue.length) {
    els.queue.classList.add("hidden");
    els.queue.innerHTML = "";
    return;
  }
  els.queue.classList.remove("hidden");
  els.queue.innerHTML =
    state.queue
      .map(
        (q, i) => `
    <div class="qitem">
      <span class="qi-ico">💬</span>
      <span class="qi-text">${esc(q.text || "[图片]")}</span>
      <button class="qi-act" data-act="edit" data-i="${i}" title="取回来改">✎</button>
      <button class="qi-act" data-act="del" data-i="${i}" title="丢掉这条">✕</button>
      <button class="qi-act qi-now" data-act="now" data-i="${i}" title="立即插话发送">↑</button>
    </div>`
      )
      .join("") + `<div class="qitem-hint">Ctrl/⌘ + Enter 插话：不用等这一轮跑完，直接塞给它</div>`;
  els.queue.querySelectorAll("button").forEach((b) => {
    b.addEventListener("click", () => {
      const i = Number(b.dataset.i);
      const act = b.dataset.act;
      if (act === "del") {
        const gone = state.queue.splice(i, 1)[0];
        renderQueue();
        setStatus(`已丢掉：${(gone?.text || "").slice(0, 20)}`);
        return;
      }
      if (act === "edit") {
        const q = state.queue.splice(i, 1)[0];
        els.input.value = q?.text || "";
        state.attachments = q?.images || [];
        renderAttachments();
        renderQueue();
        autoGrow();
        els.input.focus();
        setStatus("改完回车会排到队尾");
        return;
      }
      if (act === "now") interjectQueue([i]);
    });
  });
}

/**
 * 插话：把排队的消息立刻写进正在跑的那个进程，不新建回合。
 * 没在跑（回合刚好结束）就退回普通发送。
 */
async function interjectQueue(onlyIdx = null) {
  if (!state.busy) return sendMessage(); // 没在跑，正常发
  const picked = onlyIdx ? onlyIdx.map((i) => state.queue[i]).filter(Boolean) : [...state.queue];
  const typed = els.input.value.trim();
  const typedImgs = typed ? [...state.attachments] : [];
  if (!picked.length && !typed) {
    setStatus("排队是空的，Ctrl/⌘ + Enter 至少要有一条要插的话");
    return;
  }
  // 先把要发的内容从队列里摘掉，失败再放回去
  state.queue = onlyIdx ? state.queue.filter((_, i) => !onlyIdx.includes(i)) : [];
  renderQueue();
  const batch = [...picked];
  if (typed) batch.push({ text: typed, images: typedImgs });

  for (const it of batch) {
    const body = {
      sessionId: state.current,
      cwd: els.cwd.value.trim(),
      text: it.text || "",
      engine: state.engine,
      permissionMode: els.perm.value,
      interject: true,
      images: (it.images || []).map((a) => ({ mediaType: a.mediaType, data: a.data })),
    };
    try {
      const r = await fetch("/api/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        state.queue.push(it);
        renderQueue();
        setStatus(`没插进去（${d.error || r.status}），已放回队列`);
        return;
      }
      if (it.text) appendBubble("user", it.text, false, it.images || []);
      if (typed && it.text === typed) {
        els.input.value = "";
        state.attachments = [];
        renderAttachments();
        autoGrow();
      }
      scrollBottom(true);
    } catch (e) {
      state.queue.push(it);
      renderQueue();
      setStatus(`插话失败：${e.message}`);
      return;
    }
  }
  setStatus(`已插话 ${batch.length} 条，模型会把这个动作做完后立刻处理`);
  scrollBottom(true);
}

/* ------------------------------------------------ git 面板 */
async function openGit() {
  const dir = els.cwd.value.trim();
  if (!dir) { setStatus("先设置工作目录"); return; }
  openDrawer({ title: "git 状态", sub: dir, html: `<div class="drawer-empty">读取中…</div>` });

  let d;
  try {
    d = await (await fetch(`/api/git?dir=${encodeURIComponent(dir)}`)).json();
  } catch (e) {
    els.drawerBody.innerHTML = `<div class="drawer-empty">读取失败：${esc(e.message)}</div>`;
    return;
  }

  if (!d.isRepo) {
    els.drawerBody.innerHTML = `<div class="drawer-empty">这个目录不是 git 仓库。<br><br>先在目录里执行 <code>git init</code>，再点「↻」重开本面板。</div>`;
    return;
  }

  const files = d.files.map((f) => {
    const st = f.status[0] === "?" ? "?" : f.status[0];
    return `<div class="git-file" data-path="${esc(f.path)}"><span class="st ${st === "?" ? "q" : ""}">${esc(st)}</span><span>${esc(f.path)}</span></div>`;
  }).join("");

  els.drawerBody.innerHTML = `
    <div class="git-head">
      <span class="git-branch">⎇ ${esc(d.branch)}</span>
      <span class="git-counts">
        <span>改 ${d.counts.M}</span><span>增 ${d.counts.A}</span><span>删 ${d.counts.D}</span><span>新 ${d.counts["?"]}</span>
      </span>
      <span class="spacer" style="flex:1"></span>
      <button id="git-commit-msg" class="ghost" ${d.fileCount ? "" : "disabled"}>生成 commit message</button>
    </div>
    <div class="drawer-empty" style="margin-bottom:8px">${d.fileCount ? "点文件看 diff" : "工作区干净，没有改动"}</div>
    <div>${files}</div>
    <div class="git-diff"></div>`;

  els.drawerBody.querySelectorAll(".git-file").forEach((el) => {
    el.addEventListener("click", async () => {
      const box = els.drawerBody.querySelector(".git-diff");
      box.innerHTML = `<div class="drawer-empty">读取 diff…</div>`;
      const r = await (await fetch(`/api/git-diff?dir=${encodeURIComponent(dir)}&file=${encodeURIComponent(el.dataset.path)}`)).json();
      box.innerHTML = `<div class="change-file"><div class="change-head"><span class="mono">${esc(r.path)}</span></div>
        <div class="change-op">${unifiedToSideBySide(r.diff || "（这个文件没有已跟踪的改动，可能是新增文件）")}</div></div>`;
    });
  });

  document.getElementById("git-commit-msg")?.addEventListener("click", () => {
    const list = d.files.slice(0, 40).map((f) => `${f.status} ${f.path}`).join("\n");
    els.input.value = `根据以下 git 改动，写一条简洁的 commit message（Conventional Commits 风格，中文描述），只输出 message 本身：\n\n${list}`;
    autoGrow();
    closeDrawer();
    els.input.focus();
    setStatus("已填入 prompt，确认后回车发送");
  });
}

/* ------------------------------------------------ 归档（只是收起来，文件还在） */
async function showTrash() {
  state.trashOpen = true;
  els.trashBtn.classList.add("active");
  let ss = [];
  try {
    ss = (await (await fetch("/api/sessions?hidden=1")).json()).sessions || [];
  } catch { /* ignore */ }

  els.list.innerHTML = `
    <div class="group-head"><span class="gname">📦 归档 · ${ss.length} 个</span>
      <button class="gnew" id="trash-all" title="全部恢复" ${ss.length ? "" : "disabled"}>全部恢复</button>
      <button class="gnew" id="trash-exit" title="返回会话列表">←</button>
    </div>
    <div class="trash-tip">归档只是从列表里收起来，文件一直都在，点「恢复」就回去。要真删请用「彻底删除」。</div>
    ${ss.map((s) => `
      <div class="session" data-id="${esc(s.id)}">
        <div class="session-title">📦 ${esc(s.title || "(无标题)")}</div>
        <div class="session-meta">${esc(shortPath(s.cwd))} · ${timeAgo(s.lastTs)}</div>
        <div class="trash-actions">
          <button class="ghost" data-act="restore">↩ 恢复</button>
          <button class="ghost danger" data-act="purge">🗑 彻底删除</button>
        </div>
      </div>`).join("") || `<div class="group-empty">归档是空的</div>`}`;

  document.getElementById("trash-exit")?.addEventListener("click", exitTrash);
  document.getElementById("trash-all")?.addEventListener("click", async (e) => {
    if (!confirm(`把 ${ss.length} 个会话全部恢复到列表？`)) return;
    e.target.disabled = true;
    for (const s of ss) await patchMeta(s.id, { archived: false });
    await loadSessions();
    showTrash();
    setStatus(`已恢复 ${ss.length} 个会话`);
  });
  els.list.querySelectorAll(".session").forEach((el) => {
    el.addEventListener("click", async (e) => {
      if (e.target.closest('[data-act="purge"]')) {
        e.stopPropagation();
        const t = el.querySelector(".session-title")?.textContent?.trim() || "这个会话";
        if (!confirm(`彻底删除${t}？\n\n文件会从磁盘删掉，不能恢复。`)) return;
        const r = await fetch("/api/session-delete", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: el.dataset.id }),
        }).then((x) => x.json()).catch((err) => ({ error: err.message }));
        if (r.error) return setStatus(`删除失败：${r.error}`);
        await loadSessions();
        showTrash();
        return setStatus("已彻底删除");
      }
      if (e.target.closest('[data-act="restore"]')) {
        e.stopPropagation();
        await patchMeta(el.dataset.id, { archived: false });
        await loadSessions();
        showTrash();
        return setStatus("已恢复到会话列表");
      }
      await openSession(el.dataset.id);
    });
  });
}

function exitTrash() {
  state.trashOpen = false;
  els.trashBtn.classList.remove("active");
  renderList();
}

/* ------------------------------------------------ 消息大纲 */
function buildOutline() {
  const bubbles = [...els.messages.querySelectorAll('.msg[data-role="user"]')];
  const items = bubbles.map((el, i) => {
    const t = (el.dataset.text || "").trim().replace(/\s+/g, " ");
    return { el, n: i + 1, text: t ? t.slice(0, 44) : "[图片]" };
  });

  els.outlineCount.textContent = items.length ? `${items.length}` : "";
  if (!items.length) {
    els.outlineList.innerHTML = `<div class="outline-item" style="cursor:default">还没有你的消息</div>`;
    return;
  }
  els.outlineList.innerHTML = items.map((it) => `
    <div class="outline-item" data-i="${it.n - 1}" title="${esc(it.text)}">
      <span class="idx">${it.n}.</span><span class="tx">${esc(it.text)}</span>
    </div>`).join("");

  els.outlineList.querySelectorAll(".outline-item").forEach((el) => {
    el.addEventListener("click", () => {
      const target = items[Number(el.dataset.i)];
      if (!target) return;
      target.el.scrollIntoView({ block: "start", behavior: "smooth" });
      target.el.classList.add("flash");
      setTimeout(() => target.el.classList.remove("flash"), 1400);
    });
  });
}

function toggleOutline() {
  const hidden = els.outline.classList.toggle("hidden");
  if (!hidden) buildOutline();
}

/* ------------------------------------------------ 编辑上一条并重发 */
function openEditModal(wrap) {
  const all = [...els.messages.querySelectorAll('.msg[data-role="user"]')];
  const idx = all.indexOf(wrap);
  if (idx < 0) return;
  state.editIndex = idx;
  els.editText.value = wrap.dataset.text || "";
  els.editModal.classList.remove("hidden");
  els.editText.focus();
  els.editText.setSelectionRange(els.editText.value.length, els.editText.value.length);
}

function closeEditModal() {
  els.editModal.classList.add("hidden");
  state.editIndex = -1;
}

async function submitEdit() {
  const text = els.editText.value.trim();
  if (!text) { setStatus("内容不能为空"); return; }
  const idx = state.editIndex;

  if (!state.current) {
    // 还没有会话：直接当新消息发
    closeEditModal();
    els.input.value = text;
    autoGrow();
    sendMessage();
    return;
  }

  els.editOk.disabled = true;
  setStatus("正在分叉…");
  try {
    const r = await fetch("/api/fork-at", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: state.current, beforeUserIndex: idx }),
    });
    const d = await r.json();
    if (!d.sessionId) throw new Error(d.error || "分叉失败");
    closeEditModal();
    await openSession(d.sessionId, d.cwd);
    els.input.value = text;
    autoGrow();
    await sendMessage();
    setStatus(`已从第 ${idx + 1} 条之前分叉并重发`);
  } catch (e) {
    setStatus(`重发失败：${e.message}`);
  } finally {
    els.editOk.disabled = false;
  }
}

/* ------------------------------------------------ 文件预览 */
async function openPreview(filePath) {
  openDrawer({ title: pathName(filePath), sub: filePath, html: `<div class="drawer-empty">读取中…</div>` });

  let d;
  try {
    const cwd = els.cwd?.value?.trim() || "";
    // 带上工作目录：模型给的相对路径（Linux 上很常见）由服务端按会话目录解析
    d = await (await fetch(`/api/file?path=${encodeURIComponent(filePath)}&cwd=${encodeURIComponent(cwd)}`)).json();
  } catch (e) {
    els.drawerBody.innerHTML = `<div class="drawer-empty">读取失败：${esc(e.message)}</div>`;
    return;
  }
  if (d.error && !d.kind) {
    els.drawerBody.innerHTML = `<div class="drawer-empty">${esc(d.error)}</div>`;
    return;
  }

  const sizeKb = Math.round((d.size || 0) / 1024);
  const ocrBtn = d.kind === "image" ? `<button class="ghost" data-ocr="1">识别文字</button>` : "";
  const actions = `
    <div class="preview-actions">
      ${ocrBtn}
      <button class="ghost" data-open="default">用系统程序打开</button>
      <button class="ghost" data-open="folder">在文件夹中显示</button>
      <span class="spacer"></span><span class="dim">${sizeKb} KB</span>
    </div>
    ${d.kind === "image" ? `<div id="ocr-out" class="ocr-out hidden"></div>` : ""}`;

  let body = "";
  if (d.kind === "image") {
    body = `<img class="preview-img" src="${d.dataUrl}" alt="${esc(d.name || "")}" />`;
  } else if (d.kind === "pdf") {
    body = `<iframe class="preview-frame" src="${d.dataUrl}" title="PDF 预览"></iframe>`;
  } else if (d.kind === "markdown") {
    body = `<div class="preview-md">${renderMarkdown(d.content || "")}</div>`;
  } else if (d.kind === "html") {
    body = `<div class="preview-note">在沙箱中渲染（脚本已禁用）</div>`;
  } else if (d.kind === "docx") {
    body = `<div class="preview-note">仅提取正文文字，图片与排版样式不保留</div>
            <div class="preview-doc">${docxToHtml(d.content || "")}</div>`;
  } else if (d.kind === "xlsx") {
    const rows = d.rows || [];
    const head = rows[0] || [];
    const rest = rows.slice(1);
    body = `<div class="preview-note">工作表 ${esc(d.sheet)}${d.totalSheets > 1 ? `（共 ${d.totalSheets} 个，只显示第一个）` : ""} · ${rows.length} 行</div>
      <div class="sheet-wrap"><table class="preview-sheet">
        <thead><tr>${head.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
        <tbody>${rest.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>`;
  } else if (d.kind === "zip") {
    body = `<div class="preview-note">${d.entries.length} 个条目（最多列 300）</div>
      <div class="zip-list">${d.entries.map((e) => `<div class="zip-item"><span class="mono">${esc(e.name)}</span><span class="dim">${Math.round(e.size / 1024)} KB</span></div>`).join("")}</div>`;
  } else if (d.kind === "text") {
    body = `<pre class="preview-text">${esc(d.content || "")}</pre>`;
  } else {
    body = `<div class="drawer-empty">这个格式还不支持内嵌预览（${esc(d.ext || "无扩展名")}）。<br><br>点上面的「用系统程序打开」用本机软件看。</div>`;
  }

  els.drawerBody.innerHTML = actions + body + (d.error ? `<div class="drawer-empty">${esc(d.error)}</div>` : "");

  if (d.kind === "html") {
    const f = document.createElement("iframe");
    f.className = "preview-frame";
    f.setAttribute("sandbox", "");
    f.srcdoc = d.content || "";
    els.drawerBody.appendChild(f);
  }

  els.drawerBody.querySelectorAll("[data-open]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      const r = await fetch("/api/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: d.path || filePath, mode: btn.dataset.open }),
      });
      const res = await r.json();
      setStatus(res.ok ? (btn.dataset.open === "folder" ? "已在资源管理器中定位" : "已用系统程序打开") : `打开失败：${res.error}`);
      btn.disabled = false;
    });
  });

  const ocrButton = els.drawerBody.querySelector("[data-ocr]");
  if (ocrButton) {
    ocrButton.addEventListener("click", async () => {
      const out = els.drawerBody.querySelector("#ocr-out");
      ocrButton.disabled = true;
      ocrButton.textContent = "识别中…";
      const r = await fetch("/api/ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: d.path || filePath }),
      }).then((x) => x.json());
      ocrButton.disabled = false;
      ocrButton.textContent = "识别文字";
      out.classList.remove("hidden");
      if (r.error) {
        out.innerHTML = `<div class="preview-note">${esc(r.error)}</div>`;
        return;
      }
      out.innerHTML = `
        <div class="ocr-head"><span>识别到 ${r.chars} 个字</span><button class="ghost" data-ocr-insert="1">插入到输入框</button></div>
        <pre class="ocr-text">${esc(r.text)}</pre>`;
      out.querySelector("[data-ocr-insert]").addEventListener("click", () => {
        insertAtCursor(r.text + "\n");
        setStatus("OCR 文字已插入输入框");
      });
    });
  }
}

function pathName(p) {
  return String(p).split(/[\\/]/).pop();
}

/** docx 提取结果：单元格用 \t 分隔、行用 \n 分隔；连续带 \t 的行还原成表格 */
function docxToHtml(text) {
  const lines = String(text || "").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].includes("\t")) {
      const block = [];
      while (i < lines.length && lines[i].includes("\t")) {
        block.push(lines[i].split("\t"));
        i++;
      }
      const cols = Math.max(...block.map((r) => r.length));
      out.push(`<div class="sheet-wrap"><table class="preview-sheet"><tbody>${
        block.map((r) => `<tr>${Array.from({ length: cols }, (_, k) => `<td>${esc(r[k] || "")}</td>`).join("")}</tr>`).join("")
      }</tbody></table></div>`);
    } else {
      const line = lines[i].trim();
      if (line) out.push(`<p class="doc-p">${esc(line)}</p>`);
      i++;
    }
  }
  return out.join("") || `<p class="dim">（空文档）</p>`;
}

/* ------------------------------------------------ 交互绑定 */
function autoGrow() {
  els.input.style.height = "auto";
  els.input.style.height = Math.min(els.input.scrollHeight, 220) + "px";
  // 输入框长高会把抽屉顶上去，重算一次
  if (!els.drawer.classList.contains("hidden")) syncDrawerInset();
}

els.input.addEventListener("input", autoGrow);
els.attach?.addEventListener("click", () => filePicker.click());

/* ------------------------------------------------ 上传文件按钮 */
// 浏览器拿不到真实路径：图片当图片发；其它文件先按文件名回工作目录反查，
// 查不到且是文本，就把内容读进输入框（超长会截断并说明）
const UPLOAD_MAX = 200 * 1024;
const TEXTY = /\.(txt|md|markdown|json|jsonl|csv|tsv|log|ya?ml|toml|ini|conf|cfg|xml|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|vue|py|sh|bash|zsh|ps1|bat|cmd|sql|java|kt|go|rs|c|h|cc|cpp|hpp|cs|rb|php|swift|lua|r|pl|gradle|properties|env)$/i;

const filePicker = document.createElement("input");
filePicker.type = "file";
filePicker.multiple = true;
filePicker.className = "hidden";
filePicker.accept =
  "image/*,.txt,.md,.json,.jsonl,.csv,.tsv,.log,.yaml,.yml,.toml,.ini,.conf,.xml,.html,.css,.js,.mjs,.ts,.tsx,.py,.sh,.ps1,.sql,.java,.go,.rs,.c,.h,.cpp,.cs,.rb,.php,.lua,.r,.pl,.gradle,.properties";
filePicker.addEventListener("change", async () => {
  const files = [...(filePicker.files || [])];
  filePicker.value = "";
  if (files.length) await uploadFiles(files);
});
document.body.appendChild(filePicker);

async function uploadFiles(files) {
  const btn = els.attach;
  btn?.classList.add("busy");
  try {
    const images = files.filter((f) => (f.type || "").startsWith("image/"));
    const others = files.filter((f) => !(f.type || "").startsWith("image/"));
    if (images.length) await addImageFiles(images);
    if (others.length) await uploadNonImages(others);
  } finally {
    btn?.classList.remove("busy");
  }
}

async function uploadNonImages(files) {
  const dir = els.cwd.value.trim();
  const found = [];
  const rest = [];
  for (const f of files) {
    if (!dir) { rest.push(f); continue; }
    try {
      const d = await (await fetch(`/api/find-file?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(f.name)}`)).json();
      if (d.hits?.length) found.push(d.hits[0]);
      else rest.push(f);
    } catch { rest.push(f); }
  }
  for (const rel of found) insertAtCursor("@" + rel + " ");
  if (found.length) setStatus(`已按工作目录里的同文件插入 ${found.length} 个 @ 引用`);

  const read = [];
  const skipped = [];
  for (const f of rest) {
    const texty = TEXTY.test(f.name) || (f.type || "").startsWith("text/");
    if (!texty) { skipped.push(f.name); continue; }
    try {
      let body = await f.text();
      let cut = "";
      if (body.length > UPLOAD_MAX) {
        body = body.slice(0, UPLOAD_MAX);
        cut = `（已截断，原文件 ${(f.size / 1024).toFixed(0)} KB）`;
      }
      read.push({ name: f.name, body, cut });
    } catch { skipped.push(f.name); }
  }
  for (const r of read) {
    const block = `【文件：${r.name}】${r.cut}\n\`\`\`\n${r.body}\n\`\`\`\n\n`;
    if (!els.input.value || els.input.value.endsWith("\n")) insertAtCursor(block);
    else insertAtCursor("\n" + block);
  }
  if (read.length) {
    autoGrow();
    els.input.focus();
    setStatus(`已读入 ${read.length} 个文件的内容，可编辑后发送${skipped.length ? `；${skipped.length} 个不支持的类型已跳过` : ""}`);
  } else if (skipped.length) {
    setStatus(`「${skipped.join("、")}」这类文件读不了：放进工作目录里就能用 @ 引用它`);
  }
}

els.input.addEventListener("paste", async (e) => {
  const dt = e.clipboardData;
  if (!dt) return;
  let files = [...(dt.files || [])].filter((f) => f.type.startsWith("image/"));
  if (!files.length) {
    for (const it of dt.items || []) {
      if (it.kind === "file" && it.type.startsWith("image/")) {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  if (!files.length) return;
  e.preventDefault();
  await addImageFiles(files);
});

window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  const all = [...(e.dataTransfer?.files || [])];
  if (!all.length) return;
  const images = all.filter((f) => f.type.startsWith("image/"));
  const others = all.filter((f) => !f.type.startsWith("image/"));
  if (images.length) await addImageFiles(images);
  if (others.length) await dropFileRefs(others);
});

/** 拖入非图片文件：浏览器拿不到真实路径，按文件名回工作目录反查 */
async function dropFileRefs(files) {
  const dir = els.cwd.value.trim();
  if (!dir) { setStatus("先选好工作目录，再拖文件进来"); return; }
  const found = [];
  const missing = [];
  for (const f of files) {
    try {
      const d = await (await fetch(`/api/find-file?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(f.name)}`)).json();
      if (d.hits?.length) found.push(d.hits[0]);
      else missing.push(f.name);
    } catch { missing.push(f.name); }
  }
  for (const rel of found) insertAtCursor("@" + rel + " ");
  if (found.length) setStatus(`已插入 ${found.length} 个文件引用：${found.slice(0, 2).join("、")}`);
  if (missing.length) {
    setStatus(`没在「${dir}」里找到：${missing.slice(0, 2).join("、")}${missing.length > 2 ? " 等" : ""}（可改用左侧文件树选择）`);
  }
}
els.input.addEventListener("keydown", (e) => {
  if (slashOpen()) {
    if (e.key === "ArrowDown") { e.preventDefault(); slashMove(1); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); slashMove(-1); return; }
    if (e.key === "Escape") { e.preventDefault(); slashClose(); return; }
    if ((e.key === "Enter" || e.key === "Tab") && !e.isComposing) {
      e.preventDefault();
      slashAccept();
      return;
    }
  }
  // Ctrl/⌘ + Enter：插话（排队的立即塞进正在跑的回合；输入框有字就一起带上）
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) {
    e.preventDefault();
    interjectQueue();
    return;
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendMessage();
  }
});
els.send.addEventListener("click", () => (state.busy ? interruptTurn() : sendMessage()));
els.input.addEventListener("input", slashUpdate);
els.lanBtn.addEventListener("click", openLanPanel);

/* ------------------------------------------------ 顶栏「更多」菜单 */
function closeToolMenu() {
  els.toolMenu.classList.add("hidden");
  els.moreBtn.classList.remove("on");
}
function toggleToolMenu() {
  if (els.toolMenu.classList.contains("hidden")) {
    els.toolMenu.classList.remove("hidden");
    els.moreBtn.classList.add("on");
  } else {
    closeToolMenu();
  }
}
els.moreBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleToolMenu();
});
els.toolMenu.addEventListener("click", (e) => {
  // 点了任意一项就收起（动作本身已绑定在按钮上）
  if (e.target.closest(".tool-item")) setTimeout(closeToolMenu, 0);
});
document.addEventListener("click", (e) => {
  if (els.toolMenu.classList.contains("hidden")) return;
  if (els.toolMenu.contains(e.target) || els.moreBtn.contains(e.target)) return;
  closeToolMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!els.toolMenu.classList.contains("hidden")) return closeToolMenu();
  if (document.body.classList.contains("sidebar-open")) closeSidebar();
});
els.goalBtn.addEventListener("click", openGoalPanel);
els.goalChip.addEventListener("click", openGoalPanel);

/* 输入框上方的模式按钮 */
function syncPlanChip() {
  els.input.placeholder =
    els.perm.value === "plan"
      ? "描述你想做的事 — 这一轮只出计划，不动任何文件"
      : "输入消息… Enter 发送，Shift+Enter 换行，可直接粘贴/拖入图片";
}

/* 悬停在权限档上就知道这一档放行什么（headless 下没有弹窗，问问不了就是拒绝） */
const PERM_TIPS = {
  auto: "auto：常规操作不问，跑命令/联网前由后台分类器判断；它觉得跟你的要求对不上会拒。日常首选。",
  acceptEdits: "acceptEdits：自动放行改文件、mkdir/mv/cp 这类，跑命令仍然要问（GUI 里问不了＝拒）。",
  manual: "manual：每条命令、每次改文件都要问；GUI 没有弹窗，所以几乎都被拒。只在想严格把关时用。",
  plan: "plan：只读探索，出计划不动文件；改文件一律拒。适合先看方案。",
  bypassPermissions: "bypass：跳过所有询问（.git、.claude 这类受保护路径和 deny 规则除外）。最省事也最危险。",
};
function syncPermTip() {
  const mode = els.perm.value || "auto";
  els.perm.title = PERM_TIPS[mode] || "权限档";
  for (const opt of els.perm.options) opt.title = PERM_TIPS[opt.value] || "";
}
els.goalStripGo.addEventListener("click", () => startGoalNow(currentPlan?.text || ""));
els.goalStripBreak.addEventListener("click", async () => {
  // 打断当前这一轮，立刻按输入框里的内容重开（没写内容就是重跑这一轮）
  if (!goalState || goalState.status !== "active") return;
  const text = els.input.value.trim();
  setStatus("正在打断…");
  const r = await fetch("/api/goal-action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: state.current, action: "say", text, interrupt: true }),
  }).then((x) => x.json());
  if (r.error) return setStatus(`打断失败：${r.error}`);
  if (text) appendBubble("user", text, false, []);
  els.input.value = "";
  autoGrow();
  state.attachments = [];
  renderAttachments();
  appendSystemNote(text ? "⚡ 已打断当前轮，马上按你这句话重开" : "⚡ 已打断当前轮，重跑这一轮");
  paintGoalChip(r.goal || goalState);
  beginExternalTurn("目标推进中…");
  setStatus("已打断并重开");
});

els.goalStripCancel.addEventListener("click", async () => {
  // 推进中这个按钮是「暂停 / 继续」，讨论阶段才是「取消」
  if (goalState && ["active", "paused"].includes(goalState.status)) {
    const action = goalState.status === "active" ? "pause" : "resume";
    const r = await fetch("/api/goal-action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: state.current, action }),
    }).then((x) => x.json());
    if (r.error) return setStatus(r.error);
    paintGoalChip(r.goal || goalState);
    setStatus(action === "pause" ? "已暂停，再点一下继续" : "继续推进");
    return;
  }
  await dropGoalDraft();
  setStatus("已退出目标模式");
});
els.batchBtn.addEventListener("click", openBatchPanel);
els.backupBtn.addEventListener("click", openBackupPanel);
/* 手机端侧栏：开 / 关 */
function openSidebar() {
  document.body.classList.add("sidebar-open");
  els.menuBtn.classList.add("active");
}
function closeSidebar() {
  document.body.classList.remove("sidebar-open");
  els.menuBtn.classList.remove("active");
}
els.menuBtn.addEventListener("click", () => {
  if (document.body.classList.contains("sidebar-open")) closeSidebar();
  else openSidebar();
});
els.scrim.addEventListener("click", closeSidebar);
els.sidebarClose.addEventListener("click", closeSidebar);
window.addEventListener("resize", () => {
  if (window.innerWidth > 760 && document.body.classList.contains("sidebar-open")) closeSidebar();
  applyTopbarLayout();
});
/* 手机上把「模型 / 权限」收进「⋯ 更多」，顶栏只留 ☰ + 路径 + 更多（一行） */
function applyTopbarLayout() {
  const slot = els.mpSlot;
  const group = els.mpGroup;
  if (!slot || !group) return;
  const mobile = window.innerWidth <= 760;
  // 只有手机上才显示「模型 / 权限」这一组；桌面端下拉本来就在顶栏，别在菜单里留个空列
  group.classList.toggle("hidden", !mobile);
  if (mobile) {
    if (slot.parentElement !== group) group.appendChild(slot);
  } else if (slot.parentElement !== els.controls) {
    els.controls.insertBefore(slot, els.gitBtn);
  }
}
applyTopbarLayout();

els.stop.addEventListener("click", interruptTurn);
els.newBtn.addEventListener("click", () => {
  if (state.busy) return;
  newSessionIn(els.cwd.value.trim() || localStorage.getItem("lastCwd") || "");
  renderTabs();
  updateCtx(null);
  closeFind();
});
els.refresh.addEventListener("click", () => loadSessions().then(() => setStatus("会话列表已刷新")));
els.trashBtn.addEventListener("click", () => {
  if (state.trashOpen) exitTrash();
  else showTrash();
});
els.search.addEventListener("input", () => {
  if (state.searchMode) exitSearch();
  renderList();
});
els.search.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); runSearch(); }
  if (e.key === "Escape") exitSearch();
});
els.memoryBtn.addEventListener("click", openMemory);
els.changesBtn.addEventListener("click", openChanges);
els.usageBtn.addEventListener("click", openUsage);
els.forkBtn.addEventListener("click", forkCurrent);
els.gitBtn.addEventListener("click", openGit);
els.compact.addEventListener("click", compactContext);
els.autoBtn.addEventListener("click", () => {
  state.autoCompact = !state.autoCompact;
  lsSet("autoCompact", state.autoCompact ? "1" : "0");
  paintAutoBtn();
  setStatus(state.autoCompact ? "上下文到 80% 会自动压缩" : "已关闭自动压缩");
});
paintAutoBtn();
els.collapseBtn.addEventListener("click", () => {
  state.collapseLong = !state.collapseLong;
  lsSet("collapseLong", state.collapseLong ? "1" : "0");
  paintCollapseBtn();
  if (state.collapseLong) {
    for (const el of els.messages.querySelectorAll(".msg.assistant .content")) maybeCollapse(el);
  } else {
    for (const el of els.messages.querySelectorAll(".content.collapsed")) el.classList.remove("collapsed");
    for (const b of els.messages.querySelectorAll(".expand-btn")) b.remove();
    for (const w of els.messages.querySelectorAll('[data-collapsible="1"]')) delete w.dataset.collapsible;
  }
  setStatus(state.collapseLong ? "长回复超过 800 字会自动折叠" : "已关闭长回复折叠");
});
paintCollapseBtn();
els.drawerClose.addEventListener("click", closeDrawer);
els.treeRefresh.addEventListener("click", () => loadTree());
els.sideTabs.forEach((b) => b.addEventListener("click", () => switchSideTab(b.dataset.tab)));
els.findInput.addEventListener("input", () => runFind(els.findInput.value));
els.findInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); gotoFind(e.shiftKey ? -1 : 1); }
  else if (e.key === "Escape") { e.preventDefault(); closeFind(); }
});
els.findNext.addEventListener("click", () => gotoFind(1));
els.findPrev.addEventListener("click", () => gotoFind(-1));
els.findClose.addEventListener("click", closeFind);
els.outlineBtn.addEventListener("click", toggleOutline);
els.editOk.addEventListener("click", submitEdit);
els.editCancel.addEventListener("click", closeEditModal);
els.editModal.addEventListener("click", (e) => { if (e.target === els.editModal) closeEditModal(); });
els.editText.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submitEdit(); }
  else if (e.key === "Escape") { e.preventDefault(); closeEditModal(); }
});
els.exportBtn.addEventListener("click", exportMarkdown);
els.theme.addEventListener("click", cycleTheme);
els.pick.addEventListener("click", pickFolder);
els.cwd.addEventListener("change", () => {
  try { lsSet("lastCwd", els.cwd.value); } catch { /* 隐私模式 */ }
  if (!els.filePanel.classList.contains("hidden")) loadTree();
});

els.paletteInput.addEventListener("input", () => { paletteIndex = 0; renderPalette(els.paletteInput.value.trim()); });
els.paletteInput.addEventListener("keydown", (e) => {
  const items = [...els.paletteList.querySelectorAll(".palette-item[data-name]")];
  if (e.key === "ArrowDown") { e.preventDefault(); paletteIndex = Math.min(paletteIndex + 1, items.length - 1); renderPalette(els.paletteInput.value.trim()); }
  else if (e.key === "ArrowUp") { e.preventDefault(); paletteIndex = Math.max(paletteIndex - 1, 0); renderPalette(els.paletteInput.value.trim()); }
  else if (e.key === "Enter") {
    e.preventDefault();
    const cur = els.paletteList.querySelector(".palette-item.active")?.dataset.name;
    if (cur) runCommand(cur);
  } else if (e.key === "Escape") closePalette();
});
els.palette.addEventListener("click", (e) => { if (e.target === els.palette) closePalette(); });

document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); els.search.focus(); els.search.select(); }
  else if (mod && e.key.toLowerCase() === "f") { e.preventDefault(); openFind(); }
  else if (mod && e.key.toLowerCase() === "n") { e.preventDefault(); els.newBtn.click(); }
  else if (mod && e.key === "/") { e.preventDefault(); openPalette(); }
  else if (mod && (e.key === "End" || e.key === "ArrowDown")) { e.preventDefault(); jumpToBottom(); }
  else if (mod && e.key.toLowerCase() === "u") { e.preventDefault(); filePicker.click(); }
  else if (e.key === "Escape") {
    if (!els.palette.classList.contains("hidden")) closePalette();
    else if (!els.editModal.classList.contains("hidden")) closeEditModal();
    else if (!els.findbar.classList.contains("hidden")) closeFind();
    else if (!els.drawer.classList.contains("hidden")) closeDrawer();
    else if (state.busy) els.stop.click();
  }
});

/* ------------------------------------------------ 启动 */
window.addEventListener("error", (e) => {
  try { setStatus(`前端错误：${e.message}`); } catch { /* ignore */ }
});
window.addEventListener("unhandledrejection", (e) => {
  try { setStatus(`前端异常：${e.reason?.message || e.reason}`); } catch { /* ignore */ }
});

(async function boot() {
  applyTheme(currentThemeMode(), false);
  initLayoutChrome();
  initPwa();

  try {
    const h = await fetch("/api/health").then((r) => r.json());
    els.health.textContent = h.claudeBin ? "●" : "○";
    els.health.title = `claude: ${h.claudeBin}\nnode: ${h.version}\n平台: ${h.platform || ""}`;
    state.defaultCwd = h.platform === "win32" ? "D:\\zs\\oa" : h.home || "";
  } catch { /* ignore */ }

  await loadSessions();
  connectSSE();

  // 恢复上次打开的标签
  let savedTabs = [];
  try { savedTabs = JSON.parse(localStorage.getItem("openTabs") || "[]"); } catch { savedTabs = []; }
  for (const id of savedTabs.slice(0, 8)) {
    const s = state.sessions.find((x) => x.id === id);
    if (s) state.tabs.push({ id, cwd: s.cwd, title: s.title });
  }
  renderTabs();

  const last = localStorage.getItem("lastSession") || savedTabs[0];
  const cwdParam = new URLSearchParams(location.search).get("cwd");
  if (cwdParam) await focusCwd(cwdParam);
  else if (last) openSession(last).catch(() => {});

  els.model.value = localStorage.getItem("model") || "zs/deepseek";
  els.perm.value = localStorage.getItem("perm") || "auto";
  els.model.addEventListener("change", () => lsSet("model", els.model.value));
  els.perm.addEventListener("change", () => { lsSet("perm", els.perm.value); syncPermTip(); syncPlanChip(); });
  syncPermTip();

  state.engine = localStorage.getItem("engine") || "claude";
  paintEngine();
  els.handoff.addEventListener("click", handoffToOther);
  if (els.engPick) {
    els.engPick.addEventListener("click", (e) => {
      const b = e.target.closest("[data-e]");
      if (!b) return;
      state.engine = b.dataset.e;
      try { lsSet("engine", state.engine); } catch { /* 隐私模式 */ }
      if (!state.current) {
        // 还没开新会话：把空状态那句「用 X 新建」一起换成新选的
        newSessionIn(els.cwd.value.trim() || localStorage.getItem("lastCwd") || "");
      } else {
        paintEngine();
      }
      setStatus(`新会话将用 ${state.engine === "codex" ? "Codex" : "Claude"} 执行，直接输入第一句就行`);
      els.input.focus();
    });
  }

  if (!cwdParam) setStatus("就绪 · 会话数据与 CLI 共享");
  els.input.focus();
})();


















