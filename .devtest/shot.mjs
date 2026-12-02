// 用 Edge 的 CDP 截图看真实布局（headless）
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9333;
const profile = path.join(os.tmpdir(), "edge-shot-" + Date.now());
const out = process.argv[2] || path.join(process.cwd(), "shot.png");
const url = process.argv[3] || "http://127.0.0.1:7788/";
const clickSelector = process.argv[4] || "";

const edge = spawn(
  EDGE,
  ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--window-size=1140,760", "--hide-scrollbars", "about:blank"],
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

const wsUrl = await getWs();
const ws = new WebSocket(wsUrl);
await new Promise((r) => (ws.onopen = r));

let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg.result);
    pending.delete(msg.id);
  }
};
const send = (method, params = {}) =>
  new Promise((res) => {
    const mid = ++id;
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });

await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1140, height: 760, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url });
await sleep(4000);

if (clickSelector) {
  const expr = clickSelector.startsWith("@")
    ? fs.readFileSync(clickSelector.slice(1), "utf8")
    : clickSelector.startsWith("JS:")
    ? clickSelector.slice(3)
    : `document.querySelector(${JSON.stringify(clickSelector)}).click()`;
  console.log("expr head:", JSON.stringify(expr.slice(0, 70)));
  const evr = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (evr.exceptionDetails) console.log("eval error:", JSON.stringify(evr.exceptionDetails.exception?.description || evr.exceptionDetails.text));
  if (evr.result?.value !== undefined) console.log("eval value:", evr.result.value);
  await sleep(Number(process.env.SHOT_WAIT || 1600));
}

const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
fs.writeFileSync(out, Buffer.from(shot.data, "base64"));
console.log("saved:", out, fs.statSync(out).size, "bytes");

// 顺便把布局尺寸量出来
const metrics = await send("Runtime.evaluate", {
  expression: `(() => {
    const tb = document.querySelector(".topbar");
    const btns = [...document.querySelectorAll(".topbar .controls > button")];
    return JSON.stringify({
      topbarH: tb?.getBoundingClientRect().height,
      topbarScrollW: tb?.scrollWidth, topbarClientW: tb?.clientWidth,
      overflow: tb ? tb.scrollWidth > tb.clientWidth + 1 : null,
      btnCount: btns.length,
      btnHeights: btns.map(b => Math.round(b.getBoundingClientRect().height)),
      menuW: document.querySelector("#toolmenu")?.getBoundingClientRect().width,
      menuH: document.querySelector("#toolmenu")?.getBoundingClientRect().height,
    });
  })()`,
  returnByValue: true,
});
console.log("metrics:", metrics.result.value);

ws.close();
edge.kill();
await sleep(600);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }





