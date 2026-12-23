import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { eventFields, eventKeyMatches } from "../shared/events.js";
import { blob, row } from "../shared/schema.js";
import { funnelRows } from "../console/src/events.js";
import { resolve } from "../shared/range.js";
import { applyPatch, holds } from "../console/src/settings.js";
import { loadConfig } from "../shared/config.js";
import { view } from "../console/src/view.js";

const source = readFileSync(new URL("../console/client/funnel-math.js.txt", import.meta.url), "utf8");
const { funnelCatalog, funnelStart, funnelStats, funnelSuggestions } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
const now = new Date("2026-12-10T12:00:00Z");
const tz = "UTC";
const site = "example.com";
const event = (key) => ({ kind: "event", key, name: key });
const page = (key) => ({ kind: "page", key, name: key });
const funnel = (steps, count = "people", within = 0) => ({ id: "sample", name: "Example", site, colour: 0, within, count, steps });
const x = { ...resolve({ kind: "7d", to: "2026-12-07" }, tz, now), timezone: tz };

test("event names, props and amounts are checked before storing", () => {
  for (const e of ["", "SignUp", "_signup", "a__b", "boot", "a".repeat(65), ["signup"], "x' OR 1=1", "<svg>"]) assert.equal(eventFields({ event: e }), null);
  assert.deepEqual(eventFields({ event: "signup_started", email: "private@example.com", user: 2 }), { event: "signup_started" });
  assert.equal(eventFields({ event: "paid" }), null);
  for (const amount of [-1, "12", 1e10, Infinity, NaN, null, {}, 12n])
    assert.equal(eventFields({ event: "paid", amount, currency: "USD" }, { server: true }), null);
  for (const currency of ["usd", "us", "USD ", "USD'--", [], null])
    assert.equal(eventFields({ event: "paid", amount: 0, currency }, { server: true }), null);
  assert.equal(eventFields({ event: "signup", amount: 12, currency: "USD" }), null);
  assert.deepEqual(eventFields({ event: "paid", amount: 12.25, currency: "USD", arbitrary: "ignored" }, { server: true }),
    { event: "paid", value: 12.25, currency: "USD" });
});

test("start dates are local calendar days, capped at 90 days", () => {
  assert.deepEqual(eventFields({ event: "checkout", since: "2026-12-08T23:59:00Z" }, { now, timezone: "Europe/Helsinki", server: true }),
    { event: "checkout", cohort: "2026-12-09", age: 1 });
  for (const since of ["2026-12-10T12:01:00Z", "2026-12-11", "2026-11-31", "2025-12-09", "2026-12-08junk", 0])
    assert.equal(eventFields({ event: "signup", since }, { now, server: true }), null);
  // From a browser a start date is ignored, never trusted: the event counts, undated
  assert.deepEqual(eventFields({ event: "signup", since: "2026-12-08" }, { now }), { event: "signup" });
  assert.deepEqual(eventFields({ event: "signup", since: "junk" }, { now }), { event: "signup" });
  const fields = eventFields({ event: "paid", since: "2026-12-10", amount: 0, currency: "USD" }, { now, server: true });
  const point = row({ site, ...fields });
  assert.equal(point.blobs[Number(blob("person").slice(4)) - 1], "");
  assert.equal(point.blobs[15], "2026-12-10");
  assert.deepEqual(point.doubles, [1, 0, 0, 0]);
});

test("the optional server key must match a bearer credential", async () => {
  assert.equal(await eventKeyMatches(undefined, "Bearer fixture"), false);
  assert.equal(await eventKeyMatches("fixture", "Bearer fix"), false);
  assert.equal(await eventKeyMatches("fixture", "Basic fixture"), false);
  assert.equal(await eventKeyMatches("fixture", "Bearer fixture"), true);
});

