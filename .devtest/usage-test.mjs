import { JSDOM, VirtualConsole } from "jsdom";

const BASE = "http://127.0.0.1:7788";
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
  },
});
const { window } = dom;
const doc = window.document;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { console.log((c ? "  PASS " : "  FAIL ") + m); if (!c) process.exitCode = 1; };

await sleep(2000);
await window.openUsage();
await sleep(600);

// 缓存列显不显示取决于网关到底报没报缓存用量，所以先问接口拿事实，再核对界面
const usage = await (await fetch(BASE + "/api/usage")).json();
const expectCache = !!usage.cacheReported;
console.log("接口口径 cacheReported:", expectCache);

const body = doc.querySelector("#drawer-body").textContent;
const heads = [...doc.querySelectorAll(".usage-table th")].map((t) => t.textContent);
console.log("表头:", JSON.stringify([...new Set(heads)]));

ok(heads.includes("缓存读") === expectCache, expectCache ? "有“缓存读”列（网关确实报了缓存）" : "没有“缓存读”列（网关没报）");
ok(heads.includes("缓存写") === expectCache, expectCache ? "有“缓存写”列（网关确实报了缓存）" : "没有“缓存写”列（网关没报）");
if (expectCache) {
  ok(!body.includes("网关未上报缓存用量"), "报了缓存就不再挂“未上报”提示");
  ok(!body.includes("平均输入/条"), "有缓存列时用总量卡片，不用平均值替代");
} else {
  ok(body.includes("网关未上报缓存用量"), "有网关说明");
  ok(body.includes("平均输入/条"), "用平均值卡片替代");
}
const firstRow = [...doc.querySelectorAll(".usage-table tbody tr")][0];
const want = expectCache ? 7 : 5;
ok(firstRow.querySelectorAll("td").length === want, `行单元格数 ${firstRow.querySelectorAll("td").length}（应为 ${want}）`);
ok(heads.includes("花费"), "有“花费”列");
ok(/\$\d/.test(body) || body.includes("—"), "花费有数值（或明确显示为 —）");
console.log("异常:", logs.length ? logs : "无");
if (logs.length) process.exitCode = 1;
console.log(process.exitCode ? "\nRESULT: FAIL" : "\nRESULT: PASS");
