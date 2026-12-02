import http from "node:http";
import https from "node:https";
import { spawn, execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import * as Codex from "./engines/codex.mjs";
import readline from "node:readline";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const CLAUDE_HOME = path.join(os.homedir(), ".claude");
const PROJECTS_DIR = path.join(CLAUDE_HOME, "projects");
const APP_HOME = path.join(os.homedir(), ".claude-gui");
const SNAP_DIR = path.join(APP_HOME, "snapshots");
const META_FILE = path.join(APP_HOME, "meta.json");
// 桌面端最怕“跑着跑着整个服务没了”：未捕获的异步错误记日志、通知前端，但不退出
process.on("unhandledRejection", (e) => {
  console.error("[unhandledRejection]", e?.stack || e);
  try { sseSend({ type: "app/error", message: "后台任务出错（服务仍在运行）：" + String(e?.message || e) }); } catch { /* ignore */ }
});
process.on("uncaughtException", (e) => {
  console.error("[uncaughtException]", e?.stack || e);
  try { sseSend({ type: "app/error", message: "服务内部错误（仍在运行）：" + String(e?.message || e) }); } catch { /* ignore */ }
});

import * as Memory from "./memory.mjs";

const PORT = Number(process.env.PORT || 7788);
const HOST = "127.0.0.1";
const IDLE_KILL_MS = 15 * 60 * 1000;
const STALL_WARN_MS = 3 * 60 * 1000;   // 一轮 3 分钟没有任何输出：提醒一下
const STALL_KILL_MS = 10 * 60 * 1000;  // 10 分钟还没动静：认定卡死，掐掉并给个结果
const rekeyFrom = new Map(); // codex：发起时的 uuid → 它自己的 thread id

// ---------------------------------------------------------------- 会话元数据（重命名/置顶/归档）
function loadMeta() {
  try {
    return JSON.parse(fs.readFileSync(META_FILE, "utf8"));
  } catch {
    return {};
  }
}
function saveMeta(meta) {
  try {
    fs.mkdirSync(APP_HOME, { recursive: true });
    fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2), "utf8");
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------- claude bin
const IS_WIN = process.platform === "win32";
const IS_MAC = process.platform === "darwin";

/** 在 PATH 里找可执行文件（不进 shell，找不到就 null） */
function which(bin) {
  try {
    const out = execFileSync(IS_WIN ? "where" : "which", [bin], { encoding: "utf8", windowsHide: true, timeout: 5000 });
    const first = String(out).split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first && fs.existsSync(first) ? first : null;
  } catch {
    return null;
  }
}

function findClaudeBin() {
  const winCandidates = [
    path.join(os.homedir(), "AppData", "Local", "Programs", "nodejs", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
    path.join(os.homedir(), ".local", "bin", "claude.exe"),
  ];
  const nixCandidates = [
    path.join(os.homedir(), ".local", "bin", "claude"),
    path.join(os.homedir(), ".claude", "local", "claude"),
    path.join(os.homedir(), ".npm-global", "bin", "claude"),
    "/usr/local/bin/claude",
    "/usr/bin/claude",
    "/opt/homebrew/bin/claude",
  ];
  const candidates = [process.env.CLAUDE_BIN, ...(IS_WIN ? winCandidates : nixCandidates)].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  // 都找不到就走 PATH（npm -g / 官方安装脚本装的位置各不相同）
  return which(IS_WIN ? "claude.cmd" : "claude") || which("claude");
}
const CLAUDE_BIN = findClaudeBin();

// ---------------------------------------------------------------- 文件夹选择器
const PICKER_PS1 = path.join(__dirname, "folder-picker.ps1");
const POWERSHELL = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

// PowerShell 重定向 stderr 时会输出 CLIXML，转回人话
function cleanPsError(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/^#< CLIXML\r?\n/, "")
    .replace(/<S S="(Error|Warning)">/g, " ")
    .replace(/<\/S>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/_x000D__x000A_/g, "\n")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

function pickFolder(initial, title = "选择 Claude 的工作目录") {
  if (!IS_WIN) return pickFolderNix(initial, title);
  return new Promise((resolve) => {
    let src;
    try {
      src = fs.readFileSync(PICKER_PS1, "utf8");
    } catch (e) {
      return resolve({ error: `找不到 folder-picker.ps1：${e.message}` });
    }
    const encoded = Buffer.from(src, "utf16le").toString("base64");
    const child = spawn(
      POWERSHELL,
      ["-NoProfile", "-STA", "-EncodedCommand", encoded],
      {
        env: { ...process.env, PICK_INITIAL: initial || "", PICK_TITLE: title },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d.toString(); });
    child.stderr.on("data", (d) => { err += d.toString(); });

    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      resolve({ error: "选择超时（10 分钟）" });
    }, 10 * 60 * 1000);

    child.on("close", () => {
      clearTimeout(timer);
      const line = out.split(/\r?\n/).map((s) => s.trim()).find((s) => s.startsWith("PICKED:") || s === "CANCELLED" || s.startsWith("ERROR:"));
      if (!line) return resolve({ error: cleanPsError(err) || cleanPsError(out) || "选择器没有返回结果（可能被终止）" });
      if (line === "CANCELLED") return resolve({ cancelled: true });
      if (line.startsWith("ERROR:")) return resolve({ error: line.slice(6) });
      resolve({ path: line.slice(7) });
    });

    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ error: `启动选择器失败：${e.message}` });
    });
  });
}

/** Linux/macOS：优先 zenity / kdialog（有图形界面时），都没有就让人手输 */
function pickFolderNix(initial, title) {
  const start = initial || os.homedir();
  const tryCmd = (bin, args) =>
    new Promise((resolve) => {
      if (!which(bin)) return resolve({ missing: true });
      const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d.toString()));
      child.stderr.on("data", (d) => (err += d.toString()));
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        resolve({ error: "选择超时（10 分钟）" });
      }, 10 * 60 * 1000);
      child.on("error", (e) => { clearTimeout(timer); resolve({ error: e.message }); });
      child.on("close", (code) => {
        clearTimeout(timer);
        const p = out.trim().split(/\r?\n/)[0];
        if (code === 0 && p) return resolve({ path: p });
        if (code === 1) return resolve({ cancelled: true }); // zenity / kdialog 取消
        resolve({ error: err.trim().slice(0, 300) || "选择器没有返回结果" });
      });
    });

  return (async () => {
    const z = await tryCmd("zenity", ["--file-selection", "--directory", "--title", title, "--filename", start.endsWith("/") ? start : start + "/"]);
    if (!z.missing) return z;
    const k = await tryCmd("kdialog", ["--getexistingdirectory", start, "--title", title]);
    if (!k.missing) return k;
    return {
      error: "这台机器上没有图形选择器：装一个 `sudo dnf install zenity`（或 kdialog），或者直接在「工作目录」里手输路径",
      manual: true,
    };
  })();
}

// ---------------------------------------------------------------- session scan
/** @type {Map<string, {mtimeMs:number, meta:any}>} */
const metaCache = new Map();

function decodeProjectKey(key) {
  // Windows: "D--zs-oa" -> "D:\\zs\\oa"
  // Linux/macOS: "-home-baiyang-proj" -> "/home/baiyang/proj"
  if (!IS_WIN) {
    if (!key.startsWith("-")) return key;
    // 目录名里的 - 无法还原，只能尽力（真正用到的 cwd 都以 jsonl 里记的为准）
    return "/" + key.replace(/^-+/, "").split("-").join("/");
  }
  const i = key.indexOf("--");
  if (i < 0) return key;
  const drive = key.slice(0, i);
  const rest = key.slice(i + 2).split("-").join(path.sep);
  return `${drive}:${path.sep}${rest}`;
}

function encodeProjectKey(cwd) {
  // Claude Code 把 : \ / 和 . 都换成 -
  return String(cwd).replace(/[:\\/.]/g, "-");
}

