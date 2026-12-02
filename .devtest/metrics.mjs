// 多宽度量顶栏：是否溢出 / 按钮是否换行
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9334;
const profile = path.join(os.tmpdir(), "edge-m-" + Date.now());
const edge = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--window-size=1200,800", "about:blank"], { stdio: "ignore", windowsHide: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let wsUrl;
for (let i = 0; i < 40 && !wsUrl; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl;
  } catch { /* wait */ }
  if (!wsUrl) await sleep(300);
}
const ws = new WebSocket(wsUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
};
const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });

await send("Page.enable");
await send("Page.navigate", { url: "http://127.0.0.1:7788/" });
await sleep(3500);

for (const w of [1400, 1140, 1024, 900, 800, 700]) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(250);
  const r = await send("Runtime.evaluate", {
    expression: `(() => {
      const tb = document.querySelector(".topbar");
      const cs = [...document.querySelectorAll(".topbar .controls > *")];
      const heights = cs.map(e => Math.round(e.getBoundingClientRect().height));
      const wrapped = cs.filter(e => e.scrollHeight > e.clientHeight + 2).map(e => e.id || e.className);
      return JSON.stringify({
        w: ${w},
        overflow: tb.scrollWidth > tb.clientWidth + 1,
        scrollW: tb.scrollWidth, clientW: tb.clientWidth,
        heights: [...new Set(heights)],
        wrapped,
        toolbarRows: Math.round(tb.getBoundingClientRect().height / 40),
        topbarH: Math.round(tb.getBoundingClientRect().height),
        controlTop: Math.round(document.querySelector(".controls").getBoundingClientRect().top),
        pathTop: Math.round(document.querySelector(".path-wrap").getBoundingClientRect().top),
        controlsWrapped: (() => { const c = document.querySelector(".controls"); const kids = [...c.children].map(k => Math.round(k.getBoundingClientRect().top)); return new Set(kids).size > 1; })(),
        docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      });
    })()`,
    returnByValue: true,
  });
  console.log(r.result.value);
}

ws.close();
edge.kill();
await sleep(500);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
