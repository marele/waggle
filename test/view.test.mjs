import { test } from "node:test";
import assert from "node:assert/strict";
import { view } from "../console/src/view.js";

const NOW = new Date("2026-12-02T15:30:00Z");
const CFG = { sites: ["a.example.com", "b.example.com"], timezone: "Europe/London", name: "" };
const get = (qs, env = {}) => view(new URL("https://x/api/view?" + qs), env, CFG, "t", NOW);

test("demo views run the real pipeline at 0 / 1 / 7 / 50 sites", async () => {
  for (const n of [0, 1, 7, 50]) {
    const [st, b] = await get(`demo=${n}&r=7d`);
    assert.equal(st, 200);
    assert.equal(b.all.length, n);
    if (n) {
      assert.equal(b.series.length, 7);
      assert.ok(b.total.people > 0 && b.prevTotal.people > 0);
      assert.ok(b.boards.pages.length > 0 && b.latest.length > 0);
      assert.equal(b.reads, 0); // demo touches no database
      assert.equal(b.complete, true);
    }
  }
  const [, day] = await get("demo=7");
  assert.equal(day.hours.hours.length, 24);
});

test("demo traffic continues across the yearly cycle unless explicitly empty", async () => {
  const now = new Date("2026-12-19T12:00:00Z");
  const demo = async (extra) => (await view(new URL("https://x/api/view?demo=1&r=7d" + extra), {}, CFG, "t", now))[1];
  const week = await demo("");
  assert.ok(week.series.every((day) => day.views > 0));
  assert.equal((await demo("&empty=1")).total.views, 0);
});

test("a failing source gives a 503 with the range still described", async () => {
  const [st, b] = await get("demo=7&fail=1");
  assert.equal(st, 503);
  assert.equal(b.error, "read");
  assert.equal(b.range.label, "Today");
});

test("site filter: only configured sites, everything scoped to it", async () => {
  const [, b] = await get("demo=7&r=30d&site=blog.example.com");
  assert.equal(b.site, "blog.example.com");
  assert.deepEqual(b.sites.map((s) => s.site), ["blog.example.com"]);
  const [, bad] = await get("demo=7&site=evil.com");
  assert.equal(bad.site, "");
});

test("real reads get one window, the site list as parameters and the timezone", async () => {
  const seen = [];
  const env = { SQL: { query: async ({ query, params }) => { seen.push({ query, params }); return { data: [] }; } } };
  const [st, b] = await get("r=7d&site=b.example.com", env);
  assert.equal(st, 200);
  assert.equal(seen.length, 7); // daily ×2, pages, sources, countries, devices, latest
  for (const s of seen) {
    const day = /\$dfrom/.test(s.query); // the daily read also selects by collection day
    assert.deepEqual(Object.keys(s.params).sort(), day ? ["dfrom", "dto", "s0", "wend", "wstart"] : ["end", "s0", "start"]);
    assert.equal(s.params.s0, "b.example.com");
  }
  assert.match(seen[0].query, /formatDateTime\(timestamp, '%F', 'Europe\/London'\)/);
  assert.notEqual(seen[0].params.start, seen[1].params.start); // current vs previous period
  assert.equal(b.range.label, "Last 7 days");
  assert.equal(b.reads, 7); // multi-day: no hours read
  seen.length = 0;
  const [, d] = await get("r=day", env);
  assert.equal(d.reads, 8);
  assert.equal(seen.length, d.reads);
  const hourly = seen.filter(({ query }) => query.includes("toStartOfFifteenMinutes"));
  assert.equal(hourly.length, 1);
  assert.equal(hourly[0].params.start, "2026-12-01T00:00:00.000Z");
  assert.equal(hourly[0].params.end, "2026-12-02T15:30:00.000Z");
});

test("quiet sites use a fallback pages read and report its cost", async () => {
  const meter = [];
  const env = {
    READS: { writeDataPoint: ({ blobs }) => meter.push(blobs[0]) },
    SQL: { async query({ query, params }) {
      if (query.includes("$dfrom")) return { data: CFG.sites.map((site) => ({
        site, d: "2026-12-02", views: 1, visits: 1, people: 1,
      })) };
      if (query.includes(" AS path") && query.includes("LIMIT 100")) {
        return { data: [{ site: params.s0, path: params.s1 ? "/" : "/quiet", views: 1, visits: 1 }] };
      }
      return { data: [] };
    } },
  };
  const [, day] = await get("r=day", env);
  assert.equal(day.reads, 9);
  assert.equal(meter.length, 9);
  assert.equal(meter.filter((name) => name === "pages").length, 2);
  assert.equal(day.boards.top[CFG.sites[1]], "/quiet");
  meter.length = 0;
  const [, week] = await get("r=7d", env);
  assert.equal(week.reads, 8);
  assert.equal(meter.length, 8);
});

