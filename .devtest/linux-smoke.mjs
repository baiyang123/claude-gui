// 假装自己是 Linux，把平台分支跑一遍（不碰真数据）
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = 7799;
const BASE = `http://127.0.0.1:${PORT}`;
const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Git for Windows 自带的 tar/which 让 linux 分支能真的跑起来
const gitUsr = "C:\\Program Files\\Git\\usr\\bin";
const env = { ...process.env, PORT: String(PORT), PATH: `${gitUsr};${process.env.PATH}`, CLAUDE_BIN: process.execPath };

const bootstrap = `
Object.defineProperty(process, "platform", { value: "linux", configurable: true });
process.env.PORT = "${PORT}";
await import(${JSON.stringify("file:///" + path.join(import.meta.dirname, "..", "server.mjs").replace(/\\/g, "/"))});
`;
const child = spawn(process.execPath, ["--input-type=module", "-e", bootstrap], { env, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
child.stdout.on("data", (d) => (log += d.toString()));
child.stderr.on("data", (d) => (log += d.toString()));

let ready = false;
for (let i = 0; i < 40; i++) {
  await sleep(300);
  try {
    const r = await fetch(`${BASE}/api/health`);
    if (r.ok) { ready = true; break; }
  } catch { /* 还没起来 */ }
}
ok(ready, "以 linux 身份启动成功");
if (!ready) {
  console.log(log.slice(0, 2000));
  child.kill();
  process.exit(1);
}

const h = await (await fetch(`${BASE}/api/health`)).json();
ok(h.platform === "linux", `health 报平台：${h.platform}`);
ok(typeof h.home === "string" && h.home.length > 2, "health 带 home");

const sess = await (await fetch(`${BASE}/api/sessions`)).json();
ok(Array.isArray(sess.sessions), `会话列表可用（${sess.sessions.length} 条）`);

// 备份：linux 分支应该产出 .tar.gz 或 .zip（取决于有没有 zip），并且能列出来
const bk = await (await fetch(`${BASE}/api/backup`, { method: "POST" })).json();
ok(bk.file && /\.(zip|tar\.gz)$/.test(bk.file), `备份产物：${bk.file}（${((bk.size || 0) / 1048576).toFixed(1)}MB）`);
const list = await (await fetch(`${BASE}/api/backups`)).json();
ok((list.backups || []).some((b) => b.file === bk.file), "备份出现在列表里");
if (bk.file) {
  const p = path.join(list.dir || path.join(os.homedir(), ".claude-gui", "backups"), bk.file);
  fs.rmSync(p, { force: true });
  fs.rmSync(p + ".json", { force: true });
  console.log("  （已删掉这次测试产生的备份）");
}

// 防火墙接口：Linux 上应返回手动命令而不是弹 UAC
const fw = await (await fetch(`${BASE}/api/lan-firewall`, { method: "POST" })).json();
ok(fw.manual === true && /firewall-cmd|ufw|TCP/.test(fw.message || ""), `防火墙给命令：${(fw.message || "").slice(0, 60)}`);

// OCR：没 tesseract 时应给安装提示，而不是报 powershell 错
const ocr = await (await fetch(`${BASE}/api/ocr`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: "C:/Windows/win.ini" }) })).json();
ok(/tesseract|缺|不存在/.test(ocr.error || ""), `OCR 提示：${(ocr.error || "").slice(0, 60)}`);

// 文件树 + 预览：以前客户端自己拼 "\\"，Linux 上会变成 /a/b\c\d 读不到
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-tree-"));
fs.mkdirSync(path.join(tmpDir, "sub"));
fs.writeFileSync(path.join(tmpDir, "hello.txt"), "linux preview ok");
fs.writeFileSync(path.join(tmpDir, "sub", "deep.md"), "# deep");

const tree = await (await fetch(`${BASE}/api/tree?dir=${encodeURIComponent(tmpDir)}`)).json();
const fileItem = (tree.items || []).find((i) => i.name === "hello.txt");
ok(!!fileItem, "文件树能列出文件");
ok(fileItem?.abs === path.join(tmpDir, "hello.txt"), `服务端给了绝对路径：${fileItem?.abs}`);
const dirItem = (tree.items || []).find((i) => i.name === "sub");
ok(dirItem?.abs === path.join(tmpDir, "sub"), "子目录也带绝对路径");

const pv = await (await fetch(`${BASE}/api/file?path=${encodeURIComponent(fileItem.abs)}&cwd=${encodeURIComponent(tmpDir)}`)).json();
ok(pv.kind === "text" && /linux preview ok/.test(pv.content || ""), "双击能读到内容（绝对路径）");
ok(pv.path === path.join(tmpDir, "hello.txt"), `返回路径是规范化的绝对路径：${pv.path}`);

// 相对路径（Linux 上模型常给 src/a.ts 这种）按会话目录解析
const pv2 = await (await fetch(`${BASE}/api/file?path=${encodeURIComponent("sub/deep.md")}&cwd=${encodeURIComponent(tmpDir)}`)).json();
ok(pv2.kind === "markdown" && /deep/.test(pv2.content || ""), "相对路径按 cwd 解析出来了");

// 越界/不存在时给的是「读不到」，不是悄悄读到别处
const pv3 = await (await fetch(`${BASE}/api/file?path=${encodeURIComponent("nope.txt")}&cwd=${encodeURIComponent(tmpDir)}`)).json();
ok(/读不到/.test(pv3.error || "") && /相对路径按/.test(pv3.error || ""), `不存在时提示带解释：${(pv3.error || "").slice(0, 50)}`);

fs.rmSync(tmpDir, { recursive: true, force: true });

// ~ 展开（Linux 上用户习惯输 ~/proj，path.resolve 不认）
const homeTree = await (await fetch(`${BASE}/api/tree?dir=${encodeURIComponent("~")}`)).json();
ok(!homeTree.error && (homeTree.items || []).length > 0, `~ 能展开成家目录（${(homeTree.items || []).length} 项）`);
ok(homeTree.root === os.homedir(), `展开结果：${homeTree.root}`);

// 平台判定用的常量应该在启动日志里体现不了，这里直接看 health + 备份后缀就够

child.kill();
await sleep(300);
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
