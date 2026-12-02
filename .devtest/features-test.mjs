import { JSDOM, VirtualConsole } from "jsdom";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = "http://127.0.0.1:7788";

// 自建一个临时 git 仓库，避免依赖外部目录
const GIT = ["C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files (x86)\\Git\\cmd\\git.exe"]
  .find((p) => fs.existsSync(p)) || "git";
// 夹具放系统临时目录：仓库目录里不留生成物，跑完自动清理（失败时保留现场）
const REPO = path.join(os.tmpdir(), `ccg-gitrepo-${process.pid}`);
function sh(args) { execFileSync(GIT, args, { cwd: REPO, stdio: "ignore" }); }

let failed = false;
process.on("exit", (code) => {
  if (code || failed || process.env.CCG_KEEP_FIXTURE) {
    console.log("夹具保留在:", REPO);
    return;
  }
  try { fs.rmSync(REPO, { recursive: true, force: true }); } catch { /* ignore */ }
});

fs.rmSync(REPO, { recursive: true, force: true });
fs.mkdirSync(REPO, { recursive: true });
fs.writeFileSync(path.join(REPO, "a.txt"), "line1\nline2");
sh(["init", "-q"]);
sh(["-c", "user.email=t@t", "-c", "user.name=t", "add", "."]);
sh(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
fs.writeFileSync(path.join(REPO, "a.txt"), "line1\nline2 changed");
fs.writeFileSync(path.join(REPO, "b.txt"), "new file");
console.log("临时仓库:", REPO);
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

const sessions = (await (await fetch(`${BASE}/api/sessions`)).json()).sessions;
const s1 = sessions.find((s) => s.engine !== "codex" && s.cwd?.includes("zs\\oa") && s.messages > 20) || sessions.find((s) => s.engine !== "codex" && s.cwd?.includes("zs\\oa")) || sessions[0];
const s2 = sessions.find((s) => s.id !== s1.id);

console.log("① 上下文用量条");
await window.openSession(s1.id, s1.cwd);
await sleep(900);
ok(!$("#ctx").classList.contains("hidden"), "上下文条已显示");
ok(/\d/.test($("#ctx-text").textContent), `文本：${$("#ctx-text").textContent}`);
ok(parseFloat($("#ctx-fill").style.width) > 0, `填充宽度：${$("#ctx-fill").style.width}`);

console.log("② 会话内 Ctrl+F 查找");
window.openFind();
ok(!$("#findbar").classList.contains("hidden"), "查找栏已打开");
$("#find-input").value = "的";
$("#find-input").dispatchEvent(new window.Event("input"));
await sleep(300);
const hits = doc.querySelectorAll("mark.find-hit").length;
ok(hits > 0, `命中 ${hits} 处`);
ok($("#find-count").textContent.includes("/"), `计数：${$("#find-count").textContent}`);
window.closeFind();
ok(doc.querySelectorAll("mark.find-hit").length === 0, "关闭后高亮已清除");

console.log("③ 多标签");
await window.openSession(s2.id, s2.cwd);
await sleep(900);
ok(doc.querySelectorAll(".tab").length === 2, `标签数 ${doc.querySelectorAll(".tab").length}`);
ok(doc.querySelectorAll(".tab.active").length === 1, "只有一个激活标签");

console.log("④ 文件树");
$("#cwd").value = s1.cwd || "D:\\zs\\oa";
window.switchSideTab("files");
await sleep(1200);
const treeItems = doc.querySelectorAll(".tree-item").length;
ok(treeItems > 0, `根目录条目 ${treeItems}`);
const fileEl = [...doc.querySelectorAll('.tree-item[data-dir="0"]')][0];
ok(!!fileEl, "存在文件节点");
if (fileEl) {
  $("#input").value = "";
  fileEl.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await sleep(450); // 单击有 260ms 防抖（避免双击时插两次 @）
  ok($("#input").value.startsWith("@"), `插入到输入框：${$("#input").value}`);
}
window.switchSideTab("sessions");

console.log("⑤ 消息队列");
window.eval("state.busy = true;");
$("#input").value = "排队中的第二条";
await window.sendMessage();
const qlen = window.eval("state.queue.length");
ok(qlen === 1, `队列长度 ${qlen}`);
ok(doc.querySelectorAll(".qitem").length === 1, "队列条已渲染");
ok(!!doc.querySelector(".qitem .qi-now"), "排队条上有「立即插话」按钮");
ok(!!doc.querySelector(".qitem-hint") && doc.querySelector(".qitem-hint").textContent.includes("Enter"), "排队区有快捷键提示");
// ✎ 取回来改：从队列回到输入框
doc.querySelector('.qitem .qi-act[data-act="edit"]').dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(80);
ok($("#input").value === "排队中的第二条", `编辑取回：${$("#input").value}`);
ok(window.eval("state.queue.length") === 0, "取回后队列清空");
// 插话失败要放回队列，不能把用户的话弄丢（当前没有在跑的回合 → 409）
$("#input").value = "";
window.eval('state.busy = true; state.queue = [{ text: "插话兜底测试", images: [] }]; renderQueue();');
await window.eval("interjectQueue()");
await sleep(500);
ok(window.eval("state.queue.length") === 1, "插不进去时消息回到队列");
window.eval("state.busy = false; state.queue = []; renderQueue();");

console.log("⑤b 权限拦截卡：只切档不自动重发");
$("#perm").value = "manual"; // 从 manual 档被拦 → 提示切 auto
window.eval('state.permMuted = false; showPermissionDenied({ detail: { tool_name: "Bash", input: { command: "dir" } } });');
await sleep(100);
const permCard = doc.querySelector(".perm-card");
ok(!!permCard, "拦截卡已出现");
ok(/不自动重发/.test(permCard.textContent), "按钮文案说明不自动重发");
const beforeInput = $("#input").value;
const sendsBefore = window.eval("state.busyIds.size");
permCard.querySelector(".retry").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(200);
ok($("#input").value === beforeInput, "点完不动输入框（不会替你重发）");
ok(window.eval("state.busyIds.size") === sendsBefore, "没有触发发送");
ok($("#perm").value === "auto", `权限档已切到 auto（当前 ${$("#perm").value}）`);
ok(!doc.querySelector(".perm-card"), "卡片已收起");

// 已经在 auto 还被拒（分类器算不出来）：说明是“没判成”，给 bypass 这条出路
$("#perm").value = "auto";
window.eval(
  'state.permMuted = false; showPermissionDenied({ detail: { tool_name: "Bash", decision_reason_type: "classifier", decision_reason: "Auto mode could not evaluate this action", input: { command: "python3 -c \\"print(42)\\"" } } });'
);
await sleep(100);
const autoCard = doc.querySelector(".perm-card");
ok(!!autoCard, "auto 档被拦也有卡片");
ok(/分类器/.test(autoCard.textContent), "解释了是分类器判的，不是档位不让他跑");
ok(/没算出结果|不是.{0,6}不安全/.test(autoCard.textContent), `说清“没判成 ≠ 命令不安全”：${autoCard.textContent.slice(0, 50)}`);
ok(/bypass/.test(autoCard.querySelector(".retry")?.textContent || ""), `给的是 bypass 这条出路：${autoCard.querySelector(".retry")?.textContent}`);
autoCard.querySelector(".dismiss").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(60);
$("#perm").value = "auto";
ok(doc.querySelector("#perm").title.includes("auto"), "权限档有说明性的 title");

console.log("⑤c 图片放大查看");
const PNG1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF8jT0AAAAASUVORK5CYII=";
window.eval(
  `state.attachments = [{ id: "t", mediaType: "image/png", data: "${PNG1}", dataUrl: "data:image/png;base64,${PNG1}", w: 1, h: 1 }]; renderAttachments();`
);
await sleep(60);
doc.querySelector(".thumb img").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
await sleep(60);
const lb = doc.querySelector(".lightbox.open");
ok(!!lb, "点缩略图能打开大图");
ok(!!lb && lb.querySelector("img").src.startsWith("data:image/png"), "大图给的是这张图");
doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
await sleep(60);
ok(!doc.querySelector(".lightbox.open"), "Esc 能关掉大图");
window.eval("state.attachments = []; renderAttachments();");

console.log("⑤c2 上传文件按钮");
ok(!!doc.querySelector("#btn-attach"), "输入框左边有 📎 上传按钮");
$("#input").value = "";
const NL = String.fromCharCode(10);
const txtFile = new window.File([`a1${NL}a2${NL}你好`], "note.txt", { type: "text/plain" });
const binFile = new window.File([new Uint8Array([1, 2, 3])], "x.bin", { type: "application/octet-stream" });
await window.eval("uploadFiles")([txtFile, binFile]);
await sleep(300);
const uploaded = $("#input").value;
ok(uploaded.includes("【文件：note.txt】"), "文本文件内容读进输入框");
ok(uploaded.includes("a1") && uploaded.includes("你好"), "内容完整带过来");
ok($("#status-text").textContent.includes("1 个不支持的类型已跳过"), `二进制文件给了提示：${$("#status-text").textContent.slice(0, 40)}`);
$("#input").value = "";

console.log("⑤d 回到最新");
const mEl = doc.querySelector("#messages");
Object.defineProperty(mEl, "scrollHeight", { configurable: true, get: () => 5000 });
Object.defineProperty(mEl, "clientHeight", { configurable: true, get: () => 500 });
mEl.scrollTop = 0;
window.eval("updateJumpBtn()");
ok(!doc.querySelector("#jump-bottom").classList.contains("hidden"), "离开底部时浮出「回到最新」");
doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "End", ctrlKey: true, bubbles: true }));
await sleep(60);
ok(mEl.scrollTop === 5000, `Ctrl+End 跳到底部（scrollTop=${mEl.scrollTop}）`);
ok(doc.querySelector("#jump-bottom").classList.contains("hidden"), "到底后按钮自动收起");

