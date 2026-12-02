import { JSDOM, VirtualConsole } from "jsdom";

const BASE = "http://127.0.0.1:7788";
const logs = [];
const vc = new VirtualConsole();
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

await sleep(2500);
const sessions = JSON.parse(await (await fetch(`${BASE}/api/sessions`)).text()).sessions;
// 自动标题只支持 Claude 会话；另外只画最近 80 条，得挑一个窗口里至少有两段对话的，
// 否则跑到一半的长会话（最近 80 条全是工具调用）会让时间戳断言落空
async function pickClaudeSession() {
  const candidates = sessions.filter((s) => s.engine !== "codex");
  for (const c of candidates) {
    try {
      const d = await (await fetch(`${BASE}/api/session?id=${c.id}`)).json();
      const win = (d.items || []).slice(-80);
      const bubbles = win.filter((i) => (i.kind === "user" || i.kind === "assistant") && String(i.text || "").trim());
      if (bubbles.length >= 2) return c;
    } catch { /* 跳过 */ }
  }
  return candidates[0] || sessions[0];
}
const picked = await pickClaudeSession();
const sid = picked.id;

console.log("③ 消息时间戳");
await window.openSession(sid, picked.cwd);
await sleep(1200);
const times = [...doc.querySelectorAll(".msg-time")];
const bubbles = [...doc.querySelectorAll('.msg[data-role="user"], .msg[data-role="assistant"]')];
ok(times.length >= 2 && times.length === bubbles.length, `渲染出 ${times.length} 个时间戳（${bubbles.length} 条消息）`);
const first = times[0]?.textContent || "";
ok(/^(\d{2}:\d{2}|\d{1,2}-\d{2} \d{2}:\d{2})$/.test(first), `格式正确：${first}`);
ok(times[0]?.title?.includes("T"), `悬停有完整时间：${times[0]?.title?.slice(0, 19)}`);
const tsSorted = [...doc.querySelectorAll(".msg")].map((m) => m.dataset.ts).filter(Boolean);
ok(tsSorted.length === [...doc.querySelectorAll(".msg")].length, "每条消息都带时间");

console.log("① 自动压缩开关");
ok($("#btn-auto").classList.contains("on"), "默认开启");
$("#btn-auto").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
ok(!$("#btn-auto").classList.contains("on"), "点击后可关闭");
ok(window.localStorage.getItem("autoCompact") === "0", "状态已记住");
window.eval(`
  state.busy = false;
  state.autoCompact = true;
  state.lastAutoCompact = 0;
  window.__sent = [];
  window.sendMessage = () => window.__sent.push(document.querySelector("#input").value);
  maybeAutoCompact({ tokens: 850000, limit: 1000000, percent: 85 });
`);
ok(window.eval("window.__sent.length") === 1, "超过 80% 会自动触发压缩");
ok(window.eval("window.__sent[0]") === "/compact", "自动发的是 /compact");
window.eval("window.__sent = []; maybeAutoCompact({ tokens: 500000, limit: 1000000, percent: 50 });");
ok(window.eval("window.__sent.length") === 0, "低于 80% 不会触发");
window.eval("state.autoCompact = false; window.__sent = []; maybeAutoCompact({ tokens: 950000, limit: 1000000, percent: 95 });");
ok(window.eval("window.__sent.length") === 0, "关掉后不触发");


console.log("④ 会话文件损坏检测 / 修复");
const health = await (await fetch(`${BASE}/api/session-health?id=${sid}`)).json();
ok(health.bad === 0, `当前文件无损坏（${health.lines} 行）`);
window.eval(`showBrokenBar(${JSON.stringify(sid)}, 3)`);
await sleep(100);
ok($(".broken-bar") !== null, "损坏横幅能渲染");
ok($(".broken-bar").textContent.includes("3"), "横幅里写了损坏行数");
doc.querySelector(".broken-bar").remove();

console.log("⑤ 搜索索引");
const t0 = Date.now();
const s1 = await (await fetch(`${BASE}/api/search?q=${encodeURIComponent("隔离")}`)).json();
const dt1 = Date.now() - t0;
const t1 = Date.now();
const s2 = await (await fetch(`${BASE}/api/search?q=${encodeURIComponent("隔离")}`)).json();
const dt2 = Date.now() - t1;
ok(s1.results.length > 0 && s2.total === s1.total, `两次结果一致（${s1.total} 个会话）`);
ok(dt2 <= dt1 + 80, `第二次不慢于第一次（${dt1}ms → ${dt2}ms）`);

console.log("⑥ 图片 OCR");
const ocr = await (await fetch(`${BASE}/api/ocr`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ path: "D:\\zs\\oa\\办公网-中间集群-内网架构图.png" }),
})).json();
ok(ocr.chars > 200, `识别出 ${ocr.chars} 字`);
ok(!/办 公 网/.test(ocr.text || ""), "字间空格已清理");
ok((ocr.text || "").includes("中间集群"), "内容正确（含「中间集群」）");
const bad = await (await fetch(`${BASE}/api/ocr`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ path: "D:\\zs\\oa\\没有这个.png" }),
})).json();
ok(!!bad.error, `不存在的文件给错误：${bad.error}`);

console.log("⑦ PWA");
const man = await (await fetch(`${BASE}/manifest.webmanifest`)).json();
ok(man.display === "standalone", "manifest 是 standalone");
ok(man.icons.length >= 2, `${man.icons.length} 个图标`);
const sw = await (await fetch(`${BASE}/sw.js`)).text();
ok(sw.includes("addEventListener(\"fetch\""), "service worker 已就位");
ok($('link[rel="manifest"]') !== null, "页面引用了 manifest");

console.log("控制台异常:", logs.length ? logs.slice(0, 4) : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");

