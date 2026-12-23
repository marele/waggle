// The daily salt behind the people hash (collector), kept apart so tests can run it without a Worker.
import { dayOf } from "./clean.js";
import { addDays } from "./range.js";

// Salts have ONE writer: the hourly cron (and setup's first seed). A beacon only ever reads one, so
// two edges can never mint different salts for the same day and split one person in two. A missing
// salt (or a KV outage) means the view is still counted, with the people hash left empty: the console
// then marks people for that day as incomplete rather than guessing.
// per-isolate cache: day → { v, until } (only real ones are cached). Read again after an hour, so a salt KV has
// deleted is not hashed with for as long as the isolate lives, and a day's salt that had to be made again
// (a timezone change onto a day whose salt was gone) is the same in every isolate within the hour.
const SALTS = new Map();
const PENDING = new Map(); // day → in-flight KV read
const MISS = new Map(); // day → until when a missing salt isn't asked for again (one KV read a minute, not one per view)
const freshSalt = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
export const SALT_TTL = 49 * 3600;

// Setup and the hourly job need the next local date even on 23- and 25-hour days.
export function saltKeys(tz, now = Date.now()) {
  const today = dayOf(now, tz);
  return ["salt:" + today, "salt:" + addDays(today, 1)];
}

async function salt(env, day, now = Date.now()) {
  const c = SALTS.get(day);
  if (c && c.until > now) return c.v;
  if (MISS.get(day) > now) return "";
  if (PENDING.has(day)) return PENDING.get(day);
  const pending = readSalt(env, day, now);
  PENDING.set(day, pending);
  try { return await pending; } finally { PENDING.delete(day); }
}

async function readSalt(env, day, now) {
  const miss = () => { MISS.set(day, now + 60e3); if (MISS.size > 8) MISS.clear(); return ""; };
  let v;
  const had = SALTS.get(day);
  try { v = await env.SALT.get("salt:" + day); } catch { if (had) { had.until = now + 60e3; return had.v; } return miss(); } // an outage: the value it has, else no hash (the view still counts); one read a minute
  if (!v) { SALTS.delete(day); return miss(); }
  if (SALTS.size > 3 && !had) SALTS.clear();
  SALTS.set(day, { v, until: now + 3600e3 });
  return v;
}

// The day a view belongs to (the owner's calendar day when it was collected) and its people hash.
export async function person(env, ip, ua, site, day, now = Date.now()) {
  const s = await salt(env, day, now);
  if (!s) return "";
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${s}|${ip}|${ua}|${site}`));
  return [...new Uint8Array(h).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Today's salt has to outlive today. Its 49 hours run from when it was made, in the timezone of that
// moment: after a change to a timezone further west it ran out mid-day and was made again, so warm
// isolates (old value) and cold ones (new value) counted one person twice. It is kept, same value,
// until an hour or two after today ends. A read that fails leaves it for the next hour.
// A change made after the last hourly run before today's salt runs out comes too late (London to Los
// Angeles after 00:07 UTC, say): that day's salt is made again, a visitor seen before and after the
// change counts twice that day, and if it had already run out, views until the next hourly run have no
// people hash (the console says “about”).
async function keepToday(env, tz, now) {
  const today = dayOf(new Date(now), tz), k = "salt:" + today;
  const key = ((await env.SALT.list({ prefix: k })).keys || []).find((x) => x.name === k);
  let end = key && key.expiration * 1000;
  if (!end || dayOf(new Date(end), tz) > today) return;
  while (dayOf(new Date(end), tz) <= today) end += 3600e3;
  const v = await env.SALT.get(k);
  if (v) await env.SALT.put(k, v, { expiration: Math.ceil(end / 1000) + 3600 });
}

// The cron's job: today and tomorrow in the owner's timezone, each made once. Only a confirmed missing
// key is written; a read that fails leaves it for the next hour. Yesterday's is never made: nothing is
// hashed with it, and making it put a second value under a key whose first had just run out.
export async function ensureSalts(env, tz, now = Date.now()) {
  const made = [];
  try { await keepToday(env, tz, now); } catch {}
  for (const k of saltKeys(tz, now)) {
    let has;
    try { has = await env.SALT.get(k); } catch { continue; }
    if (has) continue;
    await env.SALT.put(k, freshSalt(), { expirationTtl: SALT_TTL });
    made.push(k);
  }
  return made;
}

export const _resetSalts = () => { SALTS.clear(); MISS.clear(); };
