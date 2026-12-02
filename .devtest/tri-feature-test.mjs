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

await sleep(2200);

// 只画最近 80 条窗口，得挑一个「窗口里确实有你发的消息」的会话，
// 否则跑到一半的长会话（最近 80 条全是工具调用）会让大纲/编辑这些断言落空
const list = (await (await fetch(`${BASE}/api/sessions`)).json()).sessions;
async function pickWithUserMsg() {
  for (const x of list.filter((y) => (y.messages || 0) > 6)) {
    try {
      const d = await (await fetch(`${BASE}/api/session?id=${x.id}`)).json();
      const win = (d.items || []).slice(-80);
      if (win.some((i) => i.kind === "user" && String(i.text || "").trim())) return x;
    } catch { /* 跳过读不出来的 */ }
  }
  return list.find((x) => (x.messages || 0) > 6) || list[0];
}
const s = await pickWithUserMsg();
await window.openSession(s.id, s.cwd);
await sleep(900);

console.log("② 消息大纲");
const users = doc.querySelectorAll('.msg[data-role="user"]').length;
$("#btn-outline").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(250);
ok(!$("#outline").classList.contains("hidden"), "大纲已展开");
const items = doc.querySelectorAll(".outline-item").length;
ok(items === users, `大纲条数 ${items} 与用户消息 ${users} 一致`);
const first = doc.querySelector(".outline-item");
ok(first.textContent.includes("1."), `首条编号：${first.textContent.trim().slice(0, 20)}`);
first.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(200);
ok(doc.querySelectorAll(".msg.flash").length === 1, "点击后目标消息高亮");

console.log("⑤ 编辑上一条");
const editBtn = doc.querySelector(".msg.user .msg-edit");
ok(!!editBtn, "用户消息上有编辑按钮");
editBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(200);
ok(!$("#editmodal").classList.contains("hidden"), "编辑弹窗打开");
const prefill = $("#edit-text").value;
ok(prefill.length > 0, `预填内容 ${prefill.slice(0, 30)}`);
$("#edit-cancel").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(150);
ok($("#editmodal").classList.contains("hidden"), "取消后关闭");

console.log("⑥ 文件预览");
await window.openPreview("D:\\tools\\claude-gui\\README.md");
await sleep(600);
ok(doc.querySelectorAll(".preview-md").length === 1, "Markdown 渲染为 HTML");
ok($("#drawer-body").textContent.includes("启动"), "内容非空");

await window.openPreview("D:\\zs\\oa\\办公网-中间集群-内网架构图.png");
await sleep(600);
ok(doc.querySelectorAll("img.preview-img").length === 1, "图片预览");
ok($("img.preview-img").src.startsWith("data:image/png;base64,"), "使用 data URL");

await window.openPreview("D:\\zs\\oa\\办公网-中间集群-内网架构图.html");
await sleep(700);
ok(doc.querySelectorAll("iframe.preview-frame").length === 1, "HTML 用沙箱 iframe");
ok(doc.querySelector("iframe.preview-frame").getAttribute("sandbox") === "", "iframe 已禁用脚本");

await window.openPreview("D:\\tools\\claude-gui\\folder-picker.ps1");
await sleep(600);
ok(doc.querySelectorAll("pre.preview-text").length === 1, "纯文本预览");

console.log("控制台异常:", logs.length ? logs.slice(0, 5) : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
