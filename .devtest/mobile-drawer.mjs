// 手机视图：侧栏抽屉的宽度 / 关闭 / 选完会话自动收起
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9343;
const profile = path.join(os.tmpdir(), "edge-mob-" + Date.now());
const outPng = process.argv[2] || path.join(os.tmpdir(), "ccg-shot-mobile.png");

const edge = spawn(
  EDGE,
  ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--window-size=390,844", "--hide-scrollbars", "about:blank"],
  { stdio: "ignore", windowsHide: true }
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWs() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === "page");
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch { /* 还没起来 */ }
    await sleep(300);
  }
  throw new Error("CDP 没起来");
}

const ws = new WebSocket(await getWs());
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
};
const send = (method, params = {}) =>
  new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });

const ev = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true });
  if (r.exceptionDetails) return "ERR:" + (r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
};
const shot = async (file) => {
  const s = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  fs.writeFileSync(file, Buffer.from(s.data, "base64"));
};

await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await send("Page.navigate", { url: "http://127.0.0.1:7788/" });
await sleep(4000);
console.log("页面：", await ev(`location.href`), "readyState", await ev(`document.readyState`));

console.log("① 初始");
console.log("  open =", await ev(`document.body.classList.contains("sidebar-open")`));
console.log("  sidebar 左边界 =", await ev(`Math.round(document.querySelector(".sidebar").getBoundingClientRect().right)`), "(<=0 表示在屏幕外)");

console.log("② 点 ☰");
await ev(`document.querySelector("#btn-menu").click()`);
await sleep(500);
console.log("  open =", await ev(`document.body.classList.contains("sidebar-open")`));
const w = await ev(`Math.round(document.querySelector(".sidebar").getBoundingClientRect().width)`);
console.log(`  宽度 ${w}px / 屏宽 ${await ev(`innerWidth`)}px = ${Math.round((w / (await ev(`innerWidth`))) * 100)}%`);
console.log("  遮罩可点 =", await ev(`getComputedStyle(document.querySelector("#scrim")).pointerEvents`));
await shot(outPng);
console.log("  截图:", outPng);

console.log("③ 点遮罩");
await ev(`document.querySelector("#scrim").click()`);
await sleep(400);
console.log("  open =", await ev(`document.body.classList.contains("sidebar-open")`));

console.log("④ 打开后点第一个会话");
await ev(`document.querySelector("#btn-menu").click()`);
await sleep(400);
const before = await ev(`state.current`);
console.log("  会话数 =", await ev(`document.querySelectorAll(".session").length`));
await ev(`document.querySelectorAll(".session")[0].click()`);
await sleep(1800);
console.log(`  current: ${before} → ${await ev(`state.current`)}`);
console.log("  抽屉收起 =", !(await ev(`document.body.classList.contains("sidebar-open")`)));
console.log("  消息条数 =", await ev(`document.querySelectorAll("#messages .msg").length`));

console.log("⑤ ✕ 关闭");
await ev(`document.querySelector("#btn-menu").click()`);
await sleep(400);
await ev(`document.querySelector("#btn-sidebar-close").click()`);
await sleep(300);
console.log("  open =", await ev(`document.body.classList.contains("sidebar-open")`));

ws.close();
edge.kill();
await sleep(500);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
