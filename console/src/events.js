import { sqlTimestamp } from "./time.js";
import { dayOf } from "../../shared/clean.js";
import { addDays } from "../../shared/range.js";
import { currencyCode, eventName } from "../../shared/events.js";
import { demoSites, rng } from "../../shared/demo.js";
import { dayWindow, DATED_LIMIT, FUNNEL_ROWS, read, sampled, siteParams } from "./query.js";

function timeOf(r) {
  if (+r.received > 0) return +r.received;
  return sqlTimestamp(r.t)?.getTime() ?? NaN;
}

export function funnelRows(rows, tail, x, today) {
  const prior = x.prev.partial ? null : [+x.prev.start, +x.prev.end];
  const beforeDays = [];
  if (prior) {
    const tz = x.timezone;
    const end = dayOf(new Date(prior[1] - 1), tz);
    for (let d = dayOf(x.prev.start, tz); d <= end; d = addDays(d, 1)) beforeDays.push(d);
  }
  const groups = new Map();
  let unlinked = false;
  const output = [];
  for (const r of rows) {
    const time = timeOf(r);
    if (!Number.isFinite(time) || (r.event && !eventName(r.event))) continue;
    let group = null;
    if (r.person) {
      const key = r.d + ":" + r.person;
      if (!groups.has(key)) groups.set(key, groups.size);
      group = groups.get(key);
    } else if (!r.event || r.device || r.browser) unlinked = true; // browser events have client metadata, server events do not
    output.push({ time, day: r.d, path: r.path || "", event: r.event, group, n: +r.n || 1, visit: r.visit === "1",
      country: r.country || "", device: r.device || "", browser: r.browser || "", ref: r.ref || "", utm: r.utm || "", money: currencyCode(r.currency) });
  }
  output.sort((a, b) => a.time - b.time);
  return {
    today, rows: output, tail: tail.filter((r) => eventName(r.event)).map((r) => ({ day: r.d, event: r.event, age: +r.age, n: +r.n, money: currencyCode(r.currency) })),
    current: [+x.start, +x.end], days: x.days, before: prior, beforeDays, running: x.includesNow, unlinked,
    sampled: sampled(rows) || sampled(tail), cut: rows.length >= FUNNEL_ROWS || tail.length >= DATED_LIMIT,
  };
}

export async function readFunnel(env, site, x, tz, now) {
  const iso = (t) => t.toISOString();
  const start = iso(x.prev.partial ? x.start : x.prev.start);
  const first = dayOf(new Date(start), tz);
  const window = dayWindow(first, x.days.at(-1) || x.last, start, x.end);
  const siteScope = siteParams([site]);
  const [rows, tail] = await Promise.all([
    read(env, "funnelRows", { ...siteScope, ...window, end: iso(now) }, tz),
    read(env, "funnelTail", { ...siteScope, start: window.wstart, end: iso(now), first, last: x.last }, tz),
  ]);
  if (!rows || !tail) return null;
  return funnelRows(rows.map((r) => (r.t == null ? { ...r, t: r.timestamp } : r)), tail, { ...x, timezone: tz }, dayOf(now, tz));
}