test("the snippet waits for the page view before sending events in order", async () => {
  const calls = [], storage = new Map(), cfg = { path: "/join/:code", q: [["signup", { user: "private" }], ["paid", { amount: 12, currency: "USD" }]] };
  const { promise: pageSent, resolve: finishPage } = Promise.withResolvers();
  const timers = [];
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const globals = {
    URL, URLSearchParams, window: { waggle: cfg },
    document: { currentScript: { src: "https://collector.example.com/w.js", getAttribute: () => "" }, documentElement: { getAttribute: () => "" }, referrer: "" },
    location: { hostname: site, search: "", pathname: "/join/secret" }, localStorage: { getItem: (k) => storage.get(k) },
    navigator: {}, performance: { getEntriesByType: () => [] }, addEventListener() {},
    fetch(url, req) { calls.push([url, JSON.parse(req.body)]); return calls.length === 1 ? pageSent : Promise.resolve(); },
    setTimeout(resolve, ms) { assert.ok(ms >= 1); timers.push(resolve); },
  };
  runInNewContext(readFileSync(new URL("../collector/public/w.js", import.meta.url), "utf8"), globals);
  cfg.track("checkout", { since: "2026-12-10", extra: 1 });
  await tick();
  assert.equal(calls.length, 1);
  finishPage();
  await tick();
  assert.equal(calls.length, 1);
  timers.shift()();
  await tick();
  assert.equal(calls.length, 2);
  timers.shift()();
  await tick();
  storage.set("waggle-ignore", "1");
  cfg.track("signup");
  timers.shift()();
  await tick();
  assert.deepEqual(calls.map(([, r]) => [r.event, r.p, r.since, r.user, r.extra]), [
    [undefined, "/join/:code", undefined, undefined, undefined],
    ["signup", "/join/:code", undefined, undefined, undefined],
    ["checkout", "/join/:code", undefined, undefined, undefined],
  ]);
});

const hit = (day, offset, person, step, extra = {}) => ({
  t: Date.parse(day) + offset, d: day, person, path: step.kind === "page" ? step.key : "/pricing",
  event: step.kind === "event" ? step.key : "", visit: "", country: "GB", device: "desktop", ...extra,
});
const a = page("/pricing"), b = event("signup"), c = event("checkout");
const d = "2026-12-02";


test("anonymous browser events flag incomplete funnels without attributing them to a visitor", () => {
  const raw = [hit(d, 1, "a", a), hit(d, 2, "", b, { device: "desktop" })];
  const data = funnelRows(raw, [], x, "2026-12-10");
  const stats = funnelStats(data, funnel([a, b]));
  assert.deepEqual(stats.counts, [1, 0]);
  assert.equal(stats.approximate, true);
  assert.equal(funnelRows([{ d, t: 1, event: "paid" }], [], x, "2026-12-10").unlinked, false);
});

test("a server payment can finish a funnel but cannot start it", async () => {
  const { applyPatch } = await import("../console/src/settings.js");
  const site = "example.com";
  const save = (steps) => applyPatch({ sites: [site] }, { op: "funnel", funnel: { ...funnel(steps), id: "buy", site, name: "Buy" } });
  assert.equal(save([event("paid"), a]).error[0], 400);
  assert.equal(save([a, event("paid")]).next.funnels.length, 1);
});

test("ordered steps choose the first later match within the same day", () => {
  const data = funnelRows([
    hit(d, 1, "a", c), hit(d, 2, "a", a, { visit: "1" }), hit(d, 3, "a", b), hit(d, 6, "a", c),
    hit(d, 1, "b", a), hit(d, 1, "b", b), hit("2026-12-03", 2, "b", b),
    hit(d, 3, "c", a, { visit: "1", ref: "search.example" }), hit(d, 4, "c", b),
  ], [], x, "2026-12-10");
  const stats = funnelStats(data, funnel([page("/pri*ng"), b, c]));
  assert.deepEqual(stats.counts, [3, 2, 1]);
  assert.deepEqual(stats.gaps, [null, 1, 3]);
  assert.equal(stats.left[0].length, 1);
  assert.equal(stats.left[1].length, 1);
  assert.deepEqual(stats.groups.source.get("search.example"), [1, 1, 0]);
  assert.equal(JSON.stringify(data).includes('"person"'), false);
});