console.log("⑤d2 往上翻的时候不许强行拉到底");
mEl.scrollTop = 600;
mEl.dispatchEvent(new window.Event("scroll"));
await sleep(60);
ok(window.eval("state.stickBottom") === false, "手动往上翻之后不再粘底");
window.eval("scrollBottom()"); // 流式输出每帧都会调一次
await sleep(60);
ok(mEl.scrollTop === 600, `流式 tick 没有把我拽走（scrollTop=${mEl.scrollTop}）`);
Object.defineProperty(mEl, "scrollHeight", { configurable: true, get: () => 5600 }); // 内容继续长高
window.eval("scrollBottom()");
await sleep(60);
ok(mEl.scrollTop === 600, "内容长高也不动，位置保持不变");
window.eval("jumpToBottom()");
await sleep(60);
ok(window.eval("state.stickBottom") === true && mEl.scrollTop === 5600, "点了回到最新就恢复跟随");
Object.defineProperty(mEl, "scrollHeight", { configurable: true, get: () => 5000 });

console.log("⑥ git 面板");
$("#cwd").value = REPO;
await window.openGit();
await sleep(900);
const gitBody = $("#drawer-body").textContent;
ok(gitBody.includes("master") || gitBody.includes("⎇"), `仓库信息：${gitBody.slice(0, 60).replace(/\s+/g, " ")}`);
ok(doc.querySelectorAll(".git-file").length > 0, `改动文件 ${doc.querySelectorAll(".git-file").length}`);

console.log("⑦ 非仓库降级");
$("#cwd").value = "D:\\zs\\oa";
await window.openGit();
await sleep(700);
ok($("#drawer-body").textContent.includes("不是 git 仓库"), "非仓库有明确提示");

console.log("控制台异常:", logs.length ? logs.slice(0, 5) : "无");
if (logs.length) process.exitCode = 1;
failed = !!process.exitCode;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
