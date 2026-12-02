import { JSDOM, VirtualConsole } from "jsdom";

const BASE = "http://127.0.0.1:7788";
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
    window.HTMLElement.prototype.scrollIntoView = function () {};
  },
});

const { window } = dom;
const doc = window.document;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const $ = (s) => doc.querySelector(s);
const cssVar = (n) => doc.documentElement.style.getPropertyValue(n);

await sleep(2200);

console.log("⑩ 侧栏宽度 / 字号");
$("#splitter").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, clientX: 310 }));
doc.dispatchEvent(new window.MouseEvent("mousemove", { bubbles: true, clientX: 420 }));
doc.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true }));
await sleep(100);
ok(cssVar("--side-w") === "420px", `拖动后侧栏宽度 ${cssVar("--side-w")}`);
ok(window.localStorage.getItem("sideW") === "420", "宽度已持久化");
$("#splitter").dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
await sleep(50);
ok(cssVar("--side-w") === "310px", `双击复位为 ${cssVar("--side-w")}`);

ok(cssVar("--fs") === "1", `初始字号倍率 ${cssVar("--fs")}`);
$("#fs-up").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
$("#fs-up").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(50);
ok(cssVar("--fs") === "1.2", `放大两档后 ${cssVar("--fs")}`);
$("#fs-down").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(50);
ok(cssVar("--fs") === "1.1", `缩小一档后 ${cssVar("--fs")}`);

console.log("⑥ 长会话分段渲染");
window.eval(`
  state.items = Array.from({ length: 300 }, (_, i) => ({ kind: "assistant", text: "历史消息 " + i }));
  renderWindow(300 - 80, true);
`);
await sleep(200);
ok(doc.querySelectorAll(".load-earlier").length === 1, "出现「显示更早」按钮");
ok($(".load-earlier").textContent.includes("220"), `按钮文案：${$(".load-earlier").textContent.trim()}`);
const rendered = window.eval("document.querySelectorAll('#messages .msg').length");
ok(rendered === 80, `只渲染了 ${rendered} 条（其余留待展开）`);
$(".load-earlier").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(200);
const after = window.eval("document.querySelectorAll('#messages .msg').length");
ok(after === 140, `展开一批后 ${after} 条`);

console.log("⑥b 直播消息在重绘时保留");
window.eval(`appendBubble("assistant", "这是一条直播中的新消息", false)`);
const liveBefore = window.eval(`document.querySelectorAll('[data-live="1"]').length`);
ok(liveBefore >= 1, `直播气泡已打标记（${liveBefore} 条）`);
window.eval(`renderWindow(0, false)`);
await sleep(150);
const kept = window.eval(`[...document.querySelectorAll('[data-live="1"]')].filter(el => el.textContent.includes("直播中的新消息")).length`);
ok(kept === 1, "重绘历史后直播消息仍在");
ok(window.eval(`document.querySelectorAll('#messages .msg').length`) === 300 + 1, "历史 300 条 + 直播 1 条");

console.log("⑦ 并排 diff");
const html = window.eval(`
  toolInputHtml("Edit", { file_path: "a.txt", old_string: "第一行\\n旧的第二行\\n第三行", new_string: "第一行\\n新的第二行\\n第三行\\n新增第四行" })
`);
const box = doc.createElement("div");
box.innerHTML = html;
doc.body.appendChild(box);
ok(box.querySelectorAll("table.sbs").length === 1, "生成并排表格");
ok(box.querySelectorAll("tr.sbs-del").length === 1, "有 1 行删除");
ok(box.querySelectorAll("tr.sbs-add").length === 2, "有 2 行新增");
ok(box.querySelectorAll("tr:not(.sbs-del):not(.sbs-add) td.sbs-l").length >= 2, "相同行两侧都显示");
ok(box.textContent.includes("旧的第二行") && box.textContent.includes("新的第二行"), "左右内容正确");

const uni = window.eval(`unifiedToSideBySide("diff --git a/x b/x\\n@@ -1,2 +1,2 @@\\n 不变\\n-删掉这行\\n+加上这行\\n")`);
const box2 = doc.createElement("div");
box2.innerHTML = uni;
ok(box2.querySelectorAll("tr.sbs-chg").length === 1, "unified diff 合并成一行两侧");
ok(box2.querySelectorAll("tr.sbs-hunk").length === 1, "保留了 @@ 分块标记");

console.log("④ 拖入任意文件");
$("#cwd").value = "D:\\zs\\oa";
$("#input").value = "";
await window.dropFileRefs([{ name: "OA整体规划.docx" }]);
await sleep(400);
ok($("#input").value.includes("@OA整体规划.docx"), `插入引用：${$("#input").value.trim()}`);
$("#input").value = "";
await window.dropFileRefs([{ name: "根本没有这个文件.xyz" }]);
await sleep(300);
ok($("#input").value === "", "找不到时不乱插");
ok($("#status-text").textContent.includes("没在"), `有提示：${$("#status-text").textContent.slice(0, 40)}`);

console.log("控制台异常:", logs.length ? logs.slice(0, 4) : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
