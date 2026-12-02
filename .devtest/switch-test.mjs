// 切会话：内容必须跟着换；连续工具调用要并成一张卡（仿 dsh）
import { JSDOM, VirtualConsole } from "jsdom";

const BASE = "http://127.0.0.1:7788";
const vc = new VirtualConsole();
const logs = [];
vc.on("jsdomError", (e) => logs.push("jsdomError: " + (e.detail?.message || e.message)));
vc.on("error", (...a) => logs.push("error: " + a.join(" ")));

const dom = await JSDOM.fromURL(`${BASE}/`, {
  runScripts: "dangerously",
  resources: "usable",
  pretendToBeVisual: true,
  virtualConsole: vc,
  beforeParse(window) {
    window.matchMedia = () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {} });
    window.EventSource = class { constructor() { this.readyState = 0; } close() {} addEventListener() {} };
    window.fetch = (input, init) => fetch(new URL(typeof input === "string" ? input : input.url, BASE).toString(), init);
    window.confirm = () => true;
    window.HTMLElement.prototype.scrollIntoView = function () {};
  },
});

const { window } = dom;
const doc = window.document;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); if (!c) process.exitCode = 1; };

await sleep(2400);

const list = (await (await fetch(`${BASE}/api/sessions`)).json()).sessions || [];
const withTools = [];
for (const s of list) {
  const t = await (await fetch(`${BASE}/api/session?id=${s.id}`)).json();
  const tools = (t.items || []).filter((i) => i.kind === "tool_use").length;
  withTools.push({ id: s.id, title: s.title, tools, items: t.items?.length || 0 });
}
withTools.sort((a, b) => b.tools - a.tools);
console.log("候选会话:", withTools.map((s) => `${s.title}(${s.tools} 次工具)`).join(" / "));
if (withTools.length < 2) { console.log("会话不足两个，跳过"); console.log("\nRESULT: PASS"); process.exit(0); }

const [A, B] = withTools;

console.log("① 打开 A");
await window.openSession(A.id);
await sleep(700);
const textA = doc.querySelector("#messages").textContent.replace(/\s+/g, " ").trim();
const msgsA = doc.querySelectorAll("#messages .msg").length;
const groupsA = doc.querySelectorAll("#messages .tgroup").length;
console.log(`  A=${A.title} msgs=${msgsA} 合并卡=${groupsA} 文本=${textA.slice(0, 50)}`);
ok(msgsA > 0, "A 有消息");

console.log("①b 显示更早：只往上插，不重画已有内容（滚动条不跳）");
const mEl = doc.querySelector("#messages");
const btnBefore = doc.querySelector(".load-earlier");
if (btnBefore) {
  const countBefore = mEl.children.length;
  const lastBefore = mEl.lastElementChild;
  const firstMsgBefore = doc.querySelector("#messages .msg");
  const fromBefore = window.eval("state.loadedFrom");
  const labelBefore = btnBefore.textContent.trim();
  btnBefore.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await sleep(400);
  const btnAfter = doc.querySelector(".load-earlier");
  ok(mEl.children.length > countBefore, `往上插了内容（${countBefore} → ${mEl.children.length} 块）`);
  ok(mEl.lastElementChild === lastBefore, "已有内容一个都没重画（最后一个节点还是原来那个）");
  ok(doc.querySelector("#messages .msg") === firstMsgBefore || firstMsgBefore.isConnected, "原来那条消息节点还在文档里（追加而非重建）");
  ok(window.eval("state.loadedFrom") < fromBefore, `起点从 ${fromBefore} 退到 ${window.eval("state.loadedFrom")}`);
  ok(mEl.firstElementChild === btnAfter && /显示更早的/.test(btnAfter.textContent), `按钮还在最上面且已更新：「${btnAfter.textContent.trim()}」`);
  console.log(`  按钮：「${labelBefore}」→「${btnAfter.textContent.trim()}」`);
} else {
  console.log("  （这个会话没到 80 条窗口，跳过）");
}
await window.openSession(A.id); // 复原，后面的断言按整窗重画来比
await sleep(600);

console.log("② 切到 B");
await window.openSession(B.id);
await sleep(700);
const textB = doc.querySelector("#messages").textContent.replace(/\s+/g, " ").trim();
const msgsB = doc.querySelectorAll("#messages .msg").length;
console.log(`  B=${B.title} msgs=${msgsB} 文本=${textB.slice(0, 50)}`);
ok(msgsB > 0, "B 有消息");
ok(textA !== textB, "切会话后内容确实换成了另一个会话");
ok(!textB.includes(textA.slice(0, 40)), "B 里没有 A 的残留开头");

