#!/usr/bin/env node
// The setup page: a local, live view of `npm run setup` in the browser, in the console's look.
//
// Setup (by hand or by an agent) appends what happens to .waggle-setup.jsonl; this small server
// shows it at http://127.0.0.1:<port>/s/<token>/ and passes answers typed on the page back through
// .waggle-answers.jsonl. A file between them, not memory, because agent runs stop and start again
// at every “your turn”; the page outlives them.
//
//   imported by setup.mjs:  pageStart(), emit(), onAnswer()
//   run directly:           node scripts/page.mjs --serve        (setup starts it, detached)
//                           node scripts/page.mjs --demo=<state> (screenshots: start, sites, access, done, fail, agent)
//
// It listens on 127.0.0.1 only, answers only under a random per-install token, checks Host and
// Origin, and shows nothing secret (account name, workers.dev addresses, public Access identifiers).
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, readFileSync, statSync, watch, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_SITES = 100; // shared/config.js
const EV = join(ROOT, ".waggle-setup.jsonl");
const ANS = join(ROOT, ".waggle-answers.jsonl"), ANSFILE = ANS;
const PORTFILE = join(ROOT, ".waggle-page.json");

// ── used by setup ────────────────────────────────────────────────────────────────────────────
// Owner-only files (0600): the events, the answers and the port file (it holds the page's token).
const OWN = { mode: 0o600 };
export function lockDown() { for (const f of [EV, ANS, PORTFILE]) { try { if (existsSync(f)) chmodSync(f, 0o600); } catch {} } }
export function emit(o) { try { appendFileSync(EV, JSON.stringify({ ...o, at: Date.now() }) + "\n", OWN); } catch {} }
export function newRun(o) { lockDown(); try { writeFileSync(ANS, "", OWN); } catch {} emit({ t: "run", ...o }); }

// Calls back once per answer the page sends: (id, value).
export function onAnswer(cb, ANS = ANSFILE) {
  let seen = 0;
  const read = () => {
    let s = ""; try { s = readFileSync(ANS, "utf8"); } catch { return; }
    const lines = s.split("\n").filter(Boolean);
    if (lines.length < seen) seen = 0;
    for (const l of lines.slice(seen)) { try { const a = JSON.parse(l); cb(a.id, a.value); } catch {} }
    seen = lines.length;
  };
  if (!existsSync(ANS)) writeFileSync(ANS, "", OWN);
  read();
  const w = watch(ANS, read);
  const iv = setInterval(read, 1000); // fs.watch can miss writes on some filesystems
  return () => { w.close(); clearInterval(iv); };
}

// Reuse a running page server for this folder, or start one (detached, so it outlives setup).
export async function pageStart() {
  const alive = async (p) => {
    if (!p || !p.port || !p.token) return false;
    const r = await fetch(`http://127.0.0.1:${p.port}/s/${p.token}/ping`).catch(() => null);
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    return !!(j && j.root === ROOT); // a copied folder's port file points at the original's server
  };
  let p = null, fresh = false; try { p = JSON.parse(readFileSync(PORTFILE, "utf8")); } catch {}
  if (!(await alive(p))) {
    fresh = true;
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--serve"], { cwd: ROOT, detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    for (let i = 0; i < 40 && !(await alive(p)); i++) {
      await new Promise((ok) => setTimeout(ok, 100));
      try { p = JSON.parse(readFileSync(PORTFILE, "utf8")); } catch { p = null; }
    }
    if (!(await alive(p))) return null;
  }
  return { url: `http://127.0.0.1:${p.port}/s/${p.token}/`, fresh };
}
export function openInBrowser(url) {
  if (process.env.WAGGLE_NO_OPEN) return; // tests, or people who'd rather click the printed link
  const cmd = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try { const c = spawn(cmd[0], cmd[1], { stdio: "ignore", detached: true }); c.on("error", () => {}); c.unref(); } catch {} // no launcher: the printed link still works
}