function sessionFileFor(cwd, id) {
  const guess = path.join(PROJECTS_DIR, encodeProjectKey(cwd), `${id}.jsonl`);
  if (fs.existsSync(guess)) return guess;
  // 路径含有点号等特殊字符时编码规则可能对不上，兜底按 id 找一次
  try {
    for (const d of fs.readdirSync(PROJECTS_DIR)) {
      const f = path.join(PROJECTS_DIR, d, `${id}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  } catch { /* ignore */ }
  return guess;
}

/** 重试前把上次失败时可能已落盘的 user 消息去掉，避免重复 */
function dropTrailingUserTurn(file, text) {
  try {
    if (!text || !fs.existsSync(file)) return false;
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return false;
    const last = JSON.parse(lines[lines.length - 1]);
    if (last.type !== "user") return false;
    const c = last.message?.content;
    const t = typeof c === "string" ? c : (Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("") : "");
    if (!t || t.trim() !== String(text).trim()) return false;
    fs.writeFileSync(file, lines.slice(0, -1).join("\n") + "\n", "utf8");
    metaCache.delete(file);
    return true;
  } catch { return false; }
}

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b && (b.type === "text" || typeof b === "string"))
    .map((b) => (typeof b === "string" ? b : b.text || ""))
    .join("\n");
}

async function readSessionMeta(file) {
  const st = await fsp.stat(file);
  const cached = metaCache.get(file);
  if (cached && cached.mtimeMs === st.mtimeMs) return cached.meta;

  const meta = {
    id: path.basename(file, ".jsonl"),
    file,
    cwd: null,
    title: null,
    firstTs: null,
    lastTs: null,
    messages: 0,
    model: null,
    summary: null,
    size: st.size,
  };

  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (!meta.cwd && typeof ev.cwd === "string") meta.cwd = ev.cwd;
    if (typeof ev.timestamp === "string") {
      if (!meta.firstTs) meta.firstTs = ev.timestamp;
      meta.lastTs = ev.timestamp;
    }
    if (ev.type === "summary" && ev.summary) meta.summary = String(ev.summary).slice(0, 300);
    if (ev.type === "user" && ev.message?.role === "user" && !ev.isSidechain && !ev.isMeta) {
      const t = textOfContent(ev.message.content).trim();
      if (t) meta.messages++;
      // 标题取用户真正说的那句，别把注入的共享记忆当成标题
      const shown = Memory.stripMemory(t);
      if (!meta.title && shown && !shown.startsWith("<") && !shown.startsWith("Caveat:")) {
        meta.title = shown.replace(/\s+/g, " ").slice(0, 160);
      }
    }
    if (ev.type === "assistant") {
      meta.messages++;
      const m = ev.message?.model;
      if (typeof m === "string") meta.model = m;
    }
  }
  metaCache.set(file, { mtimeMs: st.mtimeMs, meta });
  return meta;
}

async function listSessions(includeHidden = false) {
  let dirs = [];
  try { dirs = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dirPath = path.join(PROJECTS_DIR, d.name);
    let files = [];
    try { files = await fsp.readdir(dirPath); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".jsonl")) continue;
      const full = path.join(dirPath, f);
      try {
        const meta = await readSessionMeta(full);
        if (!meta.cwd) meta.cwd = decodeProjectKey(d.name);
        if (!meta.title) meta.title = "(无标题会话)";
        out.push(meta);
      } catch { /* ignore */ }
    }
  }

  const store = loadMeta();
  for (const s of out) {
    const m = store[s.id];
    if (!m) continue;
    if (m.title) {
      // 老数据里可能存着以「【同目录共享记忆】」开头的标题（注入文本被当成首句），这里顺手洗掉
      const raw = String(m.title);
      let clean = raw;
      if (raw.startsWith("【同目录共享记忆】")) {
        clean = raw.includes("———— 以下是本次请求 ————")
          ? raw.split("———— 以下是本次请求 ————").pop().trim()
          : "";
      }
      s.title = clean || s.title || "";
    }
    s.pinned = !!m.pinned;
    s.archived = !!m.archived;
    s.deleted = !!m.deleted;
    if (m.goal) s.goal = { status: m.goal.status, rounds: m.goal.rounds, maxRounds: m.goal.maxRounds, spent: m.goal.spent, objective: m.goal.objective };
    if (m.plan) s.plan = { status: m.plan.status, ts: m.plan.ts };
  }
  const visible = includeHidden ? out : out.filter((s) => !s.deleted && !s.archived);

  visible.sort((a, b) => {
    if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1;
    return (b.lastTs || "").localeCompare(a.lastTs || "");
  });
  return visible;
}

// ---------------------------------------------------------------- transcript
function normalizeTranscript(lines) {
  const items = [];
  const toolById = new Map();

  for (const ev of lines) {
    if (!ev || typeof ev !== "object") continue;
    const ts = ev.timestamp || null;

    if (ev.type === "summary") {
      items.push({ kind: "summary", text: ev.summary, ts });
      continue;
    }
    if (ev.isSidechain) continue;

    if (ev.type === "user") {
      const content = ev.message?.content;
      if (Array.isArray(content)) {
        const results = content.filter((b) => b && b.type === "tool_result");
        if (results.length) {
          for (const r of results) {
            const item = {
              kind: "tool_result",
              toolUseId: r.tool_use_id,
              isError: !!r.is_error,
              text: textOfContent(r.content).slice(0, 20000),
              ts,
            };
            items.push(item);
            const tu = toolById.get(r.tool_use_id);
            if (tu) tu.result = item;
          }
          continue;
        }
      }
      const text = textOfContent(content);
      const imgs = Array.isArray(content)
        ? content
            .filter((b) => b && b.type === "image" && b.source)
            .map((b) => ({
              mediaType: b.source.media_type || "image/png",
              data: b.source.data || "",
            }))
        : [];
      const shown = Memory.stripMemory(text);
      if (!shown && !imgs.length) continue;
      if (ev.isMeta) continue;
      items.push({ kind: "user", text: shown, images: imgs, ts });
      continue;
    }

    if (ev.type === "assistant") {
      const content = ev.message?.content ?? [];
      const u = ev.message?.usage;
      const usage = u
        ? {
            input: u.input_tokens || 0,
            output: u.output_tokens || 0,
            cacheRead: u.cache_read_input_tokens || 0,
            cacheWrite: u.cache_creation_input_tokens || 0,
          }
        : null;
      for (const b of content) {
        if (!b || typeof b !== "object") continue;
        if (b.type === "text" && b.text?.trim()) items.push({ kind: "assistant", text: b.text, model: ev.message?.model, ts, usage });
        else if (b.type === "thinking" && b.thinking?.trim()) items.push({ kind: "thinking", text: b.thinking, ts });
        else if (b.type === "tool_use") {
          const item = { kind: "tool_use", id: b.id, name: b.name, input: b.input, ts };
          items.push(item);
          toolById.set(b.id, item);
        }
      }
    }
  }
  return items;
}

/**
 * 会话回放瘦身：工具输出、思考、写入内容动辄几十万字，一次传 2MB 既慢又卡渲染。
 * 这里按上限截断并打标记，客户端会显示「已截断」，原文还在 jsonl 里。
 */
function trimItems(items) {
  const MAX_OUT = 6000;    // 单个工具输出
  const MAX_THINK = 30000; // 单段思考
  const MAX_INPUT = 40000; // 单个工具入参（如 Write 的整份文件）
  const cut = (s, max, why) => (s.length > max ? `${s.slice(0, max)}\n…（${why}，已截断 ${s.length - max} 字）` : s);
  for (const it of items) {
    if (it.kind === "thinking" && typeof it.text === "string") it.text = cut(it.text, MAX_THINK, "思考过长");
    if (it.kind === "tool_use" && it.result) {
      for (const c of it.result.content || []) {
        if (typeof c?.text === "string") c.text = cut(c.text, MAX_OUT, "输出过长");
      }
    }
    if (it.kind === "tool_use" && it.input && typeof it.input === "object") {
      for (const k of ["content", "new_string", "old_string", "patch", "command"]) {
        if (typeof it.input[k] === "string") it.input[k] = cut(it.input[k], MAX_INPUT, "内容过长");
      }
    }
  }
  return items;
}
/** 深拷贝 items（结构化克隆，比 JSON 序列化快） */
const structC = (v) => (typeof structuredClone === "function" ? structuredClone(v) : JSON.parse(JSON.stringify(v)));

/** 历史图片走 /api/session-image 按需加载：避免一次回传几百 KB~几 MB 的 base64 */
function deferImages(items, sessionId) {
  let n = 0;
  for (const it of items) {
    if (it.kind !== "user" || !Array.isArray(it.images) || !it.images.length) continue;
    it.images = it.images.map((im) => ({
      mediaType: im.mediaType,
      url: `/api/session-image?id=${encodeURIComponent(sessionId)}&n=${n++}`,
    }));
  }
}

/** 取会话里第 n 张图（顺序和 deferImages 一致） */
async function sessionImage(sessionId, n) {
  const data = (await loadTranscript(sessionId)) || null;
  if (!data) {
    try { return await Codex.readSession(sessionId); } catch { return null; }
  }
  let i = 0;
  for (const it of data.items || []) {
    if (it.kind !== "user" || !Array.isArray(it.images)) continue;
    for (const im of it.images) {
      if (i++ === n) return im;
    }
  }
  return null;
}
// 会话解析缓存：同一个文件（mtime+size 没变）就不用重新读一遍几十 MB 的 jsonl
const TRANSCRIPT_CACHE = new Map(); // id -> { stamp, data }
const TRANSCRIPT_CACHE_MAX = 6;

async function loadTranscript(sessionId) {
  const sessions = await listSessions(true);
  const s = sessions.find((x) => x.id === sessionId);
  if (!s) return null;
  let stamp = "";
  try {
    const st = await fsp.stat(s.file);
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch { /* 拿不到就每次重读 */ }
  const hit = TRANSCRIPT_CACHE.get(sessionId);
  if (stamp && hit && hit.stamp === stamp) {
    // 命中缓存也要更新 meta（标题可能刚改过）
    hit.data.meta = s;
    TRANSCRIPT_CACHE.delete(sessionId);
    TRANSCRIPT_CACHE.set(sessionId, hit);
    return hit.data;
  }
  const lines = [];
  let broken = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(s.file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try { lines.push(JSON.parse(line)); } catch { broken++; }
  }
  const data = { meta: s, items: normalizeTranscript(lines), broken };
  if (stamp) {
    TRANSCRIPT_CACHE.set(sessionId, { stamp, data });
    while (TRANSCRIPT_CACHE.size > TRANSCRIPT_CACHE_MAX) TRANSCRIPT_CACHE.delete(TRANSCRIPT_CACHE.keys().next().value);
  }
  return data;
}

// ---------------------------------------------------------------- 文件改动（快照 / 还原）
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const TEXT_EXT = new Set([".txt", ".md", ".json", ".jsonl", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".ps1", ".sh", ".bat", ".cmd", ".yml", ".yaml", ".toml", ".ini", ".cfg", ".html", ".css", ".scss", ".sql", ".java", ".go", ".rs", ".c", ".h", ".cpp", ".cs", ".xml", ".csv"]);

function snapPath(sessionId, toolUseId) {
  return path.join(SNAP_DIR, sessionId, `${toolUseId}.json`);
}

/** 在工具真正执行前，尽量抢一份改动前快照（同步 IO，几毫秒内完成） */
function snapshotToolUse(sessionId, block, cwd = "") {
  try {
    const raw = block.input?.file_path || block.input?.notebook_path;
    if (!raw) return;
    // 相对路径按会话目录解析（Linux 上模型给相对路径很常见），否则会快照到错的目录
    const filePath = path.isAbsolute(raw) ? raw : path.resolve(cwd || process.cwd(), raw);
    const ext = path.extname(filePath).toLowerCase();
    if (ext && !TEXT_EXT.has(ext) && ext !== "") return;

    const snapFile = snapPath(sessionId, block.id);
    if (fs.existsSync(snapFile)) return;

    let existed = true;
    let content = "";
    try {
      content = fs.readFileSync(filePath, "utf8");
    } catch {
      existed = false;
    }

    fs.mkdirSync(path.dirname(snapFile), { recursive: true });
    fs.writeFileSync(
      snapFile,
      JSON.stringify({ path: filePath, existed, content, ts: new Date().toISOString(), toolUseId: block.id }),
      "utf8"
    );
  } catch { /* 快照失败不影响主流程 */ }
}

function readSnapshot(sessionId, toolUseId) {
  try {
    return JSON.parse(fs.readFileSync(snapPath(sessionId, toolUseId), "utf8"));
  } catch {
    return null;
  }
}

async function buildChanges(sessionId) {
  const data = await loadTranscript(sessionId);
  if (!data) return null;
  const files = new Map();

  for (const it of data.items) {
    if (it.kind !== "tool_use" || !WRITE_TOOLS.has(it.name)) continue;
    const filePath = it.input?.file_path || it.input?.notebook_path;
    if (!filePath) continue;

    if (!files.has(filePath)) files.set(filePath, { path: filePath, ops: [] });
    const entry = files.get(filePath);
    const snap = readSnapshot(sessionId, it.id);
    entry.ops.push({
      toolUseId: it.id,
      tool: it.name,
      ts: it.ts,
      oldText: it.input?.old_string ?? null,
      newText: it.input?.new_string ?? null,
      content: it.input?.content ?? null,
      snapshot: snap ? (snap.existed ? "ok" : "absent") : "missing",
      snapshotTs: snap?.ts ?? null,
    });
  }

  // 最近改的排前面
  const list = [...files.values()].map((f) => {
    const lastTs = f.ops[f.ops.length - 1]?.ts || "";
    let exists = false;
    let size = 0;
    try {
      const st = fs.statSync(f.path);
      exists = st.isFile();
      size = st.size;
    } catch { /* ignore */ }
    return { ...f, lastTs, exists, size };
  }).sort((a, b) => (b.lastTs || "").localeCompare(a.lastTs || ""));

  return { sessionId, files: list };
}

function revertSnapshot(sessionId, toolUseId) {
  const snap = readSnapshot(sessionId, toolUseId);
  if (!snap) return { error: "没有这张快照（可能是在此功能上线前的改动）" };
  try {
    if (!snap.existed) {
      try { fs.unlinkSync(snap.path); } catch { /* ignore */ }
      return { ok: true, path: snap.path, mode: "deleted" };
    }
    fs.writeFileSync(snap.path, snap.content, "utf8");
    return { ok: true, path: snap.path, mode: "restored", bytes: snap.content.length };
  } catch (e) {
    return { error: `还原失败：${e.message}` };
  }
}

// ---------------------------------------------------------------- 上下文用量 / 文件树 / git
function findGit() {
  if (!IS_WIN) return which("git") || "git";
  const cands = [
    "C:\\Program Files\\Git\\cmd\\git.exe",
    "C:\\Program Files (x86)\\Git\\cmd\\git.exe",
    path.join(os.homedir(), "AppData", "Local", "Programs", "Git", "cmd", "git.exe"),
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  return "git";
}
const GIT_BIN = findGit();

/** 把用户/模型写的 ~/xxx 展开成真实路径（Linux 上很常用，path.resolve 不会处理 ~） */
function expandHome(p) {
  const s = String(p || "");
  if (!s) return s;
  if (s === "~") return os.homedir();
  if (s.startsWith("~/") || s.startsWith("~\\")) return path.join(os.homedir(), s.slice(2));
  return s;
}

/** 把会话摊平成 markdown，给接手方按需翻阅（正文原话，工具只留摘要） */
function renderHandoffTranscript({ items, from, sessionId, cwd }) {
  const MAX_MSG = 6000;
  const MAX_RES = 800;
  const MAX_TOTAL = 400 * 1024;
  const clip = (s, max) => {
    s = String(s || "");
    return s.length > max ? s.slice(0, max) + `\n…（截断，原文 ${s.length} 字）` : s;
  };
  const oneLine = (s, max = 160) => String(s || "").replace(/\s+/g, " ").slice(0, max);

  const out = [];
  out.push(`# 会话转录（${from === "codex" ? "Codex" : "Claude"} → 接手方）`);
  out.push("");
  out.push(`- 来源会话：${sessionId}`);
  out.push(`- 工作目录：${cwd || "(未知)"}`);
  out.push(`- 条目数：${items.length}`);
  out.push(`- 生成时间：${new Date().toLocaleString("zh-CN")}`);
  out.push("");
  out.push("> 自动生成：正文保留原话，工具调用只留一行摘要、输出有截断。够不够看正文，细节回原会话也行。");
  out.push("");

  let total = 0;
  let n = 0;
  let truncated = false;
  const push = (s) => { total += Buffer.byteLength(s, "utf8") + 1; out.push(s); };

  for (const it of items) {
    if (total > MAX_TOTAL) { truncated = true; break; }
    const who = it.kind === "user" ? "你" : it.kind === "assistant" ? (from === "codex" ? "Codex" : "Claude") : "";
    if (it.kind === "user" || it.kind === "assistant") {
      n++;
      push(`## ${n}. ${who}`);
      push("");
      push(clip(it.text, MAX_MSG).trim());
      push("");
      continue;
    }
    if (it.kind === "thinking") {
      push(`> 💭 ${oneLine(clip(it.text, 400), 400)}`);
      continue;
    }
    if (it.kind === "tool_use") {
      const inp = it.input || {};
      const target = inp.file_path || inp.path || inp.files?.[0]?.path || inp.command || inp.pattern || inp.query || "";
      push(`> 🛠 **${it.name}** ${oneLine(typeof target === "string" ? target : JSON.stringify(target), 200)}`);
      const res = it.result?.content?.map?.((c) => c.text).filter(Boolean).join("\n");
      if (res) push(`> 结果：${oneLine(clip(res, MAX_RES), MAX_RES)}`);
      continue;
    }
    if (it.kind === "summary") push(`> 📌 摘要：${oneLine(it.text, 400)}`);
  }
  if (truncated) { out.push(""); out.push(`> ⚠️ 转录超过 ${Math.round(MAX_TOTAL / 1024)} KB，后面省略；需要全文请回原会话或直接读它的 jsonl。`); }
  return out.join("\n");
}

/** 交接：简报（导航）+ 完整转录落盘（要细节就读它），不把整段对话硬塞进输入框 */
async function buildHandoff(sessionId, to) {
  const meta = loadMeta()[sessionId] || {};
  let items = [];
  let cwd = meta.cwd || "";
  let from = "claude";
  let srcFile = "";
  if (sessionId) {
    const t = await loadTranscript(sessionId);
    if (t) {
      items = t.items || [];
      cwd = t.meta?.cwd || cwd;
      srcFile = t.meta?.file || "";
    } else {
      try {
        const c = await Codex.readSession(sessionId);
        items = c.items || [];
        cwd = c.meta?.cwd || cwd;
        srcFile = c.meta?.file || "";
        from = "codex";
      } catch { /* 两边都找不到就算了 */ }
    }
  }
  const say = (k) => items.filter((i) => i.kind === k).map((i) => String(i.text || "").trim()).filter(Boolean);
  const users = say("user").slice(-4);
  const lastAsst = say("assistant").slice(-1)[0] || "";

  const edited = new Map();
  for (const it of items) {
    if (it.kind !== "tool_use") continue;
    const f = it.input?.file_path || it.input?.path || it.input?.files?.[0]?.path;
    if (!f) continue;
    edited.set(f, (edited.get(f) || 0) + 1);
  }

  let dirty = [];
  if (cwd) {
    try {
      const g = await runGit(["status", "--short"], cwd);
      if (g.code === 0) dirty = String(g.out || "").split(/\r?\n/).filter(Boolean).slice(0, 15);
    } catch { /* 不是 git 仓库 */ }
  }
  const mem = [];
  if (cwd) for (const f of ["AGENTS.md", "CLAUDE.md"]) if (fs.existsSync(path.join(cwd, f))) mem.push(f);
  // 共享记忆：比“列个文件名”有用得多，接手方直接就知道这个目录的约定
  let memBlock = "";
  if (cwd) {
    try { memBlock = Memory.memoryBlock(cwd); } catch (e) { console.error("[handoff] 记忆读取失败", e?.message || e); }
  }

  // 完整转录落盘：接手方需要原话时自己读，省 token 又不丢信息
  let transcriptPath = "";
  let transcriptBytes = 0;
  let ignoredOk = true;
  if (cwd && items.length) {
    try {
      const dir = path.join(cwd, ".claude-gui", "handoff");
      await fsp.mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 16);
      transcriptPath = path.join(dir, `${from}-${String(sessionId).slice(0, 8)}-${stamp}.md`);
      const text = renderHandoffTranscript({ items, from, sessionId, cwd });
      await fsp.writeFile(transcriptPath, text, "utf8");
      transcriptBytes = Buffer.byteLength(text, "utf8");
      try {
        const gi = await runGit(["check-ignore", "-q", ".claude-gui/handoff"], cwd);
        ignoredOk = gi.code === 0;
      } catch { /* 不是 git 仓库就不管 */ }
    } catch (e) {
      console.error("[handoff] 转录落盘失败", e.message);
      transcriptPath = "";
    }
  }

  const lines = [];
  const fromName = from === "codex" ? "Codex" : "Claude";
  const toName = to === "codex" ? "Codex" : to === "claude" ? "Claude" : "";
  lines.push(toName ? `## 接手简报（${fromName} → ${toName}）` : `## 接手简报（来自 ${fromName} 会话 ${String(sessionId).slice(0, 8)}）`);
  lines.push(`工作目录：${cwd || "(未知)"}`);
  if (mem.length) lines.push(`项目记忆文件：${mem.join("、")}（先读它，里面是项目约定）`);
  if (memBlock) lines.push("", "### 同目录共享记忆（别的会话攒的）", memBlock.slice(0, 1500));
  if (transcriptPath) {
    lines.push(`完整对话转录：${transcriptPath}（${(transcriptBytes / 1024).toFixed(1)} KB，共 ${items.length} 条）`);
    lines.push("  ↳ 简报只是导航，需要原话/细节就去读这个文件（可以 grep 关键词看，不必整份读完）");
    if (srcFile) lines.push(`  ↳ 原始会话文件（要更原始的记录再看这个）：${srcFile}`);
    if (ignoredOk === false) lines.push("  ↳ 提示：.claude-gui/ 还没进 .gitignore，提交前记得忽略它");
  }
  if (users.length) {
    lines.push("", "### 最近的需求");
    for (const u of users) lines.push(`- ${u.replace(/\s+/g, " ").slice(0, 160)}`);
  }
  if (lastAsst) {
    lines.push("", "### 上一轮结论");
    lines.push(lastAsst.replace(/\s+/g, " ").slice(0, 500));
  }
  if (edited.size) {
    lines.push("", "### 这段会话动过的文件");
    for (const [f, n] of [...edited].slice(-12)) lines.push(`- ${f}（${n} 次）`);
  }
  if (dirty.length) {
    lines.push("", "### 未提交的改动（git status）");
    for (const d of dirty) lines.push(`- ${d}`);
  }
  lines.push("", "请先读记忆文件和上面提到的文件；不清楚的地方读那份转录再动手；已经完成的不要重做。");
  return { brief: lines.join("\n"), cwd, from, to, transcriptPath, transcriptBytes, items: items.length };
}
function runGit(args, cwd) {
  return new Promise((resolve) => {
    execFile(GIT_BIN, args, { cwd: expandHome(cwd), maxBuffer: 16 << 20, windowsHide: true }, (err, out, errOut) =>
      resolve({ code: err ? (err.code ?? 1) : 0, out: out || "", err: errOut || "" })
    );
  });
}

function contextLimit() {
  try {
    const raw = fs.readFileSync(path.join(CLAUDE_HOME, "settings.json"), "utf8").replace(/^\uFEFF/, "");
    const s = JSON.parse(raw);
    const v = Number(s?.env?.CLAUDE_CODE_MAX_CONTEXT_TOKENS);
    if (Number.isFinite(v) && v > 0) return v;
  } catch { /* ignore */ }
  return 200000;
}

function readClaudeSettings() {
  try {
    const raw = fs.readFileSync(path.join(CLAUDE_HOME, "settings.json"), "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  } catch { return {}; }
}

let pricingCache = { at: 0, map: null, error: null };

/** 从 LiteLLM 网关拉取模型单价（10 分钟缓存） */
async function loadPricing(force = false) {
  const fresh = pricingCache.map && Date.now() - pricingCache.at < 10 * 60 * 1000;
  if (fresh && !force) return pricingCache;
  try {
    const s = readClaudeSettings();
    const base = String(s?.env?.ANTHROPIC_BASE_URL || "").replace(/\/+$/, "");
    const key = s?.env?.ANTHROPIC_AUTH_TOKEN || s?.env?.ANTHROPIC_API_KEY || "";
    if (!base) throw new Error("settings.json 没配 ANTHROPIC_BASE_URL");
    if (!key) throw new Error("settings.json 没配 ANTHROPIC_AUTH_TOKEN");
    const r = await fetch(`${base}/model/info`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`网关返回 HTTP ${r.status}`);
    const j = await r.json();
    const items = Array.isArray(j) ? j : (j.data || []);
    const map = {};
    for (const it of items) {
      const name = it.model_name || it.model;
      if (!name) continue;
      const p = it.litellm_params || it.model_info || {};
      map[name] = {
        input: Number(p.input_cost_per_token) || 0,
        output: Number(p.output_cost_per_token) || 0,
        cacheRead: Number(p.cache_read_input_token_cost ?? p.input_cost_per_token) || 0,
        upstream: p.model || "",
      };
    }
    if (!Object.keys(map).length) throw new Error("网关没返回任何模型单价");
    pricingCache = { at: Date.now(), map, error: null };
  } catch (e) {
    pricingCache = { at: Date.now(), map: pricingCache.map, error: String(e?.message || e) };
  }
  return pricingCache;
}

function priceFor(map, model) {
  if (!map || !model) return null;
  if (map[model]) return map[model];
  const tail = String(model).split("/").pop().toLowerCase();
  const keys = Object.keys(map);
  const hit = keys.find((k) => k.split("/").pop().toLowerCase() === tail) || keys.find((k) => k.toLowerCase().includes(tail));
  return hit ? map[hit] : null;
}

/** 单次调用的花费（美元）。Anthropic 的 input_tokens 不含 cache_read，需分开算 */
function costOf(map, model, u) {
  const p = priceFor(map, model);
  if (!p) return null;
  return (u.input || 0) * p.input + (u.cacheRead || 0) * p.cacheRead + (u.output || 0) * p.output;
}

/** 会话当前上下文大小 = 最后一条 assistant 的 输入 + 缓存读 + 缓存写 */
async function sessionContext(sessionId) {
  const data = await loadTranscript(sessionId);
  const limit = contextLimit();
  if (!data) return { tokens: 0, limit, percent: 0, messages: 0, cost: 0 };
  const { map } = await loadPricing();
  let tokens = 0;
  let msgs = 0;
  let cost = 0;
  let model = null;
  for (const it of data.items) {
    if (it.kind !== "assistant") continue;
    msgs++;
    if (it.usage) {
      tokens = (it.usage.input || 0) + (it.usage.cacheRead || 0) + (it.usage.cacheWrite || 0);
      const c = costOf(map, it.model, it.usage);
      if (c != null) cost += c;
      if (it.model) model = it.model;
    }
  }
  return { tokens, limit, percent: Math.min(100, Math.round((tokens / limit) * 100)), messages: msgs, cost, model, priced: !!map };
}

const TREE_SKIP = new Set(["node_modules", ".git", "dist", "build", ".next", "target", "__pycache__", ".venv", "vendor", "coverage", ".cache"]);

/** 按文件名在目录里找（拖入文件时浏览器拿不到真实路径，用它反查） */
function findFilesByName(rootDir, name) {
  const root = path.resolve(expandHome(rootDir));
  const want = String(name).toLowerCase();
  const hits = [];
  let visited = 0;
  const walk = (dir, depth) => {
    if (hits.length >= 20 || depth > 8 || visited > 4000) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (hits.length >= 20 || visited > 4000) return;
      visited++;
      if (e.name.startsWith(".") && e.name !== ".env") continue;
      if (e.isDirectory()) {
        if (TREE_SKIP.has(e.name)) continue;
        walk(path.join(dir, e.name), depth + 1);
      } else if (e.name.toLowerCase() === want) {
        hits.push(path.relative(root, path.join(dir, e.name)).replace(/\\/g, "/"));
      }
    }
  };
  walk(root, 0);
  return { root, hits };
}

async function listTree(rootDir, rel) {
  const root = path.resolve(expandHome(rootDir));
  const full = path.resolve(root, rel || ".");
  if (full !== root && !full.startsWith(root + path.sep)) return { error: "路径越界" };

  let entries = [];
  try {
    entries = await fsp.readdir(full, { withFileTypes: true });
  } catch (e) {
    return { error: e.code === "ENOENT" ? "目录不存在" : e.message };
  }

  const items = entries
    .filter((e) => {
      const n = e.name;
      if (e.isDirectory() && TREE_SKIP.has(n)) return false;
      if (n === ".DS_Store" || n === "Thumbs.db") return false;
      return true;
    })
    .map((e) => ({
      name: e.name,
      rel: path.posix.join(rel || "", e.name),
      dir: e.isDirectory(),
      // 绝对路径由服务端拼：客户端不用猜分隔符（Windows \ / Linux /）
      abs: path.join(full, e.name),
    }))
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1))
    .slice(0, 400);

  return { path: rel || ".", root: full, items };
}

async function gitInfo(dir) {
  const inside = await runGit(["rev-parse", "--is-inside-work-tree"], dir);
  if (inside.code !== 0 || inside.out.trim() !== "true") return { isRepo: false };

  const [branch, status, stat] = await Promise.all([
    runGit(["rev-parse", "--abbrev-ref", "HEAD"], dir),
    runGit(["status", "--porcelain=v1", "-uall"], dir),
    runGit(["diff", "--stat"], dir),
  ]);

  const files = status.out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => ({ status: l.slice(0, 2).trim(), path: l.slice(3).trim() }));

  const counts = { M: 0, A: 0, D: 0, "?": 0, other: 0 };
  for (const f of files) {
    const s = f.status[0] === "?" ? "?" : f.status[0];
    if (s in counts) counts[s]++; else counts.other++;
  }

  return {
    isRepo: true,
    branch: branch.out.trim() || "(detached)",
    files: files.slice(0, 300),
    counts,
    diffStat: stat.out.trim(),
    fileCount: files.length,
  };
}