console.log("③ 切回 A 还是 A");
await window.openSession(A.id);
await sleep(600);
const back = doc.querySelector("#messages").textContent.replace(/\s+/g, " ").trim();
ok(back === textA, "切回去内容一致（没有串台）");

console.log("③b 跑到一半切走再切回来，回合计数接着数（不归零、不重复）");
const liveTitle = () =>
  [...doc.querySelectorAll('[data-live="1"] .tstack-title')].map((e) => e.textContent.trim()).join(" / ");
window.eval("handleClaudeEvent")(A.id, { type: "assistant", message: { content: [{ type: "thinking", thinking: "合成思考一" }] } });
window.eval("handleClaudeEvent")(A.id, { type: "assistant", message: { content: [{ type: "thinking", thinking: "合成思考二" }] } });
await sleep(200);
const liveBefore = liveTitle();
const turnBefore = window.eval("state.turn");
const msgsBefore = doc.querySelectorAll("#messages .msg").length;
ok(/思考 2 段/.test(liveBefore), `切走前实时栈：${liveBefore || "(无)"}`);
await window.openSession(B.id);
await sleep(700);
// 切过去的时候，A 的实时回合不能跟着跑到 B 的画面里
ok(!liveTitle(), `切到 B 后没把 A 的活回合带过去（B 里实时栈：${liveTitle() || "空"}）`);
await window.openSession(A.id);
await sleep(900);
const liveAfter = liveTitle();
ok(/思考 2 段/.test(liveAfter), `切回后计数没归零：${liveAfter || "(无)"}`);
ok(window.eval("state.turn") === turnBefore, "回来还是同一个回合对象");
ok(doc.querySelectorAll("#messages .msg").length === msgsBefore, "历史没有把这一轮重画一遍（不重复）");
window.eval("handleClaudeEvent")(A.id, { type: "assistant", message: { content: [{ type: "thinking", thinking: "合成思考三" }] } });
await sleep(200);
ok(/思考 3 段/.test(liveTitle()), `接着还能往上数：${liveTitle() || "(无)"}`);
// 这一轮没结束，清掉它，别影响后面的断言
window.eval("state.turn = null; state.liveCache.clear();");

console.log("④ 连续工具调用并成一张卡");
const grp = doc.querySelector("#messages .tgroup") || (await (async () => {
  await window.openSession(withTools[0].id);
  await sleep(500);
  return doc.querySelector("#messages .tgroup");
})());
if (grp) {
  const title = grp.querySelector(".tgroup-title")?.textContent || "";
  const rows = grp.querySelectorAll(".tgroup-row").length;
  const stat = grp.querySelector(".tstat")?.textContent || "";
  console.log(`  卡片标题：「${title}」 行数=${rows} 统计=${stat}`);
  ok(rows >= 2, `一张卡里装了 ${rows} 次调用`);
  ok(/个文件|条命令|次搜索|次工具调用/.test(title), `标题是人话：${title}`);
  // 非回答内容默认叠起来，点一下才展开（有改动的那段除外，改动走末尾的「已编辑 N 个文件」卡）
  const hasEdits = /已编辑/.test(title);
  ok(grp.classList.contains("open") === hasEdits, hasEdits ? "改动卡默认展开（列文件）" : "默认叠起来");
  grp.querySelector(".tgroup-head").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await sleep(50);
  ok(grp.classList.contains("open") !== hasEdits, "点标题能展开/收起");
  grp.querySelector(".tgroup-head").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
} else {
  console.log("  （这个会话没有连续工具调用，跳过分组断言）");
}

console.log("⑤ 工具卡标题不再出现 {}");
const sums = [...doc.querySelectorAll("#messages .tool-sum")].map((x) => x.textContent.trim());
const bad = sums.filter((s) => s === "{}");
ok(bad.length === 0, `工具摘要没有裸 {} （共 ${sums.length} 张单卡）`);

console.log("⑥ 历史里改过文件的那一轮末尾有改动卡");
const changed = doc.querySelectorAll("#messages .tchanged");
const rowsCh = doc.querySelectorAll("#messages .tchanged-row");
console.log(`  改动卡 ${changed.length} 张 / 文件行 ${rowsCh.length} 条`);
ok(changed.length > 0 ? rowsCh.length >= changed.length : true, "改动卡里列了文件");
if (changed.length) {
  const t = changed[0].querySelector(".tchanged-title").textContent;
  ok(/已编辑 \d+ 个文件/.test(t), `改动卡标题：${t}`);
}

console.log("控制台异常:", logs.length ? logs.slice(0, 3) : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
