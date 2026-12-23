import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSite, loadConfig, MAX_SITES } from "../shared/config.js";
import { getSettings, saveSettings, _reset } from "../shared/settings.js";
import { health, holds, settingsGet, settingsPost } from "../console/src/settings.js";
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

test("a slow config or backup read cannot replace a newer save in the same isolate", async () => {
  for (const key of ["config", "config:last"]) {
    _reset();
    const reading = Promise.withResolvers(), old = Promise.withResolvers();
    const env = { SETTINGS: { ...fakeKV(), async get(k) {
      if (k !== key) throw new Error("primary unavailable");
      reading.resolve();
      return old.promise;
    } } };
    const pending = getSettings(env, {});
    await reading.promise;
    const saved = await saveSettings(env, { sites: ["new.com"] });
    old.resolve({ sites: ["old.com"] });
    assert.deepEqual(await pending, saved, key);
    assert.deepEqual(await getSettings(env, {}), saved, key);
  }
});

test("adding a www site preserves the international hostname and checks the saved origin", async () => {
  _reset();
  const env = { SETTINGS: fakeKV() };
  const add = (site) => settingsPost(U(), { op: "add", site }, env, GATE, "t", {});
  const www = "https://WWW.Bücher.de./blog";
  const [, first] = await add(www);
  assert.deepEqual(first.settings.origins, { "xn--bcher-kva.de": "www.xn--bcher-kva.de" });
  const [, second] = await add("bücher.de");
  assert.deepEqual(second.settings.origins, {});
  assert.equal(holds(second.settings, { op: "add", site: www }), false);
  assert.equal(holds(first.settings, { op: "add", site: "bücher.de" }), false);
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

test("salts cover today and tomorrow across both clock changes", async () => {
  const { ensureSalts } = await import("../shared/salt.js");
  const seed = (now) => ensureSalts({ SALT: fakeKV({ json: false }) }, "Europe/London", Date.parse(now));
  // At 23:07 before the spring change, 24 hours ahead is already Monday.
  assert.deepEqual(await seed("2026-03-28T23:07:00Z"), ["salt:2026-03-28", "salt:2026-03-29"]);
  // At 00:07 on the autumn Sunday, 24 hours ahead is still Sunday.
  assert.deepEqual(await seed("2026-10-24T23:07:00Z"), ["salt:2026-10-25", "salt:2026-10-26"]);
});

test("salts: one writer (the cron); a beacon never mints one; missing vs outage told apart", async () => {
  const { ensureSalts, person, _resetSalts } = await import("../shared/salt.js");
  _resetSalts();
  const m = new Map(); let failGet = false, puts = 0;
  const SALT = { get: async (k) => { if (failGet) throw new Error("down"); return m.get(k) ?? null; }, put: async (k, v) => { puts++; m.set(k, v); } };
  const env = { SALT }, t = Date.parse("2026-12-02T12:00:00Z");
  assert.equal(await person(env, "1.2.3.4", "ua", "a.com", "2026-12-02"), ""); // no salt yet: counted without a people hash
  assert.equal(puts, 0);
  assert.deepEqual(await ensureSalts(env, "Europe/London", t), ["salt:2026-12-02", "salt:2026-12-03"]); // never yesterday's: nothing is hashed with it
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
  assert.equal(ipKey("::ffff:5102:304"), "81.2.3.4");
  assert.equal(ipKey("0:0:0:0:0:FFFF:81.2.3.4"), "81.2.3.4");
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

test("forgetOthers keeps an expiry on the KV list, like rememberMe", async () => {
  const { ME_TTL, rememberMe, forgetOthers, meKey, _resetMe } = await import("../shared/me.js");
  _resetMe();
  const puts = []; let stored = null;
  const env = { ME_KEY: "test-key", SETTINGS: { get: async () => stored, put: async (k, v, o) => { stored = JSON.parse(v); puts.push(o); } } };
  const now = 1e12;
  await rememberMe(env, "81.2.3.4", now); _resetMe(); await rememberMe(env, "90.1.1.1", now + 1000);
  await forgetOthers(env, "90.1.1.1", now + 2000);
  assert.deepEqual(stored.nets, { [await meKey(env, "90.1.1.1")]: now + 1000 + ME_TTL }); // the network you are on, not the other one
  assert.deepEqual(puts.at(-1), { expirationTtl: Math.ceil((1000 + ME_TTL - 2000) / 1000) }); // was written with no expiry: kept until uninstall
  // from the older network: the list carries that network's own expiry, not the newest one's
  _resetMe(); stored = null; await rememberMe(env, "81.2.3.4", now); _resetMe(); await rememberMe(env, "90.1.1.1", now + 1000);
  await forgetOthers(env, "81.2.3.4", now + 2000);
  assert.deepEqual(stored.nets, { [await meKey(env, "81.2.3.4")]: now + ME_TTL });
  assert.deepEqual(puts.at(-1), { expirationTtl: Math.ceil((ME_TTL - 2000) / 1000) });
  _resetMe(); await forgetOthers(env, "77.7.7.7", now + 3000); // from a network that isn't on the list: nothing is kept
  assert.deepEqual(stored.nets, {}); assert.deepEqual(puts.at(-1), { expirationTtl: 60 });
});

test("forgetOthers never sets an expiry under KV's 60 s minimum, however slow KV is", async () => {
  const { ME_TTL, forgetOthers, meKey, _resetMe } = await import("../shared/me.js");
  // KV's own rule (an absolute expiration under its clock + 60 s, or a TTL under 60, is a 400), on a KV
  // whose reads take time: the list was written with a floor counted from before the reads.
  for (const [lat, t0] of [[0, 1800000000000], [1000, 1800000000000], [1999, 1800000000001], [5000, 1800000000999]]) {
    for (const kept of [null, 30e3, 90e3, ME_TTL]) {
      _resetMe();
      let clock = t0, stored = null, opts = null;
      const h = kept && (await meKey({ ME_KEY: "k" }, "90.1.1.1"));
      stored = h ? { nets: { [h]: t0 + kept } } : null;
      const SETTINGS = {
        get: async () => { clock += lat; return stored; },
        put: async (k, v, o = {}) => {
          if (o.expiration !== undefined && o.expiration < Math.floor(clock / 1000) + 60) throw new Error("400 Invalid expiration of " + o.expiration);
          if (o.expirationTtl !== undefined && o.expirationTtl < 60) throw new Error("400 Invalid expiration_ttl of " + o.expirationTtl);
          stored = JSON.parse(v); opts = o;
        },
      };
      const label = `latency ${lat} ms, kept ${kept}`;
      assert.equal(await forgetOthers({ ME_KEY: "k", SETTINGS }, "90.1.1.1", t0), true, label);
      assert.ok(opts && (opts.expiration !== undefined || opts.expirationTtl !== undefined), label + ": an expiry is set");
      const end = opts.expiration !== undefined ? opts.expiration * 1000 : clock + opts.expirationTtl * 1000;
      if (kept) assert.ok(end >= t0 + kept, label + ": the list outlives its network");
    }
  }
});

test("salts: each day's salt has one value for its whole life, across a timezone change too", async () => {
  const { ensureSalts, SALT_TTL } = await import("../shared/salt.js");
  let now, tick = Date.parse("2026-12-01T00:07:00Z");
  const m = new Map(), values = new Map(), born = new Map(), ends = new Map(); // a KV that honours expiry
  const live = (k) => { const e = m.get(k); if (e && e.exp <= now) m.delete(k); return m.get(k); };
  const SALT = {
    get: async (k) => (live(k) ? live(k).v : null),
    put: async (k, v, o) => { m.set(k, { v, exp: o.expiration ? o.expiration * 1000 : now + o.expirationTtl * 1000 }); ends.set(k, m.get(k).exp); values.set(k, new Set([...(values.get(k) || []), v])); if (!born.has(k)) born.set(k, now); },
    list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix) && live(k)).map((k) => ({ name: k, expiration: Math.floor(m.get(k).exp / 1000) })) }),
  };
  const hourly = async (until, tz) => { for (; tick < Date.parse(until); tick += 3600e3) await ensureSalts({ SALT }, tz, (now = tick)); };
  await hourly("2026-12-04T20:30:00Z", "Europe/London");
  for (const d of ["2026-12-01", "2026-12-02"]) { // a day's salt was made again, as “yesterday”, an hour after it ran out
    assert.equal(values.get("salt:" + d).size, 1, d);
    assert.equal(ends.get("salt:" + d) - born.get("salt:" + d), SALT_TTL * 1000, d + " is gone 49 hours after it was made");
  }
  // 20:30 UTC on the 4th, the owner moves to Los Angeles: there the 4th lasts until 08:00 UTC, and its salt runs out at 01:07
  const before = await SALT.get("salt:2026-12-04");
  await hourly("2026-12-05T07:30:00Z", "America/Los_Angeles");
  assert.match(before, /^[0-9a-f]{64}$/); assert.equal(await SALT.get("salt:2026-12-04"), before); // was a new value from 01:07: one visitor, two people
  await hourly("2026-12-09T00:00:00Z", "America/Los_Angeles");
  for (const [k, set] of values) assert.equal(set.size, 1, k);
  assert.equal(ends.get("salt:2026-12-04"), Date.parse("2026-12-05T09:07:00Z")); // an hour or two after that day ended there (08:00)
});

