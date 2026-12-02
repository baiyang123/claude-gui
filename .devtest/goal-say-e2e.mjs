// 目标运行中插嘴：补充的话要在下一轮真的送到模型手里
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const BASE = "http://127.0.0.1:7788";
const cwd = path.join(process.cwd(), "goal-say");
fs.rmSync(cwd, { recursive: true, force: true });
fs.mkdirSync(cwd, { recursive: true });

let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); c ? pass++ : fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, body) => {
  const r = await fetch(BASE + p, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return r.json();
};
const waitFor = async (fn, ms, label) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(1500); }
  console.log(`    ⏱ 超时：${label}`);
  return false;
};

const sid = crypto.randomUUID();
const note = "另外再建一个 b.txt，内容写 B";
console.log("① 起一个至少跑 2 轮的目标");
const g0 = await api("/api/goal", {
  sessionId: sid, cwd,
  objective: "在当前目录创建 a.txt 内容 A；然后每轮往 log.txt 追加一行 done（我说停才停）",
  maxRounds: 2, costLimit: 0.6, model: "zs/deepseek", permissionMode: "auto",
});
ok(g0.ok && g0.goal.status === "active", "目标已启动");

console.log("② 第一轮跑着的时候插一句");
await sleep(2000);
const say = await api("/api/goal-action", { sessionId: sid, action: "say", text: note });
ok(say.ok && say.queued, "插入成功");
ok((say.goal.notes || []).length === 1, "目标上挂了 1 条补充");

const done = await waitFor(async () => {
  const d = await api(`/api/goal?id=${sid}`);
  return d.goal && ["done", "stopped"].includes(d.goal.status);
}, 420000, "目标结束");
ok(done, "目标跑到结束");

const g = (await api(`/api/goal?id=${sid}`)).goal;
ok((g.notes || []).length === 0, "补充已经被消费（带进轮次了）");
ok((g.rounds || 0) >= 2, `跑了 ${g.rounds} 轮`);

console.log("③ 从会话记录确认模型真收到了");
const t = await api(`/api/session?id=${sid}`);
const all = JSON.stringify(t);
ok(all.includes("b.txt"), "对话记录里出现了补充内容");
ok(all.includes("补充") || all.includes("优先照做"), "带着「补充/优先照做」的说明");

console.log(`\n${fail ? "RESULT: FAIL" : "RESULT: PASS"}  (${pass} pass, ${fail} fail)`);
setTimeout(() => { try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* ignore */ } }, 300);
process.exit(fail ? 1 : 0);
