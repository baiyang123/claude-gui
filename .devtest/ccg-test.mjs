import { JSDOM, VirtualConsole } from "jsdom";

const BASE = "http://127.0.0.1:7788";
const logs = [];
const vc = new VirtualConsole();
vc.on("jsdomError", (e) => logs.push("jsdomError: " + (e.detail?.message || e.message)));
const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(url) {
  const dom = await JSDOM.fromURL(url, {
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
  await sleep(2600);
  return dom;
}

console.log("① ccg：?cwd= 直达已有会话");
const dom1 = await open(`${BASE}/?cwd=${encodeURIComponent("D:\\zs\\oa")}`);
const w1 = dom1.window;
const d1 = w1.document;
ok(d1.querySelector("#cwd").value === "D:\\zs\\oa", `工作目录已填：${d1.querySelector("#cwd").value}`);
ok(w1.localStorage.getItem("lastCwd") === "D:\\zs\\oa", "记住了目录");
const opened = d1.querySelectorAll("#messages .msg").length;
ok(opened > 0, `自动打开了该目录最近的会话（${opened} 条消息）`);
ok(d1.querySelector("#status-text").textContent.includes("已定位到"), `状态栏：${d1.querySelector("#status-text").textContent.slice(0, 40)}`);
dom1.window.close();

console.log("② ccg：?cwd= 指向没有会话的目录");
const empty = "D:\\tools\\claude-gui\\.devtest\\nosession";
const dom2 = await open(`${BASE}/?cwd=${encodeURIComponent(empty)}`);
const d2 = dom2.window.document;
ok(d2.querySelector("#cwd").value === empty, "工作目录已填");
ok(d2.querySelector("#messages .empty") !== null, "显示了空状态提示");
ok((d2.querySelector("#messages .empty").textContent || "").includes("还没有会话"), "文案正确");
ok(d2.querySelectorAll("#messages .msg").length === 0, "没有误开别的会话");
dom2.window.close();

console.log("③ 长回复折叠");
const dom3 = await open(`${BASE}/`);
const w3 = dom3.window;
const d3 = w3.document;
w3.eval(`
  const long = "这是一段很长的分析内容，用来验证折叠。".repeat(80);
  const content = appendBubble("assistant", "", false);
  content.textContent = long;
  maybeCollapse(content);
`);
await sleep(200);
const target = [...d3.querySelectorAll("#messages .msg.assistant .content")].pop();
ok(target.classList.contains("collapsed"), "长回复被折叠");
const btn = target.closest(".msg").querySelector(".expand-btn");
ok(!!btn, "出现展开按钮");
ok(btn.textContent.includes("展开全文") && btn.textContent.includes("字"), `按钮文案：${btn.textContent}`);

btn.dispatchEvent(new w3.MouseEvent("click", { bubbles: true }));
ok(!target.classList.contains("collapsed"), "点击后展开");
ok(btn.textContent === "收起", `按钮变成：${btn.textContent}`);
btn.dispatchEvent(new w3.MouseEvent("click", { bubbles: true }));
ok(target.classList.contains("collapsed"), "再点收起");

// 短回复不折叠
w3.eval(`
  const c2 = appendBubble("assistant", "", false);
  c2.textContent = "短回复";
  maybeCollapse(c2);
`);
const short = [...d3.querySelectorAll("#messages .msg.assistant .content")].pop();
ok(!short.classList.contains("collapsed"), "短回复不折叠");

// 关掉开关后不再折叠
d3.querySelector("#btn-collapse").dispatchEvent(new w3.MouseEvent("click", { bubbles: true }));
ok(!target.classList.contains("collapsed"), "关掉开关后已有的会展开");
ok(target.closest(".msg").querySelector(".expand-btn") === null, "展开按钮被移除");
ok(w3.localStorage.getItem("collapseLong") === "0", "开关状态已记住");
w3.eval(`
  const c3 = appendBubble("assistant", "", false);
  c3.textContent = "又一段很长的内容".repeat(200);
  maybeCollapse(c3);
`);
const c3 = [...d3.querySelectorAll("#messages .msg.assistant .content")].pop();
ok(!c3.classList.contains("collapsed"), "关闭后新消息不折叠");
ok(!d3.querySelector("#btn-collapse").classList.contains("on"), "按钮显示为关");
dom3.window.close();

console.log("控制台异常:", logs.length ? logs.slice(0, 3) : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