/** 从指定用户消息之前分叉：保留该消息之前的全部历史 */
async function forkAt(src, beforeUserIndex) {
  const raw = await fsp.readFile(src.file, "utf8");
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  const keep = [];
  let ui = 0;

  for (const line of lines) {
    let ev = null;
    try { ev = JSON.parse(line); } catch { /* keep raw */ }

    if (ev && ev.type === "user" && !ev.isMeta && !ev.isSidechain) {
      const c = ev.message?.content;
      const text = typeof c === "string" ? c : (Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("") : "");
      const hasImg = Array.isArray(c) && c.some((b) => b?.type === "image");
      if (text?.trim() || hasImg) {
        if (ui === beforeUserIndex) break; // 到目标消息，停
        ui++;
      }
    }
    keep.push(line);
  }

  const newId = crypto.randomUUID();
  const dst = path.join(path.dirname(src.file), `${newId}.jsonl`);
  const out = keep
    .map((l) => {
      try {
        const o = JSON.parse(l);
        if (o.sessionId) o.sessionId = newId;
        return JSON.stringify(o);
      } catch { return l; }
    })
    .join("\n") + "\n";
  await fsp.writeFile(dst, out, "utf8");
  metaCache.delete(dst);
  return { sessionId: newId, cwd: src.cwd, kept: keep.length, droppedFrom: beforeUserIndex };
}

const IMG_MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".bmp": "image/bmp", ".ico": "image/x-icon" };
const TEXT_EXT2 = new Set([
  ".md", ".markdown", ".txt", ".json", ".jsonl", ".html", ".htm", ".css", ".scss", ".less",
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".vue", ".svelte",
  ".py", ".ps1", ".sh", ".bat", ".cmd", ".yml", ".yaml", ".toml", ".ini", ".cfg", ".conf", ".env",
  ".csv", ".tsv", ".xml", ".log", ".sql", ".go", ".rs", ".java", ".kt", ".c", ".h", ".cpp", ".hpp",
  ".cs", ".rb", ".php", ".swift", ".dart", ".lua", ".r", ".m", ".gradle", ".properties", ".gitignore", ".dockerfile",
]);

/* ---------- 极简 zip 读取（docx/xlsx 都是 zip，Node 自带 zlib 够用） ---------- */
function zipEntries(buf) {
  let eocd = -1;
  const min = Math.max(0, buf.length - 65558);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是有效的 zip 容器");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    out.push({ name, method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function zipRead(buf, entry) {
  const off = entry.localOff;
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const start = off + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + entry.compSize);
  return entry.method === 0 ? data : zlib.inflateRawSync(data);
}

function xmlUnescape(s) {
  return String(s)
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, "&");
}

function docxText(buf) {
  const entries = zipEntries(buf);
  const doc = entries.find((e) => e.name === "word/document.xml");
  if (!doc) throw new Error("不是有效的 docx");
  const xml = zipRead(buf, doc).toString("utf8");

  // 先给结构打分隔符：单元格 → 制表符，行/段落 → 换行
  const marked = xml
    .replace(/<\/w:tc>/g, "\u0001")
    .replace(/<\/w:tr>/g, "\u0002")
    .replace(/<\/w:p>/g, "\u0003");

  // 注意：<w:t(?:\s[^>]*)?> —— 必须排除 <w:tbl>、<w:tc>、<w:tr>、<w:tab/> 这类前缀相同的标签
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|([\u0001-\u0003])/g;
  let out = "";
  let m;
  while ((m = re.exec(marked))) {
    if (m[1] != null) out += xmlUnescape(m[1]);
    else if (m[0].startsWith("<w:tab")) out += "\t";
    else if (m[0].startsWith("<w:br")) out += "\n";
    else if (m[2] === "\u0001") out += "\t";
    else out += "\n";
  }

  // 收尾：行内多余制表符、连续空行压掉
  return out
    .split("\n")
    .map((line) => line.replace(/\t+$/, "").trimEnd())
    .filter((line, i, arr) => line.trim() || (i > 0 && arr[i - 1].trim()))
    .join("\n")
    .trim();
}

function xlsxTable(buf, maxRows = 300, maxCols = 30) {
  const entries = zipEntries(buf);
  const shared = entries.find((e) => e.name === "xl/sharedStrings.xml");
  let strings = [];
  if (shared) {
    const xml = zipRead(buf, shared).toString("utf8");
    strings = [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
      [...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => xmlUnescape(x[1])).join("")
    );
  }

  const sheets = entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
  if (!sheets.length) throw new Error("xlsx 里找不到工作表");

  // 真实表名在 workbook.xml 里，顺序与 sheetN 对齐
  let titles = [];
  const wbEntry = entries.find((e) => e.name === "xl/workbook.xml");
  if (wbEntry) {
    const wx = zipRead(buf, wbEntry).toString("utf8");
    titles = [...wx.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => xmlUnescape(m[1]));
  }

  const sheetXml = zipRead(buf, sheets[0]).toString("utf8");
  const rows = [];
  for (const rm of sheetXml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    if (rows.length >= maxRows) break;
    const cells = [];
    for (const cm of rm[1].matchAll(/<c(?:\s[^>]*)?>([\s\S]*?)<\/c>/g)) {
      const body = cm[1];
      const attrs = cm[0].slice(0, cm[0].indexOf(">") + 1);
      const ref = /r="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const col = ref ? ref.split("").reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1 : cells.length;
      if (col >= maxCols) continue;
      const t = /t="([^"]+)"/.exec(attrs)?.[1];
      let val = "";
      if (t === "s") {
        const idx = Number(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? -1);
        val = strings[idx] ?? "";
      } else if (t === "inlineStr") {
        val = [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => xmlUnescape(x[1])).join("");
      } else {
        val = xmlUnescape(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
      }
      while (cells.length < col) cells.push("");
      cells[col] = val;
    }
    if (cells.some((c) => c !== "")) rows.push(cells);
  }

  return { sheet: titles[0] || "Sheet1", rows, totalSheets: sheets.length };
}

function readFileForPreview(filePath, baseDir = "") {
  // 相对路径按会话的工作目录解析（Linux 上模型给的常常是 posix 相对路径）
  filePath = expandHome(filePath);
  baseDir = expandHome(baseDir);
  const abs = path.isAbsolute(filePath)
    ? path.resolve(filePath)
    : path.resolve(baseDir || process.cwd(), filePath);
  let st;
  try { st = fs.statSync(abs); } catch (e) {
    const hint = path.isAbsolute(filePath) ? "" : `（相对路径按 ${baseDir || process.cwd()} 解析）`;
    return { error: `读不到：${e.message}${hint}` };
  }
  if (!st.isFile()) return { error: "不是文件" };
  if (st.size > 20 * 1024 * 1024) return { error: "文件太大（超过 20MB），请用系统程序打开" };

  const ext = path.extname(abs).toLowerCase();
  const base = { path: abs, ext, size: st.size, name: path.basename(abs) };

  if (IMG_MIME[ext]) {
    const b64 = fs.readFileSync(abs).toString("base64");
    return { ...base, kind: "image", mime: IMG_MIME[ext], dataUrl: `data:${IMG_MIME[ext]};base64,${b64}` };
  }

  if (ext === ".pdf") {
    const b64 = fs.readFileSync(abs).toString("base64");
    return { ...base, kind: "pdf", dataUrl: `data:application/pdf;base64,${b64}` };
  }

  if (ext === ".docx") {
    try {
      return { ...base, kind: "docx", content: docxText(fs.readFileSync(abs)) };
    } catch (e) {
      return { ...base, kind: "other", error: `docx 解析失败：${e.message}` };
    }
  }

  if (ext === ".xlsx") {
    try {
      const t = xlsxTable(fs.readFileSync(abs));
      return { ...base, kind: "xlsx", ...t };
    } catch (e) {
      return { ...base, kind: "other", error: `xlsx 解析失败：${e.message}` };
    }
  }

  if (ext === ".zip") {
    try {
      const list = zipEntries(fs.readFileSync(abs)).slice(0, 300).map((e) => ({ name: e.name, size: e.compSize }));
      return { ...base, kind: "zip", entries: list };
    } catch (e) {
      return { ...base, kind: "other", error: `zip 解析失败：${e.message}` };
    }
  }

  if (TEXT_EXT2.has(ext) || ext === "") {
    const content = fs.readFileSync(abs, "utf8");
    const kind = ext === ".md" || ext === ".markdown" ? "markdown" : ext === ".html" || ext === ".htm" ? "html" : "text";
    return { ...base, kind, content: content.slice(0, 300000) };
  }

  return { ...base, kind: "other" };
}

