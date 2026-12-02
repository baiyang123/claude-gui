// 一条命令跑全套：node run-all.mjs [--e2e] [--only=名字]
// 默认跑离线 jsdom 套件 + 需要服务的接口套件；--e2e 再加上真花钱的端到端。
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const BASE = "http://127.0.0.1:7788";
const args = process.argv.slice(2);
const withE2E = args.includes("--e2e");
const only = (args.find((a) => a.startsWith("--only=")) || "").slice(7);

const OFFLINE = [
  "four-test", "toolmenu-test", "mobile-test", "ui-test", "ui2-test", "v2-test",
  "ccg-test", "render-test", "features-test", "trash-test", "tri-feature-test",
  "usage-test", "preview-test", "repair-test", "linux-smoke", "switch-test", "codex-smoke",
];
const LIVE = ["mobile-drawer"];                       // 真浏览器（Edge CDP）
const COSTLY = ["plan-goal-test", "goal-plan-e2e", "goal-say-e2e", "goal-break-e2e"];

const run = (file) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(HERE, file + ".mjs")], { cwd: HERE, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => {
      const result = (out.match(/RESULT:\s*(\w+)/) || [])[1] || (code === 0 ? "PASS" : "FAIL");
      const fails = [...out.matchAll(/^\s*FAIL\s+(.*)$/gm)].map((m) => m[1]);
      resolve({ file, code, result, fails, out });
    });
  });

async function ensureJsdom() {
  if (fs.existsSync(path.join(HERE, "node_modules", "jsdom", "package.json"))) return true;
  console.log("· 装 jsdom（一次性）…");
  return new Promise((resolve) => {
    const p = spawn("npm.cmd", ["install", "jsdom", "--prefix", ".", "--no-save", "--silent"], { cwd: HERE, stdio: "ignore", shell: true });
    p.on("close", (c) => resolve(c === 0));
  });
}

/**
 * jsdom 有 1800 多个文件，留在仓库里会让「文件数量」看着吓人。
 * 除非显式 CCG_KEEP_DEPS=1，跑完就删掉（下次跑自动重装，npm 有缓存，几秒）。
 */
function dropJsdom() {
  if (process.env.CCG_KEEP_DEPS === "1") return;
  for (const p of [path.join(HERE, "node_modules"), path.join(HERE, "package-lock.json"), path.join(HERE, "package.json")]) {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function serverUp() {
  try {
    const r = await fetch(BASE + "/api/health");
    return (await r.json()).ok === true;
  } catch {
    return false;
  }
}

async function cleanupTestSessions() {
  try {
    const s = await (await fetch(BASE + "/api/sessions?hidden=0")).json();
    const test = (s.sessions || []).filter((x) => /\.devtest|ccg-gitrepo/.test(x.cwd || ""));
    for (const t of test) {
      await fetch(BASE + "/api/goal-action", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: t.id, action: "stop" }),
      }).catch(() => {});
      await fetch(BASE + "/api/session-meta", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: t.id, deleted: true }),
      }).catch(() => {});
    }
    return test.length;
  } catch {
    return 0;
  }
}

const plan = [
  ...OFFLINE.map((f) => ({ f, need: "jsdom" })),
  ...LIVE.map((f) => ({ f, need: "server" })),
  ...(withE2E ? COSTLY.map((f) => ({ f, need: "server" })) : []),
].filter((x) => !only || x.f.includes(only));

if (!plan.length) {
  console.log("没有匹配的测试");
  process.exit(1);
}

console.log(`跑 ${plan.length} 个套件${withE2E ? "（含真花钱的 E2E）" : "（离线 + 接口）"}\n`);

await ensureJsdom();
const up = await serverUp();
if (!up) console.log("!! 服务没起在 127.0.0.1:7788，需要服务的套件会失败\n");

const rows = [];
for (const { f } of plan) {
  process.stdout.write(`· ${f} … `);
  const r = await run(f);
  rows.push(r);
  console.log(`${r.result}${r.fails.length ? "  (" + r.fails.slice(0, 3).join(" / ") + ")" : ""}`);
  if (r.result !== "PASS") {
    console.log(r.out.split("\n").filter((l) => /FAIL|Error|错误/.test(l)).slice(0, 6).map((l) => "    " + l.trim()).join("\n"));
  }
}

const hidden = await cleanupTestSessions();
if (hidden) console.log(`\n· 顺手把 ${hidden} 个 .devtest 测试会话藏了`);

dropJsdom();

const bad = rows.filter((r) => r.result !== "PASS");
console.log(`\n${"=".repeat(46)}`);
console.log(`通过 ${rows.length - bad.length}/${rows.length}`);
if (bad.length) {
  console.log("失败：" + bad.map((b) => b.file).join(", "));
  process.exit(1);
}
console.log("全部通过 ✅");