test("salts: a timezone change made after the last hourly run before that day's salt runs out splits the day (the limit salt.js names)", async () => {
  const { ensureSalts } = await import("../shared/salt.js");
  for (const [change, gap] of [["2026-12-05T00:30:00Z", false], ["2026-12-05T02:10:00Z", true]]) {
    let now; const m = new Map(), values = new Map();
    const live = (k) => { const e = m.get(k); if (e && e.exp <= now) m.delete(k); return m.get(k); };
    const SALT = {
      get: async (k) => (live(k) ? live(k).v : null),
      put: async (k, v, o) => { m.set(k, { v, exp: o.expiration ? o.expiration * 1000 : now + o.expirationTtl * 1000 }); values.set(k, new Set([...(values.get(k) || []), v])); },
      list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix) && live(k)).map((k) => ({ name: k, expiration: Math.floor(m.get(k).exp / 1000) })) }),
    };
    const tzAt = (t) => (t < Date.parse(change) ? "Europe/London" : "America/Los_Angeles");
    for (let t = Date.parse("2026-12-03T00:07:00Z"); t < Date.parse("2026-12-05T06:00:00Z"); t += 3600e3) {
      if (gap && t === Date.parse("2026-12-05T03:07:00Z")) { now = Date.parse("2026-12-05T02:30:00Z"); assert.equal(await SALT.get("salt:2026-12-04"), null, change); } // the 4th again in LA, its salt gone since 01:07
      await ensureSalts({ SALT }, tzAt(t), (now = t));
    }
    assert.equal(values.get("salt:2026-12-04").size, 2, change); // made again for the rest of the 4th in LA
  }
});

