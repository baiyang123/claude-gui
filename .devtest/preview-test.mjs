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
const click = (el) => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
const dbl = (el) => el.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));

await sleep(2200);
$("#cwd").value = "D:\\zs\\oa";
window.switchSideTab("files");
await sleep(1200);

const fileEl = [...doc.querySelectorAll('.tree-item[data-dir="0"]')][0];
ok(!!fileEl, "找到文件节点：" + (fileEl?.textContent || "").trim());

console.log("① 双击不应插入 @");
const before = $("#input").value;
click(fileEl);
await sleep(80);
click(fileEl);
dbl(fileEl);
await sleep(500);
ok($("#input").value === before, `输入框未变化（原 "${before}"，现 "${$("#input").value}"）`);
ok(!$("#drawer").classList.contains("hidden"), "双击打开了预览");

console.log("② 单击仍然插入 @");
window.closeDrawer();
const el2 = [...doc.querySelectorAll('.tree-item[data-dir="0"]')][2];
click(el2);
await sleep(400);
ok($("#input").value.startsWith("@"), `单击插入：${$("#input").value.slice(0, 40)}`);
ok($("#input").value.split("@").length - 1 === 1, "只插入了一次 @");

console.log("③ 各格式预览");
async function preview(path, check, label) {
  await window.openPreview(path);
  await sleep(500);
  const body = $("#drawer-body");
  ok(check(body), label);
}

await preview(process.env.TEMP + "\\preview-table.docx", (b) =>
  b.querySelectorAll("table.preview-sheet tbody tr").length === 3 &&
  b.textContent.includes("和原图相比") &&
  !b.textContent.includes("<w:"), "docx 正文 + 表格还原");
await preview("D:\\zs\\oa\\办公网-中间集群-内网架构说明.docx", (b) =>
  b.querySelectorAll(".doc-p").length > 5 &&
  b.textContent.includes("中间集群") &&
  !b.textContent.includes("<w:"), "真实文档无 XML 残留");
await preview(process.env.TEMP + "\\preview-test.xlsx", (b) => b.querySelectorAll("table.preview-sheet tbody tr").length === 3 && b.textContent.includes("负责人"), "xlsx 表格");
await preview(process.env.TEMP + "\\preview-test.zip", (b) => b.querySelectorAll(".zip-item").length === 2, "zip 条目列表");
await preview("D:\\tools\\claude-gui\\README.md", (b) => b.querySelectorAll(".preview-md").length === 1, "markdown 渲染");
await preview("D:\\tools\\claude-gui\\server.mjs", (b) => b.querySelectorAll("pre.preview-text").length === 1, "代码当文本");

const acts = $("#drawer-body").querySelectorAll("[data-open]");
ok(acts.length === 2, `预览面板有 ${acts.length} 个系统操作按钮`);

console.log("控制台异常:", logs.length ? logs.slice(0, 5) : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
