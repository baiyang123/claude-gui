// 四个新功能的 UI 层测试（网络全部走本地 mock，不触发真实模型调用）
import { JSDOM, VirtualConsole } from "jsdom";

const BASE = "http://127.0.0.1:7788";
const logs = [];
const vc = new VirtualConsole();
vc.on("jsdomError", (e) => logs.push("jsdomError: " + (e.detail?.message || e.message)));
const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const calls = [];
const fake = (obj) => ({ ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) });

const planText = "1. 新建 docs/a.md\n2. 写入错误码表\n3. 自检一遍";

const dom = await JSDOM.fromURL(`${BASE}/`, {
  runScripts: "dangerously",
  resources: "usable",
  pretendToBeVisual: true,
  virtualConsole: vc,
  beforeParse(window) {
    window.matchMedia = () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {} });
    window.EventSource = class { constructor() { this.readyState = 0; } close() {} addEventListener() {} };
    window.HTMLElement.prototype.scrollIntoView = function () {};
    window.confirm = () => true;
    const realFetch = (input, init) => fetch(new URL(typeof input === "string" ? input : input.url, BASE).toString(), init);
    window.fetch = async (input, init = {}) => {
      const url = typeof input === "string" ? input : input.url;
      const body = init.body ? JSON.parse(init.body) : {};
      calls.push({ url, method: init.method || "GET", body });

      if (url.includes("/api/send")) return fake({ ok: true, sessionId: "test-sid" });
      if (url.includes("/api/plan-action")) return fake({ ok: true, executing: body.action === "approve", plan: { status: body.action === "approve" ? "approved" : "rejected", text: body.text } });
      if (url.includes("/api/plan?")) return fake({ plan: null });
      if (url.includes("/api/goal-action")) return fake({ ok: true, goal: { status: "paused", rounds: 1, maxRounds: 5, spent: 0.12, objective: "x", costLimit: 2 } });
      if (url.includes("/api/goal-draft")) return fake({ ok: true });
      if (url.includes("/api/plans")) return fake({ plans: [] });
      if (url.endsWith("/api/goal") && init.method === "POST") return fake({ ok: true, goal: { status: "active", rounds: 0, maxRounds: 5, spent: 0, objective: body.objective, costLimit: 2 } });
      if (url.includes("/api/goal")) return fake({ goal: null });
      if (url.includes("/api/backups")) return fake({ dir: "C:\\Users\\x\\.claude-gui\\backups", claudeHome: "C:\\Users\\x\\.claude", backups: [{ file: "claude-20261029-120000.zip", size: 20224669, createdAt: Date.now() - 3600e3 }] });
      if (url.endsWith("/api/backup")) return fake({ file: "claude-new.zip", size: 12345678, createdAt: Date.now() });
      if (url.includes("/api/restore")) return fake({ ok: true, restored: "claude-20261029-120000.zip", safety: "claude-safety.zip" });
      if (url.includes("/api/open")) return fake({ ok: true });
      return realFetch(input, init);
    };
  },
});

const w = dom.window;
const d = w.document;
await sleep(2500);
w.eval(`state.current = "test-sid"; els.cwd.value = "D:\\\\zs\\\\oa";`);

// ---------------------------------------------------------------- 计划卡片
console.log("① 计划卡片");
w.eval(`showPlanCard(${JSON.stringify({ text: planText, status: "proposed" })})`);
await sleep(100);
const card = d.querySelector("#plancard");
ok(!card.classList.contains("hidden"), "卡片显示");
ok(card.querySelector("#plan-text").value.includes("错误码表"), "计划正文已填入");
ok(card.querySelector("#plan-approve") !== null && card.querySelector("#plan-reject") !== null, "有批准/放弃按钮");

card.querySelector("#plan-text").value = planText + "\n4. 我加的第四条";
card.querySelector("#plan-approve").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(300);
const approveCall = calls.find((c) => c.url.includes("/api/plan-action") && c.body.action === "approve");
ok(!!approveCall, "点了批准会调接口");
ok((approveCall?.body.text || "").includes("我加的第四条"), "带着我改过的内容提交");
ok(card.classList.contains("hidden"), "批准后卡片收起");
ok(d.body.textContent.includes("计划已批准"), "对话里留下批准记录");
ok(d.querySelector("#perm").value === "auto", "权限档自动切到 auto");

w.eval(`showPlanCard(${JSON.stringify({ text: planText, status: "proposed" })})`);
await sleep(80);
d.querySelector("#plan-reject").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(250);
ok(calls.some((c) => c.url.includes("/api/plan-action") && c.body.action === "reject"), "放弃会调 reject");
ok(d.querySelector("#plancard").classList.contains("hidden"), "放弃后卡片收起");

// ---------------------------------------------------------------- 目标模式（计划 → 确认 → 推进）
// 目标模式：/goal → 多轮讨论 → 开始推进（不弹面板）
console.log("② 目标模式：/goal 在对话里开始");
// 复位上一节开启的轮次
w.eval(`state.busy = false; state.busyIds.clear(); state.turn = null; els.stop.classList.add("hidden");`);