// Deterministic generated traffic exercises the same engine as the installed console: a trial-to-paid
// path (/pricing → signup_started → account_created → checkout, same day) and a server `paid` event
// dated by sign-up day. Sources and devices convert differently, so the breakdown has a story.
// pagesOnly: a site that sends only page views, with drop-off from Home to pricing to signup.
const DEMO_SOURCES = [["news.ycombinator.com", "", 0.36, 0.5], ["google.com", "", 0.26, 1.25], ["", "", 0.17, 1.55], ["", "newsletter", 0.1, 1.4], ["producthunt.com", "", 0.11, 0.4]];
const DEMO_COUNTRIES = [["US", 0.38], ["GB", 0.14], ["DE", 0.12], ["RO", 0.06], ["FR", 0.08], ["CA", 0.08], ["NL", 0.06], ["IN", 0.08]];
const DEMO_PAID_AGE = [0.2, 0.18, 0.2, 0.14, 0.12, 0.1, 0.06]; // days from sign-up to paying, median 2
export function demoEvents(site, x, tz, now, { pagesOnly = false } = {}) {
  const rows = [], tail = [];
  const first = site === demoSites(1)[0];
  const scale = first ? 1 : 0.35;
  const pick = (r, list, w = 2) => { let u = r() * list.reduce((a, l) => a + l[w], 0); for (const l of list) if ((u -= l[w]) < 0) return l; return list[list.length - 1]; };
  [[+x.start, Math.min(+x.end, +now)], [+x.prev.start, +x.prev.end]].forEach(([from, to], period) => {
    if (!(to > from)) return;
    const r = rng(site + ":" + period + ":" + dayOf(new Date(from), tz) + ":" + dayOf(new Date(to - 1), tz)); // stable through the day
    const people = Math.round((pagesOnly ? 2800 : 1600) * scale * (period ? 0.93 : 1) * Math.min(1, (to - from) / (30 * 864e5)));
    for (let i = 0; i < people; i++) {
      let at = from + Math.floor(r() * (to - from - 36e5));
      if (at < from) at = from;
      const d = dayOf(new Date(at), tz), person = "d" + period + "-" + i;
      const [ref, utm, , lift] = pick(r, DEMO_SOURCES), country = pick(r, DEMO_COUNTRIES, 1)[0];
      const phone = r() < 0.35, m = lift * (phone ? 0.5 : 1.3) * (period ? 0.96 : 1);
      const base = { d, person, event: "", country, device: phone ? "mobile" : "desktop", browser: phone ? "Safari" : "Chrome", ref: "", utm: "", visit: "" };
      let t = at;
      const row = (o) => { t += 1000 + Math.floor(r() * 9e4); if (t >= to) return false; rows.push({ ...base, t, received: t, ...o }); return true; };
      if (pagesOnly) {
        row({ path: "/", ref, utm, visit: "1" });
        // Fixed cohort shares also bound both periods to fewer than FUNNEL_ROWS.
        if (i < people * 0.27) {
          row({ path: "/pricing" });
          if (i < people * 0.04) row({ path: "/signup" });
        } else if (i < people * 0.33) row({ path: "/docs" });
        continue;
      }
      if (r() < 0.3) { row({ path: "/", ref, utm, visit: "1" }); row({ path: "/pricing" }); } else row({ path: "/pricing", ref, utm, visit: "1" });
      if (r() >= Math.min(0.9, 0.25 * m)) { if (r() < 0.35) row({ path: r() < 0.5 ? "/docs" : "/templates" }); continue; }
      if (!row({ path: "", event: "signup_started" })) continue;
      if (r() >= Math.min(0.95, 0.69 * (phone ? 0.85 : 1.05))) continue;
      if (!row({ path: "", event: "account_created" })) continue;
      if (r() < 0.55) row({ path: "/onboarding" });
      if (r() >= Math.min(0.9, 0.15 * m)) { if (r() < 0.4) row({ path: "/docs" }); continue; }
      if (!row({ path: "", event: "checkout" })) continue;
      if (r() >= 0.44) continue;
      const age = DEMO_PAID_AGE.findIndex(((u) => (p) => (u -= p) < 0)(r()));
      const paidAt = t + Math.max(0, age) * 864e5;
      if (paidAt > +now) continue;
      tail.push({ d, event: "paid", currency: "USD", age: Math.max(0, age), n: 1 });
    }
  });
  return funnelRows(rows, tail, { ...x, timezone: tz }, dayOf(now, tz));
}

// The demo opens on saved funnels, like an install someone has used for a while.
export function demoFunnels(sites) {
  const page = (key, name) => ({ kind: "page", key, name }), event = (key, name) => ({ kind: "event", key, name });
  const out = [];
  if (sites[0]) out.push({ id: "demo-trial", name: "Trial to paid", site: sites[0], colour: 0, within: 7, count: "people",
    steps: [page("/pricing", "Saw /pricing"), event("signup_started", "Started signup"), event("account_created", "Made an account"), event("checkout", "Started checkout"), event("paid", "Paid")] });
  if (sites[0]) out.push({ id: "demo-docs", name: "Pricing to signup", site: sites[0], colour: 2, within: 0, count: "people",
    steps: [page("/pricing", "Saw /pricing"), event("signup_started", "Started signup")] });
  if (sites[1]) out.push({ id: "demo-blog", name: "Docs to account", site: sites[1], colour: 1, within: 0, count: "people",
    steps: [page("/pricing", "Saw /pricing"), event("signup_started", "Started signup"), event("account_created", "Made an account")] });
  return out;
}
