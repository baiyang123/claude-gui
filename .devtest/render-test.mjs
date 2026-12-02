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
console.log("session:", sessionId);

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
    window.matchMedia = () => ({
      matches: false,
      media: "",
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    });
    window.EventSource = class {
      constructor() { this.readyState = 0; }
      close() {}
      addEventListener() {}
    };
    window.fetch = (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.url, BASE).toString();
      return fetch(url, init);
    };
  },
});

const { window } = dom;
await new Promise((r) => setTimeout(r, 2500)); // 等 boot() 跑完

const before = window.document.querySelectorAll(".msg").length;
await window.openSession(sessionId);
await new Promise((r) => setTimeout(r, 400));

const doc = window.document;
const groups = doc.querySelectorAll("#session-list .group");
const groupHeads = doc.querySelectorAll("#session-list .group-head");
const sessionRows = doc.querySelectorAll("#session-list .session");
const msgs = doc.querySelectorAll("#messages .msg");
const tools = doc.querySelectorAll("#messages .tool");
const toolsOpenable = doc.querySelectorAll("#messages .tool .tool-head");
const failed = doc.body.textContent.match(/\[渲染失败\][^\n]{0,80}/g) || [];
const imgs = doc.querySelectorAll("#messages img.msg-img");
const transcript = await (await fetch(`${BASE}/api/session?id=${sessionId}`)).json();
// 客户端只画最近 HISTORY_WINDOW 条（state.loadedFrom 起），按这个窗口算期望值
const from = window.eval("state.loadedFrom") || 0;
const winItems = transcript.items.slice(from);
// 只有真正会画成气泡的条目才算：tool_result / 纯 tool_use 会被并进上一张工具卡
const visible = winItems.filter(
  (i) => (i.kind === "user" || i.kind === "assistant") && String(i.text || "").trim().length > 0
);
const expectMsgs = visible.length;
const expectTools = winItems.filter((i) => i.kind === "tool_use").length;
const expectImgs = visible.reduce((n, i) => n + (i.images?.length || 0), 0);

console.log("session:", sessionId);
console.log("启动后残留 .msg:", before);
console.log("侧栏目录分组:", groups.length, "个 / 分组头", groupHeads.length, "/ 会话行", sessionRows.length);
console.log("历史条目 期望 user+assistant =", expectMsgs, " 实际 .msg =", msgs.length);
console.log("工具卡片 期望 =", expectTools, " 实际 =", tools.length, " 可点击头部 =", toolsOpenable.length);
console.log("历史图片 期望 =", expectImgs, " 实际 img.msg-img =", imgs.length);
console.log("渲染失败条目:", failed.length ? failed : "无");
console.log("首条消息文本:", (msgs[0]?.textContent || "").slice(0, 60).replace(/\s+/g, " "));
console.log("末条消息文本:", (msgs[msgs.length - 1]?.textContent || "").slice(0, 60).replace(/\s+/g, " "));
console.log("控制台异常:", logs.length ? logs.slice(0, 5) : "无");
console.log("客户端 state.items =", window.eval("state.items.length"), " API items =", transcript.items.length,
  " loadedFrom =", window.eval("state.loadedFrom"));
{
  const byKind = {};
  for (const i of transcript.items) byKind[i.kind] = (byKind[i.kind] || 0) + 1;
  console.log("API 条目分布:", JSON.stringify(byKind));
  const cbyKind = {};
  for (const i of window.eval("JSON.parse(JSON.stringify(state.items))")) cbyKind[i.kind] = (cbyKind[i.kind] || 0) + 1;
  console.log("客户端条目分布:", JSON.stringify(cbyKind));
}

// 一段里较短的中间回答会被折进工具堆里（只留最后一段回答），所以 .msg 会少于“带文字的条目数”；
// 但每条用户消息必须都在，且不能画得比候选还多。
const usersWithText = winItems.filter((i) => i.kind === "user" && String(i.text || "").trim()).length;
const countOk = msgs.length >= usersWithText && msgs.length <= expectMsgs;
if (!countOk) console.log(`  条目数不对：应有 ${usersWithText}~${expectMsgs} 条气泡，实际 ${msgs.length}`);
const ok = countOk && failed.length === 0 && logs.length === 0 && imgs.length === expectImgs;
console.log(ok ? "\nRESULT: PASS" : "\nRESULT: FAIL");
process.exit(ok ? 0 : 1);