const sentBefore = calls.filter((c) => c.url.includes("/api/send")).length;

// 只敲 /goal（不带内容）→ 只进入讨论态，不发消息
w.eval(`els.input.value = "/goal"; sendMessage();`);
await sleep(400);
const draftCall0 = calls.find((c) => c.url.includes("/api/goal-draft") && c.method === "POST");
ok(!!draftCall0, "敲 /goal 会先记一份目标草稿");
ok(calls.filter((c) => c.url.includes("/api/send")).length === sentBefore, "只敲 /goal 不会发消息出去");
const strip = d.querySelector("#goalstrip");
ok(!strip.classList.contains("hidden"), "输入框上方出现目标条");
ok(strip.textContent.includes("目标讨论中"), `文案：${strip.textContent.trim()}`);

// /goal + 目标 → 把目标本身发出去（不带 /goal 命令），并标记目标讨论
w.eval(`els.input.value = "/goal 把接口文档补齐"; sendMessage();`);
await sleep(500);
const draftCall = calls.filter((c) => c.url.includes("/api/goal-draft") && c.method === "POST").pop();
ok(draftCall?.body.objective === "把接口文档补齐", "草稿里带上了目标");
const sendCall = calls.filter((c) => c.url.includes("/api/send")).pop();
ok(sendCall?.body.text === "把接口文档补齐", `发出去的是目标本身：${sendCall?.body.text}`);
ok(sendCall?.body.goalArmed === true, "带上 goalArmed 标记");
ok(!calls.some((c) => c.url.endsWith("/api/goal") && c.method === "POST"), "讨论阶段不会自己开始推进");

// 讨论中的计划卡片
w.eval(`status: 0`);
w.eval(`showPlanCard(${JSON.stringify({
  id: "p1",
  kind: "goal",
  text: "1. 读现有文档\n2. 补错误码表\n3. 自检一遍",
  status: "proposed",
  objective: "把接口文档补齐",
})})`);
await sleep(150);
const goalCard = d.querySelector("#plancard");
ok(!goalCard.classList.contains("hidden"), "讨论时出计划卡片");
ok(goalCard.textContent.includes("目标拆解"), "卡片标明去了目标模式");
ok(goalCard.querySelector("#plan-approve").textContent.includes("开始推进"), "按钮是「按这个计划开始推进」");
ok(goalCard.querySelector("#plan-tweak") !== null, "有「再讨论一下」（继续聊）");

// 卡片上直接开始推进
goalCard.querySelector("#plan-approve").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(700);
const goalCall = calls.find((c) => c.url.endsWith("/api/goal") && c.method === "POST");
ok(!!goalCall, "点「开始推进」才调 /api/goal");
ok(goalCall?.body.objective === "把接口文档补齐", "目标传对");
ok((goalCall?.body.planText || "").includes("补错误码"), "把这份计划一起传过去");
ok(goalCall?.body.maxRounds === 0, "轮次不限");
ok(goalCard.classList.contains("hidden"), "开始后卡片收起");
ok(strip.textContent.includes("推进中"), `目标条变成进度：${strip.textContent.trim()}`);

// 推进中的状态
w.eval(`paintGoalChip(${JSON.stringify({ status: "active", rounds: 3, maxRounds: 0, spent: 0.42, objective: "把接口文档补齐", costLimit: 3 })})`);
await sleep(80);
ok(strip.textContent.includes("第 3 轮") && strip.textContent.includes("0.42"), `进度：${strip.textContent.trim()}`);
ok(d.querySelector("#btn-goal-chip").textContent.includes("🎯 3"), `角标：${d.querySelector("#btn-goal-chip").textContent}`);

// 结束 → 目标条消失
w.eval(`paintGoalChip(null)`);
ok(strip.classList.contains("hidden"), "目标结束后目标条消失");
ok(d.querySelector("#btn-goal-chip").classList.contains("hidden"), "角标也消失");

// 取消讨论
w.eval(`els.input.value = "/goal 换个目标"; sendMessage();`);
await sleep(400);
ok(!d.querySelector("#goalstrip").classList.contains("hidden"), "又重新进入讨论");
d.querySelector("#goalstrip-cancel").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(300);
ok(d.querySelector("#goalstrip").classList.contains("hidden"), "取消后目标条收起");
ok(calls.some((c) => c.url.includes("/api/plan-action") && c.body.action === "reject"), "取消会清掉草稿");
// ---------------------------------------------------------------- 批量排队
// ---------------------------------------------------------------- 目标运行中插嘴
console.log("②b 目标运行中插嘴");
w.eval(`paintGoalChip(${JSON.stringify({ status: "active", rounds: 2, maxRounds: 0, spent: 0.2, objective: "把接口文档补齐", costLimit: 3, notes: [] })})`);
const sendN1 = calls.filter((c) => c.url.includes("/api/send")).length;
w.eval(`els.input.value = "等等，README 先别动"; sendMessage();`);
await sleep(500);
const sayCall = calls.find((c) => c.url.includes("/api/goal-action") && c.body.action === "say");
ok(!!sayCall, "跑着的时候发消息 → 走 goal-action/say");
ok((sayCall?.body.text || "").includes("README"), "把这句话原样带上");
ok(calls.filter((c) => c.url.includes("/api/send")).length === sendN1, "不会另起一轮普通对话");
ok(d.querySelector("#messages").textContent.includes("下一轮开始就带上"), "对话里提示已记下");
ok(d.querySelector("#input").value === "", "输入框已清空");
w.eval(`paintGoalChip(${JSON.stringify({ status: "active", rounds: 2, maxRounds: 0, spent: 0.2, objective: "x", costLimit: 3, notes: [{ text: "README 先别动" }] })})`);
ok(d.querySelector("#goalstrip").textContent.includes("1 条补充待带入"), `目标条提示：${d.querySelector("#goalstrip-text").textContent}`);
w.eval(`paintGoalChip(null)`);

