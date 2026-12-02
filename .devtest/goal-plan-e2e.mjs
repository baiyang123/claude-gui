// 目标模式（对话里 /goal → 讨论 → 开始推进）的真实端到端
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const BASE = "http://127.0.0.1:7788";
const cwd = path.join(process.cwd(), "goal-e2e");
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
const objective = "在当前目录创建 goal.txt，内容写 ok";

console.log("① /goal 进入讨论：先记草稿，不发消息");
const dr = await api("/api/goal-draft", { sessionId: sid, cwd, objective });
ok(dr.ok, "草稿已记下");

console.log("② 第一轮讨论（goalArmed）");
const s1 = await api("/api/send", {
  sessionId: sid, cwd, text: objective, model: "zs/deepseek", permissionMode: "auto", goalArmed: true,
});
ok(s1.ok, "消息已发出");

const gotPlan = await waitFor(async () => {
  const d = await api(`/api/plan?id=${sid}`);
  return d.plan && d.plan.status === "proposed";
}, 300000, "计划生成");
ok(gotPlan, "讨论轮次产出了计划");

const p1 = (await api(`/api/plan?id=${sid}`)).plan;
ok(p1?.kind === "goal", `计划标记为目标（kind=${p1?.kind}）`);
ok((p1?.text || "").length > 40, `计划正文 ${(p1?.text || "").length} 字`);
ok(!fs.existsSync(path.join(cwd, "goal.txt")), "讨论阶段没有写文件（正确）");

console.log("③ 开始推进");
const acc = await api("/api/plan-action", { id: sid, action: "accept", text: p1.text });
ok(acc.ok, "接受计划");
const g = await api("/api/goal", {
  sessionId: sid, cwd, objective, planText: acc.plan.text, maxRounds: 0, costLimit: 0.4,
  model: "zs/deepseek", permissionMode: "auto",
});
ok(g.ok && g.goal.status === "active", "目标已启动");
ok(g.goal.planText.includes("目标") || g.goal.planText.length > 0, "计划进了目标上下文");

const done = await waitFor(async () => {
  const d = await api(`/api/goal?id=${sid}`);
  return d.goal && ["done", "stopped"].includes(d.goal.status);
}, 300000, "目标结束");
ok(done, "目标跑到结束");
ok(fs.existsSync(path.join(cwd, "goal.txt")), "goal.txt 被创建");
if (fs.existsSync(path.join(cwd, "goal.txt"))) {
  ok(fs.readFileSync(path.join(cwd, "goal.txt"), "utf8").trim() === "ok", "内容为 ok");
}

console.log(`\n${fail ? "RESULT: FAIL" : "RESULT: PASS"}  (${pass} pass, ${fail} fail)`);
setTimeout(() => { try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* ignore */ } }, 300);
process.exit(fail ? 1 : 0);