// 用系统默认程序打开 / 在资源管理器中定位
function openWithSystem(absPath, mode) {
  const abs = path.resolve(expandHome(absPath));
  if (!fs.existsSync(abs)) return { error: "文件不存在" };
  if (!IS_WIN && !IS_MAC && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return { error: "这台 Linux 没有图形界面（没有 DISPLAY），没法用系统程序打开；可以直接下载/复制文件路径" };
  }
  try {
    if (IS_WIN) {
      if (mode === "folder") {
        spawn("explorer.exe", [`/select,${abs}`], { detached: true, stdio: "ignore", windowsHide: false }).unref();
      } else {
        spawn("cmd.exe", ["/c", "start", "", abs], { detached: true, stdio: "ignore", windowsHide: true }).unref();
      }
    } else if (IS_MAC) {
      spawn("open", mode === "folder" ? ["-R", abs] : [abs], { detached: true, stdio: "ignore" }).unref();
    } else {
      // Linux：没有统一的「定位到文件」，退化成打开所在目录
      spawn("xdg-open", [mode === "folder" ? path.dirname(abs) : abs], { detached: true, stdio: "ignore" }).unref();
    }
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
}

// ---------------------------------------------------------------- 全文检索
async function searchAll(query, limit = 60) {
  const q = query.toLowerCase();
  if (!q) return { results: [], total: 0 };
  const sessions = await listSessions(true);
  const results = [];

  for (const s of sessions) {
    const msgs = await sessionTexts(s);
    let hitCount = 0;
    const snippets = [];
    for (const m of msgs) {
      const idx = m.text.toLowerCase().indexOf(q);
      if (idx < 0) continue;
      hitCount++;
      if (snippets.length < 3) {
        const start = Math.max(0, idx - 50);
        snippets.push({
          role: m.role,
          text: m.text.slice(start, Math.min(m.text.length, idx + q.length + 70)),
          matchStart: idx - start,
          matchLen: q.length,
        });
      }
      if (hitCount >= 20) break;
    }
    if (hitCount) results.push({ sessionId: s.id, cwd: s.cwd, title: s.title, lastTs: s.lastTs, hits: hitCount, snippets });
    if (results.length >= limit) break;
  }

  results.sort((a, b) => b.hits - a.hits || (b.lastTs || "").localeCompare(a.lastTs || ""));
  return { results, total: results.length };
}

// ---------------------------------------------------------------- 搜索索引（避免每次全量扫盘）
const INDEX_FILE = path.join(APP_HOME, "search-index.json");
let searchIndex = null;
let indexSaveTimer = null;

function loadSearchIndex() {
  if (searchIndex) return searchIndex;
  try { searchIndex = JSON.parse(fs.readFileSync(INDEX_FILE, "utf8")); } catch { searchIndex = {}; }
  return searchIndex;
}

function scheduleIndexSave() {
  if (indexSaveTimer) return;
  indexSaveTimer = setTimeout(() => {
    indexSaveTimer = null;
    try {
      fs.mkdirSync(APP_HOME, { recursive: true });
      fs.writeFileSync(INDEX_FILE, JSON.stringify(searchIndex), "utf8");
    } catch { /* ignore */ }
  }, 4000);
  indexSaveTimer.unref?.();
}

/** 会话的可检索文本；文件没变就复用索引 */
async function sessionTexts(s) {
  const idx = loadSearchIndex();
  let st;
  try { st = await fsp.stat(s.file); } catch { return []; }
  const hit = idx[s.id];
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.msgs ?? [];

  const msgs = [];
  const rl = readline.createInterface({ input: fs.createReadStream(s.file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes("\"type\":\"user\"") && !line.includes("\"type\":\"assistant\"")) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev.isSidechain || ev.isMeta) continue;
    const content = ev.message?.content;
    const text = typeof content === "string" ? content : textOfContent(content);
    if (!text) continue;
    msgs.push({ role: ev.type, ts: ev.timestamp || "", text: text.slice(0, 4000) });
    if (msgs.length >= 3000) break;
  }
  idx[s.id] = { mtimeMs: st.mtimeMs, size: st.size, msgs };
  scheduleIndexSave();
  return msgs;
}

// ---------------------------------------------------------------- 会话健康检查 / 修复
function scanSessionFile(file) {
  const raw = fs.readFileSync(file, "utf8");
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  let bad = 0;
  const badAt = [];
  for (let i = 0; i < lines.length; i++) {
    try { JSON.parse(lines[i]); } catch {
      bad++;
      if (badAt.length < 10) badAt.push(i + 1);
    }
  }
  return { raw, lines, bad, badAt };
}

async function sessionHealth(sessionId) {
  const sessions = await listSessions(true);
  const s = sessions.find((x) => x.id === sessionId);
  if (!s) return { error: "会话不存在" };
  try {
    const st = await fsp.stat(s.file);
    const { lines, bad, badAt } = scanSessionFile(s.file);
    return { id: s.id, file: s.file, lines: lines.length, bad, badAt, size: st.size };
  } catch (e) {
    return { error: `读取失败：${e.message}` };
  }
}

async function repairSession(sessionId) {
  const sessions = await listSessions(true);
  const s = sessions.find((x) => x.id === sessionId);
  if (!s) return { error: "会话不存在" };
  try {
    const { raw, lines, bad } = scanSessionFile(s.file);
    if (!bad) return { ok: true, removed: 0, message: "文件没有损坏行" };
    const backup = `${s.file}.bak-${Date.now()}`;
    await fsp.writeFile(backup, raw, "utf8");

    const kept = [];
    for (const line of lines) {
      try { JSON.parse(line); kept.push(line); } catch { /* 丢掉 */ }
    }
    await fsp.writeFile(s.file, kept.join("\n") + "\n", "utf8");
    metaCache.delete(s.file);
    if (searchIndex) delete searchIndex[s.id];
    return { ok: true, removed: bad, kept: kept.length, backup };
  } catch (e) {
    return { error: `修复失败：${e.message}` };
  }
}

// ---------------------------------------------------------------- 自动标题
async function callGateway(model, prompt, maxTokens = 96) {
  const st = readClaudeSettings();
  const base = String(st?.env?.ANTHROPIC_BASE_URL || "").replace(/\/+$/, "");
  const key = st?.env?.ANTHROPIC_AUTH_TOKEN || st?.env?.ANTHROPIC_API_KEY || "";
  if (!base) throw new Error("settings.json 没配 ANTHROPIC_BASE_URL");
  if (!key) throw new Error("settings.json 没配 ANTHROPIC_AUTH_TOKEN");
  // 走 OpenAI 风格接口：推理模型的 answer 在 choices[].message.content，
  // 而 /v1/messages 这边会被 reasoning 吃掉，返回空 content
  const r = await fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: maxTokens,
      reasoning_effort: "none",
    }),
    signal: AbortSignal.timeout(45000),
  });
  if (!r.ok) throw new Error(`网关返回 HTTP ${r.status}：${(await r.text()).slice(0, 160)}`);
  const j = await r.json();
  const msg = j.choices?.[0]?.message || {};
  return String(msg.content || "").trim();
}

