import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const BASE = "http://127.0.0.1:7788";
const CWD = "D:\\tools\\claude-gui\\.devtest\\repaircwd";
const KEY = CWD.replace(/[:\\/]/g, "-");
const DIR = path.join(os.homedir(), ".claude", "projects", KEY);
const ID = crypto.randomUUID();
const FILE = path.join(DIR, `${ID}.jsonl`);

const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); if (!c) process.exitCode = 1; };

fs.mkdirSync(DIR, { recursive: true });
const line = (i) =>
  JSON.stringify({
    type: i % 2 ? "assistant" : "user",
    message: {
      role: i % 2 ? "assistant" : "user",
      content: i % 2 ? [{ type: "text", text: `第 ${i} 条回复` }] : `第 ${i} 条提问`,
    },
    timestamp: new Date(Date.now() - (10 - i) * 60000).toISOString(),
    cwd: CWD,
    sessionId: ID,
  });

// 2 条正常 + 1 条被截断（模拟强杀进程）+ 2 条正常
const bad = '{"type":"user","message":{"role":"user","content":"被截断的';
fs.writeFileSync(FILE, [line(1), line(2), bad, line(3), line(4)].join("\n") + "\n", "utf8");

const get = (p) => fetch(BASE + p).then((r) => r.json());
const post = (p, b) => fetch(BASE + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());

console.log("④ 会话文件损坏检测 / 修复（真实文件）");
const before = await get(`/api/session-health?id=${ID}`);
ok(before.bad === 1, `检测到 ${before.bad} 行损坏（共 ${before.lines} 行）`);
ok(before.badAt[0] === 3, `定位到第 ${before.badAt[0]} 行`);

const s = await get(`/api/session?id=${ID}`);
ok(s.broken === 1, `打开会话时报告 broken=${s.broken}`);
ok(s.items.length === 4, `仍然显示了 ${s.items.length} 条正常消息`);

const rep = await post("/api/session-repair", { id: ID });
ok(rep.ok === true && rep.removed === 1, `修复删掉 ${rep.removed} 行`);
ok(!!rep.backup && fs.existsSync(rep.backup), `备份存在：${path.basename(rep.backup || "")}`);

const after = await get(`/api/session-health?id=${ID}`);
ok(after.bad === 0, "修复后没有损坏行");
ok(after.lines === 4, `保留 ${after.lines} 行有效数据`);

const s2 = await get(`/api/session?id=${ID}`);
ok(s2.broken === 0 && s2.items.length === 4, "会话恢复正常，4 条消息都在");

// 备份里仍然保留原始坏行，可回退
const backupText = fs.readFileSync(rep.backup, "utf8");
ok(backupText.includes("被截断的"), "备份里保留着原始损坏内容");

// 清理
try { fs.unlinkSync(rep.backup); } catch {}
try { fs.unlinkSync(FILE); } catch {}
try { fs.rmdirSync(DIR); } catch {}
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
