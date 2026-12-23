import { sqlTimestamp as ts } from "./time.js";
import { FILTERS, FMAX, splitF } from "../../shared/filters.js";
// Every read goes through here. Values travel only as bound parameters, never inside the SQL text,
// and identifiers come from the fixed schema, so nothing a visitor sent can change a query.
import { DATASET, blob } from "../../shared/schema.js";
import { isDate } from "../../shared/range.js";
import { validTz } from "../../shared/clean.js";

const TABLE = `events.analyticsEngine.${DATASET}`;
const REAL = `${blob("test")} = '' AND ${blob("event")} = ''`; // page views that count (no tests, no events)
// Every query reads one time window [$start, $end) and only the configured sites ($s0, $s1, …, bound
// as parameters), so all parts of one response describe the same rows.
const WIN = `timestamp >= $start AND timestamp < $end`;
export const DAILY_LIMIT = 50000; // sites × days; a full result is flagged as cut, never shown as complete
export const siteParams = (sites) => Object.fromEntries(sites.map((s, i) => ["s" + i, s]));
// The timezone is the one value written into SQL text (the function takes a literal). It comes from
// the owner's config, is checked by Intl at load, and must match this pattern, else UTC.
export const tzLiteral = (tz) => (validTz(tz) ? tz : "UTC");
const DAY = (tz) => `if(${blob("day")} != '', ${blob("day")}, formatDateTime(timestamp, '%F', '${tzLiteral(tz)}'))`;
// Rows are selected by the same day they're grouped by: schema 2 rows by their collection day, older
// rows (no day) by the current timezone's day, both against $dfrom … $dto (YYYY-MM-DD strings sort as
// dates). So a view collected on 1 Dec under UTC stays in 1 Dec after a switch to Helsinki, instead
// of falling out of both days. $wstart/$wend (the window ± 2 days) only keep the scan small.
// (The SQL API refuses a timestamp-vs-parameter comparison inside OR or CASE, so old rows aren't
// picked by [$start, $end) here; their timezone day covers the same rows.)
const DAY_SEL = (tz) => `timestamp >= $wstart AND timestamp < $wend AND ${DAY(tz)} >= $dfrom AND ${DAY(tz)} <= $dto`;
// → the extra parameters a collection-day query needs, for the calendar days first … last.
export const dayWindow = (first, last, start, end) => ({
  dfrom: first, dto: last,
  wstart: new Date(new Date(start).getTime() - 2 * 864e5).toISOString(), wend: new Date(new Date(end).getTime() + 2 * 864e5).toISOString(),
});
const SITES = (n) => `${blob("site")} IN (${Array.from({ length: Math.max(1, n | 0) }, (_, i) => "$s" + i).join(", ")})`;

