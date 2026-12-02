/**
 * Codex 引擎适配器
 *
 * 把 `codex exec --json` 的事件流normalize成 claude 那套事件（type: assistant / user / system / result），
 * 这样前端完全不用改就能渲染；历史会话则读 ~/.codex/sessions 下的 rollout-*.jsonl。
 *
 * 对外的接口刻意和 server.mjs 里的 Claude Runner 保持一致：
 *   start() / send(text, images) / kill()
 *   sessionId / cwd / permissionMode / closed / interrupted / lastResult / textBuf / writeCount
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn, execFileSync } from "node:child_process";

export const id = "codex";
export const label = "Codex";

const IS_WIN = process.platform === "win32";
export const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const SESSIONS_DIR = path.join(CODEX_HOME, "sessions");
const CONFIG_FILE = path.join(CODEX_HOME, "config.toml");

/* ---------------------------------------------------------------- bin */

function which(bin) {
  try {
    const cmd = IS_WIN ? "where" : "which";
    const out = execFileSync(cmd, [bin], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || "";
  } catch {
    return "";
  }
}

export function findBin() {
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN;
  const hit = which(IS_WIN ? "codex.cmd" : "codex") || which("codex");
  if (hit) return hit;
  const home = os.homedir();
  const candidates = IS_WIN
    ? [
        path.join(home, "AppData", "Local", "Programs", "nodejs", "codex.cmd"),
        path.join(home, "AppData", "Roaming", "npm", "codex.cmd"),
      ]
    : [
        "/usr/local/bin/codex",
        "/usr/bin/codex",
        path.join(home, ".local", "bin", "codex"),
        path.join(home, ".npm-global", "bin", "codex"),
      ];
  return candidates.find((p) => fs.existsSync(p)) || "";
}

export const BIN = findBin();

/**
 * GUI 可能是开机自启/服务方式拉起来的，拿不到用户后来加的环境变量，
 * 而 codex 的 provider 需要 env_key（比如 ZS_API_KEY）。缺了就回读一次用户环境。
 */
let envCache = null;
export function childEnv() {
  if (envCache) return envCache;
  const env = { ...process.env };
  const names = new Set(["ZS_API_KEY", "OPENAI_API_KEY"]);
  try {
    for (const p of Object.values(readConfig().providers)) if (p?.env_key) names.add(p.env_key);
  } catch { /* ignore */ }
  for (const name of names) {
    if (env[name] || !IS_WIN) continue;
    try {
      const v = execFileSync("powershell", ["-NoProfile", "-Command", `[Environment]::GetEnvironmentVariable('${name}','User')`], {
        encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (v) env[name] = v;
    } catch { /* ignore */ }
  }
  envCache = env;
  return env;
}

/* ---------------------------------------------------------------- config */

/** 极简 TOML：只认顶层 key = value 和 [model_providers.x] 段，够用就行 */
export function readConfig() {
  const out = { models: [], providers: {}, model: null, contextWindow: null, approvalPolicy: null, sandboxMode: null };
  let raw = "";
  try { raw = fs.readFileSync(CONFIG_FILE, "utf8"); } catch { return out; }
  let section = null;
  for (const line0 of raw.split(/\r?\n/)) {
    const line = line0.trim();
    if (!line || line.startsWith("#")) continue;
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) { section = sec[1].trim(); continue; }
    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    let val = kv[2].trim().replace(/\s+#.*$/, "");
    if (/^".*"$/.test(val)) val = val.slice(1, -1);
    else if (/^-?\d+$/.test(val)) val = Number(val);
    if (section?.startsWith("model_providers.")) {
      const p = section.slice("model_providers.".length);
      out.providers[p] = out.providers[p] || {};
      out.providers[p][key] = val;
    } else if (!section) {
      if (key === "model") out.model = val;
      if (key === "model_context_window") out.contextWindow = Number(val);
      if (key === "approval_policy") out.approvalPolicy = val;
      if (key === "sandbox_mode") out.sandboxMode = val;
      if (key === "model_provider") out.provider = val;
    }
  }
  if (out.model) out.models = [out.model];
  return out;
}

/** 我们的权限档 → codex 沙箱档
 *  注意：codex 0.164 在 Windows 上只要开了沙箱（read-only/workspace-write）就会把
 *  所有命令执行挡掉（连 dir 都跑不了），所以 Windows 下统一用 danger-full-access，
 *  计划模式改成用提示词约束“只出计划不改文件”。
 */
export const WINDOWS_SANDBOX_BROKEN = IS_WIN;
export function sandboxFor(permissionMode) {
  if (WINDOWS_SANDBOX_BROKEN) return "danger-full-access";
  switch (permissionMode) {
    case "plan": return "read-only";
    case "manual": return "workspace-write";
    case "bypassPermissions":
    case "dontAsk": return "danger-full-access";
    case "auto":
    case "acceptEdits":
    default: return "workspace-write";
  }
}

/* ---------------------------------------------------------------- 参数 */

export function buildArgs({ cwd, model, permissionMode, resumeId, last, images = [] }) {
  const args = ["exec"];
  if (resumeId || last) {
    args.push("resume");
    args.push(resumeId || "--last");
  }
  args.push("--json", "--skip-git-repo-check");
  const sandbox = sandboxFor(permissionMode);
  if (resumeId || last) {
    // `codex exec resume` 不认 -s / -C：沙箱得用 -c 覆盖（cwd 跟被恢复的会话走）
    args.push("-c", `sandbox_mode="${sandbox}"`);
  } else {
    args.push("-s", sandbox);
    if (cwd) args.push("-C", cwd);
  }
  args.push("-c", 'approval_policy="never"');
  if (model) args.push("-m", model);
  for (const img of images) if (img?.file) args.push("-i", img.file);
  args.push("-"); // prompt 从 stdin 读
  return args;
}

/* ---------------------------------------------------------------- 事件归一 */

const textOf = (blocks) =>
  (blocks || [])
    .filter((b) => b && (b.type === "text" || b.type === "input_text" || b.type === "output_text") && b.text)
    .map((b) => b.text)
    .join("\n");

/** 从 apply_patch 的文本里抠出文件与增删行数 */
export function parsePatch(patchText) {
  const files = [];
  let cur = null;
  for (const line of String(patchText || "").split(/\r?\n/)) {
    const m = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (m) {
      cur = { path: m[2].trim(), add: 0, del: 0, kind: m[1].toLowerCase() };
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) cur.add++;
    else if (line.startsWith("-") && !line.startsWith("---")) cur.del++;
  }
  return files;
}

function toolFromFunctionCall(call) {
  let args = {};
  try { args = typeof call.arguments === "string" ? JSON.parse(call.arguments) : call.arguments || {}; } catch { args = {}; }
  const nm = String(call.name || "");
  if (nm === "exec_command" || nm === "shell" || nm === "container.exec") {
    const command = typeof args.cmd === "string" ? args.cmd : Array.isArray(args.command) ? args.command.join(" ") : JSON.stringify(args);
    // apply_patch 走 shell 时，还原成文件改动，前端才能算 +N -M
    const pm = /\*\*\* Begin Patch([\s\S]*?)\*\*\* End Patch/.exec(command);
    if (pm) {
      const files = parsePatch(pm[1]);
      return { name: "ApplyPatch", input: { file_path: files[0]?.path || "", patch: pm[1].trim(), files } };
    }
    return { name: "Bash", input: { command } };
  }
  return { name: nm || "Tool", input: args };
}

/**
 * 一条 `codex exec --json` 事件 → 若干条 claude 风格事件
 * @returns {{events: object[], done?: boolean, usage?: object, failed?: string}}
 */
export function normalizeExecEvent(ev, state = {}) {
  const out = { events: [] };
  if (!ev || typeof ev !== "object") return out;
  const t = ev.type;
  const item = ev.item || {};

  if (t === "thread.started") {
    out.events.push({
      type: "system",
      subtype: "init",
      session_id: ev.thread_id,
      model: state.model || null,
      permissionMode: state.permissionMode || null,
      cwd: state.cwd || null,
    });
    return out;
  }

  if (t === "item.started" || t === "item.updated" || t === "item.completed") {
    const done = t === "item.completed";
    switch (item.type) {
      case "agent_message":
        if (done && item.text) {
          out.events.push({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: item.text }] } });
        }
        break;
      case "reasoning": {
        const text = item.text || (item.summary || []).map((s) => s.text).filter(Boolean).join("\n");
        if (done && text) {
          out.events.push({ type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking: text }] } });
        }
        break;
      }
      case "command_execution": {
        if (t === "item.started") {
          // codex 可能把补丁塞进 shell 命令里（apply_patch "*** Begin Patch…"），还原成文件改动卡
          const pm = /\*\*\* Begin Patch([\s\S]*?)\*\*\* End Patch/.exec(String(item.command || ""));
          if (pm) {
            const files = parsePatch(pm[1]);
            out.events.push({
              type: "assistant",
              message: { role: "assistant", content: [{ type: "tool_use", id: item.id, name: "ApplyPatch", input: { file_path: files[0]?.path || "", patch: pm[1].trim(), files } }] },
            });
          } else {
            out.events.push({
              type: "assistant",
              message: { role: "assistant", content: [{ type: "tool_use", id: item.id, name: "Bash", input: { command: item.command } }] },
            });
          }
        } else if (done) {
          out.events.push({
            type: "user",
            message: {
              role: "user",
              content: [{
                type: "tool_result",
                tool_use_id: item.id,
                is_error: typeof item.exit_code === "number" && item.exit_code !== 0,
                content: [{ type: "text", text: item.aggregated_output ?? "" }],
              }],
            },
          });
        }
        break;
      }
      case "file_change": {
        if (!done) break;
        const changes = item.changes || [];
        for (const ch of changes) {
          const p = ch.path || ch.file_path || "";
          const kind = typeof ch.kind === "string" ? ch.kind : ch.kind?.type || "update";
          out.events.push({
            type: "assistant",
            message: { role: "assistant", content: [{ type: "tool_use", id: `${item.id}:${p}`, name: "ApplyPatch", input: { file_path: p, patch: item.patch || "", files: [{ path: p, add: 0, del: 0, kind }] } }] },
          });
        }
        break;
      }
      case "error":
        if (done) out.events.push({ type: "system", subtype: "warning", message: item.message || "" });
        break;
      case "todo_list":
        if (done) out.events.push({ type: "system", subtype: "todo", items: item.items || [] });
        break;
      default:
        break;
    }
    return out;
  }

  if (t === "turn.completed") {
    out.usage = ev.usage || {};
    out.done = true;
    out.events.push({
      type: "result",
      subtype: "success",
      is_error: false,
      result: state.textBuf || "",
      usage: {
        input_tokens: out.usage.input_tokens || 0,
        output_tokens: out.usage.output_tokens || 0,
        cache_read_input_tokens: out.usage.cached_input_tokens || 0,
        cache_creation_input_tokens: out.usage.cache_write_input_tokens || 0,
      },
      total_cost_usd: 0,
    });
    return out;
  }

  if (t === "turn.failed") {
    out.done = true;
    out.failed = ev.error?.message || "codex 运行失败";
    out.events.push({ type: "result", subtype: "error", is_error: true, result: out.failed, error: out.failed, usage: {} });
    return out;
  }

  if (t === "error") {
    out.events.push({ type: "system", subtype: "error", message: ev.message || "" });
    return out;
  }

  return out;
}

