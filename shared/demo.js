import { paramLists } from "./filters.js";
// Demo data: generated rows in the exact shape each query returns, so demo mode runs through the
// same shaping code as real data. Deterministic (seeded by site and time), never real traffic.
// Used by ?demo=N in the console, the local preview server and the screenshot fixtures.
import { dayOf } from "./clean.js";

const NAMES = [
  "example.com", "blog.example.com", "docs.example.org", "shop.example.net", "notes.example.com",
  "app.example.org", "studio.example.com", "status.example.net", "careers.example.com", "help.example.org",
];
export const DEMO_SIZES = [0, 1, 7, 50];
export const demoSize = (value) => DEMO_SIZES.includes(+value) ? +value : 7;

export function demoSites(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(i < NAMES.length ? NAMES[i] : `site-${String(i + 1).padStart(2, "0")}.example.com`);
  return out;
}

// Small seeded PRNG (mulberry32) over a string key.
export function rng(key) {
  let h = 1779033703 ^ key.length;
  for (let i = 0; i < key.length; i++) { h = Math.imul(h ^ key.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = h >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const HOUR = [0.25, 0.15, 0.1, 0.08, 0.08, 0.12, 0.3, 0.55, 0.8, 1, 1.1, 1.15, 1.1, 1.1, 1.05, 1, 0.95, 0.9, 0.85, 0.8, 0.7, 0.6, 0.45, 0.35];
const WEEK = [0.7, 1.05, 1.1, 1.1, 1.05, 0.95, 0.65]; // Sun … Sat
const PATHS = ["/", "/pricing", "/blog/how-we-work", "/about", "/docs/getting-started", "/changelog", "/blog/notes-from-the-road", "/contact", "/careers", "/blog/a-quiet-launch"];
const SOURCES = [["", "", 0.42], ["news.ycombinator.com", "r", 0.14], ["google.com", "r", 0.17], ["newsletter", "u", 0.07], ["linkedin.com", "r", 0.06], ["x.com", "r", 0.05], ["duckduckgo.com", "r", 0.04], ["github.com", "r", 0.03], ["bing.com", "r", 0.02]];
const COUNTRIES = [["US", 0.34], ["GB", 0.12], ["DE", 0.11], ["FR", 0.07], ["NL", 0.05], ["IN", 0.06], ["CA", 0.05], ["RO", 0.04], ["BR", 0.04], ["JP", 0.03], ["ES", 0.03], ["", 0.06]];

const pad = (n) => String(n).padStart(2, "0");
const sqlTime = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00`; };

// Local hour and weekday of an instant, with one formatter per timezone.
const FMT = new Map();
function local(t, tz) {
  let f = FMT.get(tz);
  if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "2-digit", weekday: "short" }); FMT.set(tz, f); }
  const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, x.value]));
  return { h: +p.hour % 24, w: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}

// Expected page views for one site in one 15-minute slot.
function slot(site, rank, t, loc, quiet) {
  if (quiet) return 0;
  const base = 180 / Math.pow(rank + 1, 0.9); // views per hour at the peak, biggest site first
  const r = rng(site + "|" + Math.floor(t / 900e3))();
  const day = Math.floor(t / 864e5);
  const mood = 0.8 + rng(site + "|d" + day)() * 0.4; // some days are better than others
  const trend = 1 + 0.25 * Math.cos(2 * Math.PI * day / 365); // seasonal variation, 75–125% all year
  const v = base * HOUR[loc.h] * WEEK[loc.w] * mood * trend * (0.6 + r * 0.8) / 4;
  return Math.max(0, Math.round(v));
}

// opts: { sites, tz, now, waiting: [site…] (no traffic, one test visit), quiet: [site…] (no traffic) }
export function demoReader({ sites, tz, now = new Date(), waiting = [], quiet = [] }) {
  const empty = new Set([...waiting, ...quiet]);
  const memo = new Map(); // one response asks for the same window several times
  const days = new Map();
  const slots = (start, end, only) => {
    const key = start + "|" + end + "|" + [...only].join(",");
    if (memo.has(key)) return memo.get(key);
    const out = [];
    const s0 = Math.floor(Date.parse(start) / 900e3) * 900e3;
    const e = Math.min(Date.parse(end), now.getTime());
    for (let t = s0; t < e; t += 900e3) {
      const loc = local(t, tz);
      sites.forEach((site, rank) => { if (!only || only.has(site)) { const v = slot(site, rank, t, loc, empty.has(site)); if (v) out.push({ site, t, v }); } });
    }
    memo.set(key, out);
    return out;
  };
  const dayKey = (t) => { if (!days.has(t)) days.set(t, dayOf(new Date(t), tz)); return days.get(t); }; // per 15-minute slot: exact in any offset
  const chosen = (p) => new Set(Object.keys(p).filter((k) => /^s\d+$/.test(k)).map((k) => p[k]));
  const pick = (list, key, r) => { let x = r(); for (const it of list) { x -= it[key]; if (x <= 0) return it; } return list[0]; };

  // Every page view, generated per site and 15-minute slot from a seed (never stored), so every query
  // below (days, hours, boards, latest, Visits) counts the same rows, like the real dataset. Aggregates
  // stream; the feed walks back from the newest slot and stops once it has enough rows.
  const SRC = SOURCES.map(([s, k, w]) => ({ s, k, w })), CTRY = COUNTRIES.map(([c, w]) => ({ c, w }));
  // Slots are cached up to a fixed number of rows (the reads of one screen share them); past that they're regenerated.
  const evCache = new Map(); let evCached = 0;
  function* slotEvents(site, t, v) {
    const key = site + "|" + t, hit = evCache.get(key);
    if (hit) { yield* hit; return; }
    const keepIt = evCached + v <= 400000, out = keepIt ? [] : null;
    for (const e of makeSlot(site, t, v)) { if (out) out.push(e); yield e; }
    if (out) { evCache.set(key, out); evCached += v; }
  }
  function* makeSlot(site, t, v) {
    const r = rng("ev|" + site + "|" + t);
    for (let i = 0; i < v; i++) {
      const at = Math.floor((t + Math.floor(r() * 900e3)) / 1000) * 1000; // whole seconds, like stored rows
      const src = pick(SRC, "w", r), internal = r() < 0.35;
      yield { at, b: t, site, path: PATHS[Math.floor(Math.pow(r(), 2) * PATHS.length)],
        ref: internal || src.k !== "r" ? "" : src.s, utm: !internal && src.k === "u" ? src.s : "", country: pick(CTRY, "w", r).c,
        device: r() < 0.58 ? "desktop" : r() < 0.92 ? "mobile" : "tablet", browser: ["Safari", "Chrome", "Firefox"][Math.floor(r() * 3)], visit: internal ? "0" : "1", nav: "navigate" };
    }
  }
  const inWindow = (p) => { const s0 = Date.parse(p.start), e0 = Math.min(Date.parse(p.end), now.getTime() + 1), u = p.until ? Date.parse(p.until) : Infinity, sn = p.since ? Date.parse(p.since) : -Infinity; return (e) => e.at >= s0 && e.at < e0 && e.at <= u && e.at >= sn; };
  function* events(p, only, newestFirst = false) {
    const ok = inWindow(p), list = slots(p.start, p.end, only);
    for (let i = 0; i < list.length; i++) { const { site, t, v } = list[newestFirst ? list.length - 1 - i : i]; for (const e of slotEvents(site, t, v)) if (ok(e)) yield e; }
  }
  // The newest `n` matching rows: walk back slot by slot, stop one slot after there are enough.
  const newestN = (p, only, keep, n) => { const out = []; let lastB = null; for (const e of events(p, only, true)) { if (lastB !== null && e.b !== lastB && out.length >= n) break; lastB = e.b; if (keep(e)) out.push(e); } return out; };
  // The same rules as the SQL (shared/filters.js): OR inside a key, AND across keys.
  const matches = (p) => { const L = paramLists(p); return (e) => (!L.fp.length || L.fp.includes(e.path))
    && (!L.fc.length || L.fc.some((c) => (c === "XX" ? !e.country : e.country === c)))
    && (!L.fr.length || L.fr.some((r) => (r === "(direct)" ? !e.ref && !e.utm : r.startsWith("utm:") ? e.utm === r.slice(4) : !e.utm && e.ref === r)))
    && (!L.fd.length || L.fd.some((d) => (d === "unknown" ? !e.device : e.device === d))) && (!L.fk || (L.fk === "visit") === (e.visit === "1")); };
  const ord = (e) => [e.site, e.path, e.country, e.ref, e.utm, e.device, e.browser, e.visit].join("\u0001"); // the SQL's order
  const newest = (a, b) => b.at - a.at || (ord(a) < ord(b) ? -1 : ord(a) > ord(b) ? 1 : 0);
  const group = (list, key, init, add, keep = () => true) => { const m = new Map(); for (const e of list) { if (!keep(e)) continue; const k = key(e); const x = m.get(k) || init(e); add(x, e); m.set(k, x); } return [...m.values()]; };
  const isVisit = (e) => e.visit === "1";
  const stamp = (at) => sqlTime(at).slice(0, 17) + pad(Math.floor((at / 1000) % 60)); // the stored "YYYY-MM-DD hh:mm:ss"
  const out = (list) => list.map((e) => ({ ...e, t: stamp(e.at) }));

  return function read(name, p) {
    const only = chosen(p);
    if (name === "totals") { // the daily rows added up per site (people too: each day is its own count)
      const m = new Map();
      for (const r of read("daily", p)) { const k = r.site + "|" + r.test, x = m.get(k) || { site: r.site, test: r.test, views: 0, visits: 0, people: 0 }; x.views += r.views; x.visits += r.visits; x.people += r.people; m.set(k, x); }
      return [...m.values()];
    }
    const ev = () => events(p, only);
    if (name === "daily") {
      const rows = group(ev(), (e) => e.site + "|" + dayKey(e.b), (e) => ({ site: e.site, test: "", d: dayKey(e.b), views: 0, visits: 0, people: 0, last: 0 }),
        (x, e) => { x.views++; if (isVisit(e)) x.visits++; if (e.at > x.last) x.last = e.at; });
      for (const x of rows) { x.people = Math.round(x.visits * 0.82); x.last = stamp(x.last); }
      for (const site of waiting) if (only.has(site)) rows.push({ site, test: "1", d: dayOf(now, tz), views: 1, visits: 1, people: 0, last: sqlTime(now.getTime() - 120e3) });
      return rows;
    }
    if (name === "hours") return group(ev(), (e) => e.b + "|" + e.site, (e) => ({ b: sqlTime(e.b), site: e.site, views: 0, visits: 0 }), (x, e) => { x.views++; if (isVisit(e)) x.visits++; });
    if (name === "pages") return group(ev(), (e) => e.site + "|" + e.path, (e) => ({ site: e.site, path: e.path, views: 0 }), (x) => { x.views++; }).sort((a, b) => b.views - a.views).slice(0, 100);
    if (name === "sources") return group(ev(), (e) => (e.utm ? "u|" + e.utm : e.ref ? "r|" + e.ref : "|"), (e) => ({ src: e.utm || e.ref, kind: e.utm ? "u" : e.ref ? "r" : "", visits: 0 }), (x) => { x.visits++; }, isVisit).sort((a, b) => b.visits - a.visits).slice(0, 8);
    if (name === "countries") return group(ev(), (e) => e.country, (e) => ({ country: e.country, visits: 0 }), (x) => { x.visits++; }, isVisit).sort((a, b) => b.visits - a.visits).slice(0, 250);
    if (name === "devices") return group(ev(), (e) => e.device, (e) => ({ device: e.device, visits: 0 }), (x) => { x.visits++; }, isVisit).sort((a, b) => b.visits - a.visits).slice(0, 8);
    // Health, made up cheaply (no 90-day walk): live sites seen minutes ago, quiet ones days ago, waiting ones only tested.
    if (name === "seen") return [...only].flatMap((site, i) => waiting.includes(site) ? [{ site, test: "1", last: sqlTime(now.getTime() - 120e3), views: 1, today: 1 }]
      : [{ site, test: "", last: sqlTime(now.getTime() - (quiet.includes(site) ? 3 * 864e5 + i * 3600e3 : (i * 7 + 2) * 60e3)), views: 400 + i * 37, today: 40 }, ...(i === 0 ? [{ site, test: "me", last: sqlTime(now.getTime() - 40 * 60e3), views: 9, today: 3 }] : [])]);
    if (name === "reads") return [{ today: 214, hour: 9 }];
    if (name === "latest") return out(newestN(p, only, () => true, 12).sort(newest).slice(0, 12));
    const keep = matches(p);
    if (name === "visits") { const n = (p.off | 0) + (p.limit ?? 50); return out(newestN(p, only, keep, n).sort(newest).slice(p.off | 0, n)); }
    if (name === "visitsBy") return group(ev(), (e) => e.site + "|" + e.country, (e) => ({ site: e.site, country: e.country, visits: 0, views: 0 }), (x, e) => { x.views++; if (isVisit(e)) x.visits++; }, keep);
    if (name.startsWith("vals_")) {
      const dim = name.slice(5);
      const k = { fs: (e) => [e.site], fp: (e) => [e.path], fr: (e) => [e.utm ? "" : e.ref, e.utm], fc: (e) => [e.country], fd: (e) => [e.device], fk: (e) => [e.visit] }[dim];
      return group(ev(), (e) => k(e).join("|"), (e) => ({ a: k(e)[0], b: k(e)[1] || "", visits: 0, views: 0 }), (x, e) => { x.views++; if (isVisit(e)) x.visits++; }, keep).sort((a, b) => b.views - a.views).slice(0, 200);
    }
    return [];
  };
}