// Visits filters (Live): keys, lists and sentinels (shared/filters.js). Values are only ever bound
// parameters ($fc0, $fr1, …); these checks refuse anything odd before a query is built, so a bad link
// is an error, not a scan. Each key but kind takes up to 20 values: OR inside a key, AND across keys.
export { FILTERS };
const FVAL = /^[^\u0000-\u001f]{1,300}$/;
const FCHECK = {
  fp: (v) => v.startsWith("/"),
  fc: (v) => /^[A-Z]{2}$/.test(v), // XX = unknown
  fd: (v) => /^(desktop|mobile|tablet|unknown)$/.test(v),
  fr: (v) => v !== "utm:" && /^(utm:)?[^\s'"<>]{1,253}$/.test(v),
};
export function parseFilters(q, sites) {
  const f = {};
  for (const k of FILTERS) {
    const raw = q[k];
    if (raw == null || raw === "") continue;
    if (typeof raw !== "string" || raw.length > 8000) return null;
    if (k === "fk") { if (!/^(visit|view)$/.test(raw)) return null; f.fk = raw; continue; }
    const list = [...new Set(splitF(raw))];
    if (list.length > FMAX || list.some((v) => !FVAL.test(v) || (k === "fs" ? !sites.includes(v) : !FCHECK[k](v)))) return null;
    f[k] = list;
  }
  return f;
}
// The same source and country rules the boards use, so a board row and its filter count the same rows.
const nth = (p, k) => Object.keys(p).filter((x) => new RegExp("^" + k + "\\d+$").test(x)).sort((a, b) => a.slice(k.length) - b.slice(k.length)).map((x) => "$" + x);
const anyOf = (parts) => (parts.length > 1 ? "(" + parts.join(" OR ") + ")" : parts[0]);
function filterSql(p) {
  const w = [], fp = nth(p, "fp"), fc = nth(p, "fc"), fr = nth(p, "fr"), fu = nth(p, "fu"), fd = nth(p, "fd");
  if (fp.length) w.push(`${blob("path")} IN (${fp.join(", ")})`);
  const c = [...(fc.length ? [`${blob("country")} IN (${fc.join(", ")})`] : []), ...(p.fcx ? [`${blob("country")} IN ('XX', 'T1', '')`] : [])];
  if (c.length) w.push(anyOf(c));
  // utm_source wins when present (a tagged link names the campaign, whatever site carried it).
  const r = [...(fr.length ? [`(${blob("ref")} IN (${fr.join(", ")}) AND ${blob("utm")} = '')`] : []), ...(fu.length ? [`${blob("utm")} IN (${fu.join(", ")})`] : []),
    ...(p.frd ? [`(${blob("ref")} = '' AND ${blob("utm")} = '')`] : [])];
  if (r.length) w.push(anyOf(r));
  const d = [...(fd.length ? [`${blob("device")} IN (${fd.join(", ")})`] : []), ...(p.fdu ? [`${blob("device")} = ''`] : [])];
  if (d.length) w.push(anyOf(d));
  if (p.fk) w.push(p.fk === "visit" ? `${blob("visit")} = '1'` : `${blob("visit")} != '1'`);
  return w.length ? " AND " + w.join(" AND ") : "";
}

// Ask lookup filters: sources $r0… and page prefixes $p0…, as many as the parameters carry.
const askFilter = (p) => {
  const rs = Object.keys(p).filter((k) => /^r\d+$/.test(k)), ps = Object.keys(p).filter((k) => /^p\d+$/.test(k));
  // utm_source wins, as on Live and the Sources board: a tagged visit belongs to its campaign, not its referrer.
  return (rs.length ? ` AND ${blob("ref")} IN (${rs.map((k) => "$" + k).join(", ")}) AND ${blob("utm")} = ''` : "")
    + (ps.length ? ` AND (${ps.map((k) => `startsWith(${blob("path")}, $${k}) = 1`).join(" OR ")})` : "");
};

export const FUNNEL_ROWS = 8000;
export const DATED_LIMIT = 8000;
const EVENT = `${blob("test")} = '' AND ${blob("event")} != '' AND ${blob("event")} != 'boot'`;

export const sqlFor = {
  // timestamp keeps its own name here: Analytics Engine rejects "timestamp AS t" in a grouped query
  // ("column t not found"); readFunnel renames it.
  funnelRows: (n, tz) => ({
    query: `SELECT timestamp, double4 AS received, COUNT(*) AS n, SUM(CASE WHEN sampleInterval > 1 THEN 1 ELSE 0 END) AS sx, ${DAY(tz)} AS d,
  ${blob("path")} AS path, ${blob("event")} AS event, ${blob("person")} AS person, ${blob("ref")} AS ref,
  ${blob("utm")} AS utm, ${blob("country")} AS country, ${blob("device")} AS device,
  ${blob("browser")} AS browser, ${blob("visit")} AS visit, ${blob("currency")} AS currency
FROM ${TABLE}
WHERE ${DAY_SEL(tz)} AND timestamp < $end AND ${SITES(n)} AND ${blob("test")} = '' AND ${blob("event")} != 'boot' AND ${blob("cohort")} = ''
GROUP BY timestamp, received, d, path, event, person, ref, utm, country, device, browser, visit, currency
ORDER BY timestamp DESC
LIMIT ${FUNNEL_ROWS}`,
  }),
  funnelTail: (n) => ({
    query: `SELECT ${blob("cohort")} AS d, ${blob("event")} AS event, ${blob("currency")} AS currency, double3 AS age,
  COUNT(*) AS n, SUM(CASE WHEN sampleInterval > 1 THEN 1 ELSE 0 END) AS sx
FROM ${TABLE}
WHERE ${WIN} AND ${SITES(n)} AND ${EVENT} AND ${blob("cohort")} >= $first AND ${blob("cohort")} <= $last
GROUP BY d, event, currency, age
LIMIT ${DATED_LIMIT}`,
  }),
  // People, visits and page views per site and per day (in the owner's timezone), test visits apart.
  // Range totals add the days up: a person counts once per day per site, as the console says.
  // The day is the one the view was collected on (blob day, schema 2+), so changing the timezone later
  // never moves old views between days or splits a person's day; older rows fall back to the timezone.
  daily: (n, tz) => ({
    query: `SELECT ${blob("site")} AS site, ${blob("test")} AS test, ${DAY(tz)} AS d,
  COUNT(*) AS views,
  SUM(CASE WHEN ${blob("visit")} = '1' THEN 1 ELSE 0 END) AS visits,
  COUNT(DISTINCT CASE WHEN ${blob("person")} != '' THEN ${blob("person")} END) AS people,
  SUM(CASE WHEN ${blob("person")} = '' THEN 1 ELSE 0 END) AS np,
  APPROX_MAX(timestamp) AS last, SUM(CASE WHEN sampleInterval > 1 THEN 1 ELSE 0 END) AS sx
FROM ${TABLE}
WHERE ${DAY_SEL(tz)} AND ${blob("event")} = '' AND ${SITES(n)}
GROUP BY ${blob("site")}, ${blob("test")}, d
LIMIT ${DAILY_LIMIT}`,
  }),
  // Per-site totals with no day split: the comparison period only needs these (a few rows per site, not
  // sites × days). People add up per day on their own: each day has its own salt, so one person is a
  // different hash each day and COUNT(DISTINCT) over the range is the sum of the daily counts.
  totals: (n) => ({
    query: `SELECT ${blob("site")} AS site, ${blob("test")} AS test, COUNT(*) AS views,
  SUM(CASE WHEN ${blob("visit")} = '1' THEN 1 ELSE 0 END) AS visits,
  COUNT(DISTINCT CASE WHEN ${blob("person")} != '' THEN ${blob("person")} END) AS people,
  SUM(CASE WHEN sampleInterval > 1 THEN 1 ELSE 0 END) AS sx
FROM ${TABLE}
WHERE ${WIN} AND ${blob("event")} = '' AND ${SITES(n)}
GROUP BY ${blob("site")}, ${blob("test")}
LIMIT 1000`,
  }),
  // Views and visits per 15-minute UTC bucket; grouped into local hours in JS, so any timezone works
  // (half-hour and 45-minute offsets included).
  hours: (n) => ({
    query: `SELECT toStartOfFifteenMinutes(timestamp) AS b, ${blob("site")} AS site, COUNT(*) AS views,
  SUM(CASE WHEN ${blob("visit")} = '1' THEN 1 ELSE 0 END) AS visits
FROM ${TABLE}
WHERE ${WIN} AND ${REAL} AND ${SITES(n)}
GROUP BY b, ${blob("site")}
LIMIT 20000`,
  }),
  // One small ranked query per board (no unions in the SQL API, and a shared query could cut real
  // leaders on a busy day). Each is grouped by its own dimensions, so its top rows are exact.
  pages: (n) => ({
    query: `SELECT ${blob("site")} AS site, ${blob("path")} AS path, COUNT(*) AS views
FROM ${TABLE}
WHERE ${WIN} AND ${REAL} AND ${SITES(n)}
GROUP BY ${blob("site")}, ${blob("path")}
ORDER BY views DESC
LIMIT 100`, // 100 rows: the board keeps the top 8, each site card finds its own top page
  }),
  sources: (n) => ({
    query: `SELECT if(${blob("utm")} != '', ${blob("utm")}, ${blob("ref")}) AS src, if(${blob("utm")} != '', 'u', if(${blob("ref")} != '', 'r', '')) AS kind,
  SUM(CASE WHEN ${blob("visit")} = '1' THEN 1 ELSE 0 END) AS visits
FROM ${TABLE}
WHERE ${WIN} AND ${REAL} AND ${SITES(n)}
GROUP BY src, kind
ORDER BY visits DESC
LIMIT 8`,
  }),
  utmSources: (n) => ({
    query: `SELECT ${blob("utm")} AS src,
  SUM(CASE WHEN ${blob("visit")} = '1' THEN 1 ELSE 0 END) AS visits
FROM ${TABLE}
WHERE ${WIN} AND ${REAL} AND ${SITES(n)} AND ${blob("utm")} != ''
GROUP BY ${blob("utm")}
ORDER BY visits DESC
LIMIT 8`,
  }),
  countries: (n) => ({
    query: `SELECT if(${blob("country")} = 'XX' OR ${blob("country")} = 'T1', '', ${blob("country")}) AS country,
  SUM(CASE WHEN ${blob("visit")} = '1' THEN 1 ELSE 0 END) AS visits
FROM ${TABLE}
WHERE ${WIN} AND ${REAL} AND ${SITES(n)}
GROUP BY country
ORDER BY visits DESC
LIMIT 250`,
  }),
  devices: (n) => ({
    query: `SELECT ${blob("device")} AS device, SUM(CASE WHEN ${blob("visit")} = '1' THEN 1 ELSE 0 END) AS visits
FROM ${TABLE}
WHERE ${WIN} AND ${REAL} AND ${SITES(n)}
GROUP BY ${blob("device")}
ORDER BY visits DESC
LIMIT 8`,
  }),
  // Live: the matching page views over the whole range, newest first, 50 a page under a fixed `until`.
  visits: (n, tz, p = {}) => ({
    query: `SELECT timestamp AS t, ${blob("site")} AS site, ${blob("path")} AS path, ${blob("ref")} AS ref, ${blob("utm")} AS utm,
  ${blob("country")} AS country, ${blob("device")} AS device, ${blob("browser")} AS browser, ${blob("visit")} AS visit, ${blob("nav")} AS nav
FROM ${TABLE}
WHERE ${WIN} AND timestamp <= $until${p.since ? " AND timestamp >= $since" : ""} AND ${REAL} AND ${SITES(n)}${filterSql(p)}
ORDER BY timestamp DESC, ${blob("site")}, ${blob("path")}, ${blob("country")}, ${blob("ref")}, ${blob("utm")}, ${blob("device")}, ${blob("browser")}, ${blob("visit")}
LIMIT ${Math.max(1, Math.min(51, p.limit ?? 50) | 0)} OFFSET ${Math.max(0, Math.min(5000, p.off | 0))}`, // keyset paging: `until` = the last row shown, `off` = rows already shown at that same instant
  }),
  // …and their totals by site and country (the map, the numbers, the Sites list).
  visitsBy: (n, tz, p = {}) => ({
    query: `SELECT ${blob("site")} AS site, if(${blob("country")} = 'XX' OR ${blob("country")} = 'T1', '', ${blob("country")}) AS country,
  SUM(CASE WHEN ${blob("visit")} = '1' THEN 1 ELSE 0 END) AS visits, COUNT(*) AS views, SUM(CASE WHEN sampleInterval > 1 THEN 1 ELSE 0 END) AS sx
FROM ${TABLE}
WHERE ${WIN} AND timestamp <= $until AND ${REAL} AND ${SITES(n)}${filterSql(p)}
GROUP BY ${blob("site")}, country
LIMIT 20000`,
  }),
  // The values one filter can take, with that filter itself left out (the chip's “Change” menu).
  ...Object.fromEntries(Object.entries({
    fs: [`${blob("site")}`, `''`], fp: [`${blob("path")}`, `''`], fr: [`if(${blob("utm")} != '', '', ${blob("ref")})`, `${blob("utm")}`],
    fc: [`if(${blob("country")} = 'XX' OR ${blob("country")} = 'T1', '', ${blob("country")})`, `''`], fd: [`${blob("device")}`, `''`], fk: [`${blob("visit")}`, `''`],
  }).map(([k, [a, b]]) => ["vals_" + k, (n, tz, p = {}) => ({
    query: `SELECT ${a} AS a, ${b} AS b, SUM(CASE WHEN ${blob("visit")} = '1' THEN 1 ELSE 0 END) AS visits, COUNT(*) AS views
FROM ${TABLE}
WHERE ${WIN} AND timestamp <= $until AND ${REAL} AND ${SITES(n)}${filterSql(p)}
GROUP BY a, b
ORDER BY views DESC
LIMIT 200`,
  })])),
  // Health: the last page view (and test) per site over everything kept, so "snippet seen" is a fact.
  seen: (n) => ({
    query: `SELECT ${blob("site")} AS site, ${blob("test")} AS test, APPROX_MAX(timestamp) AS last, COUNT(*) AS views,
  SUM(CASE WHEN timestamp >= toDateTime($day) THEN 1 ELSE 0 END) AS today
FROM ${TABLE}
WHERE ${WIN} AND ${blob("event")} = '' AND ${SITES(n)}
GROUP BY ${blob("site")}, ${blob("test")}
LIMIT 1000`,
  }),
  // Health: the console's own read meter (one row per read, written by read() below). The SQL API
  // already applies sample weights to COUNT and SUM, so the rows are counted plainly (weighting them
  // again by sampleInterval would count a sampled read twice). Covers both today and the last hour.
  reads: () => ({
    query: `SELECT SUM(CASE WHEN timestamp >= toDateTime($day) THEN 1 ELSE 0 END) AS today, SUM(CASE WHEN timestamp >= toDateTime($hour) THEN 1 ELSE 0 END) AS hour
FROM events.analyticsEngine.${DATASET}_reads
WHERE ${WIN}`,
  }),
  // All hit rows use the allowance, including tests and the small install and network markers.
  writes: () => ({ query: `SELECT COUNT(*) AS hits FROM ${TABLE} WHERE ${WIN}` }),
  // Ask lookup (ask.js): the referring sites seen over everything kept (untagged views only: utm wins), then the matching page views and their
  // days. Sources ($r0…) and page prefixes ($p0…) are bound parameters like every other value.
  askRefs: (n) => ({
    query: `SELECT ${blob("ref")} AS r, COUNT(*) AS views
FROM ${TABLE}
WHERE ${WIN} AND ${REAL} AND ${SITES(n)} AND ${blob("ref")} != '' AND ${blob("utm")} = ''
GROUP BY ${blob("ref")}
ORDER BY views DESC
LIMIT 2000`,
  }),
  askRows: (n, tz, p = {}) => ({
    query: `SELECT timestamp AS t, ${blob("site")} AS site, ${blob("path")} AS path, ${blob("ref")} AS ref, ${blob("utm")} AS utm,
  ${blob("country")} AS country, ${blob("device")} AS device, ${blob("browser")} AS browser, ${blob("visit")} AS visit
FROM ${TABLE}
WHERE ${WIN} AND ${REAL} AND ${SITES(n)}${askFilter(p)}
ORDER BY timestamp DESC
LIMIT 40`,
  }),
  askDays: (n, tz, p = {}) => ({
    query: `SELECT formatDateTime(timestamp, '%F', '${tzLiteral(tz)}') AS d, COUNT(*) AS views,
  SUM(CASE WHEN ${blob("visit")} = '1' THEN 1 ELSE 0 END) AS visits, SUM(CASE WHEN sampleInterval > 1 THEN 1 ELSE 0 END) AS sx
FROM ${TABLE}
WHERE ${WIN} AND ${REAL} AND ${SITES(n)}${askFilter(p)}
GROUP BY d
LIMIT 200`,
  }),
  latest: (n) => ({
    query: `SELECT timestamp AS t, ${blob("site")} AS site, ${blob("path")} AS path, ${blob("ref")} AS ref, ${blob("utm")} AS utm,
  ${blob("country")} AS country, ${blob("device")} AS device, ${blob("browser")} AS browser, ${blob("visit")} AS visit, ${blob("nav")} AS nav
FROM ${TABLE}
WHERE ${WIN} AND ${REAL} AND ${SITES(n)}
ORDER BY timestamp DESC
LIMIT 12`,
  }),
};

// Shape checks per query: a reply that doesn't look like its query is a read error, never zeros.
const metric = (v) => (typeof v === "number" || (typeof v === "string" && v.trim() !== "")) && Number.isFinite(+v) && +v >= 0;
const time = (v) => (typeof v === "string" || typeof v === "number") && Number.isFinite(ts(v)?.getTime());
const traffic = (x) => metric(x.visits) && metric(x.views);
const totals = (x) => typeof x.site === "string" && traffic(x) && metric(x.people);
const timed = (x) => time(x.t) && typeof x.site === "string";
export const SHAPE = {
  funnelRows: (x) => time(x.t ?? x.timestamp) && isDate(x.d) && typeof x.event === "string" && metric(x.n),
  funnelTail: (x) => isDate(x.d) && typeof x.event === "string" && metric(x.n) && metric(x.age),
  daily: (x) => totals(x) && isDate(x.d) && (x.last == null || time(x.last)),
  totals,
  hours: (x) => time(x.b) && traffic(x),
  pages: (x) => typeof x.site === "string" && metric(x.views),
  sources: (x) => typeof x.kind === "string" && metric(x.visits),
  utmSources: (x) => typeof x.src === "string" && metric(x.visits),
  countries: (x) => metric(x.visits),
  devices: (x) => metric(x.visits),
  latest: timed,
  seen: (x) => typeof x.site === "string" && time(x.last) && metric(x.views) && metric(x.today),
  askRefs: (x) => typeof x.r === "string" && metric(x.views),
  askRows: timed,
  askDays: (x) => isDate(x.d) && traffic(x),
  reads: (x) => metric(x.today) && metric(x.hour),
  writes: (x) => metric(x.hits),
  visits: timed,
  visitsBy: (x) => typeof x.site === "string" && traffic(x),
  ...Object.fromEntries(FILTERS.map((k) => ["vals_" + k, traffic])),
};

const iso = (v) => { const t = ts(v); return t && !isNaN(t) ? t.toISOString() : null; };

// Only the parameters a query's text names ($fc, $s3, …) are bound: an unused binding can be refused.
// A time compared inside CASE (or OR) has to be written toDateTime($x), and toDateTime takes only
// "YYYY-MM-DD hh:mm:ss" (UTC): those parameters are bound in that form, the rest as given.
const toSqlTime = (v) => { const t = new Date(v); return isNaN(t) ? v : t.toISOString().slice(0, 19).replace("T", " "); };
export const usedParams = (text, params) => Object.fromEntries(Object.entries(params)
  .filter(([k]) => new RegExp("\\$" + k + "(?![A-Za-z0-9_])").test(text))
  .map(([k, v]) => [k, text.includes("toDateTime($" + k + ")") ? toSqlTime(v) : v]));

// Sampling: under heavy traffic Cloudflare keeps a sample of rows, each standing for sampleInterval
// rows. COUNT and SUM are weighted back automatically; distinct people and single rows can't be, so a
// period with any sampled row shows those as estimates. Detected with a weighted-safe aggregate
// (sx = SUM(CASE WHEN sampleInterval > 1 …): MIN and MAX aren't allowed on sampled datasets).
// → true when any aggregate row counted sampled rows.
export const sampled = (rows) => (rows || []).some((r) => r && +r.sx > 0);

// Runs one named query. Returns rows, or null when the read failed (the caller shows the error line).
export async function read(env, name, params, tz) {
  const q = sqlFor[name];
  if (!q) throw new Error("unknown query " + name);
  try { env.READS && env.READS.writeDataPoint({ blobs: [name], doubles: [1], indexes: ["read"] }); } catch {} // read meter
  if (env.DEMO) return env.DEMO(name, params); // demo mode: generated rows through the same shaping
  try {
    const r = await Promise.race([
      (() => { const built = q(Object.keys(params).filter((k) => /^s\d+$/.test(k)).length, tz, params); return env.SQL.query({ ...built, params: usedParams(built.query, params) }); })(),
      new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 10e3)), // well inside the page's 15 s
    ]);
    const rows = Array.isArray(r?.data) ? r.data : Array.isArray(r?.rows) ? r.rows : Array.isArray(r) ? r : null;
    const good = rows && rows.every((x) => x && typeof x === "object" && SHAPE[name](x));
    if (!good) { console.log("read failed", name, "unexpected response shape"); return null; }
    return rows;
  } catch (e) {
    console.log("read failed", name, String(e && e.message || e).slice(0, 200));
    return null;
  }
}

