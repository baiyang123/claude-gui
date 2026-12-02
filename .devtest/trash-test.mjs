// 归档 vs 彻底删除：归档只是收起来（文件还在），删除是真删文件
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const BASE = "http://127.0.0.1:7788";
const PROJ = path.join(os.homedir(), ".claude", "projects");
const DIR = path.join(PROJ, "-tmp-archive-test");
const id = crypto.randomUUID();
const cwd = path.join(os.tmpdir(), "archive-test-cwd");
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(
  path.join(DIR, `${id}.jsonl`),
  [
    JSON.stringify({ type: "mode", mode: "normal", sessionId: id }),
    JSON.stringify({
      type: "user",
      sessionId: id,
      cwd,
      uuid: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      message: { role: "user", content: "归档测试会话" },
    }),
    JSON.stringify({
      type: "assistant",
      sessionId: id,
      cwd,
      uuid: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      message: { role: "assistant", content: [{ type: "text", text: "好的" }] },
    }),
  ].join("\n") + "\n",
  "utf8"
);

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
    window.confirm = () => true;
    window.HTMLElement.prototype.scrollIntoView = function () {};
  },
});

const { window } = dom;
const doc = window.document;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const $ = (s) => doc.querySelector(s);
const fileOf = () => path.join(DIR, `${id}.jsonl`);

await sleep(2200);

console.log("① 归档");
let vis = (await (await fetch(`${BASE}/api/sessions`)).json()).sessions.map((s) => s.id);
ok(vis.includes(id), "新会话在可见列表里");

await window.patchMeta(id, { archived: true });
await sleep(300);
vis = (await (await fetch(`${BASE}/api/sessions`)).json()).sessions.map((s) => s.id);
const hid = (await (await fetch(`${BASE}/api/sessions?hidden=1`)).json()).sessions.map((s) => s.id);
ok(!vis.includes(id), "归档后不在可见列表");
ok(hid.includes(id), "归档后进「归档」");
ok(fs.existsSync(fileOf()), "归档不动文件（文件还在）");

await window.showTrash();
await sleep(500);
ok($("#btn-trash").textContent.includes("归档"), `侧栏按钮叫：${$("#btn-trash").textContent.trim()}`);
ok(doc.querySelector(".group-head .gname").textContent.includes("归档"), "面板标题是归档");
ok(doc.querySelectorAll('[data-act="restore"]').length >= 1, "有恢复按钮");
ok(doc.querySelectorAll('[data-act="purge"]').length >= 1, "有彻底删除按钮");

console.log("② 从归档恢复");
doc.querySelector(`.session[data-id="${id}"] [data-act="restore"]`)?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(600);
vis = (await (await fetch(`${BASE}/api/sessions`)).json()).sessions.map((s) => s.id);
ok(vis.includes(id), "恢复后回到可见列表");
ok(fs.existsSync(fileOf()), "恢复也没动文件");

console.log("③ 彻底删除");
await window.patchMeta(id, { archived: true });
await sleep(300);
await window.showTrash();
await sleep(500);
doc.querySelector(`.session[data-id="${id}"] [data-act="purge"]`)?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(800);
ok(!fs.existsSync(fileOf()), "删除是真删文件（磁盘上没有了）");
const all = (await (await fetch(`${BASE}/api/sessions?hidden=1`)).json()).sessions.map((s) => s.id);
ok(!all.includes(id), "删除后列表里也没有了");

window.exitTrash();
await sleep(200);
ok(!$("#btn-trash").classList.contains("active"), "退出归档视图");

fs.rmSync(DIR, { recursive: true, force: true });
console.log("控制台异常:", logs.length ? logs.slice(0, 5) : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
