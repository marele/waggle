#!/usr/bin/env node
// Local preview of the console with demo data, under the same security headers as the Worker.
//   npm run preview            → http://localhost:8787/?demo=7
// Switches: ?demo=0|1|7|50, &r=day|7d|30d|90d|month, &to=YYYY-MM-DD, &site=…, &slow=3000, &fail=1,
//           &ask=1 (open Ask with one exchange in it), &ask=0 (Ask switched off)
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { view } from "../console/src/view.js";
import { health, settingsGet, settingsPost } from "../console/src/settings.js";
import { getSettings } from "../shared/settings.js";
import { ask } from "../console/src/ask.js";
import { notesGet, notesPost } from "../console/src/notes.js";
import { addDays } from "../shared/range.js";
import { DEMO_SIZES, demoSites } from "../shared/demo.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = +(process.env.PORT || 8787);
const TZ = process.env.TZ_DEMO || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const FILES = {
  "/": ["console/client/index.html", "text/html; charset=utf-8"],
  "/ask.js": ["console/client/ask.js.txt", "text/javascript; charset=utf-8"],
  "/funnel-views.js": ["console/client/funnel-views.js.txt", "text/javascript; charset=utf-8"],
  "/funnel-math.js": ["console/client/funnel-math.js.txt", "text/javascript; charset=utf-8"],
  "/app.js": ["console/client/app.js.txt", "text/javascript; charset=utf-8"],
  "/app.css": ["console/client/app.css.txt", "text/css; charset=utf-8"],
  "/inter.woff2": ["console/client/inter.woff2", "font/woff2"],
};