test("a page step typed with an encoded @ matches the page as the collector stores it, old rows too", () => {
  // the collector now stores /package/%40babel/core as /package/@babel/core; rows from before it keep the %40
  const stored = page("/package/@babel/core"), old = page("/package/%40babel/core");
  const data = funnelRows([
    hit(d, 1, "a", a), hit(d, 2, "a", stored), hit(d, 1, "b", a), hit(d, 2, "b", old),
  ], [], x, "2026-12-10");
  for (const step of [old, stored, page("/package/%40babel/*")]) assert.deepEqual(funnelStats(data, funnel([a, step])).counts, [2, 2], step.key); // was [2, 1] for each
  assert.deepEqual(funnelCatalog(data).filter((s) => s.kind === "page").map((s) => s.key).sort(), ["/package/@babel/core", "/pricing"]); // one page, as it reads
});

test("visits restart at arrivals and never borrow a later visit’s steps", () => {
  const data = funnelRows([
    hit(d, 1, "a", page("/"), { visit: "1" }), hit(d, 2, "a", a),
    hit(d, 3, "a", page("/"), { visit: "1" }), hit(d, 4, "a", b),
    hit(d, 5, "a", a), hit(d, 6, "a", b),
    hit(d, 6, "b", a), hit(d, 8, "b", b),
  ], [], x, "2026-12-10");
  assert.deepEqual(funnelStats(data, funnel([a, b], "visits")).counts, [2, 1]);
  assert.deepEqual(funnelStats(data, funnel([a, b])).counts, [2, 2]);
});

test("page suggestions follow observed order even when the destination is busier", () => {
  const data = funnelRows([
    hit(d, 1, "a", page("/start")), hit(d, 2, "a", page("/end")),
    hit(d, 3, "b", page("/end")), hit(d, 4, "c", b),
  ], [], x, "2026-12-10");
  assert.deepEqual(funnelSuggestions(data).map((s) => s.name), ["/start → /end"]);
});

test("tail median averages the two central conversion ages without expanding counts", () => {
  const data = funnelRows([hit(d, 1, "a", a), hit(d, 2, "a", b)], [
    { d, event: "paid", age: 1, n: 2 }, { d, event: "paid", age: 4, n: 2 },
  ], x, "2026-12-10");
  assert.equal(funnelStats(data, funnel([a, b, event("paid")], "people", 7)).tailMedian, 2.5);
});

test("dated tail uses all bridge people and excludes unfinished cohorts", () => {
  const later = "2026-12-07";
  const data = funnelRows([
    hit(d, 1, "a", a), hit(d, 2, "a", b), hit(d, 3, "b", a), hit(d, 1, "c", b),
    hit(later, 1, "d", a), hit(later, 2, "d", b),
  ], [
    { d, event: "paid", age: 2, n: 1 }, { d, event: "paid", age: 8, n: 1 }, { d: later, event: "paid", age: 1, n: 1 },
  ], x, "2026-12-10");
  const f = funnel([a, b, event("paid")], "people", 7);
  const stats = funnelStats(data, f);
  assert.equal(stats.bridge, 1);
  assert.equal(stats.maturedStart, 2);
  assert.equal(stats.maturedBridge, 1);
  assert.equal(stats.allBridge, 2);
  assert.equal(stats.converted, .25);
  assert.deepEqual(stats.open, [0, 0, 1]);
  assert.deepEqual(stats.late, [0, 0, 1]);
  assert.equal(stats.tailMedian, 2);
  assert.equal(funnelCatalog(data).find((s) => s.key === "paid").n, 3);
  assert.ok(funnelSuggestions(data).some((s) => s.steps.map((y) => y.key).join() === "signup,paid"));
  assert.equal(funnelStats(data, f, { dim: "country", key: "GB" }).converted, 2 / 3);
});

test("dated conversions distinguish zero completions from an unprovable sequence", () => {
  const paid = event("paid");
  const rows = [hit(d, 1, "a", b)];
  const purchase = { d, event: "paid", age: 1, n: 1 };
  const trial = { d, event: "trial", age: 8, n: 1 };
  const f = funnel([b, event("trial"), paid], "people", 7);
  const stats = (tail, definition = f, extra) => funnelStats({ ...funnelRows(rows, tail, x, "2026-12-10"), ...extra }, definition);
  assert.deepEqual(stats([trial, purchase]).counts, [1, 0, 1]);
  assert.equal(stats([trial, purchase]).converted, 0);
  assert.equal(stats([{ ...trial, age: 2 }, purchase]).converted, null);
  const earlierPurchase = { ...purchase, d: "2026-11-29" };
  const twoSteps = funnel([b, paid], "people", 7);
  assert.equal(stats([earlierPurchase], twoSteps).converted, 0);
  assert.equal(stats([earlierPurchase], twoSteps, { cut: true }).converted, null);
  assert.equal(stats([], twoSteps).converted, null);
});