async function autoTitle(sessionId, force = false) {
  const before = loadMeta()[sessionId];
  if (!force && before?.autoTitle && before?.title) return { title: before.title, cached: true };

  const data = await loadTranscript(sessionId);
  if (!data) return { error: "会话不存在" };
  const first = data.items.find((i) => i.kind === "user" && i.text?.trim());
  if (!first) return { error: "这条会话还没有你的消息" };

  const st = readClaudeSettings();
  // 用小模型省钱：优先网关里最便宜的（通常就是 deepseek）
  const { map } = await loadPricing();
  let model = st?.env?.ANTHROPIC_MODEL || "zs/deepseek";
  if (map && Object.keys(map).length) {
    model = Object.entries(map).sort((a, b) => (a[1].input || 0) - (b[1].input || 0))[0][0];
  }
  const raw = await callGateway(
    model,
    `用不超过 12 个汉字概括下面这段对话要解决的事，只输出标题本身，不要引号、不要句号、不要解释：\n\n${first.text.slice(0, 600)}`,
    48
  );
  const title = raw.split("\n")[0].replace(/^["'「『\s]+|["'」』。.\s]+$/g, "").slice(0, 30);
  if (!title) return { error: `模型没给出标题：${raw.slice(0, 60)}` };

  const meta = loadMeta();
  meta[sessionId] = { ...(meta[sessionId] || {}), title, autoTitle: true };
  saveMeta(meta);
  return { title, model };
}

// ---------------------------------------------------------------- 图片 OCR（Windows 自带引擎 / Linux 用 tesseract）
const OCR_SCRIPT = path.join(import.meta.dirname, "ocr.ps1");

function tidyOcr(text) {
  return String(text || "")
    .replace(/([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])\s+(?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");
}

function ocrImage(absPath) {
  return new Promise((resolve) => {
    if (!fs.existsSync(absPath)) return resolve({ error: "文件不存在" });
    if (!IS_WIN) {
      // Linux：用 tesseract（有中文语言包就中英混识）
      const bin = which("tesseract");
      if (!bin) return resolve({ error: "Linux 上需要 tesseract：`sudo dnf install tesseract tesseract-langpack-chi_sim`", manual: true });
      return execFile(
        bin,
        [absPath, "stdout", "-l", "chi_sim+eng"],
        { maxBuffer: 8 << 20, encoding: "utf8", timeout: 90000 },
        (err, stdout, stderr) => {
          const text = tidyOcr(stdout || "");
          if (err && !text) {
            const msg = String(stderr || err.message);
            if (/chi_sim|Failed to init/i.test(msg)) return resolve({ error: "tesseract 缺中文语言包：`sudo dnf install tesseract-langpack-chi_sim`" });
            return resolve({ error: `OCR 失败：${msg.slice(0, 200)}` });
          }
          if (!text) return resolve({ error: "没识别出文字" });
          resolve({ text, chars: text.length });
        }
      );
    }
    if (!fs.existsSync(OCR_SCRIPT)) return resolve({ error: "缺少 ocr.ps1" });
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", OCR_SCRIPT, "-Path", absPath],
      { maxBuffer: 8 << 20, windowsHide: true, encoding: "utf8", timeout: 90000 },
      (err, stdout, stderr) => {
        const text = tidyOcr(stdout || "");
        if (text.startsWith("ERROR:no-ocr-language-pack")) {
          return resolve({ error: "系统没装 OCR 语言包（设置 → 时间和语言 → 语言 → 添加中文）" });
        }
        if (err && !text) return resolve({ error: `OCR 失败：${String(stderr || err.message).slice(0, 200)}` });
        if (!text) return resolve({ error: "没识别出文字" });
        resolve({ text, chars: text.length });
      }
    );
  });
}

// ---------------------------------------------------------------- 用量统计
async function usageStats() {
  const sessions = await listSessions(true);
  const { map, error: pricingError } = await loadPricing();
  const byDay = new Map();
  const byProject = new Map();
  const byModel = new Map();
  let totalIn = 0, totalOut = 0, totalCacheRead = 0, totalCacheWrite = 0, assistantMsgs = 0;
  let totalCost = 0;
  let cacheReported = false;
  let unpriced = new Set();

  const add = (map, key, o, cost) => {
    const cur = map.get(key) || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, msgs: 0, cost: 0 };
    cur.input += o.input; cur.output += o.output; cur.cacheRead += o.cacheRead;
    cur.cacheWrite += o.cacheWrite; cur.msgs += 1;
    cur.cost += cost || 0;
    map.set(key, cur);
  };

  for (const s of sessions) {
    const day = (s.lastTs || "").slice(0, 10) || "未知";
    const rl = readline.createInterface({ input: fs.createReadStream(s.file, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.includes("\"usage\"")) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type !== "assistant") continue;
      const u = ev.message?.usage;
      if (!u) continue;
      const o = {
        input: u.input_tokens || 0,
        output: u.output_tokens || 0,
        cacheRead: u.cache_read_input_tokens || 0,
        cacheWrite: u.cache_creation_input_tokens || 0,
      };
      const model = ev.message?.model || "unknown";
      const c = costOf(map, model, o);
      if (c == null) unpriced.add(model); else totalCost += c;

      totalIn += o.input; totalOut += o.output;
      totalCacheRead += o.cacheRead; totalCacheWrite += o.cacheWrite;
      if (o.cacheRead > 0 || o.cacheWrite > 0) cacheReported = true;
      assistantMsgs++;
      const ts = (ev.timestamp || "").slice(0, 10) || day;
      add(byDay, ts, o, c);
      add(byProject, s.cwd || "未知", o, c);
      add(byModel, model, o, c);
    }
  }

  const toArr = (m) => [...m.entries()].map(([k, v]) => ({ key: k, ...v })).sort((a, b) => (a.key < b.key ? 1 : -1));
  return {
    total: { input: totalIn, output: totalOut, cacheRead: totalCacheRead, cacheWrite: totalCacheWrite, msgs: assistantMsgs, sessions: sessions.length, cost: totalCost },
    cacheReported,
    priced: !!map,
    pricingError,
    unpriced: [...unpriced],
    prices: map,
    byDay: toArr(byDay).sort((a, b) => (a.key < b.key ? 1 : -1)),
    byProject: toArr(byProject),
    byModel: toArr(byModel),
  };
}
/** @type {Map<string, any>} */
const runners = new Map();

const SSE_CLIENTS = new Set();
function sseSend(obj) {
  const payload = `data: ${JSON.stringify(obj)}\n\n`;
  for (const res of SSE_CLIENTS) {
    try { res.write(payload); } catch { /* ignore */ }
  }
}

const RETRY_MAX = 2;                       // 最多再试 2 次（共 3 次）
const RETRY_DELAYS = [3000, 8000];
const RETRY_PATTERN = /(429|rate.?limit|overloaded|50[0234]|bad gateway|service unavailable|gateway time-?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network error|timed out)/i;

class Runner {
  constructor({ sessionId, cwd, model, permissionMode, resume, fork }) {
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.engine = "claude";
    this.model = model || null;
    this.permissionMode = permissionMode || "auto";
    this.resume = !!resume;
    this.fork = !!fork;
    this.buf = "";
    this.stderrBuf = [];
    this.lastActivity = Date.now();
    this.child = null;
    this.closed = false;
    this.attempts = 0;      // 已经重试过几次
    this.pending = null;    // 本轮待重发的消息
    this.gotText = false;   // 本轮是否已经有正文输出
    this.interrupted = false;
    this.retryReason = "";
    this.isPlan = this.permissionMode === "plan";
    this.textBuf = "";      // 本轮累积的正文（计划模式用来提取计划）
    this.writeCount = 0;    // 本轮写入类工具调用次数（目标模式判断有没有进展）

    const args = [
      "-p",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--permission-mode", this.permissionMode,
    ];
    if (this.model) args.push("--model", this.model);
    if (this.resume) args.push("--resume", this.sessionId);
    else args.push("--session-id", this.sessionId);
    if (this.fork) args.push("--fork-session");

    this.args = args;
  }

  start() {
    if (!CLAUDE_BIN) throw new Error("找不到 claude 可执行文件，请设置 CLAUDE_BIN");
    // .cmd/.bat/.sh 这类包装器需要 shell 才能拉起（用户自定义 CLAUDE_BIN 时常见）
    // 走 shell 时把整条命令拼成一个字符串，避免 Node 对 shell+args 的弃用告警
    const viaShell = /\.(cmd|bat|sh)$/i.test(CLAUDE_BIN);
    const q = (s) => (/[\s"]/.test(s) ? `"${String(s).replace(/"/g, '\\"')}"` : String(s));
    this.child = viaShell
      ? spawn([q(CLAUDE_BIN), ...this.args.map(q)].join(" "), { cwd: this.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: true })
      : spawn(CLAUDE_BIN, this.args, { cwd: this.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child.on("error", (e) => {
      console.error(`[spawn-error] ${String(this.sessionId).slice(0, 8)} ${e.message}`);
      sseSend({ type: "app/error", sessionId: this.sessionId, message: e.message });
    });
    this.child.stdout.on("data", (d) => this.onData(d));
    this.child.stderr.on("data", (d) => {
      const txt = d.toString();
      this.stderrBuf.push(txt);
      if (this.stderrBuf.length > 40) this.stderrBuf.shift();
      for (const line of txt.split(/\r?\n/)) {
        if (line.trim()) sseSend({ type: "app/stderr", sessionId: this.sessionId, line: line.slice(0, 500) });
      }
    });
    this.child.on("close", (code) => {
      this.closed = true;
      runners.delete(this.sessionId);

      // 网关抖动 / 限流：只要还没吐出正文，就自动退避重试
      if (!this.interrupted && !this.gotText && this.pending && this.attempts < RETRY_MAX) {
        const tail = this.stderrBuf.join("").slice(-2000) + " " + (this.retryReason || "");
        if (RETRY_PATTERN.test(tail)) {
          const delay = RETRY_DELAYS[this.attempts] || 8000;
          const attempt = this.attempts + 1;
          const reason = (RETRY_PATTERN.exec(tail)?.[0] || "网络错误").slice(0, 40);
          sseSend({ type: "app/retry", sessionId: this.sessionId, attempt, max: RETRY_MAX + 1, delay, reason });
          setTimeout(() => this.retryNow(attempt), delay);
          return;
        }
      }

      sseSend({ type: "app/exit", sessionId: this.sessionId, code });
    });
    sseSend({ type: "app/started", sessionId: this.sessionId, resume: this.resume, pid: this.child.pid });
    return this;
  }

  /** 重新拉起进程（--resume 接上），把同一条消息再发一次 */
  retryNow(attempt) {
    try {
      const file = sessionFileFor(this.cwd, this.sessionId);
      dropTrailingUserTurn(file, this.pending?.text || "");

      const next = new Runner({
        sessionId: this.sessionId,
        cwd: this.cwd,
        model: this.model,
        permissionMode: this.permissionMode,
        resume: true,
        fork: false,
      });
      next.attempts = attempt;
      next.pending = this.pending;
      next.gotText = false;
      next.start();
      runners.set(next.sessionId, next);
      next.send(this.pending.text, this.pending.images || []);
    } catch (e) {
      sseSend({ type: "app/error", sessionId: this.sessionId, message: `重试失败：${e.message}` });
      sseSend({ type: "app/exit", sessionId: this.sessionId, code: 1 });
    }
  }

  onData(chunk) {
    this.lastActivity = Date.now();
    this.buf += chunk.toString();
    let i;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === "system" && ev.subtype === "init") {
        // resume 或 fork 后真实 session id 可能变化
        if (ev.session_id && ev.session_id !== this.sessionId) {
          runners.delete(this.sessionId);
          rekeyFrom.set(this.sessionId, ev.session_id); // 老 id 还能找到这个进程
          this.sessionId = ev.session_id;
          runners.set(this.sessionId, this);
        }
        sseSend({ type: "app/init", sessionId: this.sessionId, model: ev.model, permissionMode: ev.permissionMode, tools: ev.tools, cwd: ev.cwd });
        this.onInit?.(ev);
      }

      // 工具执行前抢快照（同步 IO，尽量赶在 Claude 真正写文件之前）
      if (ev.type === "assistant") {
        for (const b of ev.message?.content ?? []) {
          if (b?.type === "tool_use" && WRITE_TOOLS.has(b.name)) {
            snapshotToolUse(this.sessionId, b, this.cwd);
            this.writeCount += 1;
          }
        }
        const txt = (ev.message?.content ?? [])
          .filter((b) => b?.type === "text" && b.text?.trim())
          .map((b) => b.text)
          .join("\n");
        if (txt) {
          this.gotText = true;
          this.textBuf += (this.textBuf ? "\n" : "") + txt;
        }
      }

      // 结果事件带错误：记下原因，供重试判断
      if (ev.type === "result") {
        this.turnActive = false;
        if (ev.is_error || ev.subtype?.startsWith?.("error")) {
          this.retryReason = [ev.subtype, ev.result, ev.error].filter(Boolean).join(" ").slice(0, 800);
        }
        // 一轮真正结束（进程还活着，所以不看 close）
        if (!this.turnEnded) {
          this.turnEnded = true;
          this.lastResult = ev;
          afterTurn(this);
        }
      }

      // 权限被拒：交给前端提示
      if (ev.type === "system" && ev.subtype === "permission_denied") {
        sseSend({ type: "app/permission-denied", sessionId: this.sessionId, detail: ev });
      }

      sseSend({ type: "claude", sessionId: this.sessionId, ev });
    }
  }

  send(text, images = []) {
    if (!this.child || this.closed) throw new Error("会话进程未运行");
    this.lastActivity = Date.now();
    this.pending = { text: text || "", images };
    this.gotText = false;
    this.textBuf = "";
    this.writeCount = 0;
    this.turnEnded = false;
    this.turnActive = true; // 列表上的「运行中」跟着这一轮走
    const content = [];
    if (text && text.trim()) content.push({ type: "text", text });
    for (const img of images) {
      if (!img?.data || !img?.mediaType) continue;
      content.push({
        type: "image",
        source: { type: "base64", media_type: img.mediaType, data: img.data },
      });
    }
    if (!content.length) throw new Error("消息为空");
    const msg = { type: "user", message: { role: "user", content } };
    this.child.stdin.write(JSON.stringify(msg) + "\n");
  }

  /** 插话：跑到一半追加一条用户消息，CLI 会把它排在当前动作后面接着处理 */
  interject(text, images = []) {
    if (!this.child || this.closed) throw new Error("会话进程未运行");
    const content = [];
    if (text && text.trim()) content.push({ type: "text", text });
    for (const img of images) {
      if (!img?.data || !img?.mediaType) continue;
      content.push({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.data } });
    }
    if (!content.length) throw new Error("消息为空");
    this.child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
    this.lastActivity = Date.now();
    this.interjected = (this.interjected || 0) + 1;
  }

  kill() {
    this.interrupted = true;
    try { this.child?.kill(); } catch { /* ignore */ }
    this.closed = true;
    runners.delete(this.sessionId);
  }
}

function getRunner(opts) {
  const stale = opts.sessionId ? runners.get(opts.sessionId) : null;
  if (stale && stale.closed) runners.delete(opts.sessionId); // 已经关掉的进程别再复用
  const existing = runners.get(opts.sessionId);
  if (existing && !existing.closed) return existing;
  const r = opts.engine === "codex"
    ? new Codex.CodexRunner(opts, { sseSend, afterTurn }).start()
    : new Runner(opts).start();
  runners.set(r.sessionId, r);
  return r;
}

/** 内部触发一轮对话（目标循环 / 计划批准都用它） */
/**
 * 往 runner 里塞消息。
 * codex 每轮一个进程，进程退出后 runner 就是“已关闭”的；
 * 这个函数保证异常只被记录/通知，绝不变成 unhandledRejection（那会让整个服务退出）。
 * 返回 false 表示这条没发出去，调用方可以重开进程再试。
 */
async function safeSend(r, text, imgs) {
  try {
    await r.send(text, imgs); // codex 的 send 是 async：throw 会变成 rejection，必须 await 才抓得到
    return true;
  } catch (e) {
    console.error("[send] 失败", e?.message || e);
    try { sseSend({ type: "app/error", sessionId: r.sessionId, message: String(e?.message || e) }); } catch { /* ignore */ }
    return false;
  }
}

function runForSession({ cwd, sessionId, text, permissionMode, model, fork, planKind, goalDraft }) {
  // codex 的 id 会从 uuid 变成它自己的 thread id：老 id 也要认，否则 interrupt 之后再发
  // 会当成新会话开一个新的（看着就是“消息丢了”）
  if (sessionId && rekeyFrom.has(sessionId)) sessionId = rekeyFrom.get(sessionId);
  const running = sessionId ? runners.get(sessionId) : null;
  if (running && !running.closed && running.turnActive !== false && Date.now() - (running.lastActivity || 0) > STALL_KILL_MS) {
    // 上一轮已经卡死很久了：这次发送要重开进程，别继续往那个僵尸进程里写
    console.error(`[send] ${String(sessionId).slice(0, 8)} 上一轮已静默 ${Math.round((Date.now() - running.lastActivity) / 1000)}s，重开进程`);
    try { running.kill(); } catch { /* ignore */ }
    runners.delete(sessionId);
  }
  if (running && !running.closed) {
    // 权限档不一样（plan → auto）必须换进程，否则又去出计划了
    if (permissionMode && running.permissionMode !== permissionMode) {
      running.kill();
    } else {
      running.planKind = planKind || null;
      running.goalDraft = goalDraft || null;
      try {
        const sending = running.send(text, []);
        if (sending && typeof sending.catch === "function") {
          sending.catch((e) => {
            console.error("[send] 后台失败", e?.message || e);
            sseSend({ type: "app/error", sessionId: running.sessionId, message: String(e?.message || e) });
          });
        }
        return running.sessionId;
      } catch (e) {
        // 进程刚好关掉了：清掉，往下走新建一个
        runners.delete(running.sessionId);
        console.error("[send] 旧进程不可用，重建", e?.message || e);
      }
    }
  }
  // 只有 jsonl 真存在才 --resume，否则会报 "No conversation found"
  const exists = !!sessionId && fs.existsSync(sessionFileFor(cwd, sessionId));
  // 新会话：把同目录攒下的项目记忆拼在最前面（Claude / Codex 走同一条路，所以两边共享）
  if (!exists && !fork) {
    try {
      const wrapped = Memory.wrapForPrompt(cwd, text);
      if (wrapped !== text) {
        console.log(`[memory] ${String(sessionId).slice(0, 8)} 注入 ${wrapped.length - text.length} 字符`);
        text = wrapped;
      }
    } catch (e) {
      console.error("[memory] 注入失败", e?.message || e);
    }
  }
  console.log(`[run] ${String(sessionId).slice(0, 8)} cwd=${cwd} resume=${exists} perm=${permissionMode || "auto"} text=${String(text).slice(0, 40).replace(/\n/g, " ")}`);
  const r = getRunner({
    sessionId,
    cwd,
    model: model || null,
    permissionMode: permissionMode || "auto",
    resume: exists,
    fork: !!fork,
  });
  r.planKind = planKind || null;
  r.goalDraft = goalDraft || null;
  runners.set(r.sessionId, r);
  r.turnActive = true;
  try {
    const p = r.send(text, []);
    if (p && typeof p.catch === "function") p.catch((e) => console.error("[send] 失败", e?.message || e));
  } catch (e) {
    console.error("[send] 失败", e?.message || e);
    sseSend({ type: "app/error", sessionId: r.sessionId, message: String(e?.message || e) });
  }
  setTimeout(broadcastActive, 0);
  return r.sessionId;
}

/* ================================================================ 计划模式 / 目标模式 */

const GOAL_DONE_RE = /(?:^|\n)\s*(?:✅\s*)?GOAL_DONE\s*[:：]\s*([^\n]+)/i;

/** 会话累计花费（按 jsonl 里的 usage 现算，避免依赖进程内累积值） */
async function sessionCostOf(sessionId, cwd) {
  const file = sessionFileFor(cwd, sessionId);
  if (!fs.existsSync(file)) return { cost: 0, input: 0, output: 0 };
  const { map } = await loadPricing();
  let cost = 0, input = 0, output = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes("\"usage\"")) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev.type !== "assistant") continue;
    const u = ev.message?.usage;
    if (!u) continue;
    const o = {
      input: u.input_tokens || 0,
      output: u.output_tokens || 0,
      cacheRead: u.cache_read_input_tokens || 0,
      cacheWrite: u.cache_creation_input_tokens || 0,
    };
    cost += costOf(map, ev.message?.model || "unknown", o) || 0;
    input += o.input + o.cacheRead + o.cacheWrite;
    output += o.output;
  }
  return { cost, input, output };
}

function goalStartPrompt(g) {
  const planBlock = g.planText
    ? `\n已确认的执行计划（按它来）：\n---\n${g.planText}\n---\n`
    : "";
  return `【目标模式】目标：${g.objective}
${planBlock}
请开始推进这个目标。要求：
1. 先用一两句话说明这一轮打算做什么
2. 然后直接动手（改文件 / 跑命令 / 查资料）
3. 这一轮结束时：
   - 如果目标**已经完全达成**，单独一行输出 \`GOAL_DONE: <一句话证据>\`，紧接着用 3~5 行写小结：
     - 改了什么（具体文件 / 命令）
     - 怎么验证的（跑过什么，结果如何）
     - 还没做 / 有风险的地方（没有就写「无」）
   - 还没达成，就说明还差什么、下一轮准备做什么（不要输出 GOAL_DONE）`;
}

function goalContinuePrompt(g) {
  const round = g.maxRounds > 0 ? `第 ${g.rounds + 1}/${g.maxRounds} 轮` : `第 ${g.rounds + 1} 轮（不限轮次）`;
  const planBlock = g.planText ? `\n已确认的执行计划：\n---\n${g.planText}\n---\n` : "";
  const notes = (g.notes || []).map((n) => String(n.text || "").trim()).filter(Boolean);
  const noteBlock = notes.length
    ? `\n我在你干活的时候补充了这些（本轮优先照做）：\n${notes.map((n) => `- ${n}`).join("\n")}\n`
    : "";
  return `【目标模式 · ${round}】目标：${g.objective}
${planBlock}${noteBlock}
上一轮没有报告完成。请继续：
1. 一句话说明这一轮做什么
2. 直接动手
3. 结束时分两种：达成 → 单独一行 \`GOAL_DONE: <证据>\`，再用 3~5 行小结（改了什么 / 怎么验证的 / 还有什么没做）；未达成 → 说明还差什么`;
}

/** 目标拆解：只出计划，不动文件（plan 权限档下跑） */
function goalDiscussKickoff(objective) {
  const head = objective
    ? `【目标模式】我要达成的目标是：${objective}`
    : "【目标模式】我要开始商量一个目标（具体做什么还没定）。";
  return `${head}

现在是**讨论阶段**：先别动任何文件、别跑修改类命令，只用对话把这件事定清楚。
- 目标模糊的地方，直接问我，别自己猜完就往下写
- 想清楚后给一份可逐轮执行的计划（3~8 步，每步写清做什么、动哪些文件、怎么算这步完成）
- 我会继续追问或补充，你把计划更新到最新；等我说「开始推进」，才真正动手

现在先说说你的理解 + 第一个问题（或直接给计划）。`;
}

function planExecutePrompt(plan) {
  return `下面是已批准、需要执行的计划（可能有我的修改）：

---
${plan}
---

请开始执行，按顺序推进，每完成一步用一行说明结果。遇到计划里没写清楚的地方，按你判断继续，不要停下来问我。`;
}

function goalView(sessionId) {
  const meta = loadMeta();
  const g = meta[sessionId]?.goal;
  if (!g) return null;
  return { ...g, running: !!goalTimers.get(sessionId) };
}

const goalTimers = new Map();

function stopGoalTimer(sessionId) {
  const t = goalTimers.get(sessionId);
  if (t) clearTimeout(t);
  goalTimers.delete(sessionId);
}

async function goalTick(sessionId, runner) {
  const meta = loadMeta();
  const g = meta[sessionId]?.goal;
  if (!g || g.status !== "active") return;

  const cost = await sessionCostOf(sessionId, g.cwd);
  g.spent = Math.max(0, cost.cost - (g.startCost || 0));
  g.tokens = { input: cost.input, output: cost.output };
  g.rounds = (g.rounds || 0) + 1;
  g.updatedAt = Date.now();

  const text = runner?.textBuf || "";
  const done = GOAL_DONE_RE.exec(text);
  const wrote = (runner?.writeCount || 0) > 0;

  if (done) {
    g.status = "done";
    g.reason = done[1].trim().slice(0, 200);
    // GOAL_DONE 后面紧跟的就是小结，存一份方便角标/面板里回看
    const summary = text.slice(done.index + done[0].length).trim();
    if (summary) g.summary = summary.slice(0, 2000);
  } else if (g.costLimit > 0 && g.spent > g.costLimit) {
    g.status = "stopped";
    g.reason = `花费 $${g.spent.toFixed(3)} 超过上限 $${g.costLimit}`;
  } else if (g.maxRounds > 0 && g.rounds >= g.maxRounds) {
    g.status = "stopped";
    g.reason = `到轮次上限 ${g.maxRounds}`;
  } else if (!wrote) {
    g.idleRounds = (g.idleRounds || 0) + 1;
    if (g.idleRounds >= 2) {
      g.status = "stopped";
      g.reason = "连续 2 轮没有改动任何文件，判定为原地打转";
    }
  } else {
    g.idleRounds = 0;
  }

  meta[sessionId] = { ...(meta[sessionId] || {}), goal: g };
  saveMeta(meta);
  sseSend({ type: "goal/update", sessionId, goal: { ...g, running: g.status === "active" } });

  if (g.status !== "active") {
    // 结束得比补充还快 → 说清楚，别让用户以为生效了
    if ((g.notes || []).length) {
      const m4 = loadMeta();
      const g4 = m4[sessionId]?.goal;
      if (g4) {
        g4.reason = `${g4.reason || ""}（有 ${g4.notes.length} 条补充没赶上，可点「继续」补上）`.trim();
        m4[sessionId] = { ...m4[sessionId], goal: g4 };
        saveMeta(m4);
        sseSend({ type: "goal/update", sessionId, goal: { ...g4, running: false } });
      }
    }
    stopGoalTimer(sessionId);
    return;
  }

  stopGoalTimer(sessionId);
  goalTimers.set(
    sessionId,
    setTimeout(() => {
      goalTimers.delete(sessionId);
      const m2 = loadMeta();
      const g2 = m2[sessionId]?.goal;
      if (!g2 || g2.status !== "active") return;
      try {
        sseSend({ type: "goal/round", sessionId, round: g2.rounds + 1, max: g2.maxRounds, spent: g2.spent });
        const text = goalContinuePrompt(g2);
        if ((g2.notes || []).length) {
          // 中途补充只带一次
          g2.notes = [];
          m2[sessionId] = { ...m2[sessionId], goal: g2 };
          saveMeta(m2);
          sseSend({ type: "goal/update", sessionId, goal: { ...g2, running: true } });
        }
        runForSession({ cwd: g2.cwd, sessionId, text, permissionMode: g2.permissionMode || "auto", model: g2.model });
      } catch (e) {
        const m3 = loadMeta();
        const g3 = m3[sessionId]?.goal;
        if (g3) {
          g3.status = "stopped";
          g3.reason = `拉起下一轮失败：${e.message}`;
          m3[sessionId].goal = g3;
          saveMeta(m3);
          sseSend({ type: "goal/update", sessionId, goal: g3 });
        }
      }
    }, GOAL_ROUND_DELAY)
  );
}

const GOAL_ROUND_DELAY = 2500;

async function startGoal({ sessionId, cwd, objective, maxRounds, costLimit, permissionMode, model, planText }) {
  const cost = await sessionCostOf(sessionId, cwd);
  const meta = loadMeta();
  const g = {
    objective: String(objective || "").trim(),
    planText: String(planText || "").trim(),
    status: "active",
    cwd,
    model: model || null,
    permissionMode: permissionMode || "auto",
    rounds: 0,
    maxRounds: Math.min(50, Math.max(0, Number(maxRounds) || 0)),
    costLimit: Math.min(100, Math.max(0, Number(costLimit) || 0)),
    startCost: cost.cost,
    spent: 0,
    idleRounds: 0,
    notes: [],
    startedAt: Date.now(),
    updatedAt: Date.now(),
    reason: "",
  };
  meta[sessionId] = { ...(meta[sessionId] || {}), goal: g, goalDraft: null };
  saveMeta(meta);
  sseSend({ type: "goal/update", sessionId, goal: { ...g, running: true } });
  runForSession({ cwd, sessionId, text: goalStartPrompt(g), permissionMode: g.permissionMode, model: g.model });
  return g;
}

/** 把「哪些会话正在跑」直接推给前端，列表徽标不用等轮询/刷新 */
function broadcastActive() {
  try {
    sseSend({ type: "app/active", ids: [...runners.values()].filter((r) => r.turnActive !== false).map((r) => r.sessionId) });
  } catch { /* ignore */ }
}

/** 每轮结束后的统一钩子：计划收集 + 目标推进 */
function afterTurn(r) {
  setTimeout(broadcastActive, 0); // 等 turnActive 落定再推
  try {
    const said = String(r.textBuf || "").trim();
    if (said.length >= 20) {
      const facts = Memory.extractFacts(said);
      if (facts.length) Memory.addFacts(r.cwd, facts, r.sessionId);
      Memory.addProgress(r.cwd, r.sessionId, said.slice(0, 300));
    }
  } catch (e) {
    console.error("[memory] 记录失败", e?.message || e);
  }
  try {
    if (r.isPlan && r.textBuf.trim()) {
      const text = r.textBuf.trim();
      const meta = loadMeta();
      const prev = meta[r.sessionId] || {};
      const isGoalPlan = r.planKind === "goal" || !!prev.goalDraft;
      const draft = r.goalDraft || prev.goalDraft || null;
      const plan = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        text,
        status: "proposed",
        ts: Date.now(),
        kind: isGoalPlan ? "goal" : "plan",
      };
      if (isGoalPlan && draft) {
        plan.objective = draft.objective || "";
        plan.maxRounds = draft.maxRounds ?? 0;
        plan.costLimit = draft.costLimit ?? 0;
        plan.model = draft.model || null;
      }
      r.planKind = null;
      r.goalDraft = null;
      const plans = [...(prev.plans || []), plan].slice(-20);
      meta[r.sessionId] = { ...prev, plan, plans, cwd: r.cwd };
      saveMeta(meta);
      sseSend({ type: "app/plan", sessionId: r.sessionId, plan });
    }
  } catch { /* ignore */ }

  if (!r.interrupted) {
    goalTick(r.sessionId, r).catch((e) => sseSend({ type: "goal/error", sessionId: r.sessionId, message: String(e?.message || e) }));
  }
}

/* ================================================================ 备份 / 还原 */

const BACKUP_DIR = path.join(APP_HOME, "backups");
const TAR = IS_WIN ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
const HAS_ZIP = IS_WIN ? false : !!which("zip");
const BACKUP_EXT = IS_WIN || HAS_ZIP ? ".zip" : ".tar.gz";
const BACKUP_EXCLUDES = ["shell-snapshots", "statsig", "todos", ".DS_Store"];

function backupList() {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    return fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.endsWith(".zip") || f.endsWith(".tar.gz"))
      .map((f) => {
        const st = fs.statSync(path.join(BACKUP_DIR, f));
        return { file: f, size: st.size, createdAt: st.mtimeMs };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function runTar(args, timeoutMs = 300000, bin = TAR, cwd = undefined) {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, maxBuffer: 4 << 20, windowsHide: true, timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ""), stderr: String(stderr || ""), error: err ? String(err.message) : "" });
    });
  });
}

