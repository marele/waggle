#!/usr/bin/env node
// Screenshot check: every console state at 390 and 1440 against demo data, in the local Chrome,
// with nothing to install (DevTools protocol over Node's built-in WebSocket).
//   npm run shots            → .shots/<state>-<width>.png and a pass/fail table (exit 1 on any fail)
// Fails a shot when the page throws, scrolls sideways, misses what that state must show, or renders a
// font size, line height, weight, text colour or radius outside the design allow-list (shared/design.js).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DESIGN, check } from "../shared/design.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, ".shots");
const PORT = 8790 + Math.floor(Math.random() * 100);
const CHROME = process.env.CHROME || ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(existsSync);
if (!CHROME) { console.log("No Chrome found; set CHROME=/path/to/chrome"); process.exit(0); }

// [name, query, must-have selector, options]
const DAYS_AGO = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10); // custom spans stay inside the 90 days kept
const STATES = [
  ["today", "demo=7", ".leadband .huge"],
  ["seven-days", "demo=7&r=7d", "#hchart path.data"],
  ["one-site", "demo=1&r=7d", ".leadband .huge"],
  ["fifty-sites", "demo=50&r=7d", "#bsites .row"],
  ["no-sites", "demo=0", ".es-map .steps"],
  ["site-page", "demo=7&r=30d&site=blog.example.com", ".bhead h1 .mk"],
  ["search-on", "demo=7&site=example.com&search=1", "#search-board .row"],
  ["search-settings-on", "demo=7&v=settings&search=1", "[data-integration=searchConsole][data-on='1'].on"],
  ["site-page-today", "demo=7&site=example.com", "#hchart path.data"],
  ["deploy-pins-home", "demo=7&r=7d", "#hchart .pin"],
  ["deploy-pins-site", "demo=7&site=example.com", "#hchart .pin"],
  ["deploy-pins-off", "demo=1", "#deploy-note:not([hidden])"],
  ["nothing-in-range", "demo=7&r=month&to=" + new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10) + "&empty=1", ".es-map .acts"],
  ["slow", "demo=7&slow=6000", "body.slow .sk-slow", { wait: 3600 }],
  ["read-failed", "demo=7&fail=1", ".state [data-retry]"],
  ["read-failed-fresh", "demo=1&fail=1", ".state [data-test]"], // a new install: the test visit stays reachable
  ["totals-failed", "demo=7&fail=totals", ".banner"],
  ["boards-failed", "demo=7&fail=boards", ".board .empty"],
  // a read that fails after an earlier good one (a reload): the last numbers stay, with a banner and a toast
  ["totals-last", "demo=7&fail=totals", "body:has(.toast.in):has(.banner) .leadband .huge", { before: "demo=7" }],
  ["read-failed-last", "demo=7&fail=1", "body:has(.toast.in):has(.banner [data-retry]) .leadband .huge", { before: "demo=7" }],
  ["offline", "demo=7&r=7d", ".banner", { offline: true }],
  ["sites-view", "demo=7&r=7d&v=sites", ".pc .pchart rect.data"],
  ["sites-view-today", "demo=50&v=sites", ".qrow"],
  ["fresh", "demo=7&fresh=1", ".es-map .es-card"],
  ["proven", "demo=1&fresh=2", ".wait"],
  ["visits", "demo=7&v=visits", ".feed .vrow, .feed .vses"],
  // the demo opens on its saved funnels; nofunnels=1 is the same data with none saved yet
  ["funnels", "demo=7&v=funnels&r=30d", ".funnel-hero .ec .bar i"],
  // the empty state: the ghost card with the top path (events), the same card on a site that sends pages only,
  // and that page path once used, with the event tip under the bars opened
  ["funnels-empty", "demo=7&v=funnels&r=30d&nofunnels=1", ".fe-card [data-f-action=usepath]"],
  ["funnels-noevents", "demo=7&v=funnels&r=30d&nofunnels=1&noevents=1", ".fe-card [data-f-action=usepath]"],
  ["funnels-hint", "demo=7&v=funnels&r=30d&nofunnels=1&noevents=1", ".funnel-hero .fhint.open .fe-snip", { hint: true }],
  ["funnels-flow", "demo=7&v=funnels&r=30d&nofunnels=1", ".funnel-hero", { funnel: true }],
  ["settings", "demo=7&v=settings", "#hbox .kv .meter"],
  ["settings-one", "demo=1&v=settings", "#hbox .kv"],
  ["settings-fifty", "demo=50&v=settings", "#hbox .kv"],
  ["usage", "demo=7&v=usage", ".board .meter"],
  ["usage-off", "demo=1&v=usage", ".board .empty"],
  // Ask AI: the docked side chat (desktop; the full-screen sheet on a phone) with one answer and its card,
  // and Settings with the switch Off
  ["ask", "demo=7&ask=1", ".abox .ans .dcard .bar", { wait: 3600, viewport: true }], // fixed panel: a full-page capture re-lays it out
  ["ask-off", "demo=7&v=settings&ask=0", "body:has(.askp[hidden]) [data-ask='0'].on"],
  // chart notes: the ink diamonds on Home (today and 7 days) and the Notes menu open with its add form
  ["notes-pins", "demo=7&r=7d", "#hchart .npin"],
  ["notes-menu", "demo=7", ".nmenu .nform .nsave", { click: ["#notesbtn"] }],
  ["notes-site", "demo=7&r=30d&site=example.com", "#hchart .npin"],
  // custom range: a 5-day span from the calendar, and the calendar open on it
  ["range-custom", `demo=7&r=span&from=${DAYS_AGO(9)}&to=${DAYS_AGO(5)}`, "#rmore[aria-pressed=true]"],
  ["range-calendar", `demo=7&r=span&from=${DAYS_AGO(9)}&to=${DAYS_AGO(5)}`, ".cal .cd.end", { click: ["#rmore", "[data-cal]"], phoneClick: ["#rbtn", "[data-cal]"] }],
  // multi-select filters: a chip for several countries, the country list with boxes, Site with “All my sites”
  ["filters-multi", "demo=7&v=visits&fc=US%2CGB%2CDE%2CFR&fd=mobile%2Cdesktop", ".fchip[data-k=fc] .ics"],
  ["filters-menu", "demo=7&v=visits&fc=US%2CGB", ".fmenu .mi.ck[aria-checked=true] .cb", { click: [".fchip[data-k=fc] .b"] }],
  ["filters-sites", "demo=7&v=visits&fs=example.com%2Cblog.example.com", ".fmenu .mi.all", { click: [".fchip[data-k=fs] .b"] }],
  ["visits-filtered", "demo=7&v=visits&r=7d&fc=US&fr=google.com", ".fchip"],
  ["visits-none", "demo=7&v=visits&fc=JP&fr=github.com&fd=tablet", ".feed .empty"],
  // since you last looked: a snapshot from two hours ago with nothing counted yet
  ["since", "demo=7", ".since.has", { init: `localStorage.setItem("waggle-seen-demo", JSON.stringify({ t: Date.now() - 72e5, d: new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" }), k: 7, v: {} }))` }],
  ["since-sites", "demo=7&v=sites", ".newdot", { init: `localStorage.setItem("waggle-seen-demo", JSON.stringify({ t: Date.now() - 72e5, d: new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" }), k: 7, v: {} }))` }],
  // the local setup page (scripts/page.mjs), each state from its own demo server
  ["setup-start", "", ".sec.now .spin", { page: "start" }],
  ["setup-sites", "", ".pick input", { page: "sites" }],
  ["setup-access", "", "[data-ans]", { page: "access" }],
  ["setup-agent", "", ".agent", { page: "agent" }],
  ["setup-done", "", ".fin .code", { page: "done" }],
  ["setup-fail", "", ".failcard", { page: "fail" }],
].filter(([n]) => !process.env.ONLY || new RegExp(process.env.ONLY).test(n));
const WIDTHS = [390, 1440];

