// The console page script ships as text (app.js.txt), so no import ever parses it: compile it here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

test("the console page script parses", () => {
  const src = readFileSync(new URL("../console/client/app.js.txt", import.meta.url), "utf8");
  assert.doesNotThrow(() => new Script(src, { filename: "app.js.txt" }));
});

test("the upload build minifies both dashboard assets and keeps lazy JS as valid modules", async (t) => {
  const { closeSync, cpSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { transform } = await import("esbuild");
  const { buildConsole } = await import("../scripts/console-build.mjs");
  const root = mkdtempSync(join(tmpdir(), "waggle-console-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  mkdirSync(join(root, "console/src"), { recursive: true });
  cpSync(new URL("../console/src/index.js", import.meta.url), join(root, "console/src/index.js"));
  cpSync(new URL("../console/client", import.meta.url), join(root, "console/client"), { recursive: true });
  const target = join(root, "console/src/.waggle-console.js");
  writeFileSync(target, "previous build");
  // POSIX: the build replaces the file atomically, so an open reader keeps the old build. Windows can't
  // rename over a file that's open, so there the test only checks the build itself.
  const previous = process.platform === "win32" ? null : openSync(target, "r");
  try {
    await buildConsole(root);
    if (previous !== null) assert.equal(readFileSync(previous, "utf8"), "previous build");
  } finally { if (previous !== null) closeSync(previous); }
  const entry = readFileSync(target, "utf8");
  const asset = (name) => JSON.parse(entry.match(new RegExp(`^const ${name} = ("[^\n]*");`, "m"))[1]);
  for (const [name, file] of [["APP", "app.js.txt"], ["CSS", "app.css.txt"], ["ASK", "ask.js.txt"], ["FUNNEL_VIEWS", "funnel-views.js.txt"]]) {
    assert.ok(Buffer.byteLength(asset(name)) < readFileSync(join(root, "console/client", file)).length, file);
  }
  assert.doesNotThrow(() => new Script(asset("APP")));
  assert.deepEqual((await transform(asset("CSS"), { loader: "css" })).warnings, []);
  for (const [name, factory] of [["ASK", "askPanel"], ["FUNNEL_VIEWS", "funnelViews"]]) {
    const module = await import("data:text/javascript;base64," + Buffer.from(asset(name)).toString("base64"));
    assert.equal(typeof module[factory], "function");
  }
});

test("the view ledger reserves for quiet-site fallback and settles the matching read", async () => {
  const { runInNewContext } = await import("node:vm");
  const src = readFileSync(new URL("../console/client/app.js.txt", import.meta.url), "utf8");
  const code = src.slice(src.indexOf("  const BUDGET ="), src.indexOf("  // Reuse recent reads."));
  const storage = new Map([["waggle-reads", JSON.stringify([[Date.now(), 43]])]]);
  const localStorage = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  let locked = false;
  const navigator = { locks: { request(name, update) {
    assert.equal(name, "waggle-reads");
    assert.equal(locked, false);
    locked = true;
    try { return update(); } finally { locked = false; }
  } } };
  let sites = [];
  const { plan, reserve, settle, used } = runInNewContext(code + "\n({ plan, reserve, settle, used })", { localStorage, navigator, crypto, allSites: () => sites });
  assert.equal(plan({ r: "day" }), 9);
  assert.equal(plan({ r: "7d" }), 8);
  assert.equal(plan({ demo: 7 }), 0);
  const first = await reserve(plan({ r: "day" }));
  assert.ok(first);
  assert.equal(await reserve(plan({ r: "day" })), false);
  await settle(first, 8, 9);
  const fallback = await reserve(plan({ r: "day" }));
  assert.ok(fallback);
  await settle(fallback, 9, 9);
  assert.equal(used(), 60);
  await settle(first, 0, 9); // transaction reconciles only this request's entry
  assert.equal(used(), 52);
  storage.set("waggle-reads", JSON.stringify([[Date.now(), 53]]));
  sites = ["a.example", "b.example"];
  assert.equal(await reserve(plan({ r: "7d", site: "unknown.example" })), false);
  assert.equal(await reserve(plan({ r: "7d" })), false);
  assert.ok(await reserve(plan({ r: "7d", site: "a.example" })));
  sites = ["a.example"];
  assert.equal(plan({ r: "7d" }), 7);
});

test("view loads handle Access before importing and release queued navigation when an import stalls", async () => {
  const { runInNewContext } = await import("node:vm");
  const src = readFileSync(new URL("../console/client/app.js.txt", import.meta.url), "utf8");
  const code = src.slice(src.indexOf("  async function load(kind)"), src.indexOf("  // ── Settings (?v=settings)"));
  for (const scenario of ["redirect", "401", "403", "views", "math"]) {
    const calls = [];
    let expire;
    const loading = new Promise(() => {});
    const auth = scenario !== "views" && scenario !== "math";
    const { start, goHome } = runInNewContext(code + `
      ({
        start: load("full"),
        goHome: () => { q = { v: "home" }; return load("full"); }
      })
    `, {
      q: { v: "funnels" },
      qs: (o) => "?" + o.v, dk: (o) => "?" + o.v, NOF: {},
      previewSite: () => "", isDemo: () => false,
      cache: new Map(), fresh: () => false, plan: () => 1,
      reserve: () => 1, settle: () => {},
      busy: false, pending: false, last: null, lastHere: null, lastFull: 0,
      navigating: false, failed: false, failedAt: 0, reauth: false,
      AbortController,
      document: { body: { classList: { add() {}, remove() {} } } },
      setTimeout: (callback, ms) => { if (ms === 15e3) expire = callback; },
      clearTimeout() {},
      api(path) {
        calls.push(path);
        if (auth) return scenario === "redirect" ? { type: "opaqueredirect" } : { status: +scenario };
        return { json: () => path.endsWith("home") ? { error: "filter" } : { reads: 1 } };
      },
      fActive: (o) => o.v === "funnels",
      loadFunnelViews() { calls.push("views"); return scenario === "views" ? loading : undefined; },
      funnel: { loadMath() { calls.push("math"); return loading; } },
      store: { get() {}, set() {} },
      location: { reload() { calls.push("reload"); } },
      navigator: {}, standIn() {}, paint() {}, noteFallback() {}, schedule() {},
    });
    if (auth) {
      await start;
      assert.deepEqual(calls, ["/api/view?funnels", "reload"], scenario);
    } else {
      await new Promise(setImmediate);
      assert.equal(calls.at(-1), scenario);
      await goHome();
      assert.equal(calls.at(-1), scenario);
      expire();
      await start;
      assert.equal(calls.at(-1), "/api/view?home");
    }
  }
});

test("funnel name edits refresh comparisons only when the draft becomes dirty or clean", async () => {
  const { runInNewContext } = await import("node:vm");
  const src = readFileSync(new URL("../console/client/funnel-views.js.txt", import.meta.url), "utf8");
  const code = src.slice(src.indexOf('  document.addEventListener("input"'), src.indexOf('  document.addEventListener("keydown"'));
  const draft = { name: "Original" };
  let input, summaries = 0, saveChecks = 0;
  runInNewContext(code, {
    draft, cleanDraft: JSON.stringify(draft), page: { query: { v: "funnels" } },
    document: { addEventListener(name, listener) { input = listener; } },
    fSaveEnabled() { saveChecks++; },
    fSummaryFromModel() { summaries++; },
  });
  for (const [value, expected] of [["O", 1], ["Ot", 1], ["Other", 1], ["Original", 2]]) {
    input({ target: { value, matches: (selector) => selector === "[data-f-name]" } });
    assert.equal(draft.name, value);
    assert.equal(summaries, expected);
  }
  assert.equal(saveChecks, 4);
});