test("funnel rows stay on their collection day after a timezone change", () => {
  const tz = "Europe/Helsinki";
  const yesterday = "2026-12-01", today = "2026-12-02";
  const now = new Date("2026-12-02T10:00:00Z");
  const rows = [
    hit(yesterday, 23.5 * 3600e3, "a", a),
    hit(yesterday, 23.6 * 3600e3, "a", b),
    hit(today, 11 * 3600e3, "b", a), // after the running period's cutoff
  ];
  const stats = (day) => {
    const data = funnelRows(rows, [], { ...resolve({ kind: "day", to: day }, tz, now), timezone: tz }, today);
    return [funnelStats(data, funnel([a, b])).counts, funnelCatalog(data).length];
  };
  assert.deepEqual(stats(yesterday), [[1, 1], 2]);
  assert.deepEqual(stats(today), [[0, 0], 0]);
});

test("a draft save validates one site and preserves other settings", () => {
  const cur = loadConfig({ sites: [site], leaveMeOut: false, mcp: true });
  const f = funnel([a, b]);
  const { next } = applyPatch(cur, { op: "funnel", funnel: f });
  assert.deepEqual(next.funnels, [f]);
  assert.equal(next.mcp, true);
  assert.equal(next.leaveMeOut, false);
  assert.equal(holds(next, { op: "funnel", funnel: f }), true);
  for (const bad of [funnel([a]), funnel([a, a]), { ...f, site: "other.example" }]) assert.equal(applyPatch(cur, { op: "funnel", funnel: bad }).error[0], 400);
});

test("the funnel view uses exactly two reads", async () => {
  const reads = [];
  const env = { READS: { writeDataPoint: (r) => reads.push(r.blobs[0]) }, SQL: { query: async () => [] } };
  const cfg = loadConfig({ sites: [site] });
  const [status, payload] = await view(new URL("https://console.example/?v=funnels&r=7d"), env, cfg, "test", now);
  assert.equal(status, 200);
  assert.equal(payload.reads, 2);
  assert.deepEqual(reads, ["funnelRows", "funnelTail"]);
});

test("saved funnel links resolve the current site and draft previews use their override", async () => {
  const other = "other.example";
  const cfg = loadConfig({ sites: [other, site], funnels: [funnel([a, b])] });
  const scopes = [];
  const env = { SQL: { query: async ({ params }) => { scopes.push(params.s0); return []; } } };
  const request = (query) => view(new URL("https://console.example/?v=funnels&fid=sample&site=" + other + query), env, cfg, "test", now);
  const [, saved] = await request("");
  const [, preview] = await request("&previewSite=" + other);
  assert.equal(saved.chosen, site);
  assert.equal(preview.chosen, other);
  assert.deepEqual(scopes, [site, site, other, other]);
});

test("the owner's network excludes browser traffic and still accepts keyed webhooks", async () => {
  const { collector } = await import("../collector/src/collect.js");
  const { _reset } = await import("../shared/settings.js");
  const { meKey, _resetMe } = await import("../shared/me.js");
  _reset();
  _resetMe();
  const ip = "192.0.2.1", hits = [];
  const env = { EVENT_WRITE_KEY: "fixture", ME_KEY: "fixture", HITS: { writeDataPoint: (p) => hits.push(p) } };
  const network = await meKey(env, ip);
  env.SETTINGS = { get: async (key) => key === "me" ? { nets: { [network]: Date.now() + 60e3 } } : null };
  const worker = collector({ sites: [site], leaveMeOut: true, timezone: "UTC" });
  const post = (route, data, headers) => worker.fetch(new Request("https://collector.example.com" + route, {
    method: "POST", headers: { ...headers, "cf-connecting-ip": ip }, body: JSON.stringify(data),
  }), env);
  try {
    assert.equal((await post("/v", { h: site, event: "signup" },
      { origin: "https://example.com", "user-agent": "Mozilla/5.0 (desktop) Chrome/133.0.0" })).status, 204);
    assert.equal(hits.length, 0);
    assert.equal((await post("/e", { site, event: "paid", amount: 12, currency: "USD" }, { authorization: "Bearer fixture" })).status, 204);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].blobs[11], "paid");
  } finally { _reset(); _resetMe(); }
});

