// Pre-launch review, round 3: utm, DST rule, settings race, icons, own networks, sampling labels.
import { test } from "node:test";
import assert from "node:assert/strict";
import { atLocal, beacon } from "../shared/clean.js";
import { shapeBoards, shapeVals, shapeVisits, sqlFor } from "../console/src/query.js";
import { demoReader } from "../shared/demo.js";
import { applyPatch, holds, pause, settingsPost } from "../console/src/settings.js";
import { _reset, getSettings } from "../shared/settings.js";
import { okIconUrl, readUpTo, iconLinks, logo } from "../console/src/logo.js";
import { view } from "../console/src/view.js";

const SITES = ["example.com", "blog.example.com"];

test("utm wins when present: visit shaping", () => {
  // a tagged link clicked on the site itself is still a campaign visit; untagged same-site moves aren't
  assert.deepEqual(beacon({ r: "example.com", u: "Newsletter", n: "navigate" }, SITES, "example.com"), { ref: "", utm: "newsletter", visit: "1", nav: "navigate" });
  assert.deepEqual(beacon({ r: "example.com", n: "navigate" }, SITES, "example.com"), { ref: "", utm: "", visit: "0", nav: "navigate" });
  assert.deepEqual(beacon({ r: "news.ycombinator.com", u: "hn", n: "navigate" }, SITES, "example.com"), { ref: "news.ycombinator.com", utm: "hn", visit: "1", nav: "navigate" });
  assert.deepEqual(beacon({ r: "blog.example.com", n: "navigate" }, SITES, "example.com"), { ref: "blog.example.com", utm: "", visit: "1", nav: "navigate" }); // another of your sites
  assert.equal(beacon({ u: "hn", n: "reload" }, SITES, "example.com").visit, "0"); // a reload is never a visit
  assert.equal(beacon({ n: "weird" }, SITES, "example.com").nav, "navigate");
});

test("utm wins when present: sources, filters, the feed and the Change menu", () => {
  const src = sqlFor.sources(1).query;
  assert.match(src, /if\(blob10 != '', blob10, blob3\) AS src, if\(blob10 != '', 'u', if\(blob3 != '', 'r', ''\)\) AS kind/);
  const v = (p) => sqlFor.visits(1, "UTC", p).query;
  assert.match(v({ fr: "utm:hn", fru: "hn" }), /AND blob10 = \$fru/);
  assert.ok(!/blob3 = '' AND blob10 = \$fru/.test(v({ fr: "utm:hn", fru: "hn" })), "a utm filter doesn't need an empty referrer");
  assert.match(v({ fr: "google.com" }), /blob3 = \$fr AND blob10 = ''/);
  assert.match(v({ fr: "(direct)" }), /blob3 = '' AND blob10 = ''/);
  assert.equal(shapeVisits([{ t: "2026-12-02 10:00:00", site: "a.com", path: "/", ref: "news.ycombinator.com", utm: "hn", visit: "1" }])[0][3], "utm:hn");
  assert.deepEqual(shapeVals("fr", [{ a: "", b: "hn", visits: 2, views: 3 }, { a: "google.com", b: "", visits: 1, views: 1 }, { a: "", b: "", visits: 4, views: 4 }]).map((x) => x[0]), ["(direct)", "utm:hn", "google.com"]);
  // the demo reader follows the same rule
  const read = demoReader({ sites: SITES, tz: "UTC", now: new Date("2026-12-02T12:00:00Z") });
  const p = { start: "2026-12-02T00:00:00.000Z", end: "2026-12-02T12:00:00.000Z", until: "2026-12-02T12:00:00.000Z", s0: SITES[0], s1: SITES[1] };
  for (const r of read("sources", p)) assert.ok(r.kind === "u" ? r.src === "newsletter" : true);
  assert.ok(read("visits", { ...p, fr: "utm:newsletter", fru: "newsletter" }).every((e) => e.utm === "newsletter"));
});

test("DST: one explicit rule for clock times the day skips or repeats", () => {
  const at = (d, h, m, tz) => atLocal(d, h, m, 0, tz).toISOString();
  assert.equal(at("2026-03-08", 2, 30, "America/New_York"), "2026-03-08T07:30:00.000Z"); // skipped → 03:30 EDT, never 01:30
  assert.equal(at("2026-03-29", 1, 30, "Europe/London"), "2026-03-29T01:30:00.000Z"); // skipped → 02:30 BST
  assert.equal(at("2026-11-01", 1, 30, "America/New_York"), "2026-11-01T05:30:00.000Z"); // repeated → the first (EDT)
  assert.equal(at("2026-10-25", 1, 30, "Europe/London"), "2026-10-25T00:30:00.000Z"); // repeated → the first (BST)
  assert.equal(at("2026-09-06", 0, 0, "America/Santiago"), "2026-09-06T04:00:00.000Z"); // midnight skipped → 01:00, still that date
  assert.equal(at("2026-12-02", 15, 30, "Asia/Kolkata"), "2026-12-02T10:00:00.000Z");
});

