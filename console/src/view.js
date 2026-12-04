import { searchReady } from "./search.js";
// /api/view: one request per screen. Plain JS with no asset imports, so the Worker and the local
// preview server (scripts/preview.mjs) run exactly the same code.
import { addDays, label, parseRange, resolve, short, step, versus } from "../../shared/range.js";
import { demoEvents, demoFunnels, readFunnel } from "./events.js";
import { startOfDate } from "../../shared/clean.js";
import { demoSize, demoReader, demoSites } from "../../shared/demo.js";
import { dayWindow, FILTERS, parseFilters, read, sampled, shapeVals, shapeVisits, shapeVisitsBy, shapeBoards, shapeHourly, shapeLatest, shapeRange, siteParams } from "./query.js";

export function rangeTotals(x, scope, tz) {
  const params = siteParams(scope);
  const cur = { start: x.start.toISOString(), end: x.end.toISOString(), ...params };
  const prev = { start: x.prev.start.toISOString(), end: x.prev.end.toISOString(), ...params };
  // One-day screens also use the last 14 days for sparklines.
  const span = x.kind === "day" ? Array.from({ length: 14 }, (_, i) => addDays(x.days[0] || x.to, i - 13)) : x.days;
  const start = x.kind === "day" ? startOfDate(span[0], tz).toISOString() : cur.start;
  const daily = { ...cur, start, ...dayWindow(span[0] || x.first, span.at(-1) || x.last, start, cur.end) };
  return {
    cur, prev, daily,
    shape: (rows, before) => shapeRange(rows, !x.prev.partial && !(before?.length >= 1000) ? before : null, scope, span, x.days),
  };
}