test("collector writes a browser signup and a keyed dated payment that appear in a funnel", async () => {
  const { collector } = await import("../collector/src/collect.js");
  const { _reset } = await import("../shared/settings.js");
  _reset();
  const seed = { sites: [site], leaveMeOut: false, timezone: "UTC" };
  const worker = collector(seed);
  const hits = [];
  const env = {
    HITS: { writeDataPoint: (p) => hits.push(p) },
    SALT: { get: async () => "fixture-salt" },
    EVENT_WRITE_KEY: "fixture",
  };
  const browser = { origin: "https://example.com", "user-agent": "Mozilla/5.0 (desktop) Chrome/133.0.0" };
  const post = (route, data, headers) => worker.fetch(new Request("https://collector.example.com" + route, {
    method: "POST", headers, body: JSON.stringify(data),
  }), env);
  for (const [route, data, headers, status] of [
    ["/v", { h: site, event: "signup", p: "/join" }, browser, 204],
    ["/v", { h: site, event: "signup" }, { ...browser, "user-agent": "curl/8.0 test crawler" }, 204],
    ["/v", { h: site, event: "signup" }, { ...browser, origin: "https://other.example" }, 204],
    ["/v", { h: site, event: "paid", amount: 12, currency: "USD" }, browser, 400],
    ["/e", { site, event: "paid" }, {}, 401],
    ["/e", { site, event: "paid", amount: 12, currency: "USD", since: new Date().toISOString().slice(0, 10), path: "/private" },
      { authorization: "Bearer fixture", "user-agent": "curl/8.0" }, 204],
  ]) assert.equal((await post(route, data, headers)).status, status);
  assert.equal(hits.length, 2);
  const [signup, paid] = hits;
  assert.equal(signup.blobs[11], "signup");
  assert.equal(signup.blobs[1], "/join");
  assert.match(signup.blobs[7], /^[a-f0-9]{24}$/);
  assert.equal(paid.blobs[11], "paid");
  assert.deepEqual(paid.blobs.slice(1, 11), Array(10).fill(""));
  assert.deepEqual(paid.doubles, [1, 12, 0, 0]);
  const start = signup.blobs[13];
  const later = new Date(Date.parse(start) + 2 * 864e5);
  const cfg = loadConfig(seed);
  const SQL = { query: async ({ query }) => {
    if (query.includes("double3 AS age")) return [{ event: paid.blobs[11], currency: paid.blobs[14], age: paid.doubles[2], n: 1, d: paid.blobs[15] }];
    return [{ n: 1, t: signup.doubles[3], received: signup.doubles[3], path: signup.blobs[1], event: signup.blobs[11], person: signup.blobs[7], d: start }];
  } };
  const [, result] = await view(new URL("https://console.example/?v=funnels&r=7d"), { SQL }, cfg, "test", later);
  assert.equal(funnelSuggestions(result.funnel)[0].name, "signup → paid");
  const stats = funnelStats(result.funnel, funnel([event("signup"), event("paid")]));
  assert.deepEqual(stats.counts, [1, 1]);
  assert.equal(stats.converted, 1);
  _reset();
});

