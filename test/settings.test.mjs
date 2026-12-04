import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSite, loadConfig, MAX_SITES } from "../shared/config.js";
import { getSettings, saveSettings, _reset } from "../shared/settings.js";
import { health, settingsGet, settingsPost } from "../console/src/settings.js";
import { sqlFor, usedParams } from "../console/src/query.js";

import { fakeKV } from "./fake-kv.mjs";
const U = (s = "") => new URL("https://w.example/api/x" + s);
const GATE = { ok: true, email: "me@example.com" };

test("site addresses are cleaned to a bare host", () => {
  assert.equal(cleanSite("https://www.Example.com/blog?x=1"), "example.com");
  assert.equal(cleanSite("blog.example.com:8080"), "blog.example.com");
  assert.deepEqual(loadConfig({ sites: ["a.com", "A.com", "nope", "x", "<b>.com"] }).sites, ["a.com"]);
  assert.equal(loadConfig({ sites: Array.from({ length: 150 }, (_, i) => `s${i}.com`) }).sites.length, MAX_SITES);
  assert.equal(loadConfig({ timezone: "Mars/Base" }).timezone, "UTC");
  assert.equal(loadConfig({ name: "<script>Ana</script>" }).name, "scriptAna/script");
});

test("settings: the seed until the first save, KV after; a KV hiccup keeps the last good copy", async () => {
  _reset();
  const env = { SETTINGS: fakeKV() };
  const seed = { sites: ["seed.com"], timezone: "Europe/London" };
  assert.deepEqual((await getSettings(env, seed, { fresh: true })).sites, ["seed.com"]);
  await saveSettings(env, { sites: ["saved.com"], timezone: "Asia/Tokyo" });
  const c = await getSettings(env, seed, { fresh: true });
  assert.deepEqual(c.sites, ["saved.com"]); assert.equal(c.stored, true);
  const broken = { SETTINGS: { get: async () => { throw new Error("kv down"); } } };
  assert.deepEqual((await getSettings(broken, seed, { fresh: true })).sites, ["saved.com"]);
});

test("saving: one change at a time, applied to the current settings; bad input refused by name", async () => {
  _reset();
  const env = { SETTINGS: fakeKV() }, seed = { sites: ["seed.com"], timezone: "Europe/London" };
  let [st, b] = await settingsPost(U(), { op: "add", site: "not a site" }, env, GATE, "t", seed);
  assert.equal(st, 400); assert.deepEqual(b.bad, ["not a site"]);
  [st, b] = await settingsPost(U(), { op: "add", site: "https://www.ok.com/" }, env, GATE, "t", seed);
  assert.equal(st, 200); assert.deepEqual(b.settings.sites, ["seed.com", "ok.com"]); assert.equal(b.me, "me@example.com");
  // another tab removed seed.com meanwhile; a later name change must not bring it back
  await settingsPost(U(), { op: "remove", site: "seed.com" }, env, GATE, "t", seed);
  [st, b] = await settingsPost(U(), { op: "prefs", name: "Ana", timezone: "Europe/Paris" }, env, GATE, "t", seed);
  assert.deepEqual(b.settings.sites, ["ok.com"]); assert.equal(b.settings.timezone, "Europe/Paris");
  [st, b] = await settingsPost(U(), { op: "prefs", name: "Ana", timezone: "Nowhere/Land" }, env, GATE, "t", seed);
  assert.equal(b.error, "timezone");
  for (let i = 0; i < 99; i++) await settingsPost(U(), { op: "add", site: `s${i}.com` }, env, GATE, "t", seed);
  [st, b] = await settingsPost(U(), { op: "add", site: "one-too-many.com" }, env, GATE, "t", seed);
  assert.equal(b.error, "too-many");
  [st, b] = await settingsPost(U("?demo=7"), { op: "add", site: "ok.com" }, { SETTINGS: fakeKV() }, GATE, "t", seed);
  assert.equal(b.error, "demo");
  [st, b] = await settingsPost(U(), { op: "nope" }, env, GATE, "t", seed);
  assert.equal(b.error, "op");
  [st, b] = await settingsPost(U(), { op: "add", site: "ok.com" }, {}, GATE, "t", seed);
  assert.equal(st, 503);
});

