#!/usr/bin/env node
/**
 * ccg —— 在任意目录唤起 多引擎终端
 *
 *   ccg            用当前目录
 *   ccg D:\zs\oa   指定目录
 *   ccg --bg       只确保服务在跑，不开窗口
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";

const BASE = process.env.CLAUDE_GUI_URL || `http://127.0.0.1:${process.env.PORT || 7788}`;
const HERE = import.meta.dirname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const args = process.argv.slice(2);
const bg = args.includes("--bg");
const target = args.find((a) => !a.startsWith("--")) || process.cwd();

let dir;
try {
  dir = path.resolve(target);
} catch {
  dir = target;
}
if (!fs.existsSync(dir)) {
  console.error(`目录不存在：${dir}`);
  process.exit(1);
}

async function healthy(timeout = 900) {
  try {
    const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(timeout) });
    const j = await r.json();
    return j?.ok === true;
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await healthy()) return true;
  const serverPath = path.join(HERE, "server.mjs");
  const child = spawn(process.execPath, [serverPath], {
    cwd: HERE,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  for (let i = 0; i < 48; i++) {
    await sleep(250);
    if (await healthy()) return true;
  }
  return false;
}

function openWindow(url) {
  if (process.platform !== "win32") {
    // Linux/macOS：有 Chrome 系就用独立窗口，否则退到系统默认浏览器
    const chrome = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]
      .map((b) => {
        try {
          return execFileSync("which", [b], { encoding: "utf8" }).trim();
        } catch {
          return "";
        }
      })
      .find(Boolean);
    if (chrome) {
      spawn(chrome, [`--app=${url}`, "--new-window"], { detached: true, stdio: "ignore" }).unref();
      return "Chrome 独立窗口";
    }
    const opener = process.platform === "darwin" ? "open" : "xdg-open";
    spawn(opener, [url], { detached: true, stdio: "ignore" }).unref();
    return "默认浏览器";
  }
  const edge = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].find((p) => fs.existsSync(p));

  if (edge) {
    spawn(edge, [`--app=${url}`], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    return "Edge 独立窗口";
  }
  spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  return "默认浏览器";
}

if (!(await ensureServer())) {
  console.error("服务没起来：检查 node 是否可用，或手动运行 start.cmd 看报错");
  process.exit(1);
}

const url = `${BASE}/?cwd=${encodeURIComponent(dir)}`;
if (bg) {
  console.log(`服务已就绪：${BASE}\n目录：${dir}`);
} else {
  const how = openWindow(url);
  console.log(`已用${how}打开：${dir}`);
  console.log(url);
}
