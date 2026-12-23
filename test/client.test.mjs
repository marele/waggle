// Small pure pieces of the console page script (app.js.txt ships as text), cut out and run here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const src = readFileSync(new URL("../console/client/app.js.txt", import.meta.url), "utf8");
// A source line by how it starts, or the page script from one line to the end of another. A
// missing piece fails as an assertion that names it, not as a TypeError.
const line = (start) => { const m = src.match(new RegExp("^ *" + start + ".*$", "m")); assert.ok(m, `app.js.txt has no line starting ${start}`); return m[0]; };
const span = (from, to) => { const i = src.indexOf(from), j = src.indexOf(to, i); assert.ok(i >= 0 && j > i, `app.js.txt has no ${from} … ${to}`); return src.slice(i, src.indexOf("\n", j)); };
const days = [line("const dayParse = "), line("const dayAdd = ")].join("\n");

test("fmt never prints 1000k", () => {
  const fmt = runInNewContext(line("const fmt = ") + "\nfmt");
  assert.deepEqual([999, 1000, 9999, 10000, 999499, 999500, 999999, 1e6, 2345678].map(fmt), ["999", "1.0k", "10.0k", "10k", "999k", "1.0M", "1.0M", "1.0M", "2.3M"]);
  assert.equal(fmt(null), "–");
});

test("a running month counts its days up to today", () => {
  const nd = (r) => runInNewContext(line("const dayParse = ") + "\n" + line("const rEnd = ") + "\nndays", { r });
  assert.equal(nd({ first: "2026-12-01", last: "2026-12-31", today: "2026-12-17" }), 17); // was 31
  assert.equal(nd({ first: "2026-11-01", last: "2026-11-30", today: "2026-11-30" }), 30);
  assert.equal(nd({ first: "2026-12-11", last: "2026-12-17" }), 7);
});

test("the Sites board sparklines end at the running month's last elapsed day", () => {
  const S = Array.from({ length: 17 }, (_, i) => ({ d: `2026-12-${String(i + 1).padStart(2, "0")}` })); // 1–17 Dec have data
  const wk = (r) => [...runInNewContext(days + "\n" + line("const rEnd = ") + "\n" + line("const wk = ") + "\nwk", { r, S })];
  assert.deepEqual(wk({ first: "2026-12-01", last: "2026-12-31", today: "2026-12-17" }), ["2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"]); // was none: 25–31 Dec hold no data
  assert.equal(wk({ first: "2026-12-11", last: "2026-12-17" }).length, 7);
  // The Sites board's own trend: the remembered history (SPKH) under this read's series, one value per day of wk.
  const trend = src.match(/trend: (wk\.length.*?: null) \}\)/);
  assert.ok(trend, "app.js.txt has no Sites board trend: wk.length …");
  const per = [{ site: "a.com", visits: 3, series: { "2026-12-17": { visits: 3 } } }, { site: "b.com", visits: 2, series: { "2026-12-17": { visits: 2 } } }]; // a light read: today only
  const SPKH = { "a.com": Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`2026-12-${10 + n}`, { visits: n }])) };
  const lines = (r, S) => runInNewContext(days + "\n" + line("const rEnd = ") + "\n" + line("const wk = ") + `\nconst t = ${trend[1]};\nt && JSON.stringify(per.map((s) => t([s.site, s.visits, s.site])))`, { r, S, per, SPKH });
  assert.deepEqual(JSON.parse(lines({ first: "2026-12-01", last: "2026-12-31", today: "2026-12-17" }, S)), [[1, 2, 3, 4, 5, 6, 3], [0, 0, 0, 0, 0, 0, 2]]);
  assert.equal(lines({ first: "2026-12-01", last: "2026-12-31", today: "2026-12-01" }, S.slice(0, 1)), null); // one day of data: no sparkline
});

test("arrow keys step the range only without a modifier", () => {
  const press = (e) => {
    const went = [];
    runInNewContext(`((e) => {\n${span("if (!last || !last.range || funnel?.draft", 'e.key === "ArrowRight"')}\n})(e)`, { e: { key: "ArrowLeft", ...e }, last: { range: {} }, funnel: null, q: {}, stepLink: (_, n) => "?step=" + n, go: (u) => went.push(u) });
    return went;
  };
  assert.deepEqual(press({}), ["?step=-1"]);
  assert.deepEqual(press({ key: "ArrowRight" }), ["?step=1"]);
  for (const key of ["ArrowLeft", "ArrowRight"]) for (const m of ["altKey", "metaKey", "ctrlKey", "shiftKey"]) assert.deepEqual(press({ key, [m]: true }), [], `${m} ${key}`); // Alt+← and ⌘← are the browser's Back, ⌘→ Forward
});

