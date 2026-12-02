/**
 * 目录级共享记忆（Claude / Codex 通用）
 *
 *  - 存的地方：~/.claude-gui/memory/  （不往用户仓库里写文件）
 *    · <hash>.facts.json    这个目录里“确认过的事”（从每轮回答里抽出来的要点）
 *    · <hash>.progress.json 这个目录里最近的进展（每个会话收尾那句话，留 5 条）
 *    · _global.md           跨项目通用的偏好（人写的，原样注入）
 *
 *  - 用的时候：新会话的第一条消息前面拼一段【项目记忆】。
 *    两个引擎走的是同一条路，所以 Claude 记下的东西 Codex 也看得到。
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const HOME = process.env.CCG_HOME || path.join(os.homedir(), ".claude-gui");
const MEM_DIR = path.join(HOME, "memory");

const MAX_FACTS = 80;
const MAX_PROGRESS = 5;
const BLOCK_LIMIT = 3000; // 注入上限（字符）

function ensureDir() {
  try { fs.mkdirSync(MEM_DIR, { recursive: true }); } catch { /* ignore */ }
}

const keyOf = (cwd) => crypto.createHash("sha1").update(String(cwd || "").toLowerCase()).digest("hex").slice(0, 16);
const factsPath = (cwd) => path.join(MEM_DIR, `${keyOf(cwd)}.facts.json`);
const progressPath = (cwd) => path.join(MEM_DIR, `${keyOf(cwd)}.progress.json`);
const globalPath = () => path.join(MEM_DIR, "_global.md");

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function writeJson(file, data) {
  ensureDir();
  try { fs.writeFileSync(file, JSON.stringify(data, null, 0), "utf8"); } catch { /* ignore */ }
}

/* ------------------------------------------------ 事实（要点） */

export function loadFacts(cwd) {
  const d = readJson(factsPath(cwd), null);
  return Array.isArray(d?.facts) ? d.facts : [];
}

/** 从一轮回答里挑出“像是结论”的行——不调模型，纯规则，失败也只是少记几条 */
export function extractFacts(text) {
  const out = [];
  const seen = new Set();
  const KEY = /决定|约定|结论|规则|必须|不要|别再|改用|改成|走|采用|注意|坑|原因|因为|所以|口径|端口|路径|命名/;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/^[\s>#*\-•\d.、）)]+/, "").trim();
    if (line.length < 8 || line.length > 160) continue;
    if (/^https?:/.test(line)) continue;
    if (!KEY.test(line)) continue;
    if (/[？?]$/.test(line)) continue; // 疑问不是结论
    const k = line.replace(/\s+/g, "").slice(0, 40);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(line);
    if (out.length >= 6) break;
  }
  return out;
}

export function addFacts(cwd, lines, sessionId) {
  if (!lines?.length) return 0;
  const facts = loadFacts(cwd);
  const norm = (s) => String(s).replace(/\s+/g, "").slice(0, 40);
  const have = new Set(facts.map((f) => norm(f.t)));
  let added = 0;
  for (const t of lines) {
    if (have.has(norm(t))) continue;
    have.add(norm(t));
    facts.push({ t, ts: Date.now(), sid: String(sessionId || "").slice(0, 8) });
    added++;
  }
  // 满了淘汰最老的
  while (facts.length > MAX_FACTS) facts.shift();
  writeJson(factsPath(cwd), { cwd, facts });
  return added;
}

/* ------------------------------------------------ 进展（每个会话收尾一句话） */

export function loadProgress(cwd) {
  const d = readJson(progressPath(cwd), null);
  return Array.isArray(d?.items) ? d.items : [];
}

export function addProgress(cwd, sessionId, text) {
  const line = String(text || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (line.length < 10) return;
  const items = loadProgress(cwd).filter((x) => x.sid !== String(sessionId || "").slice(0, 8));
  items.push({ sid: String(sessionId || "").slice(0, 8), t: line, ts: Date.now() });
  while (items.length > MAX_PROGRESS) items.shift();
  writeJson(progressPath(cwd), { cwd, items });
}

/* ------------------------------------------------ 注入 */

export function globalPrefs() {
  try { return fs.readFileSync(globalPath(), "utf8").trim(); } catch { return ""; }
}

export function saveGlobalPrefs(text) {
  ensureDir();
  try { fs.writeFileSync(globalPath(), String(text || ""), "utf8"); return true; } catch { return false; }
}

/** 拼出要注入到新会话开头的那段；没有内容就返回空串 */
export function memoryBlock(cwd) {
  const parts = [];
  const g = globalPrefs();
  if (g) parts.push(`【我的偏好（跨项目通用）】\n${g.slice(0, 800)}`);

  const facts = loadFacts(cwd);
  if (facts.length) {
    const body = facts.slice(-40).map((f) => `- ${f.t}`).join("\n");
    parts.push(`【这个目录的项目记忆（别的会话攒的，直接当已知）】\n${body}`);
  }

  const prog = loadProgress(cwd);
  if (prog.length) {
    const body = prog.map((p) => `- [${p.sid}] ${p.t}`).join("\n");
    parts.push(`【这个目录最近的进展（按时间先后）】\n${body}`);
  }

  if (!parts.length) return "";
  const head = "下面这些是同目录下其他会话（Claude 和 Codex 共用）已经确认过的事，不用再问一遍；若与本轮明确要求冲突，以本轮为准。\n\n";
  return (head + parts.join("\n\n")).slice(0, BLOCK_LIMIT);
}

export const MEM_MARK = "【同目录共享记忆】";
export const MEM_SEP = "———— 以下是本次请求 ————";

/** 拼在第一条消息前面；不用尖括号标签（CLI 和我们自己的解析都会把它当标签吃掉） */
export function wrapForPrompt(cwd, text) {
  const block = memoryBlock(cwd);
  if (!block) return text;
  return `${MEM_MARK}\n${block}\n\n${MEM_SEP}\n\n${text}`;
}

/** 界面上显示时把注入的部分收起来，只留用户真正说的话 */
export function stripMemory(s) {
  const str = String(s || "");
  if (!str.startsWith(MEM_MARK)) return str;
  const i = str.indexOf(MEM_SEP);
  return i >= 0 ? str.slice(i + MEM_SEP.length).trim() : str;
}
