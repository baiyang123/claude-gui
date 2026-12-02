const base = "http://127.0.0.1:7788";
const sid = "01a1a016-bda8-7433-baed-d1e3816c8875";
const cwd = process.env.TEMP + "\\ccg-engtest";
(async () => {
  const res = await fetch(base + "/api/events");
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const seen = [];
  (async () => {
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = chunk.split("\n").find((l) => l.startsWith("data:"));
        if (!line) continue;
        try { const m = JSON.parse(line.slice(5).trim()); seen.push(m); } catch {}
      }
    }
  })();
  await new Promise((r) => setTimeout(r, 300));
  const r = await fetch(base + "/api/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId: sid, cwd, text: "再回一次 OK", engine: "claude", permissionMode: "auto" }) });
  const j = await r.json();
  console.log("send →", r.status, JSON.stringify(j));
  await new Promise((r) => setTimeout(r, 20000));
  const mine = seen.filter((m) => m.sessionId === sid || m.sessionId === j.sessionId);
  console.log("事件数:", mine.length);
  for (const m of mine.slice(0, 12)) console.log(" ", m.type, JSON.stringify(m.ev ? m.ev.type : m).slice(0, 160));
  process.exit(0);
})();