test("settings: KV down with no good copy uses the bundled seed (views are never dropped); a missing key uses the seed", async () => {
  _reset();
  const down = { SETTINGS: { get: async () => { throw new Error("kv down"); } } };
  const c = await getSettings(down, { sites: ["seed.com"] }, { fresh: true });
  assert.deepEqual(c.sites, ["seed.com"]); assert.equal(c.unavailable, true);
  await assert.rejects(getSettings(down, { sites: ["x.com"] }, { strict: true }));
  _reset();
  assert.deepEqual((await getSettings({ SETTINGS: fakeKV() }, { sites: ["seed.com"] }, { fresh: true })).sites, ["seed.com"]);
});

test("settings link to the console Worker's Access tab only with a real account ID", () => {
  const [, a] = settingsGet(U(), { ACCOUNT_ID: "0123456789abcdef0123456789abcdef" }, loadConfig({}), GATE, "t");
  assert.match(a.access, /0123456789abcdef0123456789abcdef\/workers\/services\/view\/waggle\/production\/access$/);
  const [, b] = settingsGet(U(), { ACCOUNT_ID: "../evil" }, loadConfig({}), GATE, "t");
  assert.equal(b.access, "https://dash.cloudflare.com/");
});

test("health: snippet seen per site, reads used, test-only sites told apart", async () => {
  const [st, h] = await health(U("?demo=7"), {}, loadConfig({ timezone: "Europe/London" }), GATE, "t");
  assert.equal(st, 200);
  assert.equal(h.seen.length, 7);
  assert.ok(h.seen[0].last);
  const testOnly = h.seen[6]; assert.equal(testOnly.last, null); assert.ok(testOnly.testLast);
  assert.deepEqual(h.reads, { today: 214, hour: 9, limit: 10000 });
  const [, f] = await health(U("?demo=7&fail=1"), {}, loadConfig({}), GATE, "t");
  assert.equal(f.seen, null); assert.equal(f.reads, null); assert.equal(f.data, false);
});

test("health queries bind only what they name", () => {
  const s = sqlFor.seen(2, "UTC"), r = sqlFor.reads(0, "UTC");
  assert.deepEqual(Object.keys(usedParams(s.query, { start: 1, end: 2, s0: "a", s1: "b", hour: 3 })).sort(), ["end", "s0", "s1", "start"]);
  assert.deepEqual(Object.keys(usedParams(r.query, { start: 1, end: 2, hour: 3, s0: "a" })).sort(), ["end", "hour", "start"]);
  assert.match(r.query, /waggle_reads/);
});

test("round 2: subdomain removal says where it counts now; www kept as the opt-out address; prefs per field", async () => {
  _reset();
  const env = { SETTINGS: fakeKV() }, seed = { sites: ["example.com"], timezone: "Europe/London", name: "Ana" };
  let [, b] = await settingsPost(U(), { op: "add", site: "blog.example.com" }, env, GATE, "t", seed);
  [, b] = await settingsPost(U(), { op: "remove", site: "blog.example.com" }, env, GATE, "t", seed);
  assert.equal(b.under, "example.com");
  [, b] = await settingsPost(U(), { op: "add", site: "https://www.shop.io/" }, env, GATE, "t", seed);
  assert.equal(b.settings.origins["shop.io"], "www.shop.io"); assert.ok(b.settings.sites.includes("shop.io"));
  [, b] = await settingsPost(U(), { op: "prefs", timezone: "Asia/Tokyo" }, env, GATE, "t", seed);
  assert.equal(b.settings.name, "Ana"); assert.equal(b.settings.timezone, "Asia/Tokyo");
  assert.deepEqual(loadConfig({ sites: ["a.com"], origins: { "a.com": "evil.com", "b.com": "www.b.com" } }).origins, {});
});