// Daily rows → the range view: totals, per-site cards (each with its previous period) and a daily
// series. Sites with no rows still appear (the waiting state). `prevRows` null = comparison unknown.
// Hot path (50+ sites × 90 days is thousands of rows): one pass, no Date per row. Times are compared
// as raw values of one kind (the SQL's "YYYY-MM-DD hh:mm:ss" strings sort as they read) and turned into
// ISO once per site at the end.
const later = (a, b) => (b == null || b === "" ? a : a == null ? b : typeof a === typeof b && String(a).length === String(b).length ? (b > a ? b : a) : (ts(b) > ts(a) ? b : a));
export function shapeRange(rows, prevRows, sites, dayList, rangeDays) {
  const blank = () => ({ people: 0, visits: 0, views: 0 });
  const by = new Map(sites.map((s) => [s, { site: s, ...blank(), last: null, tests: 0, testLast: null, mine: 0, mineLast: null, prev: prevRows ? blank() : null }]));
  const series = new Map((dayList || []).map((d) => [d, { d, ...blank() }]));
  const inRange = new Set(rangeDays || dayList || []);
  let inSampled = false, spanSampled = false; // the period shown vs the whole span (the sparklines' 14 days)
  let gap = false; // page views counted without a people hash (no salt yet for that day, or a KV outage)
  const num = (v) => (typeof v === "number" ? Math.round(v) : Math.round(+v || 0));
  for (const r of rows || []) {
    const s = by.get(r.site);
    if (!s) continue; // a site removed from config keeps its old rows; they're not shown
    const inR = inRange.has(r.d);
    if (r.test === "me") { if (inR) { s.mine += num(r.views); s.mineLast = later(s.mineLast, r.last); } continue; } // your own visits: seen, never counted
    if (r.test) { if (inR) { s.tests += num(r.views); s.testLast = later(s.testLast, r.last); } continue; }
    const day = series.get(r.d), v = num(r.views), vi = num(r.visits), pe = num(r.people);
    if (+r.sx > 0) { if (day) day.sampled = true; spanSampled = true; if (inR) { inSampled = true; s.sampled = true; } }
    if (inR && +r.np > 0) { gap = true; s.peopleGap = true; }
    if (day) { (s.series || (s.series = {}))[r.d] = { people: pe, visits: vi, views: v }; day.views += v; day.visits += vi; day.people += pe; }
    if (!inR) continue;
    s.views += v; s.visits += vi; s.people += pe;
    s.last = later(s.last, r.last);
  }
  for (const r of prevRows || []) {
    const s = by.get(r.site);
    if (!s || r.test) continue;
    s.prev.views += num(r.views); s.prev.visits += num(r.visits); s.prev.people += num(r.people);
  }
  for (const s of by.values()) { s.last = iso(s.last); s.testLast = iso(s.testLast); s.mineLast = iso(s.mineLast); }
  const list = [...by.values()].sort((a, b) => b.people - a.people || b.views - a.views || a.site.localeCompare(b.site));
  const sum = (pick) => list.reduce((t, s) => { const x = pick(s); return x ? { people: t.people + x.people, visits: t.visits + x.visits, views: t.views + x.views } : t; }, blank());
  return { total: sum((s) => s), prevTotal: prevRows ? sum((s) => s.prev) : null, sites: list, series: [...series.values()], cut: (rows || []).length >= DAILY_LIMIT, sampled: inSampled, spanSampled, prevSampled: sampled(prevRows),
    // People are an estimate when the range was sampled or some views have no people hash.
    peopleEst: inSampled || gap, peopleGap: gap };
}