// → [status, body]
export async function view(url, env, cfg, version, now = new Date(), { visitLimit = 50 } = {}) {
  const q = Object.fromEntries(url.searchParams);
  let sites = cfg.sites, name = cfg.name, src = env;
  const readCount = (n) => q.demo != null ? 0 : n;

  // Demo mode: generated sites and traffic through the real shaping code.
  if (q.demo != null) {
    const n = demoSize(q.demo);
    sites = demoSites(n);
    name = "Demo";
    // fresh=1: set up, nothing arrived yet (the waiting screen); fresh=2: only tests / own visits so far (Home)
    const waiting = q.fresh === "2" ? sites : q.fresh ? [] : n >= 7 && !q.empty ? [sites[n - 1]] : [];
    const quiet = q.empty || q.fresh ? sites : n >= 50 ? sites.slice(n - 14, n - 1) : []; // empty=1: no traffic anywhere
    // Failure switches for designing and testing the error states: fail=1 (every read), fail=totals
    // (the people query only), fail=boards (pages, sources, countries, latest).
    const gen = demoReader({ sites, tz: cfg.timezone, now, waiting, quiet });
    const broken = q.fail === "totals" ? ["daily"] : q.fail === "boards" ? ["pages", "sources", "countries", "latest"] : q.fail ? null : [];
    src = { ...env, READS: null, DEMO: (name, p) => (broken === null || broken.includes(name) ? null : gen(name, p)) };
    if (q.slow) await new Promise((r) => setTimeout(r, Math.min(+q.slow || 0, 8000)));
  }

  const tz = cfg.timezone;
  const range = parseRange(q, tz, now);
  const x = resolve(range, tz, now);
  const site = sites.includes(q.site) ? q.site : "";
  const scope = site ? [site] : sites;
  const cur = { start: x.start.toISOString(), end: x.end.toISOString(), ...siteParams(scope) };

  const base = {
    v: version, name, timezone: tz, collector: String(env.COLLECTOR || ""), at: now.toISOString(), leaveMeOut: cfg.leaveMeOut !== false,
    searchConsole: !!site && (q.demo != null ? q.search === "1" : !cfg.unavailable && cfg.searchConsole === true && searchReady(env)),
    ask: q.demo != null ? q.ask !== "0" : cfg.ask === true, // Ask AI switch (Settings); the demo shows it unless ask=0
    key: [range.kind, range.to, site, x.start.toISOString()].join("|"),
    demo: q.demo != null ? sites.length : null,
    all: sites, site,
    range: {
      kind: range.kind, to: range.to, versus: versus(range), includesNow: x.includesNow,
      // A range cut by the 90 days kept is labelled by the days it really covers.
      label: x.clipped ? `${short(x.first)} – ${short(x.last)} (oldest kept)` : label(range, tz, now),
      prev: x.canPrev ? step(range, -1, tz, now).to : null, next: x.canNext ? step(range, 1, tz, now).to : null,
      // A custom span keeps its length when stepped: ‹ › need its first day too (r=span&from=…&to=…).
      ...(range.kind === "span" ? { from: range.from, prevFrom: x.canPrev ? step(range, -1, tz, now).from : null, nextFrom: x.canNext ? step(range, 1, tz, now).from : null } : {}),
      first: x.first, last: x.last, today: x.days.length ? x.days[x.days.length - 1] : x.last, partialCompare: x.prev.partial, clipped: x.clipped,
    },
  };
  if (q.v === "funnels") {
    const demo = q.demo != null;
    const funnels = demo ? (q.nofunnels ? [] : demoFunnels(sites)) : cfg.funnels || [];
    const selected = funnels.find((f) => f.id === q.fid);
    const preview = sites.includes(q.previewSite) ? q.previewSite : "";
    const chosen = preview || selected?.site || site || funnels[0]?.site || sites[0] || "";
    const key = base.key + "|" + q.v + "|" + chosen;
    if (q.fail) return [503, { ...base, key, error: "read", reads: 0 }];
    let funnel = null;
    if (chosen) {
      if (!demo) funnel = await readFunnel(src, chosen, x, tz, now);
      else if (!q.empty && !q.fresh) funnel = demoEvents(chosen, x, tz, now, { pagesOnly: !!q.noevents }); // noevents=1: a site that sends pages only
    }
    if (!demo && chosen && !funnel) return [503, { ...base, key, error: "read", reads: 2 }];
    return [200, { ...base, key, funnel, funnels, chosen, complete: true, reads: demo || !chosen ? 0 : 2 }];
  }
  if (!sites.length) return [200, { ...base, total: { people: 0, visits: 0, views: 0 }, prevTotal: null, sites: [], series: [], hours: null, boards: null, latest: [], reads: 0 }];

  // ?v=visits: Live. The filters run over the whole range on the server; 2 reads, 1 for the next page.
  if (q.v === "visits") {
    const f = parseFilters({ ...q, fs: q.fs || q.site || "" }, sites); // a site page link into Visits is a site filter
    base.site = "";
    if (!f) return [400, { ...base, error: "filter", reads: 0 }];
    const sc = f.fs ? [f.fs] : sites;
    const off = Math.max(0, Math.min(5000, parseInt(q.off || "0", 10) || 0)); // rows already shown at `until` (keyset paging)
    const until = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(q.until || "") ? q.until : now.toISOString();
    const p = { start: x.start.toISOString(), end: x.end.toISOString(), until, off, limit: visitLimit, ...siteParams(sc) };
    for (const k of ["fp", "fc", "fd", "fk"]) if (f[k]) p[k] = f[k];
    if (f.fr) { p.fr = f.fr; if (f.fr.startsWith("utm:")) p.fru = f.fr.slice(4); }
    const page = q.page === "1";
    if (page && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(q.since || "")) p.since = q.since; // live arrival: only what's newer than the top row
    const vkey = base.key + "|visits|" + Object.keys(f).sort().map((k) => k + "=" + f[k]).join("&");
    // ?vals=fc: the values a filter can take with that filter left out (1 read), for its “Change” menu.
    if (FILTERS.includes(q.vals)) {
      const k = q.vals, pv = { ...p };
      delete pv[k]; delete pv.since; if (k === "fr") delete pv.fru; // only parameters the query uses are bound
      if (k === "fs") Object.assign(pv, siteParams(sites)), Object.keys(pv).filter((x) => /^s\d+$/.test(x) && !Object.hasOwn(siteParams(sites), x)).forEach((x) => delete pv[x]);
      const rows = await read(src, "vals_" + k, pv, tz);
      if (rows === null) return [503, { ...base, key: vkey, error: "read", reads: readCount(1) }];
      return [200, { ...base, key: vkey + "|vals|" + k, reads: readCount(1), vals: { k, list: shapeVals(k, rows) } }];
    }
    // A page whose range has aged out of what's kept (the oldest day) says so instead of ending quietly.
    if (page && Date.parse(until) < x.start.getTime()) return [200, { ...base, key: vkey, reads: 0, visits: { rows: [], until, more: false, expired: true } }];
    const [rows, by] = await Promise.all([read(src, "visits", p, tz), page ? Promise.resolve(undefined) : read(src, "visitsBy", p, tz)]);
    if (rows === null && (page || by === null)) return [503, { ...base, key: vkey, error: "read", reads: readCount(page ? 1 : 2) }];
    const cut = !!by && by.length >= 20000;
    return [200, { ...base, key: vkey, filters: f, reads: readCount(page ? 1 : 2),
      complete: !page && rows !== null && by !== null && !cut,
      visits: { rows: rows === null ? null : shapeVisits(rows), by: page ? undefined : by === null || cut ? null : shapeVisitsBy(by), until, more: !!rows && rows.length === visitLimit, sampled: page || !by ? undefined : sampled(by) } }];
  }

  // ?light=1: the one-read check the waiting state uses.
  if (q.light) {
    const rows = await read(src, "daily", { ...cur, ...dayWindow(x.days[0] || x.first, x.days[x.days.length - 1] || x.last, cur.start, cur.end) }, tz);
    if (rows === null) return [503, { ...base, error: "read", reads: readCount(1) }];
    return [200, { ...base, ...shapeRange(rows, null, scope, x.days), light: true, reads: readCount(1) }];
  }

  const compare = !x.prev.partial; // half a comparison is worse than none
  const day = x.kind === "day";
  const totals = rangeTotals(x, scope, tz);
  const prev = totals.prev;
  // Include the whole day before for the dashed line, even when today's comparison totals stop earlier.
  const hourly = day && compare ? { ...cur, start: prev.start } : cur;
  const jobs = [["daily", totals.daily], compare ? ["totals", prev] : null, day ? ["hours", hourly] : null,
    ["pages", cur], ["sources", cur], ["countries", cur], ["devices", cur], ["latest", cur]];
  const res = await Promise.all(jobs.map((j) => (j ? read(src, j[0], j[1], tz) : Promise.resolve(undefined))));
  const [daily, dailyPrev, hrs, pg, sr, ct, dv, latest] = res;
  let reads = jobs.filter(Boolean).length;
  if (res.every((r) => r === null || r === undefined)) return [503, { ...base, error: "read", reads: readCount(reads) }];

  const prevCut = !!(dailyPrev && dailyPrev.length >= 1000);
  const shaped = daily === null ? { total: null, prevTotal: null, sites: null, series: null } : totals.shape(daily, dailyPrev);
  // Each site's top page: the board's 100 rows can all belong to one busy site, so quieter sites with
  // views but no row there get one more read of their own (only when it happens).
  let extraTop;
  if (pg && shaped.sites && scope.length > 1) {
    const have = new Set(pg.map((r) => r.site)), miss = shaped.sites.filter((t) => t.views > 0 && !have.has(t.site)).map((t) => t.site);
    if (miss.length) { extraTop = await read(src, "pages", { start: cur.start, end: cur.end, ...siteParams(miss) }, tz); reads++; }
  }
  const windows = [{ start: x.start, now: x.includesNow ? now : new Date(x.end.getTime() - 1), bySite: true }];
  if (compare) windows.push({ start: x.prev.start, now: new Date(x.prev.start.getTime() + 86399e3) });
  const [current, previous] = day && hrs ? shapeHourly(hrs, tz, windows) : [];
  return [200, {
    ...base,
    ...shaped,
    siteFunnels: site ? (cfg.funnels || []).filter((f) => f.site === site) : undefined,
    reads: readCount(reads),
    complete: !shaped.cut && !prevCut && [daily, compare ? dailyPrev : true, day ? hrs : true, pg, sr, ct, dv, latest].every((r) => r !== null),
    hours: day ? current?.chart ?? null : undefined,
    siteHours: current?.siteHours ?? null,
    hoursPrev: previous?.chart ?? null,
    boards: pg === null && sr === null && ct === null && dv === null ? null : shapeBoards(pg, sr, ct, scope.length > 1, dv, extraTop),
    latest: latest === null ? null : shapeLatest(latest),
    // The latest rows are a subset of the range shown, so they're exact when the range has no sampled
    // row; when it has, they may be a sample; when the totals couldn't be read, it's unknown (null).
    latestSampled: daily === null ? null : !!shaped.sampled,
  }];
}