test("the hero chart draws its end dot for a single point", () => {
  const h = span("  function hero(", "el.innerHTML = g;").replace(/el\.innerHTML = g;.*$/, "return g; }");
  const dots = (vals, o) => [...runInNewContext(h + "\nhero({ id: 'hchart', clientWidth: 800, setAttribute() {} }, vals, null, vals.map(String), null, null, o)", {
    vals, o, $: () => ({ classList: { contains: () => false } }), untip() {}, esc: String, fmt: String, heroArgs: null,
  }).matchAll(/<circle class="data" cx="([\d.]+)" cy="([\d.]+)"/g)].map((m) => [+m[1], +m[2]]);
  // 800 × 320: the plot runs from y 72 to 292, its top a 1/2/5 step above the largest value.
  assert.deepEqual(dots([7], { partial: true }), [[380, 292 - (7 / 8) * 220]]); // the 1st of a running month: one day, one dot, at its value
  assert.deepEqual(dots([3, 5], { partial: true }), [[760, 292 - (5 / 6) * 220]]);
  assert.deepEqual(dots(Array(24).fill(0), { upto: 0, now: 0.5, partial: true }), [[0, 292]]); // 00:00–00:59 today: the dot sits on the first hour, on the baseline
});

test("the Sites view keeps every day of a running month and greys the days still to come", () => {
  const fn = (name) => { const i = src.indexOf(`  function ${name}(`); assert.ok(i >= 0, `app.js.txt has no function ${name}`); return src.slice(i, src.indexOf("\n  }\n", i) + 4); };
  // The view's own card() draws the chart, each day given 5 visits, so only the slots it greys stay off.
  const i = src.indexOf("    for (let d = r.first;"), j = src.indexOf("\n    };\n", src.indexOf("    const card = (s) => {", i));
  assert.ok(i >= 0 && j > i, "app.js.txt has no sitesView slots … card()");
  const run = (r, day = false) => runInNewContext([line("const nice = "), days, fn("bars"), "const ds = [];", src.slice(i, j + 7)].join("\n")
    + `\nconst svg = card({ site: "a.com", visits: 5, series: new Proxy({}, { get: () => ({ visits: 5 }) }) });\n({ n: ds.length, axis: axis.join(" | "), on: (svg.match(/class="data"/g) || []).length })`,
  { r, day, nowH: 9, v: { siteHours: { "a.com": Array(24).fill(5) }, boards: {} }, pcard: (o) => o.chart, siteLink: String, color: () => "red", newSince: () => 0, fmt: String, pct: () => 0, esc: String, ago: String });
  const month = (today) => run({ kind: "month", first: "2026-12-01", last: "2026-12-31", today, includesNow: true });
  assert.deepEqual({ ...month("2026-12-01") }, { n: 31, axis: "1 Dec | 16 Dec | 31 Dec", on: 1 }); // was 1 slot 384 wide, axis “1 Dec | 1 Dec | Today”
  assert.deepEqual({ ...month("2026-12-02") }, { n: 31, axis: "1 Dec | 16 Dec | 31 Dec", on: 2 });
  assert.deepEqual({ ...month("2026-12-17") }, { n: 31, axis: "1 Dec | 16 Dec | 31 Dec", on: 17 });
  assert.deepEqual({ ...month("2026-12-31") }, { n: 31, axis: "1 Dec | 16 Dec | Today", on: 31 }); // “Today” only under the slot that is today
  assert.deepEqual({ ...run({ kind: "7d", first: "2026-12-11", last: "2026-12-17", today: "2026-12-17", includesNow: true }) }, { n: 7, axis: "11 Dec | 14 Dec | Today", on: 7 });
  assert.deepEqual({ ...run({ kind: "month", first: "2026-11-01", last: "2026-11-30", today: "2026-11-30", includesNow: false }) }, { n: 30, axis: "1 Nov | 16 Nov | 30 Nov", on: 30 });
  assert.equal(run({ kind: "day", first: "2026-12-17", last: "2026-12-17", today: "2026-12-17", includesNow: true }, true).axis, "00:00 | 12:00 | 24:00");
});