// 15-minute UTC buckets → local days and hours. Future hours without views are empty tracks.
// Up to two days at 50 sites fit comfortably below 20,000 rows, even with a 25-hour DST day.
export function shapeHourly(rows, tz, windows) {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", hour: "2-digit" });
  const blank = () => Array.from({ length: 24 }, () => ({ views: 0, visits: 0 }));
  const days = new Map(windows.map(({ start, now, bySite }) => {
    const day = date.format(start);
    return [day, { hours: blank(), sites: bySite ? new Map() : null, now: date.format(now) === day ? +hour.format(now) % 24 : 23 }];
  }));
  const buckets = new Map();
  for (const r of rows || []) {
    if (!buckets.has(r.b)) {
      const t = ts(r.b);
      const day = t && !isNaN(t) ? days.get(date.format(t)) : null;
      buckets.set(r.b, day ? { day, h: +hour.format(t) % 24 } : null);
    }
    const bucket = buckets.get(r.b);
    if (!bucket) continue;
    const { day, h } = bucket;
    const views = Math.round(+r.views || 0), visits = Math.round(+r.visits || 0);
    day.hours[h].views += views;
    day.hours[h].visits += visits;
    if (day.sites) {
      if (!day.sites.has(r.site)) day.sites.set(r.site, blank());
      const point = day.sites.get(r.site)[h];
      point.views += views;
      point.visits += visits;
    }
  }
  return [...days.values()].map(({ hours, sites, now }) => {
    const shown = (h, i) => i <= now || h.views;
    return {
      chart: { now, hours: hours.map((h, i) => shown(h, i) ? h : null) },
      siteHours: sites && Object.fromEntries([...sites].map(([site, points]) => [site, points.map((h, i) => shown(h, i) ? h.visits : null)])),
    };
  });
}