async function makeBackup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const name = `claude-${stamp()}${BACKUP_EXT}`;
  const out = path.join(BACKUP_DIR, name);
  // 统一用「cwd = home + 相对输出名」，避免不同 tar 实现把 C:\ 当远程主机
  const relOut = path.relative(os.homedir(), out) || name;
  let r;
  if (IS_WIN) {
    // Windows 自带 bsdtar：-a 按扩展名自动选 zip
    const excludes = BACKUP_EXCLUDES.flatMap((e) => ["--exclude", `.claude/${e}`]);
    r = await runTar(["-a", "-c", "-f", relOut, ...excludes, ".claude"], 300000, TAR, os.homedir());
  } else if (HAS_ZIP) {
    // Linux 有 zip 就用 zip
    const excludes = BACKUP_EXCLUDES.flatMap((e) => ["-x", `.claude/${e}/*`]);
    r = await runTar(["-r", "-q", relOut, ".claude", ...excludes], 300000, "zip", os.homedir());
  } else {
    // 退化成 tar.gz（GNU tar 造不了 zip）
    const excludes = BACKUP_EXCLUDES.flatMap((e) => [`--exclude=.claude/${e}`]);
    r = await runTar(["-czf", relOut, ...excludes, ".claude"], 300000, "tar", os.homedir());
  }
  if (!r.ok || !fs.existsSync(out)) return { error: `打包失败：${r.stderr.slice(0, 300) || r.error}` };
  const st = fs.statSync(out);
  let count = 0;
  try {
    for (const d of fs.readdirSync(PROJECTS_DIR)) {
      try { count += fs.readdirSync(path.join(PROJECTS_DIR, d)).filter((f) => f.endsWith(".jsonl")).length; } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  const entry = { file: name, size: st.size, createdAt: st.mtimeMs, sessions: count, version: 1 };
  fs.writeFileSync(path.join(BACKUP_DIR, name + ".json"), JSON.stringify(entry, null, 2), "utf8");
  return entry;
}

async function restoreBackup(file) {
  const src = path.join(BACKUP_DIR, path.basename(file));
  if (!fs.existsSync(src)) return { error: "备份文件不存在" };

  // 先把正在跑的会话进程停掉，避免解包时被写入
  const running = [...runners.values()];
  for (const r of running) {
    try { r.kill(); } catch { /* ignore */ }
  }
  for (const id of [...goalTimers.keys()]) stopGoalTimer(id);
  if (running.length) await new Promise((r) => setTimeout(r, 600));

  // 还原前先给现状留一份
  const safety = await makeBackup();
  if (safety.error) return { error: `还原前的保护性备份失败：${safety.error}` };

  const tmp = path.join(os.tmpdir(), `claude-restore-${stamp()}`);
  fs.mkdirSync(tmp, { recursive: true });
  // 先把备份包拷进临时目录，只用文件名解包：不同 tar/unzip 对绝对路径（尤其盘符）解读不一致
  const copy = path.join(tmp, `__backup${src.endsWith(".tar.gz") ? ".tar.gz" : ".zip"}`);
  let r;
  try {
    fs.copyFileSync(src, copy);
  } catch (e) {
    return { error: `复制备份包失败：${e.message}` };
  }
  if (copy.endsWith(".tar.gz")) {
    r = await runTar(["-xzf", path.basename(copy)], 300000, "tar", tmp);
  } else if (IS_WIN) {
    r = await runTar(["-x", "-f", path.basename(copy)], 300000, TAR, tmp);
  } else if (which("unzip")) {
    r = await runTar(["-q", path.basename(copy)], 300000, "unzip", tmp);
  } else {
    r = { ok: false, stderr: "这台机器没有 unzip：`sudo dnf install unzip`（或者用 .tar.gz 的备份）" };
  }
  try { fs.rmSync(copy, { force: true }); } catch { /* ignore */ }
  if (!r.ok) return { error: `解包失败：${r.stderr.slice(0, 300)}` };

  const extracted = path.join(tmp, ".claude");
  if (!fs.existsSync(extracted)) return { error: "备份包里没有 .claude 目录" };

  // 覆盖式拷贝回去
  fs.cpSync(extracted, CLAUDE_HOME, { recursive: true, force: true });

  // 缓存失效
  metaCache.clear();
  try { fs.rmSync(path.join(APP_HOME, "search-index.json"), { force: true }); } catch { /* ignore */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  return { ok: true, restored: file, safety: safety.file };
}


/** 分叉：复制会话文件并重写 sessionId，新会话立即可用（不依赖 CLI 的 fork 事件） */
async function forkByCopy(src) {
  const newId = crypto.randomUUID();
  const dst = path.join(path.dirname(src.file), `${newId}.jsonl`);
  const raw = await fsp.readFile(src.file, "utf8");
  const out = raw
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      try {
        const o = JSON.parse(l);
        if (o.sessionId) o.sessionId = newId;
        return JSON.stringify(o);
      } catch {
        return l;
      }
    })
    .join("\n") + "\n";
  await fsp.writeFile(dst, out, "utf8");
  metaCache.delete(dst);
  return { sessionId: newId, cwd: src.cwd, forkedFrom: src.id, messages: src.messages };
}

setInterval(() => {
  const now = Date.now();
  for (const r of [...runners.values()]) {
    const quiet = now - (r.lastActivity || now);
    // 一轮跑到一半长时间没有输出：先提醒，再兜底掐掉，别让界面永远转圈
    if (r.turnActive !== false && quiet > STALL_KILL_MS) {
      console.error(`[stall] ${String(r.sessionId).slice(0, 8)} 静默 ${Math.round(quiet / 1000)}s，掐掉这一轮`);
      try {
        r.sse?.({ type: "app/stall", sessionId: r.sessionId, quiet, killed: true });
      } catch { /* ignore */ }
      try {
        sseSend({
          type: "claude",
          sessionId: r.sessionId,
          ev: { type: "result", subtype: "error", is_error: true, result: "这一轮太久没有任何输出，已自动中断（进程可能卡死）。可以再发一次重试。", error: "stalled", usage: {} },
        });
      } catch { /* ignore */ }
      r.turnActive = false;
      try { r.kill(); } catch { /* ignore */ }
      runners.delete(r.sessionId);
    } else if (r.turnActive !== false && quiet > STALL_WARN_MS && !r.stallWarned) {
      r.stallWarned = true;
      try { r.sse?.({ type: "app/stall", sessionId: r.sessionId, quiet, killed: false }); } catch { /* ignore */ }
    } else if (r.turnActive === false) {
      r.stallWarned = false;
      if (quiet > IDLE_KILL_MS) r.kill();
    }
  }
}, 30 * 1000).unref?.();

// ---------------------------------------------------------------- http helpers
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  const head = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  // 会话 JSON 动辄 1~2 MB，gzip 之后能小一个数量级，切会话快很多
  const enc = String(res.req?.headers?.["accept-encoding"] || "");
  if (body.length > 4096 && /\bgzip\b/.test(enc)) {
    const gz = zlib.gzipSync(Buffer.from(body, "utf8"), { level: 6 });
    head["Content-Encoding"] = "gzip";
    head["Vary"] = "Accept-Encoding";
    res.writeHead(code, head);
    res.end(gz);
    return;
  }
  res.writeHead(code, head);
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return {}; }
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".json": "application/json; charset=utf-8" };

async function serveStatic(res, urlPath) {
  const rel = urlPath === "/" ? "/index.html" : urlPath;
  const file = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^([\\/])+/, ""));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end("forbidden"); return; }
  try {
    const data = await fsp.readFile(file);
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(data);
  } catch {
    res.writeHead(404); res.end("not found");
  }
}

// ---------------------------------------------------------------- 手机访问（局域网 + token）
const LAN_FILE = path.join(APP_HOME, "lan.json");
let lanState = (() => {
  try {
    const j = JSON.parse(fs.readFileSync(LAN_FILE, "utf8"));
    return { token: j.token || "", enabled: !!j.enabled, port: j.port || PORT + 1 };
  } catch {
    return { token: "", enabled: false, port: PORT + 1 };
  }
})();
let lanServer = null;
let lanPort = 0;

function saveLanState() {
  try {
    fs.mkdirSync(APP_HOME, { recursive: true });
    fs.writeFileSync(LAN_FILE, JSON.stringify(lanState), "utf8");
  } catch { /* ignore */ }
}

function newToken() {
  return crypto.randomBytes(16).toString("hex");
}

const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function lanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) {
      if (n.family === "IPv4" && !n.internal) return n.address;
    }
  }
  return "127.0.0.1";
}

function isPrivateIp(ip) {
  const a = String(ip || "").replace(/^::ffff:/, "");
  if (a === "::1" || a === "127.0.0.1" || a.startsWith("127.")) return true;
  if (a.startsWith("fe80:") || a.startsWith("fc") || a.startsWith("fd")) return true;
  const m = a.match(/^(\d+)\.(\d+)\./);
  if (!m) return false;
  const [x, y] = [Number(m[1]), Number(m[2])];
  if (x === 10) return true;
  if (x === 192 && y === 168) return true;
  if (x === 172 && y >= 16 && y <= 31) return true;
  return false;
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** 局域网请求的鉴权：cookie 或 ?token= 都行；只允许内网 IP */
function lanAllowed(req, url) {
  if (!isPrivateIp(req.socket.remoteAddress)) return false;
  if (!lanState.token) return false;
  const fromQuery = url.searchParams.get("token");
  const fromCookie = parseCookies(req)["ccg_lan"];
  return fromQuery === lanState.token || fromCookie === lanState.token;
}

async function startLan() {
  if (lanServer) return { ok: true, port: lanPort };
  if (!lanState.token) { lanState.token = newToken(); saveLanState(); }

  for (let attempt = 0; attempt < 5; attempt++) {
    const port = (lanState.port || PORT + 1) + attempt;
    try {
      const srv = http.createServer((req, res) => handleRequest(req, res, { lan: true }));
      await new Promise((resolve, reject) => {
        srv.once("error", reject);
        srv.listen(port, "0.0.0.0", resolve);
      });
      lanServer = srv;
      lanPort = port;
      lanState.port = port;
      lanState.enabled = true;
      saveLanState();
      console.log(`手机访问  →  http://${lanIp()}:${lanPort}/?token=${lanState.token}`);
      return { ok: true, port: lanPort };
    } catch (e) {
      if (e.code !== "EADDRINUSE") return { error: String(e.message || e) };
    }
  }
  return { error: "端口都被占用了，试试改 PORT 环境变量" };
}

function stopLan() {
  if (lanServer) {
    try { lanServer.close(); } catch { /* ignore */ }
    lanServer = null;
    lanPort = 0;
  }
  lanState.enabled = false;
  saveLanState();
  return { ok: true };
}

// ---------------------------------------------------------------- 公网隧道
const TUNNEL_DIR = path.join(APP_HOME, "bin");
// Linux 上如果已经用包管理器装了 cloudflared，就直接用它
const CLOUDFLARED = IS_WIN
  ? path.join(TUNNEL_DIR, "cloudflared.exe")
  : (which("cloudflared") || path.join(TUNNEL_DIR, "cloudflared"));
const CLOUDFLARED_URL = IS_WIN
  ? "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
  : `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${process.arch === "arm64" ? "arm64" : "amd64"}`;

let tunnelProc = null;
let tunnelState = { running: false, url: "", kind: "", since: 0, error: "", downloading: false };

function tunnelInfo() {
  return {
    ...tunnelState,
    port: lanPort || lanState.port,
    hasBinary: fs.existsSync(CLOUDFLARED),
    // 公网地址只在关闭了内网限制时才有意义：这里依旧靠令牌保护
    note: "走 Cloudflare 快速隧道：地址每次重启都会变，不注册账号；流量经过 Cloudflare。访问仍需令牌。",
  };
}

function sseTunnel() {
  const info = tunnelInfo();
  sseSend({ type: "tunnel/update", tunnel: info });
  return info;
}

function downloadCloudflared() {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(TUNNEL_DIR, { recursive: true });
    const tmp = CLOUDFLARED + ".part";
    const go = (url, redirects = 0) => {
      if (redirects > 5) return reject(new Error("下载重定向太多"));
      https
        .get(url, { headers: { "User-Agent": "claude-gui" } }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            return go(res.headers.location, redirects + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`下载失败 HTTP ${res.statusCode}`));
          }
          const out = fs.createWriteStream(tmp);
          res.pipe(out);
          out.on("finish", () => {
            out.close(() => {
              try {
                fs.renameSync(tmp, CLOUDFLARED);
                if (!IS_WIN) fs.chmodSync(CLOUDFLARED, 0o755);
                resolve(CLOUDFLARED);
              } catch (e) {
                reject(e);
              }
            });
          });
          out.on("error", reject);
        })
        .on("error", reject);
    };
    go(CLOUDFLARED_URL);
  });
}

