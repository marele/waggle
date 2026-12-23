import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRange, resolve, step, label, delta, days, addDays } from "../shared/range.js";

const TZ = "Europe/London";
const NOW = new Date("2026-12-02T15:30:00Z"); // Wed 2 Dec 2026, 15:30 local

test("parse: bad input falls back to today; future and too-old dates are clamped", () => {
  assert.deepEqual(parseRange({}, TZ, NOW), { kind: "day", to: "2026-12-02" });
  assert.deepEqual(parseRange({ r: "nope", to: "x" }, TZ, NOW), { kind: "day", to: "2026-12-02" });
  assert.deepEqual(parseRange({ r: "7d", to: "2027-01-01" }, TZ, NOW), { kind: "7d", to: "2026-12-02" });
  assert.deepEqual(parseRange({ r: "day", to: "2025-01-01" }, TZ, NOW), { kind: "day", to: "2026-09-04" }); // oldest kept day
});

test("today: so far, compared with yesterday up to the same time", () => {
  const x = resolve({ kind: "day", to: "2026-12-02" }, TZ, NOW);
  assert.equal(x.start.toISOString(), "2026-12-02T00:00:00.000Z");
  assert.equal(x.end.toISOString(), NOW.toISOString());
  assert.equal(x.includesNow, true);
  assert.equal(x.prev.start.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(x.prev.end.toISOString(), "2026-12-01T15:30:00.000Z");
  assert.equal(x.canNext, false);
  assert.equal(label({ kind: "day", to: "2026-12-02" }, TZ, NOW), "Today");
  assert.equal(label({ kind: "day", to: "2026-12-01" }, TZ, NOW), "Yesterday");
  assert.equal(label({ kind: "day", to: "2026-11-29" }, TZ, NOW), "29 Nov");
});

test("7 days: ends today, steps back by a week, never forward past today", () => {
  const r = { kind: "7d", to: "2026-12-02" };
  assert.deepEqual(days(r), ["2026-11-26", "2026-12-02"]);
  assert.equal(label(r, TZ, NOW), "Last 7 days");
  const back = step(r, -1, TZ, NOW);
  assert.deepEqual(back, { kind: "7d", to: "2026-11-25" });
  assert.equal(label(back, TZ, NOW), "19–25 Nov");
  assert.deepEqual(step(r, 1, TZ, NOW), r);
  const x = resolve(back, TZ, NOW);
  assert.equal(x.includesNow, false);
  assert.equal(x.end.toISOString(), "2026-11-26T00:00:00.000Z");
  assert.equal(x.prev.start.toISOString(), "2026-11-12T00:00:00.000Z");
  assert.equal(x.prev.end.toISOString(), "2026-11-19T00:00:00.000Z");
  assert.equal(x.days.length, 7);
});

test("months: edges, labels, stepping across the year", () => {
  const r = { kind: "month", to: "2026-12-02" };
  assert.deepEqual(days(r), ["2026-12-01", "2026-12-31"]);
  assert.equal(label(r, TZ, NOW), "This month");
  const nov = step(r, -1, TZ, NOW);
  assert.deepEqual(days(nov), ["2026-11-01", "2026-11-30"]);
  assert.equal(label(nov, TZ, NOW), "Last month");
  assert.equal(label(step(nov, -1, TZ, NOW), TZ, NOW), "October 2026");
  assert.deepEqual(days({ kind: "month", to: "2024-02-10" }), ["2024-02-01", "2024-02-29"]); // leap year
  const x = resolve(r, TZ, NOW);
  assert.equal(x.days.length, 2); // only the days so far
  assert.equal(x.prev.start.toISOString(), "2026-11-01T00:00:00.000Z");
  assert.equal(x.prev.end.getTime() - x.prev.start.getTime(), x.end.getTime() - x.start.getTime()); // same elapsed stretch
});

test("90 days: no step back past the oldest kept day", () => {
  const x = resolve({ kind: "90d", to: "2026-12-02" }, TZ, NOW);
  assert.equal(x.canPrev, false);
  assert.equal(x.prev.partial, true); // the period before is partly gone
  assert.equal(resolve({ kind: "7d", to: "2026-12-02" }, TZ, NOW).canPrev, true);
});

test("DST: a day that loses an hour is 23 hours long", () => {
  const x = resolve({ kind: "day", to: "2026-03-29" }, TZ, new Date("2026-04-01T12:00:00Z"));
  assert.equal((x.end - x.start) / 3600e3, 23);
  assert.equal(addDays("2026-03-28", 2), "2026-03-30");
});

test("yesterday's comparison handles skipped and repeated times even beyond UTC+12", () => {
  const previous = (tz, now) => {
    const instant = new Date(now);
    return resolve(parseRange({}, tz, instant), tz, instant).prev.end.toISOString();
  };
  // 02:30 in Auckland moves forward to 03:30 in the spring gap, and uses the first 02:30 in autumn.
  assert.equal(previous("Pacific/Auckland", "2026-09-27T13:30:00Z"), "2026-09-26T14:30:00.000Z");
  assert.equal(previous("Pacific/Auckland", "2026-04-05T14:30:00Z"), "2026-04-04T13:30:00.000Z");
  // Chatham skips 02:45–03:44. The previous day's 03:10 advances to 04:10.
  assert.equal(previous("Pacific/Chatham", "2026-09-27T13:25:00Z"), "2026-09-26T14:25:00.000Z");
});

test("delta", () => {
  assert.equal(delta(150, 100), 50);
  assert.equal(delta(80, 100), -20);
  assert.equal(delta(5, 0), null);
  assert.equal(delta(0, 3), -100);
});

test("codex 2a: far-east timezones, finished ranges, the 90-day edge, impossible dates", () => {
  // Auckland is 13 h ahead: 16:30 local on 2 Dec is 03:30 UTC the same day.
  const akl = resolve({ kind: "day", to: "2026-12-02" }, "Pacific/Auckland", new Date("2026-12-02T03:30:00Z"));
  assert.equal(akl.start.toISOString(), "2026-12-01T11:00:00.000Z"); // midnight 2 Dec in Auckland
  assert.ok(akl.start < akl.end);
  // A finished February compares with all of January.
  const feb = resolve({ kind: "month", to: "2026-02-10" }, TZ, new Date("2026-03-15T12:00:00Z"));
  assert.equal(feb.prev.start.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(feb.prev.end.toISOString(), "2026-02-01T00:00:00.000Z");
  // Spring-forward Sunday 15:30 compares with Saturday 15:30 local, not 14:30.
  const dst = resolve({ kind: "day", to: "2026-03-29" }, TZ, new Date("2026-03-29T14:30:00Z"));
  assert.equal(dst.prev.end.toISOString(), "2026-03-28T15:30:00.000Z");
  // A 90-day range ending on the oldest kept day is clipped and not compared.
  const old = resolve({ kind: "90d", to: "2026-09-04" }, TZ, NOW);
  assert.equal(old.first, "2026-09-04");
  assert.equal(old.clipped, true);
  assert.equal(old.prev.partial, true);
  // Impossible dates fall back to today.
  assert.deepEqual(parseRange({ r: "day", to: "2026-11-31" }, TZ, NOW), { kind: "day", to: "2026-12-02" });
});

test("codex 2a round 2: previous day with a clock change, clipped labels", async () => {
  // 30 Mar 15:30 BST compares with 29 Mar (the change day) 15:30 BST = 14:30 UTC.
  const x = resolve({ kind: "day", to: "2026-03-30" }, TZ, new Date("2026-03-30T14:30:00Z"));
  assert.equal(x.prev.end.toISOString(), "2026-03-29T14:30:00.000Z");
  const { view } = await import("../console/src/view.js");
  const [, b] = await view(new URL("https://x/api/view?demo=7&r=90d&to=2026-09-04"), {}, { sites: [], timezone: TZ, name: "" }, "t", NOW);
  assert.equal(b.range.label, "4 Sep – 4 Sep (oldest kept)");
  assert.equal(b.prevTotal, null); // nothing compared
});

test("custom span: kept in r=span&from&to, validated, stepped by its own length", async () => {
  assert.deepEqual(parseRange({ r: "span", from: "2026-11-20", to: "2026-11-24" }, TZ, NOW), { kind: "span", from: "2026-11-20", to: "2026-11-24" });
  // bad spans fall back: reversed, a future end, an end older than what's kept, longer than 90 days, impossible dates
  for (const q of [{ from: "2026-11-24", to: "2026-11-20" }, { from: "2026-11-30", to: "2026-12-05" }, { from: "2026-01-01", to: "2026-02-01" },
    { from: "2026-08-01", to: "2026-12-01" }, { from: "2026-11-31", to: "2026-12-01" }, { from: "x", to: "2026-12-01" }])
    assert.equal(parseRange({ r: "span", ...q }, TZ, NOW).kind, "day", JSON.stringify(q));
  const r = { kind: "span", from: "2026-11-20", to: "2026-11-24" };
  assert.deepEqual(step(r, -1, TZ, NOW), { kind: "span", from: "2026-11-15", to: "2026-11-19" });
  assert.deepEqual(step(r, 1, TZ, NOW), { kind: "span", from: "2026-11-25", to: "2026-11-29" });
  assert.deepEqual(step({ kind: "span", from: "2026-11-28", to: "2026-11-30" }, 1, TZ, NOW), { kind: "span", from: "2026-11-30", to: "2026-12-02" }); // never past today
  assert.equal(label(r, TZ, NOW), "20–24 Nov");
  assert.equal(label({ kind: "span", from: "2026-11-29", to: "2026-12-01" }, TZ, NOW), "29 Nov – 1 Dec");
  const { view } = await import("../console/src/view.js");
  const [, b] = await view(new URL("https://x/api/view?demo=7&r=span&from=2026-11-20&to=2026-11-24"), {}, { sites: [], timezone: TZ, name: "" }, "t", NOW);
  assert.deepEqual([b.range.kind, b.range.from, b.range.to, b.range.prev, b.range.prevFrom, b.range.next, b.range.nextFrom], ["span", "2026-11-20", "2026-11-24", "2026-11-19", "2026-11-15", "2026-11-29", "2026-11-25"]);
  assert.equal(b.range.versus, "vs the previous period");
  assert.equal(b.series.filter((d) => d.d >= b.range.first && d.d <= b.range.last).length, 5);
  const [, t] = await view(new URL("https://x/api/view?demo=7&r=7d"), {}, { sites: [], timezone: TZ, name: "" }, "t", NOW);
  assert.equal(t.range.from, undefined);
});