test("salts: keeping today's salt never stops the cron making today's and tomorrow's", async () => {
  const { ensureSalts } = await import("../shared/salt.js");
  const t = Date.parse("2026-12-04T21:07:00Z"), tz = "America/Los_Angeles"; // the 4th there, until 08:00 UTC
  // KV's list fails: the salts are still made
  let m = new Map(), puts = [];
  const kv = (list) => ({ get: async (k) => m.get(k) ?? null, put: async (k, v, o) => { puts.push([k, o]); m.set(k, v); }, list });
  assert.deepEqual(await ensureSalts({ SALT: kv(async () => { throw new Error("down"); }) }, tz, t), ["salt:2026-12-04", "salt:2026-12-05"]);
  // today's key is listed with an end mid-day, then gone before it is read: nothing is written back for it,
  // and the cron makes it as any missing salt
  m = new Map([["salt:2026-12-05", "b".repeat(64)]]); puts = [];
  const listed = async () => ({ keys: [{ name: "salt:2026-12-04", expiration: Date.parse("2026-12-05T01:07:00Z") / 1000 }] });
  assert.deepEqual(await ensureSalts({ SALT: kv(listed) }, tz, t), ["salt:2026-12-04"]);
  assert.deepEqual(puts, [["salt:2026-12-04", { expirationTtl: 49 * 3600 }]]);
});

