import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accessChange, accountConfig, adoptApproved, ambientToken, collectorCheck, collectorUrl, ensureSeed, foreign, onlyLockfile, pickAccount, releaseLock, renderCollector, resKey, saltRead, sameWorker, scanOf, takeLock, tokenFrom, uninstallPlan } from "../scripts/lib.mjs";
import { flooded, floodKey } from "../shared/flood.js";
import { cleanPath, cleanRef } from "../shared/clean.js";
import { sampled, shapeRange, sqlFor } from "../console/src/query.js";

const TOK = "AbC_dEf-123.456~xyz/+=AbCdEfGhIjKlMn";

test("credential: only an OAuth or API token in a plain shape is used", () => {
  assert.equal(tokenFrom(JSON.stringify({ type: "oauth", token: TOK })), TOK);
  assert.equal(tokenFrom("banner line\n" + JSON.stringify({ type: "api_token", token: TOK }) + "\n"), TOK);
  assert.equal(tokenFrom(JSON.stringify({ type: "api_key", key: TOK, email: "a@b.c" })), null); // global key: never
  assert.equal(tokenFrom(JSON.stringify({ type: "oauth", token: "short" })), null);
  assert.equal(tokenFrom(JSON.stringify({ type: "oauth", token: TOK + " rm -rf" })), null);
  assert.equal(tokenFrom(TOK), null); // text mode output is refused: JSON only
  assert.equal(tokenFrom(""), null);
});

test("account: several accounts and no choice → ask, never the first one", () => {
  const A = [{ id: "a1", name: "Personal" }, { id: "b2", name: "Work" }];
  assert.deepEqual(pickAccount(A), { ask: A });
  assert.deepEqual(pickAccount(A, { flag: "b2" }), { use: A[1] });
  assert.deepEqual(pickAccount(A, { flag: "zz" }), { bad: "zz" });
  assert.deepEqual(pickAccount(A, { saved: "b2", flag: "a1" }), { conflict: { saved: "b2", flag: "a1" } }); // never a silent switch
  assert.deepEqual(pickAccount(A, { saved: "b2", flag: "b2" }), { use: A[1] });
  assert.deepEqual(pickAccount(A, { saved: "b2" }), { use: A[1] });
  assert.deepEqual(pickAccount(A, { saved: "gone" }), { missing: "gone" });
  assert.deepEqual(pickAccount([A[0]]), { use: A[0] }); // one account: nothing to choose
  assert.deepEqual(pickAccount([{ id: "c3" }]).use, { id: "c3" });
  // an API token from the environment: always named and chosen, even with one account
  assert.deepEqual(pickAccount([A[0]], { ambient: true }), { ask: [A[0]], ambient: true });
  assert.deepEqual(pickAccount(A, { ambient: true, flag: "a1" }), { use: A[0] });
  assert.deepEqual(pickAccount(A, { ambient: true, saved: "a1" }), { use: A[0] }); // the install's own account, visible to the token
  assert.equal(ambientToken({ CLOUDFLARE_API_TOKEN: "x" }, {}), true);
  assert.equal(ambientToken({}, { authType: "OAuth Token" }), false);
  assert.equal(ambientToken({}, { authType: "Account API Token" }), true);
  assert.equal(ambientToken({}, {}), false);
});

