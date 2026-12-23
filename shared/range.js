// The range model, shared by the Worker (which turns it into time windows) and the page (which
// labels and steps it). A range is { kind, to }: `to` is the last calendar day it covers, in the
// owner's timezone. Kinds: day (one day), 7d / 30d / 90d (that many days ending on `to`), month
// (the calendar month containing `to`).
import { atLocal, dayOf, startOfDate } from "./clean.js";

export const KINDS = ["day", "7d", "30d", "90d", "month"];
export const KEEP_DAYS = 90; // Analytics Engine keeps about three months

const D = 86400000;
const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const fmt = (t) => new Date(t).toISOString().slice(0, 10);
export const addDays = (s, n) => fmt(parse(s) + n * D);
const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / D);
const monthStart = (s) => s.slice(0, 8) + "01";
const monthEnd = (s) => { const [y, m] = s.split("-").map(Number); return fmt(Date.UTC(y, m, 0)); };
const len = (kind) => ({ day: 1, "7d": 7, "30d": 30, "90d": 90 })[kind];
export const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && fmt(parse(s)) === s;

// First and last calendar day of a range (inclusive).
export function days(r) {
  if (r.kind === "span") return [r.from, r.to];
  if (r.kind === "month") return [monthStart(r.to), monthEnd(r.to)];
  return [addDays(r.to, -(len(r.kind) - 1)), r.to];
}

// Reads ?r=…&to=… (or anything else) into a valid range; unknown input falls back to today.
export function parseRange(q, tz, now = new Date()) {
  const today = dayOf(now, tz);
  const earliest = addDays(today, -(KEEP_DAYS - 1));
  if (q?.r === "span" && isDate(q.from) && isDate(q.to) && q.from <= q.to && q.to >= earliest && q.to <= today && daysBetween(q.from, q.to) < KEEP_DAYS)
    return { kind: "span", from: q.from, to: q.to };
  const kind = KINDS.includes(q && q.r) ? q.r : "day";
  // A real calendar date only: 2026-11-31 isn't one (Date.UTC would quietly turn it into 1 Dec).
  let to = isDate(q?.to) ? q.to : today;
  if (to > today) to = today;
  if (days({ kind, to })[1] < earliest) to = earliest;
  return { kind, to };
}

// Range → exact instants. `end` never passes `now`, so "today" and "this month" mean "so far".
// Days before the oldest kept day are cut off (`clipped`), and then nothing is compared.
export function resolve(r, tz, now = new Date()) {
  const today = dayOf(now, tz);
  const earliest = addDays(today, -(KEEP_DAYS - 1));
  let [first, last] = days(r);
  const clipped = first < earliest;
  if (clipped) first = earliest;
  const start = startOfDate(first, tz);
  const fullEnd = startOfDate(addDays(last, 1), tz);
  const end = new Date(Math.min(fullEnd.getTime(), now.getTime()));
  const includesNow = last >= today;

  // The previous period is the same calendar stretch just before. A finished range compares with the
  // whole previous one; a running range compares up to the same day and local time in it.
  const n = daysBetween(days(r)[0], last) + 1;
  const prevFirst = r.kind === "month" ? monthStart(addDays(days(r)[0], -1)) : addDays(days(r)[0], -n);
  const prevLastFull = addDays(days(r)[0], -1);
  const prevStart = startOfDate(prevFirst, tz);
  const prevFullEnd = startOfDate(addDays(prevLastFull, 1), tz);
  let prevEnd = prevFullEnd;
  if (includesNow) {
    const k = daysBetween(days(r)[0], today); // whole days elapsed in this range
    // Same day of the range and the same local clock reading (15:30 is 15:30 across a clock change).
    const [h, mi, se] = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(now).split(":").map(Number);
    const day = addDays(prevFirst, k);
    prevEnd = day > prevLastFull ? prevFullEnd : new Date(Math.min(prevFullEnd.getTime(), atLocal(day, h % 24, mi, se, tz).getTime()));
  }
  const list = [];
  for (let d = first; d <= last && d <= today; d = addDays(d, 1)) list.push(d);
  return {
    kind: r.kind, to: r.to, first, last, start, end, includesNow, days: list, clipped,
    prev: { start: prevStart, end: prevEnd, partial: clipped || prevFirst < earliest },
    canNext: last < today,
    canPrev: days(r)[0] > earliest,
  };
}

// ‹ and ›: move by one whole range. Never past today, never before the oldest kept day.
export function step(r, dir, tz, now = new Date()) {
  const today = dayOf(now, tz);
  let to;
  if (r.kind === "span") {
    const n = daysBetween(r.from, r.to) + 1;
    to = addDays(r.to, dir * n);
    if (to > today) to = today;
    return parseRange({ r: "span", from: addDays(to, 1 - n), to }, tz, now);
  }
  if (r.kind === "month") to = dir < 0 ? addDays(monthStart(r.to), -1) : monthEnd(addDays(monthEnd(r.to), 1));
  else to = addDays(r.to, dir * len(r.kind));
  if (to > today) to = today;
  return parseRange({ r: r.kind, to }, tz, now);
}

const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const short = (s) => `${+s.slice(8, 10)} ${M[+s.slice(5, 7) - 1]}`;

export function label(r, tz, now = new Date()) {
  const today = dayOf(now, tz);
  const [first, last] = days(r);
  if (r.kind === "day") return r.to === today ? "Today" : r.to === addDays(today, -1) ? "Yesterday" : short(r.to);
  if (r.kind === "month") {
    if (last >= today) return "This month";
    if (monthStart(today) === addDays(last, 1)) return "Last month";
    return `${MONTHS[+first.slice(5, 7) - 1]} ${first.slice(0, 4)}`;
  }
  if (r.kind !== "span" && last === today) return `Last ${len(r.kind)} days`;
  const sameMonth = first.slice(0, 7) === last.slice(0, 7);
  return sameMonth ? `${+first.slice(8, 10)}–${short(last)}` : `${short(first)} – ${short(last)}`;
}

// The word the change is measured against, e.g. "vs yesterday", "vs previous 7 days".
export function versus(r) {
  if (r.kind === "day") return "vs the day before";
  if (r.kind === "month") return "vs the month before";
  if (r.kind === "span") return "vs the previous period";
  return `vs the ${len(r.kind)} days before`;
}

// Percentage change, or null when there's nothing to compare against.
export function delta(cur, prev) {
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev <= 0) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

// Live uses UTC cursors. Notes may also carry an explicit offset.
export function validInstant(value, allowOffset = false) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    && (allowOffset || value.endsWith("Z")) && isDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}