test("collector outage path: the last good copy is kept for as long as KV is down; KV is asked once per 5 minutes", async () => {
  _reset();
  const ok = { SETTINGS: fakeKV() }, t0 = 1e12;
  await saveSettings(ok, { sites: ["live.com"] }, t0);
  let reads = 0;
  const down = { SETTINGS: { get: async () => { reads++; throw new Error("down"); } } };
  const ttl = 300e3;
  assert.deepEqual((await getSettings(down, { sites: ["seed.com"] }, { now: t0 + 120e3, ttl })).sites, ["live.com"]); // inside the TTL: no read at all
  assert.equal(reads, 0);
  const c = await getSettings(down, { sites: ["seed.com"] }, { now: t0 + 301e3, ttl });
  assert.deepEqual(c.sites, ["live.com"]); assert.equal(c.unavailable, true); assert.equal(reads, 1);
  assert.deepEqual((await getSettings(down, {}, { now: t0 + 302e3, ttl })).sites, ["live.com"]); // retry pause: no read
  assert.equal(reads, 1);
  assert.deepEqual((await getSettings(down, {}, { now: t0 + 86400e3, ttl })).sites, ["live.com"]); // a day later: still the last good copy
  // back up: the fresh value wins again
  ok.SETTINGS.put("config", JSON.stringify({ sites: ["new.com"] }));
  assert.deepEqual((await getSettings(ok, {}, { now: t0 + 86431e3, ttl })).sites, ["new.com"]);
  // many views in one isolate: one KV read per 5 minutes
  _reset(); let n = 0; const counted = { SETTINGS: { get: async (k, o) => { n++; return ok.SETTINGS.get(k, o); } } };
  for (let i = 0; i < 1000; i++) await getSettings(counted, {}, { now: t0 + i * 250, ttl });
  assert.equal(n, 1);
});

test("salts: one writer (the cron); a beacon never mints one; missing vs outage told apart", async () => {
  const { ensureSalts, person, _resetSalts } = await import("../shared/salt.js");
  _resetSalts();
  const m = new Map(); let failGet = false, puts = 0;
  const SALT = { get: async (k) => { if (failGet) throw new Error("down"); return m.get(k) ?? null; }, put: async (k, v) => { puts++; m.set(k, v); } };
  const env = { SALT }, t = Date.parse("2026-12-02T12:00:00Z");
  assert.equal(await person(env, "1.2.3.4", "ua", "a.com", "2026-12-02"), ""); // no salt yet: counted without a people hash
  assert.equal(puts, 0);
  assert.deepEqual(await ensureSalts(env, "Europe/London", t), ["salt:2026-12-01", "salt:2026-12-02", "salt:2026-12-03"]);
  assert.deepEqual(await ensureSalts(env, "Europe/London", t), []); // already there: nothing rewritten
  failGet = true;
  assert.deepEqual(await ensureSalts({ SALT }, "Pacific/Kiritimati", t), []); // can't read: never overwrite
  failGet = false; _resetSalts();
  const h1 = await person(env, "1.2.3.4", "ua", "a.com", "2026-12-02"), h2 = await person(env, "1.2.3.4", "ua", "a.com", "2026-12-02");
  assert.match(h1, /^[0-9a-f]{24}$/); assert.equal(h1, h2);
  assert.notEqual(h1, await person(env, "1.2.3.4", "ua", "a.com", "2026-12-03"));
  // a timezone change: the new day key the cron makes covers today in the new zone too
  assert.ok((await ensureSalts(env, "Pacific/Kiritimati", t)).length <= 1);
});

test("people: views without a hash mark the people number as an estimate", async () => {
  const { shapeRange } = await import("../console/src/query.js");
  const row = (np) => ({ site: "a.com", test: "", d: "2026-12-02", views: 10, visits: 5, people: 4, np, last: "2026-12-02 10:00:00" });
  let r = shapeRange([row(0)], null, ["a.com"], ["2026-12-02"], ["2026-12-02"]);
  assert.equal(r.peopleEst, false);
  r = shapeRange([row(3)], null, ["a.com"], ["2026-12-02"], ["2026-12-02"]);
  assert.equal(r.peopleEst, true); assert.equal(r.peopleGap, true); assert.equal(r.sampled, false); assert.equal(r.sites[0].peopleGap, true);
  assert.match(sqlFor.daily(1, "Europe/London").query, /if\(blob14 != '', blob14, formatDateTime\(timestamp, '%F', 'Europe\/London'\)\) AS d/);
});