// Settings in memory, like KV: ?demo screens keep demo sites; the Settings screen edits this copy.
const MEM = new Map();
const ENV = { ME_KEY: "preview-only", COLLECTOR: "https://waggle-collector.example.workers.dev", ACCOUNT_ID: "0123456789abcdef0123456789abcdef", SETTINGS: { get: async (k) => (MEM.has(k) ? JSON.parse(MEM.get(k)) : null), put: async (k, v) => void MEM.set(k, v) } };
const SEED = { name: "", timezone: TZ, sites: ["example.com", "blog.example.com"] };
const GATE = { ok: true, email: "you@example.com" };
let MEFORGOT = false;

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const head = { "content-security-policy": CSP, "x-content-type-options": "nosniff", "cache-control": "no-store" };
  const send = (status, body) => { res.writeHead(status, { ...head, "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(body)); };
  if (url.pathname === "/api/settings" && req.method === "GET") return send(...settingsGet(url, ENV, await getSettings(ENV, SEED, { fresh: true }), GATE, "preview"));
  if (url.pathname === "/api/settings" && req.method === "POST") {
    if (req.headers.origin !== `http://localhost:${PORT}` && req.headers.origin !== `http://127.0.0.1:${PORT}`) return send(403, { error: "origin" });
    if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) return send(415, { error: "type" });
    let t = ""; for await (const c of req) { t += c; if (t.length > 16384) { req.destroy(); return; } }
    let b = null; try { b = JSON.parse(t); } catch {}
    return send(...(await settingsPost(url, b, ENV, GATE, "preview", SEED)));
  }
  // Ask: always the demo here (a canned answer built from the numbers on screen, no AI call). ?ask=0 = switched off.
  if (url.pathname === "/api/ask" && req.method === "POST") {
    if (req.headers.origin !== `http://localhost:${PORT}` && req.headers.origin !== `http://127.0.0.1:${PORT}`) return send(403, { error: "origin" });
    let t = ""; for await (const c of req) { t += c; if (t.length > 32768) { req.destroy(); return; } }
    let b = null; try { b = JSON.parse(t); } catch {}
    if (!url.searchParams.has("demo")) url.searchParams.set("demo", "7");
    await new Promise((r) => setTimeout(r, 900)); // long enough to see the thinking state
    return send(...(await ask(url, b, {}, { sites: [], timezone: TZ, name: "" })));
  }
  // Your own networks: a fixed pair (this one and one other); "forget the others" keeps this one.
  if (url.pathname === "/api/me") {
    if (req.method === "POST") { MEFORGOT = true; }
    const nets = [{ id: "3fa9c1", until: new Date(Date.now() + 6 * 864e5).toISOString(), here: true }, ...(MEFORGOT ? [] : [{ id: "b07e42", until: new Date(Date.now() + 2 * 864e5).toISOString(), here: false }])];
    return send(200, { nets, here: "3fa9c1", relay: url.searchParams.get("relay") === "1" });
  }
  if (url.pathname === "/api/health") { if (!url.searchParams.has("demo")) url.searchParams.set("demo", "7"); return send(...(await health(url, ENV, await getSettings(ENV, SEED, { fresh: true }), GATE, "preview"))); }
  if (url.pathname === "/api/usage") {
    const off = url.searchParams.get("demo") === "1";
    return send(200, {
      day: new Date().toISOString().slice(0, 10), reads: 149, writes: 2681,
      workers: off ? { reason: "token" } : { values: { requests: 3271 } },
      kv: off ? { reason: "token" } : { values: { read: 482, write: 12, delete: 0, list: 0 } },
    });
  }
  if (url.pathname === "/api/search" && req.method === "GET") {
    const n = Number(url.searchParams.get("demo"));
    if (url.searchParams.get("search") !== "1" || !DEMO_SIZES.includes(n) || !demoSites(n).includes(url.searchParams.get("site"))) return send(404, { error: "off" });
    const date = new Date().toISOString().slice(0, 10);
    return send(200, {
      from: addDays(date, -29), to: addDays(date, -2),
      rows: [["weekly planner", 42, 714, 2.4], ["printable calendar", 27, 504, 4.1], ["date calculator", 12, 340, 5.2]],
    });
  }
  // Chart notes: the demo's generated ones (the console edits demo notes in the page only).
  if (url.pathname === "/api/notes") {
    if (req.method === "POST" && req.headers.origin !== `http://localhost:${PORT}` && req.headers.origin !== `http://127.0.0.1:${PORT}`) return send(403, { error: "origin" });
    let b = null; if (req.method === "POST") { let t = ""; for await (const c of req) { t += c; if (t.length > 2048) { req.destroy(); return; } } try { b = JSON.parse(t); } catch {} }
    if (!url.searchParams.has("demo")) url.searchParams.set("demo", "7");
    return send(...(req.method === "POST" ? await notesPost(url, b, ENV) : await notesGet(url, ENV)));
  }
  if (url.pathname === "/api/deploys") {
    const n = Number(url.searchParams.get("demo") ?? "7");
    if (n === 1) return send(200, { marks: [], reasons: { all: "token" } });
    const sites = demoSites([0, 7, 50].includes(n) ? n : 7);
    const marks = sites.slice(0, 2).map((site, i) => ({ at: new Date(Date.now() - i * 864e5).toISOString(), sites: [site], type: i ? "pages" : "worker" }));
    // two older deploys on the first site, so a 30-day chart (Funnels, the site page) has pins to show
    if (sites[0]) marks.push({ at: new Date(Date.now() - 21 * 864e5).toISOString(), sites: [sites[0]], type: "worker" }, { at: new Date(Date.now() - 12 * 864e5).toISOString(), sites: [sites[0]], type: "worker" });
    return send(200, { marks, reasons: {}, next: null });
  }
  if (url.pathname === "/api/view") {
    if (!url.searchParams.has("demo")) url.searchParams.set("demo", "7");
    const [status, body] = await view(url, { COLLECTOR: "https://waggle-collector.example.workers.dev" }, { sites: [], timezone: TZ, name: "" }, "preview");
    if (body) body.here = url.searchParams.get("here") || "GB"; // the viewer's own country on the empty map
    res.writeHead(status, { ...head, "content-type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify(body));
  }
  if (url.pathname === "/world.json") { res.writeHead(200, { ...head, "content-type": "application/json" }); return res.end(readFileSync(join(ROOT, "console/client/world.json"))); }
  const fl = url.pathname.match(/^\/flag\/([a-z]{2})\.svg$/);
  if (fl) { const FLAGS = (await import("../console/src/flags.js")).default; res.writeHead(200, { ...head, "content-type": "image/svg+xml" }); return res.end(FLAGS[fl[1]] || '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"/>'); }
  const f = FILES[url.pathname];
  if (!f) { res.writeHead(404, head); return res.end(); }
  res.writeHead(200, { ...head, "content-type": f[1] });
  res.end(readFileSync(join(ROOT, f[0])));
}).listen(PORT, "127.0.0.1", () => console.log(`Waggle preview: http://localhost:${PORT}/?demo=7`));