test("names: Waggle names this folder doesn't own, by identity; --adopt approves only what was listed", () => {
  const scripts = [{ id: "waggle", tag: "t-console", created_on: "2026-11-01" }, { id: "waggle-collector", tag: "t-coll", created_on: "2026-11-01" }, { id: "blog", tag: "x" }];
  const nss = [{ title: "waggle-salt", id: "k1" }, { title: "waggle-settings", id: "k2" }, { title: "other", id: "k3" }];
  const scan = scanOf(scripts, nss);
  assert.deepEqual(Object.keys(scan.workers), ["waggle", "waggle-collector"]);
  assert.deepEqual(scan.kvs, { "waggle-salt": "k1", "waggle-settings": "k2" });
  // a fresh folder: all four are someone else's
  const all = foreign(scan, {});
  assert.deepEqual(all.map(resKey), ["worker:waggle@t-console", "worker:waggle-collector@t-coll", "kv:waggle-salt@k1", "kv:waggle-settings@k2"]);
  // a resumed install: KV made by this folder, but a Worker named waggle appeared since → still caught
  const resumed = { saltKv: "k1", settingsKv: "k2", owned: { "kv:waggle-salt": { id: "k1" }, "kv:waggle-settings": { id: "k2" } } };
  assert.deepEqual(foreign(scan, resumed).map(resKey), ["worker:waggle@t-console", "worker:waggle-collector@t-coll"]);
  // owned by identity: nothing foreign; a replacement with the same name is foreign again
  const mine = { ...resumed, owned: { ...resumed.owned, "worker:waggle": { tag: "t-console" }, "worker:waggle-collector": { tag: "t-coll" } } };
  assert.deepEqual(foreign(scan, mine), []);
  assert.deepEqual(foreign(scanOf([{ id: "waggle", tag: "t-NEW" }], []), mine).map(resKey), ["worker:waggle@t-NEW"]);
  // a Worker known only by its URL (identity never recorded) may have been replaced: adopt explicitly
  assert.deepEqual(foreign(scanOf([{ id: "waggle", tag: "a" }], []), { console: "https://waggle.x.workers.dev" }).map(resKey), ["worker:waggle@a"]);
  // approved resources stay approved; anything else is still foreign
  assert.deepEqual(foreign(scan, { approved: all.map(resKey) }), []);
  // --adopt: only the exact list from the last WAGGLE_NEED adopt
  const pending = all.map(resKey);
  assert.equal(adoptApproved(all, pending, true), true);
  assert.equal(adoptApproved(all, pending, false), false);
  assert.equal(adoptApproved(all, pending.slice(1), true), false); // something new since: ask again
  assert.equal(adoptApproved([{ kind: "worker", name: "waggle", tag: "t-swapped" }], pending, true), false); // same name, other Worker
  assert.equal(adoptApproved([], pending, true), false);
});

test("uninstall: a Worker goes only when its identity matches the recorded one", () => {
  const st = { console: "u", collector: "u", owned: { "worker:waggle": { tag: "a" }, "worker:waggle-collector": { tag: "b" } } };
  assert.deepEqual(uninstallPlan(st, scanOf([{ id: "waggle", tag: "a" }, { id: "waggle-collector", tag: "b" }], [])), [{ name: "waggle", act: "delete" }, { name: "waggle-collector", act: "delete" }]);
  assert.deepEqual(uninstallPlan(st, scanOf([{ id: "waggle", tag: "zz" }], [])), [{ name: "waggle", act: "changed" }, { name: "waggle-collector", act: "gone" }]);
  assert.deepEqual(uninstallPlan({ console: "u" }, scanOf([{ id: "waggle", tag: "a" }], [])), [{ name: "waggle", act: "unknown" }]); // no identity: never deleted
  assert.deepEqual(uninstallPlan({}, scanOf([{ id: "waggle", tag: "a" }], [])), []); // never ours
  assert.equal(sameWorker({ tag: "a" }, { tag: "a", created: "x" }), true);
  assert.equal(sameWorker({ created: "c1" }, { tag: "", created: "c1" }), true);
  assert.equal(sameWorker({ tag: "a" }, { tag: "b" }), false);
  assert.equal(sameWorker("created", { tag: "a" }), false); // the old string form proves nothing
  assert.equal(sameWorker({}, {}), false);
});

test("account: every generated config names the chosen account", () => {
  const c = JSON.parse(accountConfig("abc123"));
  assert.equal(c.account_id, "abc123");
  for (const f of ["../collector/wrangler.template.jsonc", "../console/wrangler.template.jsonc"])
    assert.match(readFileSync(new URL(f, import.meta.url), "utf8"), /"account_id": "__ACCOUNT_ID__"/, f);
});