// ── the server ───────────────────────────────────────────────────────────────────────────────
const MARK = (() => { try { return readFileSync(join(ROOT, "console/client/index.html"), "utf8").match(/<svg class="mark"[\s\S]*?<\/svg>/)[0]; } catch { return ""; } })();
// The design tokens: the one block at the top of the console's CSS, so both pages share one source.
const TOKENS = (() => { try { return readFileSync(join(ROOT, "console/client/app.css.txt"), "utf8").match(/\/\* tokens:start[\s\S]*?\/\* tokens:end \*\//)[0]; } catch { return ""; } })();
const FONT = join(ROOT, "console/client/inter.woff2");

async function serve({ demo } = {}) {
  const token = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const clients = new Set();
  let events = demo ? demoEvents(demo) : [];
  let size = 0, last = Date.now();
  const load = () => {
    if (demo) return;
    let s = ""; try { s = readFileSync(EV, "utf8"); } catch { return; }
    if (s.length === size) return;
    const fresh = s.length > size ? s.slice(size) : s;
    if (s.length < size) events = [];
    size = s.length;
    for (const l of fresh.split("\n").filter(Boolean)) {
      try { const e = JSON.parse(l); events.push(e); for (const c of clients) c.write(`data: ${JSON.stringify(e)}\n\n`); } catch {}
    }
  };
  load();
  if (!demo) { if (!existsSync(EV)) writeFileSync(EV, "", OWN); watch(EV, load); setInterval(load, 500); }

  const srv = createServer((req, res) => { try { handle(req, res); } catch { try { res.writeHead(400).end(); } catch {} } });
  const handle = (req, res) => {
    last = Date.now();
    const port = srv.address().port;
    // DNS rebinding: only our own address names this server.
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) { res.writeHead(421).end(); return; }
    const u = new URL(req.url, `http://127.0.0.1:${port}`);
    const base = `/s/${token}/`;
    if (!u.pathname.startsWith(base)) { res.writeHead(404, { "content-type": "text/plain" }).end("Not here. Use the address setup printed."); return; }
    const p = u.pathname.slice(base.length);
    const sec = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" };
    if (p === "ping") { res.writeHead(200, { ...sec, "content-type": "application/json" }).end(JSON.stringify({ root: ROOT })); return; }
    if (p === "inter.woff2") { res.writeHead(200, { ...sec, "content-type": "font/woff2", "cache-control": "max-age=86400" }).end(readFileSync(FONT)); return; }
    if (p === "events") {
      res.writeHead(200, { ...sec, "content-type": "text/event-stream", connection: "keep-alive" });
      res.write(`retry: 1000\n\n`);
      for (const e of events) res.write(`data: ${JSON.stringify(e)}\n\n`);
      clients.add(res);
      const ka = setInterval(() => res.write(": k\n\n"), 15000);
      req.on("close", () => { clients.delete(res); clearInterval(ka); });
      return;
    }
    if (p === "answer" && req.method === "POST") {
      const o = req.headers.origin;
      if (o && ![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(o)) { res.writeHead(403, sec).end(); return; }
      if (!/^application\/json/.test(req.headers["content-type"] || "")) { res.writeHead(415, sec).end(); return; }
      let body = "";
      req.on("data", (c) => { body += c; if (body.length > 64000) req.destroy(); });
      req.on("end", () => {
        let a; try { a = JSON.parse(body); } catch { res.writeHead(400, sec).end(); return; }
        const bad = (why) => res.writeHead(400, { ...sec, "content-type": "application/json" }).end(JSON.stringify(why));
        if (typeof a.id !== "string" || a.id.length > 40) { bad({ error: "body" }); return; }
        // A list of sites comes as an array of hosts (100 at most, like Waggle), anything else as one line.
        if (Array.isArray(a.value)) {
          if (a.value.length > MAX_SITES) { bad({ error: "too-many", max: MAX_SITES }); return; }
          if (!a.value.every((x) => typeof x === "string" && x.length <= 253 && !/[\s,]/.test(x))) { bad({ error: "sites" }); return; }
          a.value = a.value.join(" ");
        } else if (typeof a.value !== "string" || a.value.length > 8000) { bad({ error: "body" }); return; }
        // An answer belongs to the run that asked: a tab or request from an earlier run gets a 409.
        load(); // the newest run, not the cached one
        const runNow = (events.filter((e) => e.t === "run").pop() || {}).run || "";
        if (!demo && (a.run || "") !== runNow) { res.writeHead(409, sec).end(); return; }
        if (!demo) appendFileSync(ANS, JSON.stringify({ id: a.id, value: a.value.replace(/[\r\n]+/g, " ") }) + "\n", OWN);
        res.writeHead(204, sec).end();
      });
      return;
    }
    if (p === "") {
      res.writeHead(200, { ...sec, "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" });
      res.end(PAGE.replace("__TOKENS__", () => TOKENS).replace("__MARK__", () => MARK));
      return;
    }
    res.writeHead(404, sec).end();
  };
  const want = demo ? 8791 : 8790;
  await new Promise((ok) => {
    let tries = 0;
    srv.on("error", () => { if (++tries < 20) srv.listen(want + tries, "127.0.0.1"); else process.exit(1); });
    srv.listen(want, "127.0.0.1", ok);
    srv.on("listening", ok);
  });
  const port = srv.address().port;
  if (!demo) { writeFileSync(PORTFILE, JSON.stringify({ port, token, pid: process.pid }) + "\n", OWN); lockDown(); }
  console.log(`http://127.0.0.1:${port}/s/${token}/`);
  // Quietly leave once nobody's watching: 20 min idle, or 5 min after the install finished.
  if (!demo) setInterval(() => {
    // Only the current run counts: a rerun after an earlier finish is a new install attempt.
    const runAt = events.map((e) => e.t).lastIndexOf("run");
    const fin = events.slice(runAt + 1).find((e) => e.t === "finish" || e.t === "fail");
    const idle = Date.now() - last, quiet = Date.now() - ((events[events.length - 1] || {}).at || last);
    if (!clients.size && (idle > 20 * 60000 || (fin && idle > 5 * 60000))) process.exit(0);
    if (fin && quiet > 60 * 60000) process.exit(0); // a tab left open on the result doesn't keep it forever
  }, 30000);
}

// Canned runs for screenshots and design work; same events setup sends.
function demoEvents(state) {
  const steps = ["Sign in to Cloudflare", "Prepare storage", "Choose your sites", "Deploy Waggle", "Lock your console"];
  const e = [{ t: "run", steps, agent: state === "agent" }];
  const s = (n) => e.push({ t: "step", n, title: steps[n - 1] });
  s(1); e.push({ t: "done", text: "signed in as ada@example.com · account “Ada’s Account”" });
  if (state === "start") { e.length = 2; e.push({ t: "note", text: "Opening Cloudflare in your browser to sign in…" }); return e; }
  s(2); if (state !== "done") e.push({ t: "done", text: "created waggle-salt" }, { t: "done", text: "created waggle-settings" }); // done = a rerun: stores reused, nothing to say
  s(3);
  const domains = ["adalovelace.com", "blog.adalovelace.com", "engine-notes.dev", "analytical.studio"];
  if (state === "sites" || state === "agent") {
    e.push({ t: "note", text: "Domains on this account:" });
    if (state === "agent") e.push({ t: "you", title: "pick the sites to count", lines: [[`Which of these should Waggle count? ${domains.join(", ")} (any, all, or none for now)`]] }, { t: "need", what: "sites" });
    else e.push({ t: "ask", id: "q1", kind: "sites", q: "Which should Waggle count?", options: domains });
    return e;
  }
  e.push({ t: "done", text: "Waggle counts: adalovelace.com, blog.adalovelace.com" }, { t: "done", text: "saved. Change these any time in the console: Settings." });
  s(4); e.push({ t: "note", text: "the collector (public, write-only)…" }, { t: "done", text: "collector: https://waggle-collector.ada.workers.dev" }, { t: "done", text: "console: https://waggle.ada.workers.dev (locked until the next step)" });
  s(5);
  if (state === "fail") { e.push({ t: "fail", text: "The console still isn’t behind Access after 90 seconds. Check that you clicked Apply with All traffic, then run npm run setup again; it picks up where it stopped." }); return e; }
  e.push({ t: "note", text: "Only you (and the people you allow) can open the console. Access is part of Zero Trust," });
  e.push({ t: "you", title: "in the browser", lines: [["Open your console’s Access tab:", "https://dash.cloudflare.com/0123/workers/services/view/waggle/production/access"], "If it says “Set up Zero Trust”: click it, pick any team name and the Free plan (the card asked for isn’t charged), then reopen the link.", "Click Protect this Worker behind Access → All traffic. For the policy, choose Include → Emails and enter ada@example.com → Apply.", "For a team instead: Include → Cloudflare account members lets in everyone who is a member of this Cloudflare account. You can add more emails later."] });
  if (state === "access") { e.push({ t: "ask", id: "q4", kind: "enter", q: "Press Enter once you’ve clicked Apply", label: "I’ve clicked Apply" }); return e; }
  e.push({ t: "answered", id: "q4" }, { t: "done", text: "locked: only people your Access policy allows can open it (ada.cloudflareaccess.com)" });
  e.push({ t: "finish", console: "https://waggle.ada.workers.dev", collector: "https://waggle-collector.ada.workers.dev", snippet: '<script defer referrerpolicy="no-referrer" src="https://waggle-collector.ada.workers.dev/w.js"></script>', sites: ["adalovelace.com", "blog.adalovelace.com"] });
  return e;
}

const PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0a0b0d"><meta name="robots" content="noindex">
<title>Waggle setup</title>
<style>
@font-face{font-family:"Inter";src:url(inter.woff2) format("woff2");font-weight:100 900;font-display:block}
__TOKENS__
*{box-sizing:border-box;margin:0;padding:0}
html{background:var(--canvas)}
body{color:var(--ink);font:400 16px/24px var(--sans);-webkit-font-smoothing:antialiased;min-height:100vh}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}
a{color:inherit;text-decoration:none}
::selection{background:var(--ink);color:var(--canvas)}
.ground{position:fixed;inset:0;pointer-events:none;background:radial-gradient(80% 60% at 70% -10%,#f9f4eb0d 0%,#f9f4eb08 28%,#f9f4eb03 54%,#f9f4eb00 72%),radial-gradient(60% 50% at 0% 0%,#f9f4eb06 0%,#f9f4eb02 46%,#f9f4eb00 70%)}
.wrap{position:relative;width:min(1040px,100% - 48px);margin:0 auto;padding-bottom:96px}
.top{display:flex;align-items:center;gap:12px;height:72px;font-weight:500}
.top .mark{width:24px;height:24px;flex:none}
.top .sp{flex:1}
.top .stat{font-size:12px;line-height:16px;font-weight:400;color:var(--ter)}
.head{padding:24px 0 8px}
.head h1{font-size:32px;line-height:40px;font-weight:400;letter-spacing:-.02em;text-wrap:balance}
.head p{margin-top:8px;color:var(--sec);text-wrap:pretty;max-width:720px}
.sec{display:grid;grid-template-columns:260px minmax(0,1fr);gap:56px;align-items:start;padding:24px 0}
.lab{display:grid;grid-template-columns:16px minmax(0,1fr);gap:0 12px;padding-top:14px}
.lab h2{font-size:16px;line-height:24px;font-weight:500}
.lab p{grid-column:2;color:var(--ter);font-size:12px;line-height:16px;text-wrap:pretty}
.ic{width:16px;height:24px;display:grid;place-items:center}
.ic i{width:6px;height:6px;border-radius:50%;background:var(--line)}
.ic svg{width:16px;height:16px}
.sec.now .ic i{background:var(--ink);box-shadow:0 0 0 4px #edeef01f}
.sec.ok .ic{color:var(--up)}.sec.bad .ic{color:var(--down)}
.sec.wait{opacity:.32}
.sec.wait .card{display:none}
.card{background:var(--sheet);border-radius:12px;box-shadow:var(--ring) 0 0 0 .5px,#0000001f 0 4px 12px -4px;padding:4px 16px}
.row{display:flex;align-items:center;gap:12px;min-height:44px;padding:10px 0;border-top:.5px solid var(--line);font-size:14px;line-height:20px;color:var(--sec)}
.card>.row:first-child{border-top:0}
.row .t{flex:1;min-width:0;text-wrap:pretty;overflow-wrap:anywhere}
.row.done .t{color:var(--ter)}
.row.done svg{width:16px;height:16px;flex:none;color:var(--ter)}
.row.warn .t{color:var(--warn)}
.row.busy .t{color:var(--sec)}
.spin{width:16px;height:16px;flex:none;border-radius:50%;border:1.5px solid var(--line);border-top-color:var(--sec);animation:spin .9s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.spin{animation:none}}
.turn{margin:12px 0;padding:16px;border-radius:8px;background:var(--well);box-shadow:var(--ring) 0 0 0 .5px inset}
.turn h3{font-size:14px;line-height:20px;font-weight:500;color:var(--ink);margin-bottom:12px}
.turn ol{list-style:none;counter-reset:s;display:flex;flex-direction:column;gap:12px}
.turn li{counter-increment:s;display:grid;grid-template-columns:24px minmax(0,1fr);gap:12px;align-items:start;font-size:14px;line-height:20px;color:var(--ink)}
.turn li::before{content:counter(s);width:24px;height:24px;border-radius:12px;display:grid;place-items:center;background:var(--raised);box-shadow:var(--ring-shadow);color:var(--sec);font-size:12px;line-height:16px;margin-top:-2px}
.turn li .t{text-wrap:pretty}
.turn li .btn{margin-top:8px}
.turn .foot{margin-top:16px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.turn .foot .note{color:var(--ter);font-size:12px;line-height:16px}
.btn{height:32px;padding:0 12px;border-radius:8px;display:inline-flex;align-items:center;gap:8px;background:var(--raised);box-shadow:var(--ring-shadow);color:var(--ink);font-size:14px;line-height:20px;white-space:nowrap;transition:background .12s}
.btn:hover{background:var(--active)}
.btn svg{width:14px;height:14px;color:var(--sec)}
.btn.pri{background:var(--ink);color:var(--canvas);box-shadow:#00000040 0 1px 2px,#ffffff 0 0 0 .5px inset}
.btn.pri svg{color:var(--canvas)}
.btn.pri:hover{background:#ffffff}
.btn[disabled]{opacity:.32;pointer-events:none}
.q{padding:12px 0}
.q h3{font-size:14px;line-height:20px;font-weight:500;margin-bottom:8px}
.pick{display:flex;flex-direction:column}
.pick label{display:flex;align-items:center;gap:12px;min-height:44px;border-top:.5px solid var(--line);font-size:14px;line-height:20px;cursor:pointer}
.pick label:first-child{border-top:0}
.pick input{appearance:none;-webkit-appearance:none;width:16px;height:16px;flex:none;border-radius:4px;background:var(--well);box-shadow:#ffffff3d 0 0 0 .5px inset;display:grid;place-items:center;cursor:pointer}
.pick input:checked{background:var(--ink)}
.pick input:checked::after{content:"";width:8px;height:5px;border:1.5px solid var(--canvas);border-top:0;border-right:0;transform:translateY(-1px) rotate(-45deg)}
.pick input:focus-visible{outline:1.5px solid var(--ink);outline-offset:2px}
.field{height:32px;min-width:0;padding:0 10px;border-radius:6px;border:0;outline:0;background:var(--well);box-shadow:#ffffff0f 0 0 0 .5px inset;color:var(--ink);font:inherit;font-size:14px;line-height:20px;width:100%}
.field:focus-visible{box-shadow:#ffffff3d 0 0 0 1px inset}.field::placeholder{color:var(--ter)}
select.field{appearance:none;-webkit-appearance:none;padding-right:28px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M4 6l4 4 4-4' fill='none' stroke='%2392969f' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 8px center;background-size:12px}
.qrow{display:flex;gap:8px;margin-top:12px}
.qrow .field{flex:1}
.hint{margin-top:8px;color:var(--ter);font-size:12px;line-height:16px}
.qerr{margin-top:8px;color:var(--down);font-size:14px;line-height:20px;text-wrap:pretty}
.code{display:flex;align-items:center;gap:8px;padding:6px 6px 6px 12px;border-radius:8px;background:var(--well);box-shadow:var(--ring) 0 0 0 .5px inset}
.code code{flex:1;min-width:0;font:12px/16px var(--mono);color:var(--sec);overflow-x:auto;white-space:nowrap;scrollbar-width:none}
.fin{margin:16px 0 24px;padding:24px;display:grid;grid-template-columns:260px minmax(0,1fr);gap:56px}
.fin h2{font-size:24px;line-height:32px;font-weight:400;letter-spacing:-.02em;text-wrap:balance}
.fin .lede{margin-top:8px;color:var(--sec);font-size:14px;line-height:20px;text-wrap:pretty}
.fin ol{list-style:none;counter-reset:s;display:flex;flex-direction:column;gap:20px}
.fin li{counter-increment:s;display:grid;grid-template-columns:24px minmax(0,1fr);gap:12px;font-size:14px;line-height:20px}
.fin li::before{content:counter(s);width:24px;height:24px;border-radius:12px;display:grid;place-items:center;background:var(--raised);box-shadow:var(--ring-shadow);color:var(--sec);font-size:12px;line-height:16px;margin-top:-2px}
.fin li .s{color:var(--ter);font-size:12px;line-height:16px;margin-top:2px;text-wrap:pretty}
.fin li .code,.fin li .btn{margin-top:8px}
.fin .code code{white-space:normal;overflow-wrap:anywhere}
.failcard{margin-top:12px;padding:12px 16px;border-radius:8px;background:#e5674e14;box-shadow:#e5674e40 0 0 0 .5px inset;color:var(--ink);font-size:14px;line-height:20px;text-wrap:pretty}
.agent{margin-top:8px;color:var(--ter);font-size:12px;line-height:16px}
.gone{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);padding:8px 12px;border-radius:8px;background:var(--raised);box-shadow:var(--ring-shadow);color:var(--sec);font-size:12px;line-height:16px}
@media (max-width:760px){
  .wrap{width:min(1040px,100% - 32px)}
  .head h1{font-size:24px;line-height:32px}
  .sec{grid-template-columns:1fr;gap:12px;padding:16px 0}
  .lab{padding-top:0}
  /* phones: no running text below 16 (captions, step numbers and the status line stay 12/16) */
  .row,.turn li,.turn h3,.pick label,.q h3,.fin li,.fin .lede,.failcard,.lab p,.hint,.fin li .s,.agent,.qerr{font-size:16px;line-height:24px}
  .field,.btn{height:44px;font-size:16px;line-height:24px}
  .fin{grid-template-columns:1fr;gap:24px;padding:20px}
}
</style></head>
<body>
<div class="ground" aria-hidden="true"></div>
<div class="wrap">
  <header class="top">__MARK__<span>Waggle</span><span class="sp"></span><span class="stat" id="stat"></span></header>
  <section class="head"><h1 id="h1">Setting up Waggle</h1><p id="lede">Five steps, about five minutes. Anything that needs you shows up here as Your turn.</p></section>
  <section id="fin"></section>
  <main id="steps" aria-live="polite"></main>
</div>
<div class="gone" id="gone" hidden>Setup isn’t running. Start it again with npm run setup.</div>
<script>
const ABOUT = [
  "Cloudflare’s own sign-in, in your browser. Waggle never sees a password or token.",
  "Two small stores on your account: the daily salt and your settings.",
  "Which sites Waggle counts. Change them any time in Settings.",
  "Two Workers: a public counter and your private console.",
  "Cloudflare Access lets only you in. Free for up to 50 people.",
];
const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CROSS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7m0-7-7 7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const OUT = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5H3.5v9h9V10M9 3.5h3.5V7M12.5 3.5 7 9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const COPY = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3.5 10V4.5a1 1 0 0 1 1-1H10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const okUrl = (u) => /^https:\/\/[a-z0-9.-]+(\/[^\s"'<>]*)?$/i.test(u || "");
// Typographic punctuation for display; the script's own strings may use straight quotes.
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const tidy = (s) => cap(String(s ?? "")).replace(/(^|[\s(“])"(?=\S)/g, "$1“").replace(/"/g, "”").replace(/(\w)'(\w)/g, "$1’$2");

let S = null; const answered = new Set();
function reset(run) { S = { run: run.run || "", steps: (run.steps || []).map((t) => ({ title: t, items: [], state: "wait" })), cur: 0, agent: !!run.agent, fin: null, fail: null, ask: null }; answered.clear(); }
function step() { return S.steps[S.cur - 1]; }
function apply(e) {
  if (e.t === "run") { reset(e); return; }
  if (!S) reset({ steps: [] });
  const st = step();
  if (e.t === "step") {
    if (st && st.state === "now") st.state = "ok";
    S.cur = e.n; const s = step() || (S.steps[e.n - 1] = { title: e.title, items: [], state: "wait" });
    s.title = s.title || e.title; s.state = "now"; s.items = []; return; // the run's short names win over the terminal's
  }
  if (!st) { if (e.t === "fail") S.fail = e.text; return; }
  if (e.t === "done") st.items.push({ k: "done", text: e.text });
  else if (e.t === "note") st.items.push({ k: "note", text: e.text });
  else if (e.t === "warn") st.items.push({ k: "warn", text: e.text });
  else if (e.t === "you") st.items.push({ k: "you", title: e.title, lines: e.lines || [] });
  else if (e.t === "ask") { S.ask = e; st.items.push({ k: "ask", ask: e }); }
  else if (e.t === "answered") { answered.add(e.id); if (S.ask && S.ask.id === e.id) S.ask = null; }
  else if (e.t === "need") st.items.push({ k: "need", what: e.what });
  else if (e.t === "fail") { S.fail = e.text; st.state = "bad"; }
  else if (e.t === "finish") { st.state = "ok"; S.fin = e; }
}

let step0LastYou = null; // the newest Your turn block of the step being drawn; only it carries the button
function itemHTML(it, isLast) {
  if (it.k === "done") return '<div class="row done">' + CHECK + '<span class="t">' + esc(tidy(it.text)) + '</span></div>';
  if (it.k === "warn") return '<div class="row warn"><span class="t">' + esc(tidy(it.text)) + '</span></div>';
  if (it.k === "note") {
    // a note that ends in … is work in progress while it's the newest line
    const busy = isLast && /…$/.test(it.text) && !S.fail;
    return '<div class="row' + (busy ? ' busy' : '') + '">' + (busy ? '<i class="spin"></i>' : '') + '<span class="t">' + esc(tidy(it.text)) + '</span></div>';
  }
  if (it.k === "you") {
    const lastYou = it === step0LastYou;
    const li = it.lines.map((l) => {
      const [t, u] = Array.isArray(l) ? l : [l];
      const btn = okUrl(u) ? '<div><a class="btn" href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + esc(label(u)) + OUT + '</a></div>' : u ? '<div class="code"><code>' + esc(u) + '</code><button class="btn" data-copy="' + esc(u) + '">' + COPY + 'Copy</button></div>' : "";
      return '<li><div><div class="t">' + esc(tidy(t)) + '</div>' + btn + '</div></li>';
    }).join("");
    const a = lastYou && S.ask && S.ask.kind === "enter" && !answered.has(S.ask.id) ? S.ask : null;
    const foot = a ? '<div class="foot"><button class="btn pri" data-ans="' + esc(a.id) + '" data-val="">' + CHECK + esc(a.label || "Done") + '</button><span class="note">' + (/Apply/.test(a.label || "") ? "Setup checks it can see Access, then carries on." : "Setup carries on from here.") + '</span></div>' : "";
    return '<div class="turn"><h3>Your turn' + (it.title ? ", " + esc(it.title) : "") + '</h3><ol>' + li + '</ol>' + foot + '</div>';
  }
  if (it.k === "need") return '<div class="row"><span class="t agent">Your agent is waiting. Tell it in the chat once you’ve done this; it carries on from here.</span></div>';
  if (it.k === "ask") return askHTML(it.ask);
  return "";
}
function label(u) {
  if (/\/access$/.test(u)) return "Open the Access tab";
  if (/analytics-engine/.test(u)) return "Open Analytics Engine";
  try { return "Open " + new URL(u).hostname; } catch { return "Open"; }
}
function askHTML(a) {
  const done = answered.has(a.id);
  if (done) return "";
  if (a.kind === "enter") return ""; // shown as the footer of the Your turn block above it
  if (a.kind === "sites") {
    const opts = (a.options || []).map((d, i) => '<label><input type="checkbox" value="' + esc(d) + '"' + ((a.options || []).length === 1 ? " checked" : "") + '><span>' + esc(d) + '</span></label>').join("");
    return '<div class="q" data-q="' + esc(a.id) + '"><h3>' + (opts ? "Which sites should Waggle count?" : "Any sites to count now?") + '</h3>' + (opts ? '<div class="pick">' + opts + '</div>' : "") +
      '<div class="qrow"><input class="field" data-more placeholder="' + (opts ? "Another address, like blog.example.com" : "Addresses like blog.example.com") + '" autocomplete="off" spellcheck="false"></div>' +
      '<div class="qrow"><button class="btn pri" data-go="sites">Continue</button></div><p class="hint">None is fine too: add sites later in the console’s Settings.</p></div>';
  }
  if (a.kind === "tz") {
    let zones = []; try { zones = Intl.supportedValuesOf("timeZone"); } catch {}
    if (!zones.includes(a.def)) zones.unshift(a.def || "UTC");
    return '<div class="q" data-q="' + esc(a.id) + '"><h3>Your timezone</h3><p class="hint" style="margin:0 0 8px">Days start at midnight here.</p><div class="qrow" style="margin-top:0"><select class="field" data-val>' + zones.map((z) => '<option' + (z === a.def ? " selected" : "") + '>' + esc(z) + '</option>').join("") + '</select><button class="btn pri" data-go="val">Continue</button></div></div>';
  }
  if (a.kind === "pick") { // one of a numbered list (the Cloudflare account); the answer is its number
    return '<div class="q" data-q="' + esc(a.id) + '"><h3>' + esc(tidy(a.label || a.q)) + '</h3><div class="qrow"><select class="field" data-val>' + (a.options || []).map((o, i) => '<option value="' + (i + 1) + '">' + esc(o) + '</option>').join("") + '</select><button class="btn pri" data-go="val">Continue</button></div></div>';
  }
  return '<div class="q" data-q="' + esc(a.id) + '"><h3>' + esc(tidy(/name/i.test(a.q) ? "Your name, for the greeting" : a.q)) + '</h3><div class="qrow"><input class="field" data-val autocomplete="off" placeholder="' + (/name/i.test(a.q) ? "Optional" : "") + '" value="' + esc(a.def || "") + '"><button class="btn pri" data-go="val">Continue</button></div></div>';
}

function render() {
  if (!S) return;
  const n = S.steps.length;
  document.getElementById("steps").innerHTML = S.steps.map((s, i) => {
    // A finished step keeps only what it did; a live one shows its newest “…” note while it works.
    const live = s.state === "now" || s.state === "bad";
    const items = s.items.filter((it, j) => it.k === "done" || it.k === "warn" ||
      (live && (it.k === "you" || it.k === "need" || (it.k === "ask" && !answered.has(it.ask.id)) || (it.k === "note" && j === s.items.length - 1 && /…$/.test(it.text)))));
    step0LastYou = items.filter((it) => it.k === "you").pop() || null;
    const body = items.map((it, j) => itemHTML(it, j === items.length - 1)).join("") + (s.state === "bad" && S.fail ? '<div class="failcard">' + esc(tidy(S.fail)) + '</div>' : "");
    const ic = s.state === "ok" ? CHECK : s.state === "bad" ? CROSS : "<i></i>";
    return '<section class="sec ' + s.state + '"><div class="lab"><span class="ic">' + ic + '</span><h2>' + esc(s.title) + '</h2><p>' + esc(ABOUT[i] || "") + '</p></div><div class="card"' + (!body && s.state !== "now" ? " hidden" : "") + '>' + (body || (s.state === "now" ? '<div class="row busy"><i class="spin"></i><span class="t">Working…</span></div>' : "")) + '</div></section>';
  }).join("");
  const stat = document.getElementById("stat");
  stat.textContent = S.fin ? "Installed" : S.fail ? "Stopped" : S.cur ? "Step " + S.cur + " of " + n : "";
  document.getElementById("h1").textContent = S.fin ? "Waggle is installed" : S.fail ? "Setup stopped" : "Setting up Waggle";
  document.getElementById("lede").textContent = S.fin ? "Your console is live and locked. Two things left, both yours." : S.fail ? "Nothing is half done: fix the line below, then run setup again. It picks up where it stopped." : S.agent ? "Your agent runs the steps. Anything that needs you shows up here as Your turn, and in the chat." : "Five steps, about five minutes. Anything that needs you shows up here as Your turn.";
  document.title = S.fin ? "Waggle is installed" : "Waggle setup";
  const fin = document.getElementById("fin");
  if (!S.fin) { fin.innerHTML = S.fail && !S.steps.some((s) => s.state === "bad") ? '<div class="failcard">' + esc(tidy(S.fail)) + '</div>' : ""; return; }
  const f = S.fin;
  fin.innerHTML = '<div class="card fin"><div><h2>Start counting</h2><p class="lede">Waggle counts from the first visit after the line goes in. Below is the record of what setup did.</p></div><ol>' +
    '<li><div>Add this line to every page of ' + (f.sites && f.sites.length ? esc(f.sites.join(", ")) : "your sites") + ', just before &lt;/head&gt;<div class="code"><code>' + esc(f.snippet) + '</code><button class="btn" data-copy="' + esc(f.snippet) + '">' + COPY + 'Copy</button></div>' + (S.agent ? '<div class="s">Your agent can add it for you, after you say yes.</div>' : "") + '</div></li>' +
    '<li><div>Open your console and sign in with Cloudflare<div class="s">Opening it marks your network as yours, so your own visits aren’t counted. Then open one of your sites once; the visit shows within a minute.</div>' + (okUrl(f.console) ? '<a class="btn pri" href="' + esc(f.console) + '" target="_blank" rel="noopener noreferrer">Open your console' + OUT + '</a>' : "") + '</div></li></ol></div>';
}

document.addEventListener("click", async (ev) => {
  const c = ev.target.closest("[data-copy]");
  if (c) { try { await navigator.clipboard.writeText(c.dataset.copy); const t = c.innerHTML; c.textContent = "Copied"; setTimeout(() => (c.innerHTML = t), 1200); } catch {} return; }
  const a = ev.target.closest("[data-ans]");
  if (a) return send(a.dataset.ans, a.dataset.val || "", a);
  const g = ev.target.closest("[data-go]");
  if (!g) return;
  const q = g.closest("[data-q]"); const id = q.dataset.q;
  let v = "";
  if (g.dataset.go === "sites") {
    v = [...new Set([...q.querySelectorAll("input[type=checkbox]:checked")].map((i) => i.value).concat((q.querySelector("[data-more]").value || "").split(/[\s,]+/)).filter(Boolean))];
    if (v.length > 100) return oops(q, "Waggle counts up to 100 sites. You picked " + v.length + "; leave some out, and add the rest later in Settings if one goes.");
  } else v = q.querySelector("[data-val]").value;
  send(id, v, g, q);
});
document.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.matches("input.field")) { const b = ev.target.closest("[data-q]")?.querySelector("[data-go]"); if (b) b.click(); } });
// A refused answer says why, under the question, instead of silently waiting.
function oops(q, text) {
  if (!q) return;
  let p = q.querySelector(".qerr");
  if (!p) { p = document.createElement("p"); p.className = "qerr"; p.setAttribute("role", "alert"); q.appendChild(p); }
  p.textContent = text;
}
async function send(id, value, btn, q) {
  btn.setAttribute("disabled", "");
  const r = await fetch("answer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, value, run: S && S.run }) }).catch(() => null);
  if (!r || !r.ok) {
    btn.removeAttribute("disabled");
    const j = r ? await r.json().catch(() => null) : null;
    oops(q || btn.closest("[data-q]"), !r ? "Couldn’t reach setup. Is it still running in the terminal?" : r.status === 409 ? "Setup has moved on since this page loaded; reload it." : j && j.error === "too-many" ? "Waggle counts up to " + j.max + " sites; leave some out." : j && j.error === "sites" ? "One of those isn’t a web address. Use hosts like blog.example.com." : "Setup couldn’t take that answer. Try again.");
    return;
  }
  answered.add(id); render();
}

const es = new EventSource("events");
let pending = false;
es.onmessage = (m) => { try { apply(JSON.parse(m.data)); } catch {} if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; render(); }); } };
es.onopen = () => { document.getElementById("gone").hidden = true; };
es.onerror = () => { document.getElementById("gone").hidden = !!(S && S.fin); };
</script>
</body></html>`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const d = (process.argv.find((a) => a.startsWith("--demo=")) || "").slice(7);
  if (process.argv.includes("--serve") || d) serve({ demo: d || null });
}
