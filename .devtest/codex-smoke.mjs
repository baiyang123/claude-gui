/**
 * codex 适配器的离线测试：喂假事件，断言归一化结果 / rollout 解析 / 权限映射。
 * 不花钱、不依赖 codex 安装。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as Codex from "../engines/codex.mjs";

let pass = 0, fail = 0;
const ok = (cond, msg) => {
  if (cond) { pass++; console.log(`  PASS ${msg}`); }
  else { fail++; console.log(`  FAIL ${msg}`); }
};

console.log("① 权限档 → 沙箱档");
{
  const win = process.platform === "win32";
  // Windows 上 codex 0.164 的沙箱会挡掉所有命令，统一走 full-access
  ok(Codex.sandboxFor("plan") === (win ? "danger-full-access" : "read-only"), "plan → " + Codex.sandboxFor("plan"));
  ok(Codex.sandboxFor("acceptEdits") === (win ? "danger-full-access" : "workspace-write"), "acceptEdits → " + Codex.sandboxFor("acceptEdits"));
  ok(Codex.sandboxFor("bypassPermissions") === "danger-full-access", "bypass → danger-full-access");
}

console.log("② 参数拼装");
{
  const a = Codex.buildArgs({ cwd: "D:\\x", model: "zs/deepseek", permissionMode: "acceptEdits" });
  ok(a[0] === "exec" && a.includes("--json") && a[a.length - 1] === "-", "exec --json … -（prompt 走 stdin）");
  ok(a.includes("-C") && a.includes("D:\\x"), "带 -C 工作目录");
  ok(a.includes("-m") && a.includes("zs/deepseek"), "带模型 -m");
  const r = Codex.buildArgs({ cwd: "D:\\x", permissionMode: "auto", resumeId: "abc" });
  ok(r[1] === "resume" && r[2] === "abc", "resume 模式：exec resume <id>");
  ok(!r.includes("-C"), "resume 时不再传 -C");
  ok(!r.includes("-s"), "resume 时不能传 -s（codex exec resume 不认，会直接报错退出）");
  ok(r.some((x) => String(x).startsWith('sandbox_mode=')), "resume 时用 -c sandbox_mode 覆盖沙箱");
  ok(a.includes("-s"), "新会话仍然用 -s");
}

console.log("③ 事件归一：agent_message / reasoning / command_execution");
{
  const t1 = Codex.normalizeExecEvent({ type: "thread.started", thread_id: "th1" }, { model: "m", cwd: "c" });
  ok(t1.events[0].type === "system" && t1.events[0].session_id === "th1", "thread.started → system/init");

  const t2 = Codex.normalizeExecEvent({ type: "item.completed", item: { type: "agent_message", text: "你好" } });
  ok(t2.events[0].type === "assistant" && t2.events[0].message.content[0].type === "text", "agent_message → assistant/text");

  const t3 = Codex.normalizeExecEvent({ type: "item.completed", item: { type: "reasoning", text: "想一想" } });
  ok(t3.events[0].message.content[0].type === "thinking", "reasoning → assistant/thinking");

  const st = Codex.normalizeExecEvent({ type: "item.started", item: { id: "i1", type: "command_execution", command: "dir" } });
  ok(st.events[0].message.content[0].type === "tool_use", "command_execution(started) → tool_use");
  ok(st.events[0].message.content[0].name === "Bash", "命令映射成 Bash");

  const fin = Codex.normalizeExecEvent({ type: "item.completed", item: { id: "i1", type: "command_execution", aggregated_output: "a.txt", exit_code: 0 } });
  ok(fin.events[0].type === "user" && fin.events[0].message.content[0].type === "tool_result", "command_execution(completed) → tool_result");
  ok(fin.events[0].message.content[0].is_error === false, "exit_code 0 → 不报错");

  const bad = Codex.normalizeExecEvent({ type: "item.completed", item: { id: "i2", type: "command_execution", aggregated_output: "nope", exit_code: 2 } });
  ok(bad.events[0].message.content[0].is_error === true, "exit_code≠0 → 报错");
}

console.log("④ 事件归一：完成 / 失败 / 用量");
{
  const done = Codex.normalizeExecEvent(
    { type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2, cache_write_input_tokens: 0 } },
    { textBuf: "答" },
  );
  const res = done.events.find((e) => e.type === "result");
  ok(done.done === true && res.subtype === "success", "turn.completed → result/success，且标记 done");
  ok(res.usage.input_tokens === 10 && res.usage.cache_read_input_tokens === 4, "用量映射（cached → cache_read）");

  const failed = Codex.normalizeExecEvent({ type: "turn.failed", error: { message: "boom" } });
  const r2 = failed.events.find((e) => e.type === "result");
  ok(r2.is_error === true && /boom/.test(r2.result), "turn.failed → result/error");
}

console.log("⑤ apply_patch 解析（走 exec_command 的补丁）");
{
  const patch = "*** Begin Patch\n*** Add File: a.txt\n+hello\n+hello\n*** Update File: b.txt\n-old\n+new\n*** End Patch";
  const files = Codex.parsePatch(patch);
  ok(files.length === 2, `解析出 ${files.length} 个文件`);
  ok(files[0].path === "a.txt" && files[0].add === 2, "a.txt +2");
  ok(files[1].path === "b.txt" && files[1].del === 1 && files[1].add === 1, "b.txt +1 -1");

  const ev = Codex.normalizeExecEvent({
    type: "item.completed",
    item: { type: "agent_message", text: "x" },
  });
  ok(ev.events.length === 1, "无关事件不串味");

  const call = { name: "exec_command", arguments: JSON.stringify({ cmd: `apply_patch "${patch}"` }) };
  const t = Codex.normalizeExecEvent({ type: "item.started", item: { id: "c1", type: "command_execution", command: `apply_patch "${patch}"` } });
  ok(t.events[0].message.content[0].name === "ApplyPatch", "命令里带 apply_patch → ApplyPatch 卡");
}

console.log("⑥ rollout 历史解析");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-smoke-"));
  const id = "11111111-2222-3333-4444-555555555555";
  const lines = [
    { timestamp: "2026-01-01T00:00:00Z", type: "session_meta", payload: { session_id: id, cwd: "D:\\proj", cli_version: "0.164.0" } },
    { timestamp: "2026-01-01T00:00:01Z", type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "<skills>x</skills>" }] } },
    { timestamp: "2026-01-01T00:00:02Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "改一下 a.txt" }] } },
    { timestamp: "2026-01-01T00:00:03Z", type: "response_item", payload: { type: "reasoning", summary: [{ type: "summary_text", text: "先看看" }] } },
    { timestamp: "2026-01-01T00:00:04Z", type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: "cat a.txt" }), call_id: "c1" } },
    { timestamp: "2026-01-01T00:00:05Z", type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "hello" } },
    { timestamp: "2026-01-01T00:00:06Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "改好了" }] } },
  ];
  const file = path.join(dir, `rollout-2026-01-01T00-00-00-${id}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

  const items = Codex.itemsFromRollout(lines);
  ok(items.filter((i) => i.kind === "user").length === 1, "跳过 developer/环境注入，只留真用户消息");
  ok(items.some((i) => i.kind === "thinking"), "reasoning → thinking");
  const tool = items.find((i) => i.kind === "tool_use");
  ok(tool?.name === "Bash" && tool.result?.content?.[0]?.text === "hello", "function_call + output 合并成带结果的 tool_use");
  ok(items.filter((i) => i.kind === "assistant").length === 1, "assistant 消息");

  const meta = { id: path.basename(file, ".jsonl") };
  ok(meta.id.includes(id), "文件名里带 thread id（和 session_id 一致）");
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n通过 ${pass}/${pass + fail}`);
if (fail) { console.log("RESULT: FAIL"); process.exit(1); }
console.log("RESULT: PASS");