test("the demo opens on saved funnels with a realistic trial-to-paid path; nofunnels=1 starts empty", async () => {
  const cfg = loadConfig({ sites: [] });
  const [status, demo] = await view(new URL("https://console.example/?demo=7&v=funnels&r=30d"), {}, cfg, "test", now);
  assert.equal(status, 200);
  const trial = demo.funnels.find((f) => f.name === "Trial to paid");
  assert.ok(trial && trial.site === demo.chosen && trial.steps.length === 5);
  assert.equal(demo.funnel.cut, false); // stays under one read's row cap
  const stats = funnelStats(demo.funnel, trial);
  assert.equal(stats.bridge, 3); // same day up to checkout, then the dated paid event
  assert.ok(stats.counts[0] > 1000 && stats.counts[4] >= 5 && stats.counts[4] < 100, String(stats.counts));
  assert.ok(stats.counts.every((n, i) => !i || n <= stats.counts[i - 1] || i === 4));
  assert.ok(stats.converted > 0.005 && stats.converted < 0.05);
  assert.ok(stats.before && stats.groups.source.size >= 4);
  const again = await view(new URL("https://console.example/?demo=7&v=funnels&r=30d"), {}, cfg, "test", now);
  assert.deepEqual(funnelStats(again[1].funnel, trial).counts, stats.counts); // deterministic
  const [, empty] = await view(new URL("https://console.example/?demo=7&v=funnels&r=30d&nofunnels=1"), {}, cfg, "test", now);
  assert.deepEqual(empty.funnels, []);
  assert.ok(funnelSuggestions(empty.funnel).length === 3);
});

test("the empty Funnels screen picks A (events), D (pages only) or the simple state", async () => {
  const cfg = loadConfig({ sites: [] });
  const get = async (extra) => (await view(new URL("https://console.example/?demo=7&v=funnels&r=30d&nofunnels=1" + extra), {}, cfg, "test", now))[1].funnel;
  const a = funnelStart(await get(""));
  assert.equal(a.kind, "events");
  assert.ok(a.steps.length >= 2 && a.steps.length <= 3 && a.steps.some((s) => s.kind === "event"), JSON.stringify(a.steps));
  assert.ok(a.counts.every((n, i) => n > 0 && (!i || n <= a.counts[i - 1])), String(a.counts));
  const pages = await get("&noevents=1");
  assert.equal(pages.cut, false);
  const d = funnelStart(pages);
  assert.equal(d.kind, "pages");
  assert.ok(d.steps.every((s) => s.kind === "page"));
  assert.deepEqual(d.steps.map((s) => s.key), ["/", "/pricing", "/signup"]);
  const [home, pricing, signup] = d.counts;
  assert.ok(home >= 2500 && pricing / home > 0.25 && pricing / home < 0.29, String(d.counts));
  assert.ok(signup / pricing > 0.13 && signup / pricing < 0.17, String(d.counts));
  assert.deepEqual(funnelStart(await get("&noevents=1")), d);
  // a brand-new site: nothing, or one page with nothing after it → the simple empty state
  assert.equal(funnelStart(null), null);
  assert.equal(funnelStart(funnelRows([], [], x, "2026-12-10")), null);
  const lone = [{ t: "2026-12-05 10:00:00", path: "/", event: "", person: "p1", d: "2026-12-05", visit: "1" }];
  assert.equal(funnelStart(funnelRows(lone, [], x, "2026-12-10")), null);
});

test("a payment from a different cohort cannot hide a completed signup path", () => {
  const rows = [hit(d, 1, "a", a), hit(d, 2, "a", b)];
  const data = funnelRows(rows, [{ d: "2026-12-03", event: "paid", age: 0, n: 1 }], x, "2026-12-10");
  assert.deepEqual(funnelSuggestions(data).map((s) => s.name), ["/pricing → signup"]);
  assert.deepEqual(funnelStart(data).counts, [1, 1]);
});

test("an event-to-event suggestion follows the order people did the two events in", () => {
  const d = "2026-12-02", at = (off, person, key) => ({ t: Date.parse(d) + off, d, person, path: "/x", event: key, visit: "", country: "GB", device: "desktop" });
  const offered = (rows) => funnelSuggestions(funnelRows(rows, [], x, "2026-12-10")).map((s) => [s.name, s.counts]);
  // equal totals list checkout before signup by name, but everyone signed up first: was no suggestion at all
  assert.deepEqual(offered(["a", "b", "c"].flatMap((p) => [at(1, p, "signup"), at(2, p, "checkout")])), [["signup → checkout", [3, 3]]]);
  // payment has more hits, yet three people started a trial first and one did the reverse: was “payment → trial”
  const rows = [...["a", "b", "c"].flatMap((p) => [at(1, p, "trial"), at(2, p, "payment")]), at(1, "d", "payment"), at(2, "d", "trial"), at(1, "e", "payment"), at(1, "f", "payment")];
  assert.deepEqual(offered(rows), [["trial → payment", [4, 3]]]);
});

