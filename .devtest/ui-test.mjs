import { JSDOM, VirtualConsole } from "jsdom";

const BASE = "http://127.0.0.1:7788";

async function pickSession() {
  const list = (await (await fetch(`${BASE}/api/sessions`)).json()).sessions || [];
  const want = process.argv[2];
  if (want) {
    const r = await fetch(`${BASE}/api/session?id=${want}`);
    if (r.ok) return want;
    console.log(`指定会话 ${want} 不可用（可能已删除），改用列表第一个`);
  }
  const withMsgs = list.find((s) => (s.messages || 0) > 4) || list[0];
  if (!withMsgs) throw new Error("没有可用会话");
  return withMsgs.id;
}
const sessionId = await pickSession();

const vc = new VirtualConsole();
const logs = [];
vc.on("jsdomError", (e) => logs.push("jsdomError: " + (e.detail?.message || e.message)));

const dom = await JSDOM.fromURL(`${BASE}/`, {
  runScripts: "dangerously",
  resources: "usable",
  pretendToBeVisual: true,
  virtualConsole: vc,
  beforeParse(window) {
    window.matchMedia = () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {} });
    window.EventSource = class { constructor() { this.readyState = 0; } close() {} addEventListener() {} };
    window.fetch = (input, init) => fetch(new URL(typeof input === "string" ? input : input.url, BASE).toString(), init);
    window.prompt = () => "重命名后的标题";
    window.confirm = () => true;
  },
});

const { window } = dom;
const doc = window.document;
const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await sleep(2200);
await window.openSession(sessionId);
await sleep(300);

console.log("1) 用量面板");
await window.openUsage();
await sleep(600);
ok(!doc.querySelector("#drawer").classList.contains("hidden"), "抽屉已打开");
ok(doc.querySelector("#drawer-title").textContent.includes("用量"), "标题正确：" + doc.querySelector("#drawer-title").textContent);
ok(doc.querySelectorAll(".usage-table tbody tr").length > 0, `用量表格行数 ${doc.querySelectorAll(".usage-table tbody tr").length}`);
window.closeDrawer();

console.log("2) 改动面板");
await window.openChanges();
await sleep(600);
ok(!doc.querySelector("#drawer").classList.contains("hidden"), "抽屉已打开");
const changeFiles = doc.querySelectorAll(".change-file").length;
const empty = doc.querySelector(".drawer-empty");
ok(changeFiles > 0 || !!empty, `改动文件数 ${changeFiles}${empty ? "（空态提示）" : ""}`);
window.closeDrawer();

console.log("3) 命令面板");
window.openPalette();
await sleep(150);
ok(!doc.querySelector("#palette").classList.contains("hidden"), "面板已打开");
ok(doc.querySelectorAll(".palette-item").length === 6, `命令数 ${doc.querySelectorAll(".palette-item").length}`);
doc.querySelector("#palette-input").value = "cost";
doc.querySelector("#palette-input").dispatchEvent(new window.Event("input"));
await sleep(120);
ok(doc.querySelectorAll(".palette-item").length === 1, "过滤后只剩 1 条");
window.closePalette();

console.log("4) 全文检索");
doc.querySelector("#search").value = "隔离";
await window.runSearch();
await sleep(1500);
const hits = doc.querySelectorAll(".hit").length;
ok(!!hits, `命中 ${hits} 个会话`);
ok(doc.querySelectorAll(".hit mark").length > 0, "关键词高亮存在");
window.exitSearch();
await sleep(200);
ok(doc.querySelectorAll(".group").length > 0, "退出检索后恢复目录分组");

console.log("5) 会话行操作按钮");
ok(doc.querySelectorAll(".row-actions button").length >= 5, "操作按钮已渲染");

console.log("控制台异常:", logs.length ? logs.slice(0, 5) : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