test("salts: an isolate reads its cached salt again after an hour", async () => {
  const { person, _resetSalts } = await import("../shared/salt.js");
  _resetSalts();
  let v = "a".repeat(64), reads = 0, down = false;
  const env = { SALT: { get: async () => { reads++; if (down) throw new Error("down"); return v; } } };
  const t = Date.parse("2026-12-02T12:00:00Z"), who = (min) => person(env, "1.2.3.4", "ua", "a.com", "2026-12-02", t + min * 60e3);
  const h1 = await who(0);
  assert.equal(await who(59), h1); assert.equal(reads, 1); // one KV read an hour, not one per view
  v = "b".repeat(64); // the day's salt was gone and made again: a warm isolate kept hashing with the old one for as long as it lived
  const h2 = await who(61);
  const hashOf = async (salt) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}|1.2.3.4|ua|a.com`))).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
  assert.equal(h2, await hashOf(v)); assert.notEqual(h2, h1); assert.equal(reads, 2); // the hash of the salt KV has now
  down = true;
  assert.equal(await who(125), h2); assert.equal(await who(125.5), h2); assert.equal(reads, 3); // KV down: the value it has, one read a minute
  assert.equal(await who(126.5), h2); assert.equal(reads, 4); // …and read again a minute later, not an hour
  down = false; v = null;
  assert.equal(await who(190), ""); // deleted in KV: not kept in memory either
  down = true;
  assert.equal(await who(251), ""); // then KV down: the deleted salt doesn't come back from memory
  _resetSalts();
});

test("funnel labels and names compare the same after a second settings read", () => {
  const sites = ["example.com"];
  const funnel = { id: "buy", site: sites[0], count: "people", within: 7, name: "a".repeat(71) + " b",
    steps: [{ kind: "page", key: "/" + "a".repeat(100) }, { kind: "event", key: "paid" }] };
  const once = loadConfig({ sites, funnels: [funnel], name: "a".repeat(39) + " b" });
  assert.equal(once.funnels.length, 1);
  const twice = loadConfig(once);
  assert.ok(holds(twice, { op: "funnel", funnel }));
  assert.deepEqual(twice, once);
});

test("a slow backup write cannot put an older save back in memory", async () => {
  _reset();
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const env = { SETTINGS: { async put(key, value) {
    if (key === "config:last" && JSON.parse(value).name === "Old") { started.resolve(); await release.promise; }
  } } };
  const old = saveSettings(env, { name: "Old" });
  await started.promise;
  await saveSettings(env, { name: "New" });
  release.resolve();
  await old;
  assert.equal((await getSettings(env, {})).name, "New");
  _reset();
});

test("site origins survive setup inputs, normalization and reloading the saved seed", () => {
  const cfg = loadConfig({ sites: ["https://www.bücher.de/page", "bücher.de", "example.com"], origins: { "example.com": "www.example.com" } });
  assert.deepEqual(cfg.origins, { "xn--bcher-kva.de": "www.xn--bcher-kva.de", "example.com": "www.example.com" });
  assert.deepEqual(loadConfig(cfg), cfg);
});

test("overlapping networks are each registered and duplicate opens share a write", async (t) => {
  const { rememberMe, _resetMe } = await import("../shared/me.js");
  _resetMe();
  t.after(_resetMe);
  const env = { ME_KEY: "test", SETTINGS: fakeKV() };
  const writes = t.mock.method(env.SETTINGS, "put");
  // Force all three callers to join the same initial read, regardless of crypto scheduling.
  const gate = Promise.withResolvers();
  let signed = 0;
  const sign = crypto.subtle.sign.bind(crypto.subtle);
  t.mock.method(crypto.subtle, "sign", async (...args) => {
    const sig = await sign(...args);
    if (++signed === 3) gate.resolve();
    await gate.promise;
    return sig;
  });
  const result = await Promise.all(["192.0.2.1", "192.0.2.2", "192.0.2.2"].map((ip) => rememberMe(env, ip)));
  assert.deepEqual(result, [true, true, true]);
  assert.equal(Object.keys((await env.SETTINGS.get("me")).nets).length, 2);
  assert.equal(writes.mock.callCount(), 1);
});

test("an older cache fill cannot undo a successful fresh settings read", async () => {
  _reset();
  const slow = Promise.withResolvers();
  let calls = 0;
  const env = { SETTINGS: { get: async () => ++calls === 1 ? slow.promise : { name: "New" } } };
  const pending = getSettings(env, {});
  await getSettings(env, {}, { fresh: true });
  slow.resolve({ name: "Old" });
  assert.equal((await pending).name, "New");
  assert.equal((await getSettings(env, {})).name, "New");
  _reset();
});

test("a fresh network listing started before Forget cannot restore forgotten networks", async (t) => {
  const { _resetMe, meKey, isMine, myNetworks, forgetOthers } = await import("../shared/me.js");
  _resetMe(); t.after(_resetMe);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const env = { ME_KEY: "test", SETTINGS: fakeKV() };
  const mine = "192.0.2.1", other = "192.0.2.2";
  const old = { nets: { [await meKey(env, mine)]: Date.now() + 864e5, [await meKey(env, other)]: Date.now() + 864e5 } };
  await env.SETTINGS.put("me", JSON.stringify(old));
  let first = true;
  const get = env.SETTINGS.get;
  env.SETTINGS.get = async (...args) => {
    if (!first) return get(...args);
    first = false; started.resolve();
    return release.promise;
  };
  const pending = myNetworks(env, mine);
  await started.promise;
  await forgetOthers(env, mine);
  release.resolve(old);
  assert.equal((await pending).nets.length, 1);
  assert.equal(await isMine(env, other), false);
  assert.equal(await isMine(env, mine), true);
});

test("new sites must be countable, but previously saved ignored hosts can be removed", async () => {
  const { applyPatch } = await import("../console/src/settings.js");
  for (const site of ["branch.project.pages.dev", "printer.local", "waggle-collector.test.workers.dev"]) {
    assert.equal(applyPatch(loadConfig({}), { op: "add", site }).error[0], 400);
    assert.deepEqual(applyPatch(loadConfig({ sites: [site] }), { op: "remove", site }).next.sites, []);
  }
  assert.deepEqual(applyPatch(loadConfig({}), { op: "add", site: "project.pages.dev" }).next.sites, ["project.pages.dev"]);
});
