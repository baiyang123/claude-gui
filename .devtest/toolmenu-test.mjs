// 顶栏精简：「更多」菜单开合、分组、点完收起、窄屏不换行
import { JSDOM, VirtualConsole } from "jsdom";

const BASE = "http://127.0.0.1:7788";
const logs = [];
const vc = new VirtualConsole();
vc.on("jsdomError", (e) => logs.push("jsdomError: " + (e.detail?.message || e.message)));
const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dom = await JSDOM.fromURL(`${BASE}/`, {
  runScripts: "dangerously",
  resources: "usable",
  pretendToBeVisual: true,
  virtualConsole: vc,
  beforeParse(window) {
    window.matchMedia = () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {} });
    window.EventSource = class { constructor() { this.readyState = 0; } close() {} addEventListener() {} };
    window.HTMLElement.prototype.scrollIntoView = function () {};
    window.fetch = (input, init) => fetch(new URL(typeof input === "string" ? input : input.url, BASE).toString(), init);
  },
});
const w = dom.window;
const d = w.document;
await sleep(2600);

console.log("① 顶栏只留高频项");
const topbarBtns = [...d.querySelectorAll(".topbar .controls > button")].map((b) => b.id);
ok(topbarBtns.includes("btn-git"), "git 留在顶栏");
ok(topbarBtns.includes("btn-more"), "「更多」在顶栏");
ok(!topbarBtns.includes("btn-usage") && !topbarBtns.includes("btn-goal"), "低频按钮搬进菜单");
ok(topbarBtns.length <= 4, `顶栏按钮数 ${topbarBtns.length}（≤4）`);

console.log("② 菜单开合");
const menu = d.querySelector("#toolmenu");
const more = d.querySelector("#btn-more");
ok(menu.classList.contains("hidden"), "初始隐藏");
more.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(80);
ok(!menu.classList.contains("hidden"), "点击展开");
ok(more.classList.contains("on"), "按钮高亮");

const groups = [...menu.querySelectorAll(".tool-group")]
  .filter((g) => !g.classList.contains("hidden"))
  .map((g) => g.querySelector(".tool-group-title").textContent.trim());
ok(groups.join("/") === "会话/自动化/数据", `桌面端三个分组：${groups.join(" / ")}`);
ok(d.querySelector("#mp-group").classList.contains("hidden"), "桌面端不显示空的「模型 / 权限」组");
ok(d.querySelector("#mp-slot").closest(".controls") !== null, "桌面端模型/权限还在顶栏");
const items = [...menu.querySelectorAll(".tool-item")];
ok(items.length === 10, `菜单项 ${items.length} 个`);
const ids = items.map((b) => b.id);
for (const want of ["btn-changes", "btn-fork", "btn-memory", "btn-export", "btn-goal", "btn-batch", "btn-usage", "btn-backup", "btn-lan", "btn-theme"]) {
  if (!ids.includes(want)) ok(false, `缺少 ${want}`);
}
ok(ids.length === 10, "十个按钮都在菜单里");
ok(items.every((b) => b.querySelector(".tool-hint")?.textContent.trim().length > 2), "每项都有一句说明");

console.log("③ 关闭行为");
d.body.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(60);
ok(menu.classList.contains("hidden"), "点空白处收起");

more.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(60);
d.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
await sleep(60);
ok(menu.classList.contains("hidden"), "Esc 收起");

more.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(60);
menu.querySelector("#btn-backup").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(500);
ok(menu.classList.contains("hidden"), "点菜单项后自动收起");
ok(!d.querySelector("#drawer").classList.contains("hidden"), "对应的面板照样打开了");

console.log("④ 主题按钮文案不再撑破布局");
w.eval(`applyTheme("light")`);
await sleep(100);
const label = d.querySelector("#theme-label");
ok(!!label, "主题文案有独立标签");
ok(label.textContent.trim().length > 0 && label.textContent.length <= 4, `文案：${label.textContent}`);
ok(d.querySelector("#btn-theme").classList.contains("tool-item"), "主题是菜单项（不再占顶栏）");

console.log("⑤ 窄屏：模型 / 权限搬进「更多」");
w.innerWidth = 390;
w.eval(`applyTopbarLayout()`);
await sleep(80);
ok(!d.querySelector("#mp-group").classList.contains("hidden"), "窄屏显示「模型 / 权限」组");
ok(d.querySelector("#mp-slot")?.parentElement?.id === "mp-group", "两个下拉搬进了菜单");
ok(d.querySelectorAll("#mp-group select").length === 2, "模型和权限都在");
w.innerWidth = 1200;
w.eval(`applyTopbarLayout()`);
await sleep(80);
ok(d.querySelector("#mp-slot")?.closest(".controls") !== null, "回到宽屏又搬回顶栏");
ok(d.querySelector("#mp-group").classList.contains("hidden"), "宽屏又藏起来");

console.log("控制台异常:", logs.length ? logs.slice(0, 3) : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");