test("a pair with a dated event keeps its plain order: no suggestion over 100%", () => {
  const rows = [], tail = [];
  for (const [d, path] of [["2026-12-02", "/a"], ["2026-12-03", "/b"]]) {
    for (const p of ["1", "2", "3", "4", "5"]) rows.push({ t: Date.parse(d) + 1, d, person: d + p, path, event: "", visit: "1", country: "GB", device: "desktop" });
    rows.push({ t: Date.parse(d) + 2, d, person: d + "1", path, event: "trial", visit: "", country: "GB", device: "desktop" });
    tail.push({ d, event: "paid", age: 2, n: 1 }, { d, event: "paid", age: 3, n: 1 }, { d, event: "paid", age: 4, n: 2 });
  }
  const offered = funnelSuggestions(funnelRows(rows, tail, x, "2026-12-10"));
  assert.ok(!offered.some((s) => s.name === "trial → paid")); // was offered at [2, 4], “about 200% made it”
  for (const s of offered) assert.ok(s.counts[1] <= s.counts[0], s.name);
});

test("no suggested or started funnel shows more people at a later step", () => {
  const d = "2026-12-02", at = (off, person, key, path = "/x") => ({ t: Date.parse(d) + off, d, person, path, event: key, visit: "", country: "GB", device: "desktop" });
  const paidTwice = [{ d, event: "paid", age: 1, n: 1 }, { d, event: "paid", age: 1, n: 1 }];
  // one signup, two dated payments: was signup → paid at [1, 2]
  for (const s of funnelSuggestions(funnelRows([at(1, "a", "signup")], paidTwice, x, "2026-12-10"))) assert.ok(s.counts[1] <= s.counts[0], s.name);
  // a linked pair grown by a dated step: was signup → checkout → upgrade at [1, 1, 2]
  const rows = [at(1, "a", "signup"), at(2, "a", "signup"), at(3, "a", "checkout"), at(1, "b", "checkout")];
  const start = funnelStart(funnelRows(rows, [{ d, event: "upgrade", age: 1, n: 2 }], x, "2026-12-10"));
  if (start) assert.ok(start.counts.every((c, i) => i === 0 || c <= start.counts[i - 1]), String(start.counts));
});

test("a pair with a dated row on any day keeps its plain order, as funnelStats scores it", () => {
  const d = "2026-12-02", at = (off, person, key) => ({ t: Date.parse(d) + off, d, person, path: "/x", event: key, visit: "", country: "GB", device: "desktop" });
  const rows = [...["a", "b", "c"].flatMap((p) => [at(1, p, "signup"), at(2, p, "checkout")]), at(1, "d", "checkout"), at(2, "d", "signup"), at(1, "e", "signup")];
  const offered = funnelSuggestions(funnelRows(rows, [{ d: "2026-11-30", event: "checkout", age: 0, n: 1 }], x, "2026-12-10"));
  assert.ok(!offered.some((s) => s.name === "checkout → signup"), JSON.stringify(offered.map((s) => [s.name, s.counts]))); // was checkout → signup [4, 1]
});

test("a started path never divides a dated step by more than its matured cohort, and previews the rate it will show", () => {
  const at = (d, off, person, key) => ({ t: Date.parse(d) + off, d, person, path: "/x", event: key, visit: "", country: "GB", device: "desktop" });
  const d = "2026-12-02", up = { d, event: "upgrade", age: 1, n: 1 };
  // one checkout in a matured cohort, two dated upgrades: was trial → checkout → upgrade [2, 2, 2], “200% made it”
  const two = funnelStart(funnelRows([at(d, 1, "a", "trial"), at(d, 2, "a", "checkout"), at("2026-12-05", 1, "b", "trial"), at("2026-12-05", 2, "b", "checkout")], [up, up], x, "2026-12-10"));
  assert.ok(!two.steps.some((s) => s.key === "upgrade"), JSON.stringify(two));
  // the preview rate is the funnel's own cohort-adjusted rate: was 50% here, 25% once opened
  const data = funnelRows([at(d, 1, "a", "trial"), at(d, 2, "a", "checkout"), at(d, 1, "b", "trial"), at(d, 1, "c", "checkout")], [up], x, "2026-12-10");
  const start = funnelStart(data);
  assert.equal(start.converted, funnelStats(data, start).converted);
});