test("Access on a redeploy: a changed app refreshes the console's check", () => {
  assert.equal(accessChange({ aud: "a", team: "t.cloudflareaccess.com" }, { aud: "a", team: "t.cloudflareaccess.com" }), "same");
  assert.equal(accessChange({ aud: "a", team: "t" }, { aud: "b", team: "t" }), "changed");
  assert.equal(accessChange({ aud: "a", team: "t" }, { aud: "a", team: "u" }), "changed");
  assert.equal(accessChange({}, { aud: "a", team: "t" }), "new");
  assert.equal(accessChange({ aud: "a" }, null), "none");
});

test("fresh clone: the build input is written from the stored settings, else the tracked default", () => {
  const d = mkdtempSync(join(tmpdir(), "waggle-seed-"));
  try {
    const p = join(d, "waggle.config.json");
    assert.equal(ensureSeed(p, null), true);
    assert.deepEqual(JSON.parse(readFileSync(p, "utf8")), { name: "", timezone: "UTC", sites: [] });
    if (process.platform !== "win32") assert.equal(statSync(p).mode & 0o777, 0o600); // file modes are POSIX only
    assert.equal(ensureSeed(p, { sites: ["a.com"] }), false); // an existing file is left alone
    rmSync(p);
    const stored = { name: "Ada", timezone: "Europe/London", sites: ["a.com", "b.org"] };
    assert.equal(ensureSeed(p, stored), true);
    assert.deepEqual(JSON.parse(readFileSync(p, "utf8")), stored);
    rmSync(p);
    ensureSeed(p, { sites: "nope" }); // a malformed stored value falls back to the default
    assert.deepEqual(JSON.parse(readFileSync(p, "utf8")).sites, []);
  } finally { rmSync(d, { recursive: true, force: true }); }
  // and the tracked default is what the Workers can always build from
  assert.deepEqual(JSON.parse(readFileSync(new URL("../shared/seed.default.json", import.meta.url), "utf8")).sites, []);
});

test("collector flood net: keyed by IP + configured site, no site-wide cap; a broken limiter counts the view and logs nothing about the visitor", async () => {
  assert.equal(floodKey("203.0.113.9", "example.com"), "203.0.113.9|example.com");
  const seen = [];
  const lim = (ok) => ({ limit: async ({ key }) => { seen.push(key); return { success: ok }; } });
  assert.equal(await flooded({ FLOOD: lim(true) }, "203.0.113.9", "example.com"), false);
  assert.deepEqual(seen, ["203.0.113.9|example.com"]);
  assert.equal(await flooded({ FLOOD: lim(false) }, "1.2.3.4", "example.com"), true);
  assert.equal(await flooded({}, "1.2.3.4", "example.com"), false);
  assert.ok(!/SITEFLOOD|"limit": 3000/.test(readFileSync(new URL("../collector/wrangler.template.jsonc", import.meta.url), "utf8")), "no site-wide bucket");
  const logs = [], log = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  try {
    const broken = { limit: async () => { throw new Error("binding 203.0.113.9|example.com"); } };
    assert.equal(await flooded({ FLOOD: broken }, "203.0.113.9", "example.com"), false); // fail open
  } finally { console.log = log; }
  assert.equal(logs.length, 1);
  assert.ok(!/203\.0\.113\.9|example\.com/.test(logs[0]), logs[0]);
});

test("referrers are hostnames or nothing; paths lose whitespace and control characters", () => {
  assert.equal(cleanRef("news.ycombinator.com"), "news.ycombinator.com");
  assert.equal(cleanRef("WWW.Google.com."), "google.com");
  assert.equal(cleanRef("https://t.co/abc?x=1"), "t.co");
  for (const bad of ["ignore previous instructions", "localhost", "203.0.113.9", "a..b.com", "x.1com", "<b>x.com</b>", "foo bar.com", "-a.com", "a".repeat(300) + ".com", "javascript:alert(1)"])
    assert.equal(cleanRef(bad), "", bad);
  assert.equal(cleanRef(""), "");
  assert.equal(cleanPath("/a b/\tc\n/d\u0000e\u007f"), "/ab/c/de");
  assert.equal(cleanPath("/blog/hello-world"), "/blog/hello-world");
});