/* ---------------------------------------------------------------- runner */

export class CodexRunner {
  constructor(opts, hooks = {}) {
    this.opts = opts;
    this.sse = hooks.sseSend || (() => {});
    this.afterTurn = hooks.afterTurn || (() => {});
    this.sessionId = opts.sessionId;
    this.cwd = opts.cwd;
    this.engine = "codex";
    this.model = opts.model || readConfig().model || null;
    this.permissionMode = opts.permissionMode || "auto";
    this.resume = !!opts.resume;
    this.fork = !!opts.fork;
    this.closed = false;
    this.interrupted = false;
    this.child = null;
    this.buf = "";
    this.stderrBuf = [];
    this.textBuf = "";
    this.writeCount = 0;
    this.pending = null;
    this.gotText = false;
    this.turnEnded = false;
    this.lastResult = null;
    this.lastActivity = Date.now();
    this.imageFiles = [];
  }

  start() {
    if (!BIN) throw new Error("找不到 codex 可执行文件，请设置 CODEX_BIN");
    this.sse({ type: "app/started", sessionId: this.sessionId, resume: this.resume, pid: null });
    return this;
  }

  /** 每次 send 起一个 codex 进程；进程退出即本轮结束（codex exec 是一次性的） */
  async send(text, images = []) {
    if (this.closed) throw new Error("会话已关闭");
    this.lastActivity = Date.now();
    this.pending = { text: text || "", images };
    this.gotText = false;
    this.turnEnded = false;
    this.textBuf = "";
    this.writeCount = 0;
    this.buf = "";

    // 图片：codex 只认文件路径，落成临时文件
    this.imageFiles = [];
    for (const img of images) {
      if (!img?.data) continue;
      const ext = (img.mediaType || "image/png").split("/")[1] || "png";
      const f = path.join(os.tmpdir(), `ccg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`);
      await fsp.writeFile(f, Buffer.from(img.data, "base64"));
      this.imageFiles.push({ file: f });
    }

    const resumeId = this.resume ? this.sessionId : null;
    const args = buildArgs({
      cwd: this.cwd,
      model: this.model,
      permissionMode: this.permissionMode,
      resumeId,
      images: this.imageFiles,
    });

    const viaShell = /\.(cmd|bat|sh)$/i.test(BIN);
    const q = (s) => (/[\s"]/.test(s) ? `"${String(s).replace(/"/g, '\\"')}"` : String(s));
    this.child = viaShell
      ? spawn([q(BIN), ...args.map(q)].join(" "), { cwd: this.cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: true })
      : spawn(BIN, args, { cwd: this.cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });

    this.child.on("error", (e) => {
      this.sse({ type: "app/error", sessionId: this.sessionId, message: e.message });
    });
    this.child.stdout.on("data", (d) => this.onData(d));
    this.child.stderr.on("data", (d) => {
      const txt = d.toString();
      this.stderrBuf.push(txt);
      if (this.stderrBuf.length > 40) this.stderrBuf.shift();
      for (const line of txt.split(/\r?\n/)) {
        if (line.trim()) this.sse({ type: "app/stderr", sessionId: this.sessionId, line: line.slice(0, 500) });
      }
    });
    this.child.on("close", (code) => {
      this.closed = false; // codex 每轮一个进程，会话本身还活着
      this.child = null;
      if (this.pending && !this.turnEnded && !this.interrupted) {
        // 进程死了但没收到 turn.completed：当成一轮失败
        const msg = this.stderrBuf.join("").trim().slice(-800) || `codex 退出码 ${code}`;
        this.turnEnded = true;
        this.turnActive = false;
        const res = { type: "result", subtype: "error", is_error: true, result: msg, error: msg, usage: {} };
        this.lastResult = res;
        this.sse({ type: "claude", sessionId: this.sessionId, ev: res });
        this.afterTurn(this);
      }
      this.sse({ type: "app/exit", sessionId: this.sessionId, code });
      for (const f of this.imageFiles) { try { fs.unlinkSync(f.file); } catch { /* ignore */ } }
    });

    let prompt = String(text || "").trim();
    if (this.permissionMode === "plan" && sandboxFor("plan") === "danger-full-access") {
      // Windows 上没法用沙箱兜底，只能靠提示词
      prompt = "【只读模式】先不要修改任何文件，只做分析和计划，最后列出你打算做的改动。\n\n" + prompt;
    }
    this.child.stdin.write(prompt + "\n");
    this.child.stdin.end();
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
      this.handleEvent(ev);
    }
  }

  handleEvent(ev) {
    const r = normalizeExecEvent(ev, {
      model: this.model,
      permissionMode: this.permissionMode,
      cwd: this.cwd,
      textBuf: this.textBuf,
    });

    for (const e of r.events) {
      if (e.type === "system" && e.subtype === "init") {
        // codex 真正的 thread id 到了，改键
        if (e.session_id && e.session_id !== this.sessionId) {
          this.sse({ type: "app/rekey", sessionId: this.sessionId, next: e.session_id });
        invalidateIndex(); // 新建的 rollout 文件刚写出来，列表要能立刻看到
          this.sessionId = e.session_id;
        }
        this.sse({ type: "app/init", sessionId: this.sessionId, model: this.model, permissionMode: this.permissionMode, cwd: this.cwd });
      }
      if (e.type === "assistant") {
        for (const b of e.message?.content ?? []) {
          if (b?.type === "tool_use" && (b.name === "ApplyPatch" || b.name === "Bash")) this.writeCount += 1;
          if (b?.type === "text" && b.text?.trim()) {
            this.gotText = true;
            this.textBuf += (this.textBuf ? "\n" : "") + b.text;
          }
        }
      }
      if (e.type === "result") {
        if (!this.turnEnded) {
          this.turnEnded = true;
          this.turnActive = false; // 这一轮结束：列表上的「运行中」要立刻熄掉
          this.lastResult = e;
          this.sse({ type: "claude", sessionId: this.sessionId, ev: e });
          this.afterTurn(this);
          continue;
        }
      }
      this.sse({ type: "claude", sessionId: this.sessionId, ev: e });
    }
  }

  kill() {
    this.interrupted = true;
    this.turnActive = false;
    try { this.child?.kill(); } catch { /* ignore */ }
    this.closed = true;
  }
}

/* ---------------------------------------------------------------- 历史会话 */

const ROLL_PREFIX = "rollout-";

async function walkRollouts(dir, out = []) {
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walkRollouts(full, out);
    else if (e.name.startsWith(ROLL_PREFIX) && e.name.endsWith(".jsonl")) out.push(full);
  }
  return out;
}

let fileIndex = null; // id -> file
let fileIndexAt = 0;
const INDEX_TTL = 3000; // 缓存 3 秒：省得每次都扫盘，又能看见刚跑出来的新会话

/** 新会话 / 删会话之后调一下，立刻能看到变化 */
export function invalidateIndex() {
  fileIndex = null;
  fileIndexAt = 0;
}

export async function files() {
  if (fileIndex && Date.now() - fileIndexAt < INDEX_TTL) return fileIndex;
  const list = await walkRollouts(SESSIONS_DIR);
  const map = new Map();
  for (const f of list) {
    // rollout-2026-11-03T11-01-44-01a19f5b-...jsonl → 末尾那段 uuid
    const m = /rollout-.*?-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(path.basename(f));
    if (m) map.set(m[1], f);
  }
  fileIndex = map;
  fileIndexAt = Date.now();
  return map;
}

export async function fileFor(sessionId) {
  const map = await files();
  return map.get(sessionId) || null;
}

async function readFirst(stream) {
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim()) { rl.close(); try { stream.destroy(); } catch { /* ignore */ } return line; }
  }
  return null;
}