test("Home says “1 day”, not “1 days”, on the 1st of a running month", () => {
  const cut = (re) => { const m = src.match(re); assert.ok(m, `app.js.txt has no ${re}`); return m[0]; };
  const say = (expr, ndays) => runInNewContext([line("const nf = "), line("const fmt = "), line("const plural = "), expr].join("\n"), { ndays });
  const kpi = cut(/`Daily people, [^`]*added up`/), cap = cut(/"in " \+ [^:]*?, counted daily"/);
  assert.equal(say(kpi, 1), "Daily people, 1 day added up");
  assert.equal(say(kpi, 17), "Daily people, 17 days added up");
  assert.equal(say(cap, 1), "in 1 day, counted daily");
  assert.equal(say(cap, 17), "in 17 days, counted daily");
});

test("a Settings save requires a real settings response before replacing the form", async () => {
  const script = span("async function saveSet(", "return ok;") + "\n}\nsaveSet";
  for (const [response, expected] of [[new Response("<html>Sign in</html>"), false], [Response.json({}), false],
    [Response.json({ settings: { sites: [] } }), true]]) {
    const old = { settings: { sites: ["original.com"] } };
    const state = { SETBUSY: false, SET: old, SETMSG: null, q: { v: "settings" }, paintSettings() {}, cache: new Map(),
      DQ: () => "", lastFull: 1, HL: null, HLAT: 0, HLGEN: 0, api: async () => response };
    const save = runInNewContext(script, state);
    const ok = await save({ op: "prefs", name: "Ada" }, "prefs");
    assert.equal(ok, expected);
    if (ok) assert.deepEqual(state.SET.settings.sites, []);
    else { assert.equal(state.SET, old); assert.equal(state.SETMSG.bad, true); }
  }
});

test("cached dashboards and Search Console roll over on their respective local dates", async () => {
  const before = Date.parse("2026-03-08T07:59:55Z");
  let now = before, requests = 0;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const fresh = runInNewContext(line("const sameDay = ") + "\n" + span("const fresh = (e)", "Date.now() - e.at < FULL_EVERY") + "\nfresh", { Date: Clock, FULL_EVERY: 600000 });
  const entry = { at: before, v: { at: new Date(before).toISOString(), timezone: "America/Los_Angeles", range: { includesNow: true } } };
  const host = { dataset: { site: "a.example" }, isConnected: false };
  const search = runInNewContext(span("const searchResults =", "sizes(host, false);") + "\n}\nloadSearch", {
    Date: Clock, $: () => host, DQ: () => "", board: () => "", q: {}, qs: () => "", AbortSignal,
    api: async () => { requests++; return Response.json({ rows: [] }); },
  });
  assert.equal(fresh(entry), true);
  await search("a.example", []);
  await search("a.example", []);
  assert.equal(requests, 1);
  now += 10000;
  assert.equal(fresh(entry), false);
  assert.equal(fresh({ ...entry, v: { ...entry.v, timezone: "UTC" } }), true);
  await search("a.example", []);
  assert.equal(requests, 2);
});

test("note times follow the shared clock-change rules", async () => {
  const { atLocal } = await import("../shared/clean.js");
  const code = src.slice(src.indexOf("const nTz ="), src.indexOf("const sortNotes =")) + "nParse";
  for (const [timezone, day, hour] of [["America/New_York", "2026-03-08", 2], ["Europe/Bucharest", "2026-10-25", 3],
    ["Europe/London", "2026-10-25", 1], ["Asia/Kathmandu", "2026-12-01", 8]]) {
    const parse = runInNewContext(code, { last: { timezone } });
    assert.equal(+parse(day + "T0" + hour + ":30"), +atLocal(day, hour, 30, 0, timezone));
  }
});

test("the midnight refresh runs once when the server is still on yesterday", async () => {
  const { atLocal } = await import("../shared/clean.js");
  const code = src.slice(src.indexOf("const nTz ="), src.indexOf("const sortNotes =")) + line("const dayParse = ") + "\n" + line("const dayAdd = ")
    + "\n" + span("function schedule() {", "Math.max(0, at - now));") + "\n}\nschedule";
  const midnight = +atLocal("2026-12-23", 0, 0, 0, "Europe/Bucharest"), MIN = 60e3;
  // now and the last full read, in ms from the browser's midnight; range.today is still the 22nd.
  const next = (now, lastFull) => {
    let delay = null;
    class Clock extends Date { constructor(...a) { super(...(a.length ? a : [midnight + now])); } static now() { return midnight + now; } }
    runInNewContext(code, { Date: Clock, last: { timezone: "Europe/Bucharest", range: { includesNow: true, today: "2026-12-22" } }, lastFull: midnight + lastFull,
      FULL_EVERY: 10 * MIN, LIGHT: 1, LIGHT_EVERY: 30e3, q: { v: "" }, funnel: null, failed: false, document: { hidden: false }, timer: 0, clearTimeout() {},
      setTimeout: (_, ms) => { delay = ms; }, liveNext() {}, nextRoom: () => 0, plan: () => 8, waitingNow: () => false, cache: new Map(), dk: () => "", load() {} })();
    return delay;
  };
  assert.equal(next(-30 * MIN, -30 * MIN), 10 * MIN); // far from midnight: every 10 minutes
  assert.equal(next(-3 * MIN, -3 * MIN), 3 * MIN); // near it: at midnight
  assert.equal(next(MIN, -3 * MIN), 0); // midnight passed since the last read: now
  assert.equal(next(0, 0), 10 * MIN); // read at midnight and the server still says yesterday: wait, don't loop
  assert.equal(next(24 * 60 * MIN, 24 * 60 * MIN), 10 * MIN); // a browser clock a day ahead
});