import { fakeKV } from "./fake-kv.mjs";
const U = (s = "") => new URL("https://w.example/api/settings" + s);

test("settings race: field-level patches, re-checked after the write and applied again if lost", async () => {
  _reset();
  const store = fakeKV(), seed = { sites: ["a.com"], timezone: "UTC" };
  await store.put("config", JSON.stringify({ sites: ["a.com"], timezone: "UTC", ask: true }));
  // another edge writes its stale copy (Ask on) right after this write (Ask off) lands
  let first = true;
  const env = { SETTINGS: { get: store.get, put: async (k, v) => { await store.put(k, v); if (first && k === "config") { first = false; await store.put("config", JSON.stringify({ sites: ["a.com", "b.com"], timezone: "UTC", ask: true })); } } } };
  const [st, b] = await settingsPost(U(), { op: "prefs", ask: false }, env, { email: "" }, "t", seed);
  assert.equal(st, 200);
  assert.equal(b.settings.ask, false); // re-applied on top of what landed
  assert.deepEqual(b.settings.sites, ["a.com", "b.com"]); // and the other write's change is kept
  assert.equal(JSON.parse(store.m.get("config")).ask, false);
  // the patch helpers
  assert.deepEqual(applyPatch({ sites: ["a.com"], timezone: "UTC", name: "" }, { op: "add", site: "Bücher.de" }).next.sites, ["a.com", "xn--bcher-kva.de"]);
  assert.equal(holds({ sites: [], ask: false, leaveMeOut: true, name: "Ana", timezone: "UTC" }, { op: "prefs", name: " Ana " }), true);
  assert.equal(holds({ sites: ["a.com"] }, { op: "remove", site: "a.com" }), false);
  _reset();
  await getSettings({ SETTINGS: store }, seed, { fresh: true });
});

test("settings race: a change the final read says was lost is an error (409 + why), paced a second apart", async () => {
  _reset();
  const store = fakeKV(), seed = { sites: ["a.com"], timezone: "UTC" }, waits = [];
  const was = pause.wait; pause.wait = async (ms) => void waits.push(ms);
  // every write of Ask off is overwritten by another edge's stale copy (Ask on)
  const env = { SETTINGS: { get: store.get, put: async (k, v) => { await store.put(k, v); if (k === "config") await store.put("config", JSON.stringify({ sites: ["a.com"], timezone: "UTC", ask: true })); } } };
  await store.put("config", JSON.stringify({ sites: ["a.com"], timezone: "UTC", ask: true }));
  try {
    const [st, b] = await settingsPost(U(), { op: "prefs", ask: false }, env, { email: "" }, "t", seed);
    assert.equal(st, 409);
    assert.equal(b.error, "conflict");
    assert.match(b.why, /didn’t stick/);
    assert.deepEqual(waits, [1100]); // one retry, after a full second
  } finally { pause.wait = was; _reset(); }
});

test("settings outage: a cold collector falls back to the last saved copy, not the deploy-time seed", async () => {
  const { saveSettings, BACKUP_KEY } = await import("../shared/settings.js");
  _reset();
  const store = fakeKV(), seed = { sites: [], timezone: "UTC" };
  await saveSettings({ SETTINGS: store }, { sites: ["added-later.com"], timezone: "UTC" });
  assert.ok(store.m.has(BACKUP_KEY));
  _reset(); // a cold isolate
  const down = { SETTINGS: { get: async (k) => { if (k === "config") throw new Error("kv down"); return store.get(k); } } };
  const c = await getSettings(down, seed);
  assert.deepEqual(c.sites, ["added-later.com"]);
  assert.equal(c.unavailable, true);
  _reset();
  const allDown = { SETTINGS: { get: async () => { throw new Error("kv down"); } } };
  assert.deepEqual((await getSettings(allDown, { sites: ["seed.com"], timezone: "UTC" })).sites, ["seed.com"]); // then the seed
  _reset();
});