export async function readSessionMeta(file) {
  const st = await fsp.stat(file);
  const meta = { id: path.basename(file, ".jsonl"), file, cwd: null, title: null, firstTs: null, lastTs: null, messages: 0, model: null, size: st.size, engine: "codex" };
  let head = null;
  try { head = await readFirst(fs.createReadStream(file, { encoding: "utf8" })); } catch { /* ignore */ }
  if (head) {
    try {
      const ev = JSON.parse(head);
      if (ev.type === "session_meta") {
        meta.id = ev.payload?.session_id || ev.payload?.id || meta.id;
        meta.cwd = ev.payload?.cwd || null;
        meta.model = ev.payload?.model_provider || null;
        meta.firstTs = ev.payload?.timestamp || ev.timestamp || null;
        meta.lastTs = meta.firstTs;
        meta.cliVersion = ev.payload?.cli_version || null;
      }
    } catch { /* ignore */ }
  }

  // 扫一遍拿标题/条数/最后时间
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (typeof ev.timestamp === "string") meta.lastTs = ev.timestamp;
    const p = ev.payload || {};
    if (ev.type === "response_item" && p.type === "message") {
      if (p.role === "assistant") {
        meta.messages++;
        const t = textOf(p.content).trim();
        if (!meta.title && t) meta.title = t.replace(/\s+/g, " ").slice(0, 60);
      } else if (p.role === "user") {
        const t = textOf(p.content).trim();
        if (!t || t.startsWith("<")) continue; // environment_context / skills 之类
        meta.messages++;
        // 注入的共享记忆不是用户说的话，别拿它当标题
        if (!meta.title) {
          let shown = t;
          if (shown.startsWith("【同目录共享记忆】")) {
            shown = shown.includes("———— 以下是本次请求 ————")
              ? shown.split("———— 以下是本次请求 ————").pop().trim()
              : "";
          }
          if (shown) meta.title = shown.replace(/\s+/g, " ").slice(0, 60);
        }
      }
    }
  }
  if (!meta.title) meta.title = "(无标题会话)";
  return meta;
}