async function startTunnel({ kind = "cloudflare", cmd = "" } = {}) {
  if (tunnelProc) stopTunnel();
  if (!lanServer) {
    const r = await startLan();
    if (!r?.ok) throw new Error(r?.error || "先开启手机访问（局域网监听）");
  }
  const port = lanPort || lanState.port;
  tunnelState = { running: false, url: "", kind, since: 0, error: "", downloading: kind === "cloudflare" && !fs.existsSync(CLOUDFLARED) };

  let args;
  let file;
  if (kind === "custom") {
    const tpl = String(cmd || "").trim();
    if (!tpl) throw new Error("自定义隧道命令不能为空，用 {port} 代表本地端口");
    file = tpl.replace(/\{port\}/g, String(port));
    args = null;
  } else {
    if (!fs.existsSync(CLOUDFLARED)) {
      sseTunnel();
      await downloadCloudflared();
    }
    file = CLOUDFLARED;
    args = ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`];
  }

  tunnelState.downloading = false;
  tunnelProc = args
    ? spawn(file, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    : spawn(file, [], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], shell: true });

  const onChunk = (buf) => {
    const text = String(buf);
    // cloudflare 的输出里有官网/条款链接，只认 trycloudflare 域名
    const m =
      kind === "custom"
        ? text.match(/https?:\/\/[^\s"'<>|)]+/i)
        : text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (m && !tunnelState.url) {
      tunnelState.url = m[0];
      tunnelState.running = true;
      tunnelState.since = Date.now();
      sseTunnel();
    }
    if (/error|failed/i.test(text) && !tunnelState.url) tunnelState.error = text.trim().slice(0, 300);
  };
  tunnelProc.stdout.on("data", onChunk);
  tunnelProc.stderr.on("data", onChunk);
  tunnelProc.on("error", (e) => {
    tunnelState.error = e.message;
    tunnelState.running = false;
    sseTunnel();
  });
  tunnelProc.on("close", () => {
    tunnelProc = null;
    tunnelState.running = false;
    tunnelState.url = "";
    sseTunnel();
  });

  // 等最多 30 秒拿到地址
  for (let i = 0; i < 60; i++) {
    if (tunnelState.url || tunnelState.error) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!tunnelState.url) throw new Error(tunnelState.error || "隧道没返回地址（可能需要代理/网络受限）");
  tunnelState.running = true;
  return sseTunnel();
}

function stopTunnel() {
  if (tunnelProc) {
    try {
      if (process.platform === "win32") execFile("taskkill", ["/pid", String(tunnelProc.pid), "/T", "/F"], () => {});
      else tunnelProc.kill();
    } catch { /* ignore */ }
    tunnelProc = null;
  }
  tunnelState = { ...tunnelState, running: false, url: "", since: 0, downloading: false };
  return sseTunnel();
}

function lanInfo() {
  const ip = lanIp();
  const url = lanPort ? `http://${ip}:${lanPort}/?token=${lanState.token}` : "";
  return {
    enabled: !!lanServer,
    port: lanPort || lanState.port,
    ip,
    url,
    token: lanState.token,
    firewall: IS_WIN
      ? "Windows 防火墙默认会拦外部访问；点「放行防火墙」会弹一次 UAC"
      : "Linux 上点「放行防火墙」会给出 firewalld / ufw 的命令，需自己 sudo 执行",
  };
}

// ---------------------------------------------------------------- server
const server = http.createServer((req, res) => handleRequest(req, res, {}));

async function handleRequest(req, res, opts = {}) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  // 局域网来的请求先验 token
  if (opts.lan && !lanAllowed(req, url)) {
    res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(`<!doctype html><meta charset="utf-8"><title>需要访问令牌</title>
      <body style="font:14px system-ui;background:#111;color:#ddd;padding:40px">
      <h2>需要访问令牌</h2>
      <p>请在电脑上打开「手机」面板，用带 token 的链接访问（token 不对或已更换）。</p>
      <p style="color:#888">当前 IP：${escHtml(req.socket.remoteAddress)}</p></body>`);
  }
  if (opts.lan) {
    const q = url.searchParams.get("token");
    if (q && q === lanState.token && parseCookies(req)["ccg_lan"] !== q) {
      // 首次带 token 访问：种 cookie，之后 fetch / SSE 都自动带上
      res.setHeader("Set-Cookie", `ccg_lan=${q}; Path=/; Max-Age=2592000; SameSite=Lax`);
    }
  }

  try {
    if (p === "/api/health") {
      return json(res, 200, { ok: true, claudeBin: CLAUDE_BIN, codexBin: Codex.BIN, codexAvailable: !!Codex.BIN, engines: ["claude", ...(Codex.BIN ? ["codex"] : [])], version: process.version, home: os.homedir(), platform: process.platform });
    }

    if (p === "/api/handoff" && req.method === "POST") {
      const body = await readBody(req);
      const to = body.to === "codex" ? "codex" : "claude";
      try {
        const r = await buildHandoff(body.sessionId, to);
        return json(res, 200, { ok: true, ...r });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }
    if (p === "/api/engines") {
      const cfg = Codex.readConfig();
      return json(res, 200, {
        claude: { id: "claude", label: "Claude", bin: CLAUDE_BIN, available: !!CLAUDE_BIN },
        codex: { id: "codex", label: "Codex", bin: Codex.BIN, available: !!Codex.BIN, model: cfg.model, contextWindow: cfg.contextWindow, sandboxMode: cfg.sandboxMode, approvalPolicy: cfg.approvalPolicy },
      });
    }

    if (p === "/api/sessions") {
      const hidden = url.searchParams.get("hidden") === "1";
      let sessions = await listSessions(hidden);
      sessions = sessions.map((s) => ({ ...s, engine: s.engine || "claude" }));
      if (!hidden) {
        try {
          const more = await Codex.listSessions();
          const activeCodex = new Set([...runners.keys()]);
          sessions = sessions.concat(more.map((s) => ({ ...s, engine: "codex", pinned: false, archived: false, deleted: false, active: activeCodex.has(s.id) })));
          sessions.sort((a, b) => (b.lastTs || "").localeCompare(a.lastTs || ""));
        } catch (e) { console.error("[codex] listSessions", e.message); }
      }
      if (hidden) sessions = sessions.filter((s) => s.deleted || s.archived);
      const active = new Set([...runners.values()].filter((r) => r.turnActive !== false).map((r) => r.sessionId));
      return json(res, 200, { sessions, active: [...active] });
    }

    if (p === "/api/session") {
      const id = url.searchParams.get("id");
      const engine = url.searchParams.get("engine");
      if (engine === "codex") {
        try {
          const d = await Codex.readSession(id);
          d.items = trimItems(d.items || []);
          return json(res, 200, d);
        } catch {
          // 刚发出去、rollout 还没落盘的这一小段：进程在跑就先给个空壳，别 404
          const live = runners.get(id) || runners.get(rekeyFrom.get(id));
          if (live) return json(res, 200, { sessionId: live.sessionId, cwd: live.cwd, engine: "codex", items: [], running: true });
          return json(res, 404, { error: "session not found" });
        }
      }
      const data = await loadTranscript(id);
      if (data) {
        // 缓存里是原始 items，这里克隆一份再瘦身，别把缓存改坏
        const items = structC(data.items || []);
        trimItems(items);
        deferImages(items, id);
        return json(res, 200, { ...data, items });
      }
      try { return json(res, 200, await Codex.readSession(id)); } catch { /* 不是 codex 的也没关系 */ }
      // 同理：会话刚开跑、jsonl 还没写出来，但进程活着
      const live = runners.get(id) || runners.get(rekeyFrom.get(id));
      if (live) return json(res, 200, { sessionId: live.sessionId, cwd: live.cwd, engine: live.engine || "claude", items: [], running: true });
      return json(res, 404, { error: "session not found" });
    }

    if (p === "/api/session-image") {
      const id = url.searchParams.get("id");
      const n = Number(url.searchParams.get("n") || 0);
      const im = await sessionImage(id, n);
      if (!im?.data) { res.writeHead(404); res.end("not found"); return; }
      const buf = Buffer.from(String(im.data), "base64");
      res.writeHead(200, {
        "Content-Type": im.mediaType || "image/png",
        "Cache-Control": "public, max-age=31536000, immutable",
        "Content-Length": buf.length,
      });
      res.end(buf);
      return;
    }

    if (p === "/api/session-health") {
      return json(res, 200, await sessionHealth(url.searchParams.get("id")));
    }

    if (p === "/api/session-repair" && req.method === "POST") {
      const body = await readBody(req);
      return json(res, 200, await repairSession(body.id));
    }

    if (p === "/api/ocr" && req.method === "POST") {
      const body = await readBody(req);
      if (!body.path) return json(res, 400, { error: "path required" });
      return json(res, 200, await ocrImage(body.path));
    }

    if (p === "/api/lan") {
      return json(res, 200, lanInfo());
    }

    if (p === "/api/tunnel" && req.method === "GET") {
      return json(res, 200, { tunnel: tunnelInfo() });
    }

    if (p === "/api/tunnel" && req.method === "POST") {
      const body = await readBody(req);
      if (body.action === "stop") {
        return json(res, 200, { ok: true, tunnel: stopTunnel() });
      }
      try {
        const info = await startTunnel({ kind: body.kind || "cloudflare", cmd: body.cmd });
        return json(res, 200, { ok: true, tunnel: info });
      } catch (e) {
        tunnelState.error = e.message;
        tunnelState.downloading = false;
        return json(res, 500, { error: e.message, tunnel: sseTunnel() });
      }
    }

    if (p === "/api/lan-toggle" && req.method === "POST") {
      const body = await readBody(req);
      const r = body.enabled ? await startLan() : stopLan();
      return json(res, 200, { ...r, ...lanInfo() });
    }

    if (p === "/api/lan-rotate" && req.method === "POST") {
      lanState.token = newToken();
      saveLanState();
      return json(res, 200, lanInfo());
    }

    if (p === "/api/lan-firewall" && req.method === "POST") {
      const port = lanPort || lanState.port;
      if (!IS_WIN) {
        // Linux 上各发行版工具不同，直接给命令，不偷偷提权
        const cmd = which("firewall-cmd")
          ? `sudo firewall-cmd --add-port=${port}/tcp --permanent && sudo firewall-cmd --reload`
          : which("ufw")
            ? `sudo ufw allow ${port}/tcp`
            : `（没检测到 firewalld/ufw）开放 TCP ${port}`;
        return json(res, 200, { manual: true, message: `Linux 上请手动执行：${cmd}`, cmd });
      }
      // 需要管理员：弹一次 UAC，给 node 放行专用端口
      const cmd = `netsh advfirewall firewall add rule name="claude-gui LAN ${port}" dir=in action=allow protocol=TCP localport=${port} profile=private`;
      try {
        const child = spawn("powershell.exe", ["-NoProfile", "-Command", `Start-Process cmd -ArgumentList '/c ${cmd}' -Verb RunAs -WindowStyle Hidden`], { windowsHide: true, stdio: "ignore", detached: true });
        child.unref();
        return json(res, 200, { ok: true, message: `已请求放行 TCP ${port}（如果弹出 UAC 请允许）` });
      } catch (e) {
        return json(res, 200, { error: `放行失败：${e.message}；可手动执行：${cmd}` });
      }
    }

    if (p === "/api/pick-folder" && req.method === "POST") {
      const body = await readBody(req);
      const init = body.initial && fs.existsSync(body.initial) ? body.initial : os.homedir();
      const result = await pickFolder(init);
      return json(res, 200, result);
    }

    if (p === "/api/memory" && req.method === "GET") {
      const dir = expandHome(url.searchParams.get("dir"));
      if (!dir) return json(res, 400, { error: "dir required" });
      const f = path.join(dir, url.searchParams.get("file") === "AGENTS.md" ? "AGENTS.md" : "CLAUDE.md");
      try {
        return json(res, 200, { path: f, exists: true, content: await fsp.readFile(f, "utf8") });
      } catch {
        return json(res, 200, { path: f, exists: false, content: "" });
      }
    }

    if (p === "/api/memory" && req.method === "POST") {
      const body = await readBody(req);
      if (!body.dir) return json(res, 400, { error: "dir required" });
      const dir = expandHome(body.dir);
      const f = path.join(dir, body.file === "AGENTS.md" ? "AGENTS.md" : "CLAUDE.md");
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(f, body.content ?? "", "utf8");
      return json(res, 200, { ok: true, path: f });
    }

    if (p === "/api/tree") {
      const dir = url.searchParams.get("dir") || "";
      if (!dir) return json(res, 400, { error: "dir required" });
      return json(res, 200, await listTree(dir, url.searchParams.get("rel") || ""));
    }

    if (p === "/api/git") {
      const dir = url.searchParams.get("dir") || "";
      if (!dir) return json(res, 400, { error: "dir required" });
      return json(res, 200, await gitInfo(dir));
    }

    if (p === "/api/git-diff") {
      const dir = url.searchParams.get("dir") || "";
      const file = url.searchParams.get("file") || "";
      if (!dir || !file) return json(res, 400, { error: "dir/file required" });
      const r = await runGit(["diff", "--", file], dir);
      const staged = await runGit(["diff", "--cached", "--", file], dir);
      return json(res, 200, { diff: (staged.out + r.out).trim(), path: file });
    }

    if (p === "/api/context") {
      const id = url.searchParams.get("id");
      if (!id) return json(res, 400, { error: "id required" });
      return json(res, 200, await sessionContext(id));
    }

    if (p === "/api/search") {
      const q = url.searchParams.get("q") || "";
      if (q.trim().length < 2) return json(res, 400, { error: "关键词至少 2 个字符" });
      return json(res, 200, await searchAll(q.trim()));
    }

    if (p === "/api/usage") {
      return json(res, 200, await usageStats());
    }

    if (p === "/api/changes") {
      const id = url.searchParams.get("id");
      if (!id) return json(res, 400, { error: "id required" });
      const data = await buildChanges(id);
      if (!data) return json(res, 404, { error: "session not found" });
      return json(res, 200, data);
    }

    if (p === "/api/revert" && req.method === "POST") {
      const body = await readBody(req);
      if (!body.sessionId || !body.toolUseId) return json(res, 400, { error: "sessionId/toolUseId required" });
      return json(res, 200, revertSnapshot(body.sessionId, body.toolUseId));
    }

    if (p === "/api/session-meta" && req.method === "POST") {
      const body = await readBody(req);
      if (!body.id) return json(res, 400, { error: "id required" });
      const store = loadMeta();
      const cur = store[body.id] || {};
      for (const k of ["title", "pinned", "archived", "deleted"]) {
        if (k in body) {
          if (body[k] === null || body[k] === "") delete cur[k];
          else cur[k] = body[k];
        }
      }
      if (Object.keys(cur).length) store[body.id] = cur;
      else delete store[body.id];
      saveMeta(store);
      return json(res, 200, { ok: true, meta: cur });
    }

    // 真删：把 jsonl 从磁盘上删掉（归档才是「只是收起来」）
    if (p === "/api/session-delete" && req.method === "POST") {
      const body = await readBody(req);
      const id = String(body.id || "").trim();
      if (!id) return json(res, 400, { error: "id required" });
      const store = loadMeta();
      const cwd = store[id]?.cwd || "";
      let file = cwd ? sessionFileFor(cwd, id) : "";
      if (!file || !fs.existsSync(file)) {
        try {
          for (const d of fs.readdirSync(PROJECTS_DIR)) {
            const f = path.join(PROJECTS_DIR, d, `${id}.jsonl`);
            if (fs.existsSync(f)) { file = f; break; }
          }
        } catch { /* ignore */ }
      }
      let removed = false;
      let size = 0;
      if (file && fs.existsSync(file)) {
        size = fs.statSync(file).size;
        fs.rmSync(file, { force: true });
        removed = true;
      }
      if (!removed) {
        // 可能是 codex 的会话（rollout-*.jsonl）
        try {
          const cf = await Codex.fileFor(id);
          if (cf) { size = fs.statSync(cf).size; await Codex.deleteSession(id); removed = true; }
        } catch { /* ignore */ }
      }
      const r = runners.get(id);
      if (r) r.kill();
      delete store[id];
      saveMeta(store);
      sseSend({ type: "app/sessions" });
      return json(res, 200, { ok: true, removed, size });
    }

    if (p === "/api/fork-at" && req.method === "POST") {
      const body = await readBody(req);
      const sessions = await listSessions(true);
      const src = sessions.find((x) => x.id === body.sessionId);
      if (!src) return json(res, 404, { error: "session not found" });
      return json(res, 200, await forkAt(src, Number(body.beforeUserIndex) || 0));
    }

    if (p === "/api/file") {
      const f = url.searchParams.get("path");
      if (!f) return json(res, 400, { error: "path required" });
      const r = readFileForPreview(f, url.searchParams.get("cwd") || "");
      return json(res, r.error && !r.kind ? 404 : 200, r);
    }

    if (p === "/api/find-file") {
      const dir = url.searchParams.get("dir");
      const name = url.searchParams.get("name");
      if (!dir || !name) return json(res, 400, { error: "dir and name required" });
      return json(res, 200, findFilesByName(dir, name));
    }

    if (p === "/api/open" && req.method === "POST") {
      const body = await readBody(req);
      if (!body.path) return json(res, 400, { error: "path required" });
      return json(res, 200, openWithSystem(body.path, body.mode));
    }

    if (p === "/api/fork" && req.method === "POST") {
      const body = await readBody(req);
      const sessions = await listSessions(true);
      const src = sessions.find((x) => x.id === body.sessionId);
      if (!src) return json(res, 404, { error: "session not found" });
      return json(res, 200, await forkByCopy(src));
    }

    if (p === "/api/send" && req.method === "POST") {
      const body = await readBody(req);
      let { cwd, text, model, permissionMode, fork, images } = body;
      cwd = expandHome(cwd);
      const sessionId = body.sessionId;
      // 会话一旦存在，用哪个 CLI 由会话自己决定：打开旧会话绝不会被换成另一个引擎
      let engine = body.engine === "codex" ? "codex" : "claude";
      if (sessionId) {
        if (await Codex.fileFor(sessionId)) engine = "codex";
        else if (fs.existsSync(sessionFileFor(cwd, sessionId))) engine = "claude";
      }
      // Claude 单条消息最多 20 张图（API 上限），多出来的直接说明白，别静默吞掉
      const MAX_IMAGES = 20;
      const imgs = Array.isArray(images) ? images.slice(0, MAX_IMAGES) : [];
      const imagesDropped = Array.isArray(images) ? Math.max(0, images.length - MAX_IMAGES) : 0;

      // 插话：这条不回新回合，直接塞进正在跑的那个进程
      if (body.interject) {
        const live = sessionId && runners.get(sessionId);
        if (!live || !live.turnActive) return json(res, 409, { error: "当前没有在跑的回合，直接发送即可" });
        // codex 是 `codex exec` 一次性执行：stdin 不是消息流，插不进去
        if (typeof live.interject !== "function") {
          return json(res, 409, { error: "Codex 不支持中途插话（每条消息一个进程，跑完才收下一条）。这条会排在下一轮发送。" });
        }
        try {
          live.interject(text || "", imgs);
        } catch (e) {
          return json(res, 500, { error: e.message });
        }
        return json(res, 200, { ok: true, sessionId, interjected: true });
      }
      if ((!text || !text.trim()) && !imgs.length) return json(res, 400, { error: "text required" });

      // 目标模式讨论阶段：强制 plan 档（只出计划不动文件），首轮加一段引导
      const gmeta = sessionId ? loadMeta()[sessionId] : null;
      const draft = gmeta?.goalDraft;
      if (draft && (body.goalArmed || draft.kicked)) {
        permissionMode = "plan";
        const first = !draft.kicked;
        if (first) {
          const m = loadMeta();
          m[sessionId] = { ...(m[sessionId] || {}), goalDraft: { ...draft, kicked: true } };
          saveMeta(m);
        }
        text = (first ? goalDiscussKickoff(draft.objective) + "\n\n" : "") + (text || "");
      }

      let runner;
      if (sessionId && runners.has(sessionId)) {
        runner = runners.get(sessionId);
        if (permissionMode && runner.permissionMode !== permissionMode) {
          // 切换权限档位需要重开进程（plan → auto 等）
          const oldId = runner.sessionId;
          runner.kill();
          runners.delete(oldId); // 别让 getRunner 又把这个已关闭的拿回来
          runner = getRunner({ sessionId, cwd, model, permissionMode, resume: true, fork: false, engine: runner.engine || "claude" });
          if (!(await safeSend(runner, text || "", imgs))) {
            runners.delete(runner.sessionId);
            runner = getRunner({ sessionId: runner.sessionId, cwd, model, permissionMode, resume: true, fork: false, engine });
            await safeSend(runner, text || "", imgs);
          }
          return json(res, 200, { ok: true, sessionId: runner.sessionId, imagesDropped });
        }
        if (!(await safeSend(runner, text || "", imgs))) {
          // 进程已经死了（codex 每轮一个进程，或者被 idle 杀掉）：换一个新的重发
          console.error(`[send] ${String(sessionId).slice(0, 8)} 进程不可用，重开进程`);
          const oldId = runner.sessionId;
          runners.delete(oldId);
          const resume2 = engine === "codex" ? !!(await Codex.fileFor(oldId)) : fs.existsSync(sessionFileFor(cwd, oldId));
          runner = getRunner({ sessionId: oldId, cwd, model, permissionMode, resume: resume2, fork: false, engine });
          await safeSend(runner, text || "", imgs);
        }
      } else {
        if (!cwd) return json(res, 400, { error: "cwd required for new session" });
        const id = sessionId || crypto.randomUUID();
        // 只有 jsonl 真存在才 --resume，否则新会话用 --session-id 起
        const resume = engine === "codex"
          ? !!sessionId && !!(await Codex.fileFor(sessionId))
          : !!sessionId && fs.existsSync(sessionFileFor(cwd, sessionId));
        runner = getRunner({ sessionId: id, cwd, model, permissionMode, resume, fork: !!fork, engine });
        // 新会话：把同目录攒下的项目记忆拼在这条前面（两个引擎共用同一份）
        let first = text || "";
        if (!resume) {
          try { first = Memory.wrapForPrompt(cwd, first); } catch (e) { console.error("[memory]", e?.message || e); }
        }
        await safeSend(runner, first, imgs);
      }
      return json(res, 200, { ok: true, sessionId: runner.sessionId, imagesDropped });
    }

    // ------------------------------------------------ 计划模式
    if (p === "/api/plan" && req.method === "GET") {
      const id = url.searchParams.get("id");
      const meta = loadMeta();
      return json(res, 200, { plan: meta[id]?.plan || null });
    }

    if (p === "/api/goal-draft" && req.method === "POST") {
      // 对话里的目标模式：进入讨论阶段（真正的推进等用户点「开始推进」）
      const body = await readBody(req);
      const { sessionId, cwd, objective } = body;
      if (!sessionId || !cwd) return json(res, 400, { error: "sessionId 与 cwd 必填" });
      const meta = loadMeta();
      meta[sessionId] = {
        ...(meta[sessionId] || {}),
        cwd,
        goalDraft: { objective: String(objective || "").trim(), cwd, ts: Date.now(), kicked: false },
      };
      saveMeta(meta);
      return json(res, 200, { ok: true });
    }


    if (p === "/api/plan-action" && req.method === "POST") {
      const body = await readBody(req);
      const { id, action } = body;
      if (!id) return json(res, 400, { error: "id required" });
      const meta = loadMeta();
      const cur = meta[id]?.plan;
      if (!cur) return json(res, 400, { error: "没有待批准的计划" });

      if (action === "save") {
        if (typeof body.text === "string" && body.text.trim()) cur.text = body.text.trim();
        meta[id] = { ...meta[id], plan: cur };
        saveMeta(meta);
        return json(res, 200, { ok: true, plan: cur });
      }

      if (action === "reject") {
        cur.status = "rejected";
        cur.decidedAt = Date.now();
        meta[id] = { ...meta[id], plan: cur, goalDraft: null };
        saveMeta(meta);
        sseSend({ type: "app/plan-status", sessionId: id, plan: cur });
        return json(res, 200, { ok: true, plan: cur });
      }

      if (action === "accept") {
        // 只标记接受，不在这里执行（目标模式要单独走 /api/goal）
        if (typeof body.text === "string" && body.text.trim()) cur.text = body.text.trim();
        cur.status = "approved";
        cur.decidedAt = Date.now();
        meta[id] = { ...meta[id], plan: cur };
        saveMeta(meta);
        sseSend({ type: "app/plan-status", sessionId: id, plan: cur });
        return json(res, 200, { ok: true, plan: cur });
      }

      if (action === "approve") {
        const text = (typeof body.text === "string" && body.text.trim()) || cur.text;
        cur.text = text;
        cur.status = "approved";
        cur.decidedAt = Date.now();
        meta[id] = { ...meta[id], plan: cur };
        saveMeta(meta);
        sseSend({ type: "app/plan-status", sessionId: id, plan: cur });
        const cwd = meta[id]?.cwd || body.cwd;
        if (!cwd) return json(res, 400, { error: "缺少工作目录，无法执行" });
        try {
          runForSession({ cwd, sessionId: id, text: planExecutePrompt(text), permissionMode: body.permissionMode || "auto", model: body.model });
        } catch (e) {
          return json(res, 500, { error: `执行计划失败：${e.message}` });
        }
        return json(res, 200, { ok: true, plan: cur, executing: true });
      }

      return json(res, 400, { error: "未知动作" });
    }

    // ------------------------------------------------ 目标模式
    if (p === "/api/goal" && req.method === "GET") {
      return json(res, 200, { goal: goalView(url.searchParams.get("id")) });
    }

    if (p === "/api/goal" && req.method === "POST") {
      const body = await readBody(req);
      const { sessionId, cwd, objective, maxRounds, costLimit, permissionMode, model, planText } = body;
      if (!sessionId || !cwd) return json(res, 400, { error: "sessionId 与 cwd 必填" });
      if (!String(objective || "").trim()) return json(res, 400, { error: "目标不能为空" });
      const g = await startGoal({ sessionId, cwd, objective, maxRounds, costLimit, permissionMode, model, planText });
      return json(res, 200, { ok: true, goal: g });
    }

    if (p === "/api/goal-action" && req.method === "POST") {
      const body = await readBody(req);
      const { sessionId, action } = body;
      const meta = loadMeta();
      const g = meta[sessionId]?.goal;
      if (!g) return json(res, 400, { error: "没有目标" });
      if (action === "pause") {
        g.status = "paused";
        stopGoalTimer(sessionId);
      } else if (action === "resume") {
        g.status = "active";
        g.idleRounds = 0;
        if (g.maxRounds > 0 && g.rounds >= g.maxRounds) g.maxRounds += 10;
        try {
          const text = goalContinuePrompt(g);
          if ((g.notes || []).length) {
            g.notes = [];
            meta[sessionId] = { ...meta[sessionId], goal: g };
            saveMeta(meta);
          }
          runForSession({ cwd: g.cwd, sessionId, text, permissionMode: g.permissionMode || "auto", model: g.model });
        } catch (e) {
          return json(res, 500, { error: e.message });
        }
      } else if (action === "say") {
        // 目标跑着的时候插一句话：默认不打断，下一轮带上；interrupt=true 则立刻打断重开
        const t = String(body.text || "").trim();
        if (!t && !body.interrupt) return json(res, 400, { error: "说点什么" });
        if (t) g.notes = [...(g.notes || []), { text: t.slice(0, 2000), ts: Date.now() }].slice(-10);
        g.updatedAt = Date.now();
        meta[sessionId] = { ...meta[sessionId], goal: g };
        saveMeta(meta);

        if (body.interrupt) {
          const r = runners.get(sessionId);
          const killed = !!(r && !r.closed);
          if (killed) r.kill();
          const text = goalContinuePrompt(g);
          g.notes = [];
          meta[sessionId] = { ...meta[sessionId], goal: g };
          saveMeta(meta);
          sseSend({ type: "goal/update", sessionId, goal: { ...g, running: true } });
          // 杀掉进程后这一轮没有 result，得自己拉起下一轮
          setTimeout(() => {
            try {
              sseSend({ type: "goal/round", sessionId, round: (g.rounds || 0) + 1, max: g.maxRounds, spent: g.spent });
              runForSession({ cwd: g.cwd, sessionId, text, permissionMode: g.permissionMode || "auto", model: g.model });
            } catch (e) {
              const m = loadMeta();
              const gg = m[sessionId]?.goal;
              if (gg) {
                gg.status = "stopped";
                gg.reason = `打断后重开失败：${e.message}`;
                m[sessionId].goal = gg;
                saveMeta(m);
                sseSend({ type: "goal/update", sessionId, goal: gg });
              }
            }
          }, 800);
          return json(res, 200, { ok: true, interrupted: killed, restarted: true, goal: g });
        }

        sseSend({ type: "goal/update", sessionId, goal: { ...g, running: g.status === "active" } });
        const paused = g.status !== "active";
        if (paused && g.status === "paused") {
          return json(res, 200, { ok: true, queued: true, paused: true, goal: g });
        }
        return json(res, 200, { ok: true, queued: true, pending: g.notes.length, goal: g });
      } else if (action === "done") {
        g.status = "done";
        g.reason = g.reason || "手动标记完成";
        stopGoalTimer(sessionId);
      } else if (action === "stop") {
        g.status = "stopped";
        g.reason = g.reason || "手动停止";
        stopGoalTimer(sessionId);
      } else {
        return json(res, 400, { error: "未知动作" });
      }
      g.updatedAt = Date.now();
      meta[sessionId] = { ...meta[sessionId], goal: g };
      saveMeta(meta);
      sseSend({ type: "goal/update", sessionId, goal: { ...g, running: g.status === "active" } });
      return json(res, 200, { ok: true, goal: g });
    }

    // ------------------------------------------------ 备份 / 还原
    if (p === "/api/backups" && req.method === "GET") {
      return json(res, 200, { dir: BACKUP_DIR, backups: backupList(), claudeHome: CLAUDE_HOME });
    }

    if (p === "/api/backup" && req.method === "POST") {
      const r = await makeBackup();
      return json(res, r.error ? 500 : 200, r);
    }

    if (p === "/api/restore" && req.method === "POST") {
      const body = await readBody(req);
      if (!body.file) return json(res, 400, { error: "file required" });
      const r = await restoreBackup(body.file);
      return json(res, r.error ? 500 : 200, r);
    }

    if (p === "/api/interrupt" && req.method === "POST") {
      const body = await readBody(req);
      const r = runners.get(body.sessionId);
      if (r) r.kill();
      // 目标循环 / 批量可能在两次请求之间的空档里（没有 runner 进程），也要停下来
      let stoppedGoal = false;
      if (goalTimers.has(body.sessionId)) {
        stopGoalTimer(body.sessionId);
        stoppedGoal = true;
      }
      const meta = loadMeta();
      const g = meta[body.sessionId]?.goal;
      if (g && g.status === "active") {
        meta[body.sessionId] = { ...meta[body.sessionId], goal: { ...g, status: "paused", pausedAt: Date.now() } };
        saveMeta(meta);
        stoppedGoal = true;
      }
      return json(res, 200, { ok: true, stoppedGoal });
    }

    if (p === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write(": connected\n\n");
      SSE_CLIENTS.add(res);
      const keep = setInterval(() => { try { res.write(": ping\n\n"); } catch { /* ignore */ } }, 20000);
      req.on("close", () => { clearInterval(keep); SSE_CLIENTS.delete(res); });
      return;
    }

    if (p.startsWith("/api/")) return json(res, 404, { error: "unknown endpoint" });

    return serveStatic(res, p);
  } catch (e) {
    return json(res, 500, { error: String(e?.message || e) });
  }
}

server.listen(PORT, HOST, () => {
  console.log(`claude-gui  →  http://${HOST}:${PORT}`);
  console.log(`claude bin  →  ${CLAUDE_BIN || "(未找到)"}`);
  console.log(`sessions    →  ${PROJECTS_DIR}`);
  if (lanState.enabled) startLan().catch((e) => console.error("手机访问启动失败:", e.message));

  // 重启后不偷偷续跑目标：一律转成暂停，由用户点「继续」
  try {
    const store = loadMeta();
    let changed = false;
    for (const m of Object.values(store)) {
      if (m.goal && m.goal.status === "active") {
        m.goal.status = "paused";
        m.goal.reason = "服务重启，已自动暂停（点「继续」恢复）";
        changed = true;
      }
    }
    if (changed) saveMeta(store);
  } catch { /* ignore */ }
});