test("own visits: IPv6 by /64, mapped IPv4, keyed hash only with a secret", async () => {
  const { ipKey, meKey, isMine, rememberMe, _resetMe } = await import("../shared/me.js");
  _resetMe();
  assert.equal(ipKey("2a02:2f0e:1234:5678:aaaa:bbbb:cccc:dddd"), "2a02:2f0e:1234:5678::/64");
  assert.equal(ipKey("2a02:2f0e::1"), "2a02:2f0e:0:0::/64");
  assert.equal(ipKey("::ffff:81.2.3.4"), "81.2.3.4");
  assert.equal(await meKey({}, "81.2.3.4"), null);
  const env = { ME_KEY: "k1", SETTINGS: fakeKV() };
  const a = await meKey(env, "2a02:2f0e:1234:5678::1"), b = await meKey(env, "2a02:2f0e:1234:5678::2");
  assert.equal(a, b); assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, await meKey({ ME_KEY: "k2" }, "2a02:2f0e:1234:5678::1"));
  const t0 = 1e12;
  assert.equal(await isMine(env, "81.2.3.4", t0), false);
  await rememberMe(env, "81.2.3.4", t0);
  assert.equal(await isMine(env, "81.2.3.4", t0 + 1000), true);
  assert.equal(await isMine(env, "81.2.3.5", t0 + 1000), false);
  // many visitor networks, one list read per minute
  let reads = 0; const counted = { ...env, SETTINGS: { ...env.SETTINGS, get: async (k, o) => { reads++; return env.SETTINGS.get(k, o); } } };
  _resetMe();
  for (let i = 0; i < 500; i++) await isMine(counted, `10.0.${i >> 8}.${i & 255}`, t0 + 2000);
  assert.equal(reads, 1);
  // renewing writes only near expiry; an expired entry stops matching even from the cache
  let writes = 0; const w = { ...env, SETTINGS: { ...env.SETTINGS, put: async (k, v) => { writes++; return env.SETTINGS.put(k, v); } } };
  await rememberMe(w, "81.2.3.4", t0 + 3000);
  assert.equal(writes, 0);
  assert.equal(await isMine(env, "81.2.3.4", t0 + 8 * 864e5), false);
});

test("own visits are seen on the waiting screen but never counted", async () => {
  const { shapeRange } = await import("../console/src/query.js");
  const rows = [{ site: "a.com", test: "me", d: "2026-12-02", views: 3, visits: 1, people: 0, last: "2026-12-02 10:00:00" }];
  const r = shapeRange(rows, null, ["a.com"], ["2026-12-02"], ["2026-12-02"]);
  assert.equal(r.total.views, 0); assert.equal(r.sites[0].mine, 3); assert.ok(r.sites[0].mineLast);
  assert.equal(loadConfig({}).leaveMeOut, true); assert.equal(loadConfig({ leaveMeOut: false }).leaveMeOut, false);
});

test("rememberMe expires the KV list at the latest retained network's expiry", async () => {
  const { ME_TTL, rememberMe, _resetMe } = await import("../shared/me.js");
  _resetMe();
  const now = 1e12 + 500;
  const latest = now + ME_TTL + 3600e3;
  const kept = "a".repeat(32), expired = "b".repeat(32);
  const puts = [];
  const env = {
    ME_KEY: "test-key",
    SETTINGS: {
      get: async () => ({ nets: { [kept]: latest, [expired]: now - 1 } }),
      put: async (...args) => { puts.push(args); },
    },
  };
  assert.equal(await rememberMe(env, "203.0.113.1", now), true);
  assert.equal(puts.length, 1);
  const [key, value, options] = puts[0];
  assert.equal(key, "me");
  const { nets } = JSON.parse(value);
  assert.deepEqual(Object.values(nets), [latest, now + ME_TTL]);
  assert.equal(nets[kept], latest);
  assert.equal(options?.expiration, Math.ceil(latest / 1000));
});