export function shapeHours(rows, start, tz, now = new Date()) {
  return shapeHourly(rows, tz, [{ start, now }])[0].chart;
}

// Three ranked results → three boards. Unknown countries (blank, XX, T1) become one row.
const UNKNOWN = new Set(["", "XX", "T1"]);
export function shapeBoards(pages, sources, countries, multi, devices, extraTop) {
  const merge = (rows, key, val) => {
    const m = new Map();
    for (const r of rows || []) { const k = key(r); m.set(k, (m.get(k) || 0) + Math.round(+r[val] || 0)); }
    return m;
  };
  const list = (m, val, n = 8) => [...m.entries()].map(([key, v]) => ({ key, [val]: v })).filter((x) => x[val] > 0)
    .sort((a, b) => b[val] - a[val] || String(a.key).localeCompare(String(b.key))).slice(0, n);
  return {
    pages: pages && (pages || []).map((r) => ({ key: (multi ? r.site : "") + (r.path || "/"), site: r.site, path: r.path || "/", views: Math.round(+r.views || 0) }))
      .filter((x) => x.views > 0).slice(0, 8),
    // Each site's own top page (rows arrive sorted by views), so a quieter site never shows "–".
    top: pages ? [...pages, ...(extraTop || [])].reduce((m, r) => { if (r.site && !(r.site in m) && +r.views > 0) m[r.site] = r.path || "/"; return m; }, {}) : null,
    sources: sources && list(merge(sources, (r) => (r.kind === "u" ? "utm:" + r.src : r.kind === "r" ? r.src : ""), "visits"), "visits"),
    countries: countries && list(merge(countries, (r) => (UNKNOWN.has(r.country || "") ? "" : r.country), "visits"), "visits", 250),
    devices: devices === undefined ? undefined : devices && list(merge(devices, (r) => r.device || "", "visits"), "visits"),
  };
}