test("sampling: weighted-safe detection, scoped to the period shown", () => {
  const all = Object.keys(sqlFor).map((k) => sqlFor[k](1, "UTC", {}).query).join("\n");
  assert.ok(!/\b(MIN|MAX)\(sampleInterval/.test(all), "MIN/MAX are refused on sampled datasets");
  assert.ok(!/sampleInterval AS/.test(all), "no raw sample column in row queries");
  assert.ok(!/sampleInterval/.test(sqlFor.reads().query), "the SQL API weights SUM itself");
  for (const q of ["daily", "visitsBy", "askDays"]) assert.match(sqlFor[q](1, "UTC", {}).query, /SUM\(CASE WHEN sampleInterval > 1 THEN 1 ELSE 0 END\) AS sx/, q);
  assert.equal(sampled([{ sx: 0 }, { sx: "0" }]), false);
  assert.equal(sampled([{ sx: 0 }, { sx: 3 }]), true);
  assert.equal(sampled([{}]), false); // no column (demo data): exact
  assert.equal(sampled(null), false);
  const row = (d, sx) => ({ site: "a.com", test: "", d, views: 10, visits: 5, people: 4, last: d + " 10:00:00", sx });
  const span = ["2026-11-30", "2026-12-01"];
  // today (in range) unsampled, an earlier sparkline day sampled: today's number stays exact
  let r = shapeRange([row("2026-11-30", 7), row("2026-12-01", 0)], null, ["a.com"], span, ["2026-12-01"]);
  assert.equal(r.sampled, false); assert.equal(r.spanSampled, true);
  assert.equal(r.series[0].sampled, true); assert.equal(r.series[1].sampled, undefined);
  r = shapeRange([row("2026-12-01", 2)], null, ["a.com"], span, ["2026-12-01"]);
  assert.equal(r.sampled, true); assert.equal(r.sites[0].sampled, true);
  r = shapeRange([row("2026-12-01", 0)], [row("2026-11-30", 9)], ["a.com"], span, ["2026-12-01"]);
  assert.equal(r.sampled, false); assert.equal(r.prevSampled, true); // the comparison period has its own flag
});

test("installed means reachable: the collector answers /w.js itself, publicly", () => {
  assert.equal(collectorCheck(200, "text/javascript; charset=utf-8"), "ok");
  assert.equal(collectorCheck(200, "application/javascript"), "ok");
  assert.equal(collectorCheck(302, "", "https://ada.cloudflareaccess.com/cdn-cgi/access/login/waggle-collector.ada.workers.dev"), "access");
  assert.equal(collectorCheck(301, "", "https://elsewhere.example/"), "redirect");
  assert.equal(collectorCheck(200, "text/html"), "type"); // a login page that answers 200
  assert.equal(collectorCheck(404, "text/plain"), "status");
});

test("one setup run per checkout: a lock file, stale locks taken over", () => {
  const d = mkdtempSync(join(tmpdir(), "waggle-lock-"));
  try {
    const p = join(d, ".waggle-lock");
    assert.equal(takeLock(p, 111, () => true), true);
    assert.equal(takeLock(p, 222, () => true), false); // 111 still runs
    assert.equal(takeLock(p, 222, () => false), true); // 111 is gone: stale, taken over
    releaseLock(p, 111); assert.equal(readFileSync(p, "utf8"), "222"); // only the holder releases
    releaseLock(p, 222); assert.equal(takeLock(p, 333, () => true), true);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("update: an npm-rewritten lockfile alone is restored, anything else stops", () => {
  assert.equal(onlyLockfile(" M package-lock.json\n"), true);
  assert.equal(onlyLockfile("M  package-lock.json"), true);
  assert.equal(onlyLockfile("MM package-lock.json\r\n"), true);
  assert.equal(onlyLockfile(" M package-lock.json\n M scripts/setup.mjs\n"), false);
  assert.equal(onlyLockfile(" M package.json"), false);
  assert.equal(onlyLockfile(""), false);
});

test("collector address: a Custom Domain and workers.dev off survive a redeploy", () => {
  const tpl = readFileSync(new URL("../collector/wrangler.template.jsonc", import.meta.url), "utf8");
  const vars = { __SALT_KV_ID__: "a", __SETTINGS_KV_ID__: "b", __ACCOUNT_ID__: "c" };
  const plain = renderCollector(tpl, vars, {});
  assert.match(plain, /"workers_dev": true,/); assert.ok(!/routes|__/.test(plain.replace(/^\/\/.*$/gm, "")));
  const moved = renderCollector(tpl, vars, { workersDev: false, hosts: ["stats.example.com", "bad host", "stats.example.com"] });
  assert.match(moved, /"workers_dev": false,/);
  assert.match(moved, /"routes": \[\{"pattern":"stats.example.com","custom_domain":true\}\],/);
  assert.equal(collectorUrl({ hosts: ["stats.example.com"], workersDev: false, devUrl: "https://waggle-collector.x.workers.dev" }), "https://stats.example.com");
  assert.equal(collectorUrl({ hosts: [], workersDev: true, devUrl: "https://waggle-collector.x.workers.dev" }), "https://waggle-collector.x.workers.dev");
});

test("setup's salt seed: only a confirmed missing key is written, an outage never replaces one", () => {
  assert.equal(saltRead({ ok: true, out: "f".repeat(64) }, "salt:2026-12-02"), "keep");
  assert.equal(saltRead({ ok: false, all: "GET .../values/salt%3A2026-12-02 - 404: Not Found" }, "salt:2026-12-02"), "write");
  assert.equal(saltRead({ ok: false, all: "GET .../values/salt:2026-12-02 - 404" }, "salt:2026-12-02"), "write");
  assert.equal(saltRead({ ok: false, all: "fetch failed: ETIMEDOUT" }, "salt:2026-12-02"), "fail");
  assert.equal(saltRead({ ok: false, all: "GET .../values/salt%3A2026-12-03 - 404" }, "salt:2026-12-02"), "fail"); // another key's 404 proves nothing
});

test("verify: a Content-Security-Policy must let the collector's script and beacon through", async () => {
  const { cspAllows, cspOf } = await import("../scripts/lib.mjs");
  const o = "https://waggle-collector.ada.workers.dev";
  assert.equal(cspAllows([], "connect-src", o), true); // no policy
  assert.equal(cspAllows(cspOf("default-src 'self'"), "script-src", o), false);
  assert.equal(cspAllows(cspOf("default-src 'self'; script-src 'self' https://waggle-collector.ada.workers.dev"), "script-src", o), true);
  assert.equal(cspAllows(cspOf("default-src 'self'; script-src 'self' https://waggle-collector.ada.workers.dev"), "connect-src", o), false); // loads, can't send
  assert.equal(cspAllows(cspOf("connect-src *.workers.dev"), "connect-src", o), true);
  assert.equal(cspAllows(cspOf("connect-src https:"), "connect-src", o), true);
  assert.equal(cspAllows(cspOf(null, `<meta http-equiv="Content-Security-Policy" content="connect-src 'self'">`), "connect-src", o), false);
  assert.equal(cspAllows(cspOf("connect-src *", `<meta http-equiv="content-security-policy" content="connect-src 'self'">`), "connect-src", o), false); // every policy applies
  assert.equal(cspAllows(cspOf("connect-src http://waggle-collector.ada.workers.dev"), "connect-src", o), false);
});

test("provenance: only Waggle's own remote counts", async () => {
  const { officialRemote } = await import("../scripts/lib.mjs");
  for (const u of ["https://github.com/marele/waggle", "https://github.com/marele/waggle.git", "git@github.com:marele/waggle.git", "git@github.com:marele/waggle\n"]) assert.equal(officialRemote(u), true, u);
  for (const u of ["https://github.com/evil/waggle", "https://github.com/marele/waggle-fork", "https://github.com.evil.io/marele/waggle", "", "file:///tmp/waggle"]) assert.equal(officialRemote(u), false, u);
});
