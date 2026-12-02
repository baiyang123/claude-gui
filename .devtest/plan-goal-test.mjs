// 真实端到端：计划模式 → 批准执行；目标模式 →（/goal 讨论确认后）自动轮次 + 护栏
import fs from "node:fs";
import path from "node:path";

const BASE = "http://127.0.0.1:7788";
const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const api = async (p, body, method) => {
  const r = await fetch(BASE + p, {
    method: method || (body ? "POST" : "GET"),
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, ...(await r.json()) };
};

// SSE 事件收集
const events = [];
const ctrl = new AbortController();
(async () => {
  const r = await fetch(BASE + "/api/events", { signal: ctrl.signal });
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop();
      for (const p of parts) {
        const line = p.split("\n").find((l) => l.startsWith("data: "));
        if (!line) continue;
        try { events.push(JSON.parse(line.slice(6))); } catch { /* ignore */ }
      }
    }
  } catch { /* aborted */ }
})();

const cwd = path.join(process.cwd(), "e2e-cwd");
fs.mkdirSync(cwd, { recursive: true });
for (const f of fs.readdirSync(cwd)) fs.rmSync(path.join(cwd, f), { force: true, recursive: true });

async function waitFor(pred, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (pred()) return true;
    await sleep(400);
  }
  console.log(`    ⏱ 等待超时：${label}`);
  return false;
}

// ---------------------------------------------------------------- 计划模式
console.log("① 计划模式：出计划 → 不落盘");
const sent = await api("/api/send", {
  cwd, text: "在当前目录创建 note.txt，内容写 hello plan。",
  model: "zs/deepseek", permissionMode: "plan",
});
const sid = sent.sessionId;
ok(sent.ok, `已发送（${sid?.slice(0, 8)}）`);

const gotPlan = await waitFor(() => events.some((e) => e.type === "app/plan" && e.sessionId === sid), 180000, "app/plan");
ok(gotPlan, "收到 app/plan 事件");
const plan = await api(`/api/plan?id=${sid}`);
ok(!!plan.plan, "服务端存下了计划");
ok((plan.plan?.text || "").length > 20, `计划正文 ${plan.plan?.text?.length || 0} 字`);
ok(plan.plan?.status === "proposed", "状态 proposed");
ok(!fs.existsSync(path.join(cwd, "note.txt")), "计划阶段没有写文件（正确）");

console.log("② 批准计划 → 自动执行");
const ap = await api("/api/plan-action", { id: sid, action: "approve" });
ok(ap.ok && ap.executing, "批准接口返回执行中");
const wrote = await waitFor(() => fs.existsSync(path.join(cwd, "note.txt")), 600000, "note.txt 出现");
ok(wrote, "批准后文件真的写出来了");
if (wrote) ok(fs.readFileSync(path.join(cwd, "note.txt"), "utf8").includes("hello"), "内容正确");
const plan2 = await api(`/api/plan?id=${sid}`);
ok(plan2.plan?.status === "approved", "计划状态变成 approved");

// ---------------------------------------------------------------- 目标模式
console.log("③ 目标模式：/goal 讨论确认后起循环 + 花费护栏");
const gsid = crypto.randomUUID();
// /goal 的第一步：先记草稿（真实流程里之后会用 plan 档聊，这里直接跳到「点开始推进」）
const draft = await api("/api/goal-draft", {
  sessionId: gsid, cwd, objective: "在 current.txt 里写一句 ok，然后报告完成",
});
ok(draft.ok, "先记下一份目标草稿");
const g = await api("/api/goal", {  sessionId: gsid, cwd, objective: "在 current.txt 里写一句 ok，然后报告完成",
  maxRounds: 3, costLimit: 0.02, model: "zs/deepseek", permissionMode: "auto",
});
ok(g.ok && g.goal?.status === "active", `目标已启动（上限 ${g.goal?.maxRounds} 轮 / $${g.goal?.costLimit}）`);

const rounded = await waitFor(
  () => events.some((e) => e.type === "goal/update" && e.sessionId === gsid && ["stopped", "done"].includes(e.goal?.status)),
  600000,
  "目标轮次结束"
);
ok(rounded, "目标推进到结束（轮次/花费护栏生效）");
const gv = await api(`/api/goal?id=${gsid}`);
ok(!!gv.goal, "能查到目标状态");
ok(["stopped", "done", "active"].includes(gv.goal?.status), `状态 ${gv.goal?.status}`);
ok(gv.goal?.spent > 0, `已统计花费 $${(gv.goal?.spent || 0).toFixed(3)}`);
ok(["done", "stopped"].includes(gv.goal?.status), `目标正常结束：${gv.goal?.status} / ${gv.goal?.reason}`);
if (gv.goal?.status === "done") ok(/current\.txt|ok/i.test(gv.goal?.reason || ""), `完成理由来自 GOAL_DONE：${gv.goal?.reason}`);

console.log("③b 花费护栏：把上限压到比一轮还低");
const csid = crypto.randomUUID();
const cg = await api("/api/goal", {
  sessionId: csid, cwd,
  objective: "依次在 out/ 目录下创建 a.txt、b.txt、c.txt、d.txt、e.txt，每轮只创建一个，五个都建完才算完成",
  maxRounds: 5, costLimit: 0.001,
  model: "zs/deepseek", permissionMode: "auto",
});
ok(cg.ok, "第二个目标已启动");
const stopped = await waitFor(
  () => events.some((e) => e.type === "goal/update" && e.sessionId === csid && e.goal?.status === "stopped"),
  600000,
  "花费护栏触发"
);
ok(stopped, "一轮之后就因超花费被停下");
const cgv = await api(`/api/goal?id=${csid}`);
ok(/上限/.test(cgv.goal?.reason || ""), `停下理由：${cgv.goal?.reason}`);
ok(cgv.goal?.rounds === 1, `只跑了 ${cgv.goal?.rounds} 轮`);

console.log("④ 目标模式：暂停 / 继续 / 完成");
const p1 = await api("/api/goal-action", { sessionId: gsid, action: "pause" });
ok(p1.goal?.status === "paused", "暂停");
const p2 = await api("/api/goal-action", { sessionId: gsid, action: "done" });
ok(p2.goal?.status === "done", "标记完成");

console.log("⑤ 会话列表带上目标/计划状态");
const list = await api("/api/sessions");
const mine = list.sessions.find((s) => s.id === gsid);
ok(!!mine?.goal, "会话行能显示目标状态");
const minePlan = list.sessions.find((s) => s.id === sid);
ok(!!minePlan?.plan, "会话行能显示计划状态");

ctrl.abort();
for (const f of fs.readdirSync(cwd)) fs.rmSync(path.join(cwd, f), { force: true, recursive: true });
try { fs.rmdirSync(cwd); } catch { /* 被进程占着也无所谓 */ }

console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