test("an event sent both per person and dated in the period keeps its plain order", () => {
  const d = "2026-12-02", at = (off, person, key) => ({ t: Date.parse(d) + off, d, person, path: "/x", event: key, visit: "", country: "GB", device: "desktop" });
  const rows = ["a", "b", "c"].flatMap((p) => [at(1, p, "signup"), at(2, p, "checkout")]);
  const tail = [{ d, event: "signup", age: 0, n: 4 }];
  const names = (r) => funnelSuggestions(funnelRows(r, tail, x, "2026-12-10")).map((s) => [s.name, s.counts]);
  assert.deepEqual(names(rows), [["signup → checkout", [3, 3]]]); // was no suggestion (checkout → signup [3, 4], dropped)
  // two checkout-only people: was checkout → signup [5, 4], a cohort count read as people
  assert.ok(!names([...rows, at(1, "d", "checkout"), at(1, "e", "checkout")]).some(([n]) => n === "checkout → signup"));
});

test("suggestions score every pair: a third event does not push out the busiest path", () => {
  const d = "2026-12-05", rows = []; let t = Date.parse(d + "T08:00:00Z");
  const add = (person, o) => rows.push({ t: (t += 1000), d, person, path: "", event: "", visit: "", country: "GB", device: "desktop", ...o });
  for (let i = 0; i < 40; i++) {
    const p = "p" + i; add(p, { path: "/", visit: "1" });
    if (i < 30) add(p, { path: "/pricing" });
    if (i < 12) add(p, { path: "/docs" });
    if (i < 8) add(p, { path: "/blog" });
    if (i < 4) for (let k = 0; k < 9; k++) add(p, { path: "/docs", event: "scroll_depth" });
    if (i < 3) for (let k = 0; k < 8; k++) add(p, { path: "/docs", event: "copy_code" });
    if (i >= 20 && i < 30) add(p, { path: "/pricing", event: "signup" });
  }
  const offered = funnelSuggestions(funnelRows(rows, [], x, "2026-12-10")).map((s) => [s.name, s.counts]);
  assert.deepEqual(offered[0], ["/ → /pricing", [40, 30]]); // 3 events × 4 pages filled the 12 places: this pair was never scored
});

test("suggestions score every pair: the event → event pair, built last of 26, is offered", () => {
  const d = "2026-12-05", rows = []; let t = Date.parse(d + "T08:00:00Z");
  const add = (person, o) => rows.push({ t: (t += 1000), d, person, path: "", event: "", visit: "", country: "GB", device: "desktop", ...o });
  for (let i = 0; i < 40; i++) { // 4 pages, and 4 events a few page visitors send
    const p = "p" + i; add(p, { path: "/", visit: "1" });
    if (i < 30) add(p, { path: "/pricing" });
    if (i < 12) add(p, { path: "/docs" });
    if (i < 8) add(p, { path: "/blog" });
    if (i < 2) for (const e of ["copy_code", "scroll_depth", "video_play", "share"]) add(p, { path: "/docs", event: e });
  }
  for (let i = 0; i < 35; i++) { add("q" + i, { event: "trial" }); add("q" + i, { event: "checkout" }); } // the busiest path, with no page view
  // 6 events × 4 pages fill places 0–23, then / → /pricing and last trial → checkout: every cut of 25 or fewer lost it
  const offered = funnelSuggestions(funnelRows(rows, [], x, "2026-12-10")).map((s) => [s.name, s.counts]);
  assert.deepEqual(offered[0], ["trial → checkout", [35, 35]]);
  assert.deepEqual(offered[1], ["/ → /pricing", [40, 30]]);
});