test("the comparison chart includes a quiet last hour after a 25-hour day", async () => {
  const cfg = { ...CFG, timezone: "America/New_York" };
  const [, day] = await view(new URL("https://x/api/view"), { DEMO: () => [] }, cfg, "t", new Date("2026-11-02T17:10:00Z"));
  assert.equal(day.hoursPrev.now, 23);
  assert.deepEqual(day.hoursPrev.hours[23], { views: 0, visits: 0 });
  assert.equal(day.hours.hours[23], null);
});

test("one hourly result preserves separate charts and site series on a 25-hour day", async () => {
  const { shapeHourly } = await import("../console/src/query.js");
  const tz = "America/New_York";
  const previous = new Date("2026-11-01T04:00:00Z");
  const start = new Date("2026-11-02T05:00:00Z");
  const now = new Date("2026-11-02T17:10:00Z");
  const yesterday = new Date(+start - 1);
  const sites = Array.from({ length: 50 }, (_, i) => `s${i}.example.com`);
  const rows = Array.from({ length: 196 }, (_, i) => new Date(+previous + i * 900e3).toISOString())
    .flatMap((b) => sites.map((site) => ({ b, site, views: 1.8, visits: 1.1 })));
  const legacy = (rows, start, now) => {
    const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    const localHour = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", hour: "2-digit" });
    const day = localDate.format(start);
    const hours = Array.from({ length: 24 }, () => ({ views: 0, visits: 0 }));
    for (const row of rows) {
      const t = new Date(row.b);
      if (localDate.format(t) !== day) continue;
      const h = hours[+localHour.format(t)];
      h.views += Math.round(row.views);
      h.visits += Math.round(row.visits);
    }
    const hour = localDate.format(now) === day ? +localHour.format(now) : 23;
    return { now: hour, hours: hours.map((h, i) => i > hour && !h.views ? null : h) };
  };
  const [day, before] = shapeHourly(rows, tz, [{ start, now, bySite: true }, { start: previous, now: yesterday }]);
  assert.ok(rows.length < 20_000);
  assert.deepEqual(day.chart, legacy(rows, start, now));
  assert.deepEqual(before.chart, legacy(rows, previous, yesterday));
  for (const site of sites) {
    const { hours } = legacy(rows.filter((row) => row.site === site), start, now);
    assert.deepEqual(day.siteHours[site], hours.map((h) => h?.visits ?? null));
  }
});

test("timezones: offsets are refused so JS and SQL cut days the same way", async () => {
  const { loadConfig } = await import("../shared/config.js");
  assert.equal(loadConfig({ timezone: "+05:30", sites: [] }).timezone, "UTC");
  assert.equal(loadConfig({ timezone: "Asia/Kolkata", sites: [] }).timezone, "Asia/Kolkata");
});

test("visits: keyset pages follow on with no repeats; bad filters and site links behave", async () => {
  const { view } = await import("../console/src/view.js");
  const cfg = { sites: [], timezone: "Europe/London", name: "" }, now = new Date("2026-11-20T15:00:00Z");
  const get = async (qs) => (await view(new URL("http://x/api/view?demo=7&v=visits&r=7d&" + qs), {}, cfg, "t", now))[1];
  const p1 = await get("");
  assert.equal(p1.visits.rows.length, 50); assert.ok(p1.complete);
  const lt = p1.visits.rows[49][0], at = p1.visits.rows.filter((x) => x[0] === lt).length;
  const p2 = await get(`page=1&until=${encodeURIComponent(lt)}&off=${at}`);
  const key = (x) => x.join("|"), seen = new Set(p1.visits.rows.map(key));
  assert.ok(p2.visits.rows.length > 0);
  assert.ok(p2.visits.rows.every((x) => !seen.has(key(x)) && x[0] <= lt));
  // page 2 starts right after page 1: the next row of one long, uncut list
  const all = await get("page=1&until=" + encodeURIComponent(p1.visits.rows[0][0]) + "&off=0");
  assert.equal(key(p1.visits.rows[0]), key(all.visits.rows[0]));
  assert.equal((await view(new URL("http://x/api/view?demo=7&v=visits&fc=zz"), {}, cfg, "t", now))[0], 400);
  const s = await get("site=blog.example.com");
  assert.equal(s.site, ""); assert.deepEqual(s.filters, { fs: ["blog.example.com"] });
  assert.ok(s.visits.rows.every((x) => x[1] === "blog.example.com"));
});