export const shapeLatest = (rows) => (rows || []).map((r) => ({
  t: iso(r.t), site: r.site, path: r.path || "/", ref: r.ref || "", utm: r.utm || "", country: r.country || "",
  device: r.device || "", browser: r.browser || "", visit: r.visit === "1", nav: r.nav || "navigate",
}));

// Live rows → the feed: [iso time, site, path, source key, country, device, browser, visit?]
export const shapeVisits = (rows) => (rows || []).map((x) => [iso(x.t), x.site, x.path || "/", x.utm ? "utm:" + x.utm : x.ref ? x.ref : "", x.country === "T1" ? "XX" : x.country || "XX", x.device || "", x.browser || "", x.visit === "1" ? 1 : 0]);
export const shapeVisitsBy = (rows) => (rows || []).map((x) => [x.site, x.country || "XX", Math.round(+x.visits || 0), Math.round(+x.views || 0)]);
// Value rows → [filter value, visits, views], in the filter's own spelling.
export function shapeVals(k, rows) {
  const val = { fs: (x) => x.a, fp: (x) => x.a || "/", fr: (x) => (x.b ? "utm:" + x.b : x.a ? x.a : "(direct)"), fc: (x) => x.a || "XX", fd: (x) => x.a || "unknown", fk: (x) => (x.a === "1" ? "visit" : "view") }[k];
  const m = new Map();
  for (const x of rows || []) { const v = val(x); const e = m.get(v) || [v, 0, 0]; e[1] += Math.round(+x.visits || 0); e[2] += Math.round(+x.views || 0); m.set(v, e); }
  return [...m.values()].sort((a, b) => b[2] - a[2]);
}