const server = spawn(process.execPath, [join(ROOT, "scripts/preview.mjs")], { env: { ...process.env, PORT: String(PORT), TZ_DEMO: "Europe/London" }, stdio: "ignore" });
const profile = mkdtempSync(join(tmpdir(), "waggle-shots-"));
const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const wsUrl = await new Promise((res, rej) => {
  let buf = "";
  chrome.stderr.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); });
  setTimeout(() => rej(new Error("Chrome didn't start")), 15000);
});

const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const waiting = new Map(), listeners = [];
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  else for (const f of listeners) f(m);
});
const send = (method, params = {}, sessionId) => new Promise((res) => { const i = ++id; waiting.set(i, res); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One demo server per setup-page state, started on first use; each prints its address.
const pages = new Map();
function pageUrl(state) {
  if (!pages.has(state)) pages.set(state, new Promise((res, rej) => {
    const p = spawn(process.execPath, [join(ROOT, "scripts/page.mjs"), `--demo=${state}`], { stdio: ["ignore", "pipe", "ignore"] });
    let buf = ""; p.stdout.on("data", (d) => { buf += d; const m = buf.match(/http:\/\/\S+/); if (m) res(m[0]); });
    p.kill.bind(p); pages.set(state + ":proc", p);
    setTimeout(() => rej(new Error("setup page demo didn't start")), 5000);
  }));
  return pages.get(state);
}

mkdirSync(OUT, { recursive: true });
await sleep(400); // let the preview server listen
const rows = [];
for (const [name, query, must, opt = {}] of STATES) {
  for (const w of WIDTHS) {
    // Each shot gets its own storage. A browser-level Storage.clearDataForOrigin
    // has no renderer partition and can leave earlier shots' saved numbers in place.
    const { result: { browserContextId } } = await send("Target.createBrowserContext", { disposeOnDetach: true });
    const { result: { targetId } } = await send("Target.createTarget", { url: "about:blank", browserContextId });
    const { result: { sessionId } } = await send("Target.attachToTarget", { targetId, flatten: true });
    const errors = [];
    const onEv = (m) => { if (m.sessionId === sessionId && m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); };
    listeners.push(onEv);
    await send("Runtime.enable", {}, sessionId);
    await send("Network.enable", {}, sessionId);
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 500 }, sessionId);
    if (opt.before) { await send("Page.navigate", { url: `http://localhost:${PORT}/?${opt.before}` }, sessionId); await sleep(2500); } // an earlier visit to the same screen
    if (opt.init) { await send("Page.enable", {}, sessionId); await send("Page.addScriptToEvaluateOnNewDocument", { source: opt.init }, sessionId); }
    await send("Page.navigate", { url: opt.page ? await pageUrl(opt.page) : `http://localhost:${PORT}/?${query}` }, sessionId);
    await sleep(opt.wait || 2500);
    if (opt.offline) {
      await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, sessionId);
      await sleep(600);
    }
    const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true }, sessionId)).result?.result?.value;
    if (opt.hint) {
      const flow = await send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: `(async () => {
        const $ = (s) => document.querySelector(s);
        $("[data-f-action=usepath]").click();
        for (let i = 0; i < 40 && !$(".fhint"); i++) await new Promise((r) => setTimeout(r, 50));
        if (!$(".fhint")) throw Error("No event tip under a pages-only funnel");
        $("[data-f-action=hint]").click();
        if (!$(".fhint.open")) throw Error("The tip did not open");
        return "ok";
      })()` }, sessionId);
      if (flow.result?.exceptionDetails) errors.push(flow.result.exceptionDetails.exception?.description || "Hint flow failed");
    }
    if (opt.funnel) {
      const flow = await send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: `(async () => {
        const $ = (s) => document.querySelector(s);
        const assert = (ok, what) => { if (!ok) throw Error(what); };
        const click = (s) => { assert($(s), "Missing " + s); $(s).click(); };
        const until = async (test, what) => {
          for (let i = 0; i < 30; i++) { if (test()) return; await new Promise((r) => setTimeout(r, 50)); }
          throw Error(what);
        };
        const key = (k, el = document) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
        const made = document.querySelectorAll(".fe-mc").length;
        click("[data-f-action=usepath]");
        await until(() => $(".funnel-hero"), "Suggestion did not open");
        assert(made >= 2 && document.querySelectorAll(".funnel-step").length === made, "Expected the path's steps");
        click("[data-f-action=picker]");
        assert($("#funnel-menu a.cur"), "Picker did not mark the current funnel");
        key("Escape");
        click("[data-f-action=dim][data-dim=device]");
        click("[data-f-group]");
        assert($("[data-f-group][aria-pressed=true]"), "Breakdown did not pin");
        click("[data-f-group][aria-pressed=true]");
        click("[data-f-action=left]");
        assert($(".funnel-left"), "Who left did not open");
        key("Escape");
        click("[data-f-action=edit]");
        assert($("[data-f-save]").disabled, "An unchanged draft can be saved");
        const second = $('[data-f-step-name="1"]').value;
        const handle = $('[data-f-action=move][data-i="0"]');
        key("ArrowDown", handle);
        assert($('[data-f-step-name="0"]').value === second, "Keyboard reorder failed");
        key("ArrowDown", $('[data-f-action=move][data-i="0"]'));
        click('[data-f-action=remove][data-i="1"]');
        assert(document.querySelectorAll("[data-f-step-name]").length === made - 1, "Remove failed");
        click(".funnel-undo .btn");
        assert(document.querySelectorAll("[data-f-step-name]").length === made, "Undo failed");
        click("[data-f-action=add]");
        const input = $("#funnel-search");
        input.value = "/docs"; input.dispatchEvent(new Event("input", { bubbles: true }));
        key("Enter", input);
        assert(document.querySelectorAll("[data-f-step-name]").length === made + 1, "Add failed");
        for (let i = made; i > 0; i--) key("ArrowUp", $(\`[data-f-action=move][data-i="\${i}"]\`));
        assert($('[data-f-step-name="0"]').value === "/docs", "Page did not move to the start");
        const name = $("[data-f-name]");
        name.value = "Example checkout"; name.dispatchEvent(new Event("input", { bubbles: true }));
        click("[data-f-save]");
        await until(() => $(".funnel-title")?.textContent.includes("Example checkout"), "Save failed");
        click("[data-f-action=left]");
        assert($(".funnel-left"), "Same-day left panel missing");
        click("[data-f-action=visits]");
        await until(() => $(".feed"), "Visits drill-down failed");
        click(".hello");
        await until(() => $(".funnel-hero"), "Couldn’t return from Visits");
        click("[data-f-action=picker]");
        click("#funnel-menu [data-f-action=new]");
        assert($(".funnel-rail"), "New funnel did not enter editing");
        key("Escape");
        assert(!$(".funnel-rail"), "Cancel did not close editing");
        await new Promise((r) => setTimeout(r, 400)); // let the dock's colour transition settle before the design check
        return true;
      })()` }, sessionId);
      if (flow.result?.exceptionDetails) errors.push(flow.result.exceptionDetails.exception?.description || "Funnels flow failed");
    }
    for (const sel of (w < 640 && opt.phoneClick) || opt.click || []) { await ev(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({ block: "center" }); document.querySelector(${JSON.stringify(sel)})?.click()`); await sleep(400); } // open a menu or step through a control
    const has = await ev(`!!document.querySelector(${JSON.stringify(must)})`);
    const overflow = await ev("document.documentElement.scrollWidth - innerWidth");
    const design = (await ev(`(${check})(${JSON.stringify(DESIGN)}, innerWidth)`)) || ["design check didn't run"];
    const h = opt.viewport ? 900 : Math.min(6000, (await ev("document.documentElement.scrollHeight")) || 900);
    const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: !opt.viewport, clip: { x: 0, y: 0, width: w, height: h, scale: 1 } }, sessionId);
    writeFileSync(join(OUT, `${name}-${w}.png`), Buffer.from(shot.result.data, "base64"));
    const fail = [!has && `missing ${must}`, overflow > 0 && `scrolls sideways by ${overflow}px`, errors.length && `error: ${errors[0]}`, design.length && `design: ${design.slice(0, 4).join("; ")}${design.length > 4 ? ` (+${design.length - 4})` : ""}`].filter(Boolean);
    rows.push([name, w, fail.length ? "FAIL " + fail.join("; ") : "ok"]);
    listeners.splice(listeners.indexOf(onEv), 1);
    const disposed = await send("Target.disposeBrowserContext", { browserContextId });
    if (disposed.error) throw new Error(`Couldn’t dispose Chrome context: ${disposed.error.message}`);
  }
}
ws.close(); chrome.kill(); server.kill();
for (const [k, v] of pages) if (k.endsWith(":proc")) v.kill();
try { rmSync(profile, { recursive: true, force: true }); } catch {}
for (const [n, w, r] of rows) console.log(`${n.padEnd(18)} ${String(w).padStart(4)}  ${r}`);
const bad = rows.filter((r) => r[2] !== "ok").length;
console.log(bad ? `\n${bad} failed` : `\nall ${rows.length} passed · ${OUT}`);
process.exit(bad ? 1 : 0);