test("visits part 2: values leave their own filter out, since, aged-out pages, demo boards = drill-downs", async () => {
  const { view } = await import("../console/src/view.js");
  const cfg = { sites: [], timezone: "Europe/London", name: "" }, now = new Date("2026-11-20T15:00:00Z");
  const g = async (qs) => (await view(new URL("http://x/api/view?demo=7&" + qs), {}, cfg, "t", now))[1];
  const vc = await g("v=visits&fc=US&vals=fc");
  assert.ok(vc.vals.list.length > 3 && vc.vals.list.some(([c]) => c === "GB"), "other countries offered");
  const top = (await g("v=visits")).visits.rows[0][0], since = new Date(Date.parse(top) - 300e3).toISOString();
  const nw = await g(`v=visits&page=1&since=${encodeURIComponent(since)}`);
  assert.ok(nw.visits.rows.length > 0 && nw.visits.rows.every((x) => x[0] > since));
  assert.equal((await g("v=visits&r=90d&page=1&until=2026-01-01T00:00:00Z")).visits.expired, true);
  const home = await g("r=7d"), pg = home.boards.pages[0];
  const dr = await g(`v=visits&r=7d&fs=${pg.site}&fp=${encodeURIComponent(pg.path)}`);
  assert.equal(dr.visits.by.reduce((a, x) => a + x[3], 0), pg.views, "page board = its drill-down");
  const us = home.boards.countries.find((x) => x.key === "US");
  assert.equal((await g("v=visits&r=7d&fc=US")).visits.by.reduce((a, x) => a + x[2], 0), us.visits, "country board = its drill-down");
});

test("schema 2: a view keeps its collection day after a timezone change (UTC → Helsinki)", async () => {
  // Two rows: one collected under UTC on 1 Dec at 23:30Z (already 2 Dec in Helsinki), carrying day =
  // 2026-12-01; one schema-1 row (no day) at 21:00Z, which falls back to Helsinki's 1 Dec.
  const rows = [
    { t: Date.parse("2026-12-01T23:30:00Z"), day: "2026-12-01" },
    { t: Date.parse("2026-12-01T21:00:00Z"), day: "" },
  ];
  const tzDay = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki" }).format(new Date(t));
  // A tiny engine for the daily WHERE: same rule as the SQL text (checked below), driven by the params.
  const env = { SQL: { query: async ({ query, params: p }) => {
    if (!/\$dfrom/.test(query)) return { data: [] };
    const inW = (t, a, b) => t >= Date.parse(a) && t < Date.parse(b);
    const keep = rows.filter((r) => { const d = r.day || tzDay(r.t); return inW(r.t, p.wstart, p.wend) && d >= p.dfrom && d <= p.dto; });
    const m = new Map();
    for (const r of keep) { const d = r.day || tzDay(r.t); const x = m.get(d) || { site: "a.example.com", test: "", d, views: 0, visits: 0, people: 0, np: 0, last: "2026-12-01 23:30:00", sx: 0 }; x.views++; x.visits++; x.people++; m.set(d, x); }
    return { data: [...m.values()] };
  } } };
  const cfg = { ...CFG, sites: ["a.example.com"], timezone: "Europe/Helsinki" };
  const [, b] = await view(new URL("https://x/api/view?r=7d&to=2026-12-01"), env, cfg, "t", NOW);
  assert.equal(b.series.find((d) => d.d === "2026-12-01").views, 2); // both views stay on 1 Dec
  assert.equal(b.total.views, 2);
  const [, c] = await view(new URL("https://x/api/view?r=day&to=2026-12-02"), env, cfg, "t", NOW);
  assert.equal(c.total.views, 0); // and neither moves into 2 Dec
  assert.equal(c.series.find((d) => d.d === "2026-12-01").views, 2);
  const { sqlFor } = await import("../console/src/query.js");
  const d = "if(blob14 != '', blob14, formatDateTime(timestamp, '%F', 'Europe/Helsinki'))";
  assert.ok(sqlFor.daily(1, "Europe/Helsinki").query.includes(`${d} >= $dfrom AND ${d} <= $dto`));
});

