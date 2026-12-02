// 打断当前轮：kill 掉这一轮，立刻按新要求重开
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const BASE = "http://127.0.0.1:7788";
const cwd = path.join(process.cwd(), "goal-break");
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
console.log("① 起一个长目标");
const g0 = await api("/api/goal", {
  sessionId: sid, cwd,
  objective: "在当前目录创建 big.txt，写 1 到 200 的数字各占一行，然后逐个说明每个数字的用途（很长，慢慢写）",
  maxRounds: 6, costLimit: 0.5, model: "zs/deepseek", permissionMode: "auto",
});
ok(g0.ok, "目标已启动");

console.log("② 6 秒后打断");
await sleep(6000);
const brk = await api("/api/goal-action", { sessionId: sid, action: "say", text: "别写那么多了，改成创建 small.txt 写 ok，写完就 GOAL_DONE", interrupt: true });
ok(brk.ok, "打断接口返回 ok");
ok(brk.interrupted === true, "确实打断了一个正在跑的轮次");
ok(brk.restarted === true, "已经重开新一轮");
ok((brk.goal.rounds || 0) === 0 || (brk.goal.notes || []).length === 0, "这一轮不计入轮次、补充已消费");

const done = await waitFor(async () => {
  const d = await api(`/api/goal?id=${sid}`);
  return d.goal && ["done", "stopped"].includes(d.goal.status);
}, 420000, "目标结束");
ok(done, "目标跑到结束");

ok(fs.existsSync(path.join(cwd, "small.txt")), "新要求（small.txt）被执行");
if (fs.existsSync(path.join(cwd, "small.txt"))) {
  ok(fs.readFileSync(path.join(cwd, "small.txt"), "utf8").trim() === "ok", "内容为 ok");
}

console.log(`\n${fail ? "RESULT: FAIL" : "RESULT: PASS"}  (${pass} pass, ${fail} fail)`);
setTimeout(() => { try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* ignore */ } }, 300);
process.exit(fail ? 1 : 0);
