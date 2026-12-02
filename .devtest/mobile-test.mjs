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
    window.fetch = (input, init) => fetch(new URL(typeof input === "string" ? input : input.url, BASE).toString(), init);
    window.HTMLElement.prototype.scrollIntoView = function () {};
    window.navigator.clipboard = { writeText: async () => {} };
  },
});

const w = dom.window;
const d = w.document;
await sleep(2500);
const input = d.querySelector("#input");
const menu = d.querySelector("#slashmenu");
const type = (v) => {
  input.value = v;
  input.dispatchEvent(new w.Event("input", { bubbles: true }));
};
const key = (k) => input.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

console.log("① 斜杠命令菜单");
ok(menu.classList.contains("hidden"), "初始不显示");
type("/");
await sleep(50);
ok(!menu.classList.contains("hidden"), "输入 / 后弹出");
const items = [...menu.querySelectorAll(".slash-item")];
ok(items.length >= 15, `列出 ${items.length} 条命令`);
ok(items[0].querySelector("code").textContent.startsWith("/"), `第一条：${items[0].textContent.trim().slice(0, 30)}`);
ok(items[0].classList.contains("active"), "默认选中第一条");
ok(items.every((b) => b.querySelector("span").textContent.length > 0), "每条都有说明");

key("ArrowDown");
await sleep(30);
ok([...menu.querySelectorAll(".slash-item")][1].classList.contains("active"), "↓ 移动到第二条");

type("/co");
await sleep(50);
const filtered = [...menu.querySelectorAll(".slash-item")].map((b) => b.querySelector("code").textContent);
ok(filtered.length >= 3 && filtered.every((c) => c.startsWith("/co")), `过滤 /co → ${filtered.join(" ")}`);
ok(!filtered.includes("/model"), "不匹配的没出现");

key("Enter");
await sleep(50);
ok(input.value === "/compact " || input.value.startsWith("/co"), `回车填入：${input.value.trim()}`);
ok(menu.classList.contains("hidden"), "填入后菜单关闭");

type("/zzz");
await sleep(50);
ok(menu.classList.contains("hidden"), "无匹配时自动关闭");

type("普通消息");
await sleep(50);
ok(menu.classList.contains("hidden"), "普通文本不弹菜单");

type("/cost");
await sleep(50);
key("Escape");
await sleep(30);
ok(menu.classList.contains("hidden"), "Esc 关闭菜单");

console.log("② 手机看进度面板");
// 先把局域网置为关闭，保证可重复运行
await fetch(`${BASE}/api/lan-toggle`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false }) });
d.querySelector("#btn-lan").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(700);
const body = d.querySelector("#drawer-body");
ok(!d.querySelector("#drawer").classList.contains("hidden"), "抽屉打开");
ok(d.querySelector("#drawer-title").textContent.includes("手机"), `标题：${d.querySelector("#drawer-title").textContent}`);
ok(body.textContent.includes("局域网"), "有说明文字");
const toggle = body.querySelector("#lan-toggle");
ok(!!toggle, "有开关按钮");

toggle.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(1200);
const url = d.querySelector("#lan-url")?.textContent || "";
ok(d.querySelector("#lan-url") !== null, "开启后显示地址");
ok(/^http:\/\/\d+\.\d+\.\d+\.\d+:\d+\/\?token=[0-9a-f]{32}$/.test(url), `地址格式正确：${url}`);
ok(!!d.querySelector("#lan-copy"), "有复制按钮");
ok(!!d.querySelector("#lan-rotate"), "有更换令牌按钮");

const lan = await (await fetch(`${BASE}/api/lan`)).json();
ok(lan.enabled === true, "服务端确认已开启");
const page = await fetch(lan.url);
const html = await page.text();
ok(page.status === 200 && html.includes("Claude Code"), "用该地址能拿到页面");
ok((page.headers.get("set-cookie") || "").includes("ccg_lan"), "首次访问种了 cookie");

// 关掉，免得一直开着
d.querySelector("#lan-toggle").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
await sleep(900);
ok((await (await fetch(`${BASE}/api/lan`)).json()).enabled === false, "已关闭");

console.log("③ 手机布局入口");
ok(d.querySelector("#btn-menu") !== null, "汉堡按钮存在");
d.querySelector("#btn-menu").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
ok(d.body.classList.contains("sidebar-open"), "点击后侧栏滑出");
d.querySelector("#btn-menu").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
ok(!d.body.classList.contains("sidebar-open"), "再点收起");

console.log("控制台异常:", logs.length ? logs.slice(0, 3) : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");