// ---------------------------------------------------------------- 打断当前轮
console.log("②c 打断当前轮");
w.eval(`paintGoalChip(${JSON.stringify({ status: "active", rounds: 2, maxRounds: 0, spent: 0.2, objective: "x", costLimit: 3, notes: [] })})`);
await sleep(80);
const brkBtn = d.querySelector("#goalstrip-break");
ok(!brkBtn.classList.contains("hidden"), "推进中有「⚡ 打断」");
w.eval(`els.input.value = "方向错了，只改 src/a.js";`);
brkBtn.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(500);
const brkCall = calls.find((c) => c.url.includes("/api/goal-action") && c.body.interrupt === true);
ok(!!brkCall, "打断会调 goal-action 且带 interrupt");
ok((brkCall?.body.text || "").includes("src/a.js"), "带上输入框里的内容");
ok(d.querySelector("#messages").textContent.includes("已打断当前轮"), "对话里提示已打断");
ok(d.querySelector("#input").value === "", "输入框已清空");
w.eval(`paintGoalChip(null)`);

console.log("③ 批量排队");
// 上一节批准计划时开启了外部轮次，这里先复位
w.eval(`state.busy = false; state.busyIds.clear(); state.turn = null; els.stop.classList.add("hidden"); state.queue = []; renderQueue();`);
ok(w.eval(`JSON.stringify(splitBatch("a\\nb\\nc"))`) === '["a","b","c"]', "按行切分");
ok(w.eval(`JSON.stringify(splitBatch("第一段\\n多行\\n---\\n第二段"))`) === '["第一段\\n多行","第二段"]', "按 --- 切块");
ok(w.eval(`JSON.stringify(splitBatch("  \\n\\n "))`) === "[]", "空内容切出 0 条");

d.querySelector("#btn-batch").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(400);
const bb = d.querySelector("#drawer-body");
ok(bb.querySelector("#batch-text") !== null, "有批量输入框");
bb.querySelector("#batch-text").value = "问题一\n问题二\n问题三";
bb.querySelector("#batch-delay").value = "0";
const sendN0 = calls.filter((c) => c.url.includes("/api/send")).length;
bb.querySelector("#batch-start").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(500);
ok(w.eval(`state.batch.items.length`) === 3, "队列里 3 条");
ok(w.eval(`state.batch.running`) === true, "处于运行状态");
ok(d.querySelector("#status-text").textContent.includes("批量 1/3"), `状态栏：${d.querySelector("#status-text").textContent}`);
ok(calls.filter((c) => c.url.includes("/api/send")).length - sendN0 === 1, "只发了第一条");

w.eval(`finishTurn()`);
await sleep(400);
ok(w.eval(`state.batch.idx`) === 1, "第一条结束后 idx 前进");
ok(d.querySelector("#status-text").textContent.includes("批量 2/3"), `状态栏：${d.querySelector("#status-text").textContent}`);

w.eval(`finishTurn()`);
await sleep(300);
w.eval(`finishTurn()`);
await sleep(400);
ok(w.eval(`state.batch.running`) === false, "跑完自动停");
ok(d.body.textContent.includes("批量排队完成"), "对话里留下完成记录");

// ---------------------------------------------------------------- 备份
console.log("④ 备份 / 还原");
d.querySelector("#btn-backup").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(500);
const bk = d.querySelector("#drawer-body");
ok(bk.textContent.includes("claude-20261029-120000.zip"), "列出已有备份");
ok(bk.textContent.includes("MB"), "显示大小");
bk.querySelector("#backup-now").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(600);
ok(calls.some((c) => c.url.endsWith("/api/backup") && c.method === "POST"), "立即备份会调接口");
ok(d.querySelector("#status-text").textContent.includes("已备份"), `状态栏：${d.querySelector("#status-text").textContent}`);

await sleep(400);
const restoreBtn = d.querySelector("#drawer-body [data-restore]");
ok(!!restoreBtn, "有还原按钮");
restoreBtn.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(600);
const rc = calls.find((c) => c.url.includes("/api/restore"));
ok(rc?.body.file === "claude-20261029-120000.zip", "还原带上了文件名");
ok(d.querySelector("#status-text").textContent.includes("已还原"), `状态栏：${d.querySelector("#status-text").textContent}`);

console.log("控制台异常:", logs.length ? logs.slice(0, 3) : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");