test("site icons: https hostnames only, redirects checked, bodies capped by bytes and time", async () => {
  for (const u of ["https://example.com/favicon.ico", "https://cdn.example.net/i.png", "https://xn--bcher-kva.de/i.png"]) assert.equal(okIconUrl(u), true, u);
  for (const u of ["http://example.com/i.png", "https://127.0.0.1/i.png", "https://[::1]/i.png", "https://localhost/i.png", "https://intranet/i.png",
    "https://example.com:8443/i.png", "https://user:pw@example.com/i.png", "https://printer.local/i.png", "https://db.internal/i.png", "javascript:alert(1)"])
    assert.equal(okIconUrl(u), false, u);
  assert.deepEqual(iconLinks('<link rel="icon" href="http://example.com/a.png"><link rel="icon" href="/b.png">', "https://example.com/"), ["https://example.com/b.png"]);
  // a body that trickles forever is cut at the deadline; one past the cap is cancelled
  const slow = new Response(new ReadableStream({ pull: () => new Promise((r) => setTimeout(r, 1000)) }));
  const t = Date.now();
  assert.equal(await readUpTo(slow, 1000, Date.now() + 150), null);
  assert.ok(Date.now() - t < 900);
  const big = new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(4096)) }));
  assert.equal(await readUpTo(big, 10000, Date.now() + 2000), null);
  assert.equal((await readUpTo(new Response("hello"), 100, Date.now() + 1000)).byteLength, 5);
  // a redirect to an internal address is never followed
  const seen = [], real = globalThis.fetch;
  globalThis.fetch = async (u) => { seen.push(String(u)); return String(u) === "https://example.com/" ? new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest" } }) : new Response(null, { status: 404 }); };
  try { const r = await logo("example.com"); assert.equal(r.status, 404); } finally { globalThis.fetch = real; }
  assert.ok(!seen.some((u) => u.includes("169.254")), seen.join(" "));
});

test("sampling labels per result: deltas between estimates, Latest unknown when the totals failed", async () => {
  const now = new Date("2026-12-02T12:00:00Z");
  const [, ok] = await view(new URL("https://x/api/view?demo=7"), {}, { sites: [], timezone: "UTC" }, "t", now);
  assert.equal(ok.latestSampled, false);
  assert.equal(ok.prevSampled, false);
  const [, bad] = await view(new URL("https://x/api/view?demo=7&fail=totals"), {}, { sites: [], timezone: "UTC" }, "t", now);
  assert.equal(bad.latestSampled, null); // can't say: never “exact”
});

test("own networks: relays are never marked; the list shows short ids; forget the others keeps this one", async () => {
  const { isRelay, rememberMe, myNetworks, forgetOthers, _resetMe } = await import("../shared/me.js");
  assert.equal(isRelay(13335), true); assert.equal(isRelay("36183"), true); assert.equal(isRelay(3320), false); assert.equal(isRelay(undefined), false);
  _resetMe();
  const env = { ME_KEY: "k", SETTINGS: fakeKV() }, t0 = 1e12;
  await rememberMe(env, "81.2.3.4", t0); _resetMe(); await rememberMe(env, "90.1.1.1", t0 + 1);
  let m = await myNetworks(env, "90.1.1.1", t0 + 2);
  assert.equal(m.nets.length, 2); assert.ok(m.nets.every((n) => /^[0-9a-f]{6}$/.test(n.id))); assert.equal(m.nets.filter((n) => n.here).length, 1);
  await forgetOthers(env, "90.1.1.1", t0 + 3);
  m = await myNetworks(env, "90.1.1.1", t0 + 4);
  assert.equal(m.nets.length, 1); assert.equal(m.nets[0].here, true);
});

test("Sites: a quieter site still gets its own top page when a busy one fills the board", () => {
  const busy = Array.from({ length: 100 }, (_, i) => ({ site: "busy.com", path: "/p" + i, views: 1000 - i }));
  const b = shapeBoards(busy, [], [], true, undefined, [{ site: "quiet.com", path: "/hello", views: 3 }]);
  assert.equal(b.top["busy.com"], "/p0"); assert.equal(b.top["quiet.com"], "/hello");
});


test("salt read errors use the negative cache: one KV read a minute in an outage, not one per view", async () => {
  const { person, _resetSalts } = await import("../shared/salt.js");
  _resetSalts();
  let reads = 0;
  const env = { SALT: { get: async () => { reads++; throw new Error("kv down"); } } };
  for (let i = 0; i < 5; i++) assert.equal(await person(env, "1.2.3.4", "ua", "a.com", "2026-12-02"), "");
  assert.equal(reads, 1);
  _resetSalts();
});

test("Ask's source lookup follows the utm-wins rule, like Live and the Sources board", () => {
  const refs = sqlFor.askRefs(1, "UTC").query;
  assert.match(refs, /blob3 != '' AND blob10 = ''/);
  for (const q of ["askRows", "askDays"]) assert.match(sqlFor[q](1, "UTC", { s0: "a.com", r0: "google.com" }).query, /blob3 IN \(\$r0\) AND blob10 = ''/, q);
  assert.doesNotMatch(sqlFor.askRows(1, "UTC", { s0: "a.com" }).query, /blob10 = ''/); // no source asked: tagged views stay in
});