export async function listSessions() {
  const map = await files();
  const out = [];
  for (const [, file] of map) {
    try { out.push(await readSessionMeta(file)); } catch { /* ignore */ }
  }
  out.sort((a, b) => (b.lastTs || "").localeCompare(a.lastTs || ""));
  return out;
}

/** rollout → 前端那套 items（和 claude 的 normalizeTranscript 输出对齐） */
export function itemsFromRollout(lines) {
  const items = [];
  const byCall = new Map();
  for (const ev of lines) {
    if (!ev || ev.type !== "response_item") continue;
    const p = ev.payload || {};
    const ts = ev.timestamp || null;
    if (p.type === "message") {
      const text = textOf(p.content).trim();
      if (!text) continue;
      if (p.role === "user") {
        if (text.startsWith("<")) continue;
        // 注入的共享记忆不进气泡，只留用户真正说的那句
        const shown = text.startsWith("【同目录共享记忆】") ? (text.split("———— 以下是本次请求 ————").pop() || "").trim() : text;
        if (!shown) continue;
        items.push({ kind: "user", text: shown, ts });
      } else if (p.role === "assistant") {
        items.push({ kind: "assistant", text, ts });
      }
      continue;
    }
    if (p.type === "reasoning") {
      const text = (p.summary || []).map((s) => s.text).filter(Boolean).join("\n");
      if (text) items.push({ kind: "thinking", text, ts });
      continue;
    }
    if (p.type === "function_call") {
      const tool = toolFromFunctionCall(p);
      const item = { kind: "tool_use", id: p.call_id || p.id, name: tool.name, input: tool.input, ts };
      byCall.set(p.call_id || p.id, item);
      items.push(item);
      continue;
    }
    if (p.type === "function_call_output") {
      const target = byCall.get(p.call_id);
      if (target) {
        target.result = { content: [{ type: "text", text: String(p.output ?? "") }], is_error: /failed|error/i.test(String(p.output || "").slice(0, 200)) };
      }
      continue;
    }
  }
  return items;
}

export async function readSession(sessionId) {
  const file = await fileFor(sessionId);
  if (!file) throw new Error("找不到该 Codex 会话");
  const lines = [];
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try { lines.push(JSON.parse(line)); } catch { /* ignore */ }
  }
  const meta = await readSessionMeta(file);
  return { meta: { ...meta, engine: "codex" }, items: itemsFromRollout(lines), broken: 0 };
}

export async function deleteSession(sessionId) {
  const file = await fileFor(sessionId);
  if (!file) return false;
  await fsp.unlink(file);
  invalidateIndex();
  return true;
}

export async function available() {
  return !!BIN;
}