test("the day headline names a busiest hour only when the hours loaded", async () => {
  const { readFileSync } = await import("node:fs");
  const { runInNewContext } = await import("node:vm");
  const src = readFileSync(new URL("../console/client/app.js.txt", import.meta.url), "utf8");
  const code = src.slice(src.indexOf("    const peak ="), src.indexOf("    const heroCard ="));
  const h2 = (hrs) => runInNewContext(code + "\nh2", { hrs, hourly: hrs ? hrs.map((x) => x.visits) : [], nowH: 23, tot: 17, day: true, days: [], dayWord: "today",
    r: { includesNow: true }, fmt: String, hh: (h) => String(h).padStart(2, "0") + ":00" });
  assert.equal(h2(null), "17 visits so far"); // the totals read answered, the hours read failed: was “…, busiest at 00:00”
  assert.equal(h2(Array.from({ length: 24 }, (_, i) => ({ visits: i === 9 ? 17 : 0 }))), "17 visits so far, busiest at 09:00");
});

test("the Visits header says exact or a sample only when the sampling read answered", async () => {
  const { readFileSync } = await import("node:fs");
  const { runInNewContext } = await import("node:vm");
  const src = readFileSync(new URL("../console/client/app.js.txt", import.meta.url), "utf8");
  const vExact = runInNewContext(src.match(/^  const vExact = .*$/m)[0] + "\nvExact");
  assert.equal(vExact({ sampled: true, by: [] }), "a sample (busy range), ");
  assert.equal(vExact({ sampled: false, by: [] }), "exact, ");
  assert.equal(vExact({ sampled: false, by: null }), "exact, "); // too many rows for the by-site table, sampling still known
  assert.equal(vExact({ by: [] }), "exact, "); // a funnel selection carries no flag unless sampled
  assert.equal(vExact({ sampled: undefined, by: null }), ""); // the by-site read failed: was “exact”
});

test("a failed top page lookup for a quieter site prevents caching a partial view", async () => {
  let pages = 0;
  const [, b] = await get("", { DEMO(name) {
    if (name === "daily") return [{ site: CFG.sites[1], d: "2026-12-02", views: 1, visits: 1, people: 1 }];
    if (name === "pages" && ++pages === 2) return null;
    return [];
  } });
  assert.equal(pages, 2);
  assert.equal(b.complete, false);
  assert.equal(b.total.views, 1);
});

test("demo Live respects the requested page size including the extra row for MCP", async () => {
  for (const visitLimit of [2, 51]) {
    const [, b] = await view(new URL("https://x/api/view?demo=7&v=visits&r=7d"), {}, CFG, "t", NOW, { visitLimit });
    assert.equal(b.visits.rows.length, visitLimit);
    assert.equal(b.visits.more, true);
  }
});

test("invalid Live filters and impossible UTC cursors stop before any query", async () => {
  for (const input of ["fr=utm:", "until=2026-02-30T00:00:00Z", "since=2026-03-01T24:00:00Z", "until=invalid"]) {
    const [status, data] = await get("v=visits&page=1&" + input, { DEMO: () => assert.fail("unexpected read") });
    assert.equal(status, 400, input);
    assert.equal(data.reads, 0);
  }
});

test("malformed analytics rows fail instead of turning missing metrics into zeros", async () => {
  const { SHAPE } = await import("../console/src/query.js");
  const row = { site: CFG.sites[0], d: "2026-12-01", views: 27, visits: "0", people: 0 };
  assert.ok(SHAPE.daily(row));
  for (const visits of [undefined, null, "", " ", false, -1, "oops"]) assert.equal(SHAPE.daily({ ...row, visits }), false);
  assert.equal(SHAPE.totals({ ...row, people: null }), false);
  assert.equal(SHAPE.visits({ site: row.site, t: "invalid" }), false);
  assert.ok(SHAPE.visits({ site: row.site, t: 1796073600 }));
});
