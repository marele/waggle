// The daily salt behind the people hash (collector), kept apart so tests can run it without a Worker.
import { dayOf } from "./clean.js";

// Salts have ONE writer: the hourly cron (and setup's first seed). A beacon only ever reads one, so
// two edges can never mint different salts for the same day and split one person in two. A missing
// salt (or a KV outage) means the view is still counted, with the people hash left empty: the console
// then marks people for that day as incomplete rather than guessing.
const SALTS = new Map(); // per-isolate cache: day → salt (only real ones are cached)
const PENDING = new Map(); // day → in-flight KV read
const MISS = new Map(); // day → until when a missing salt isn't asked for again (one KV read a minute, not one per view)
const freshSalt = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
export const SALT_TTL = 49 * 3600;

async function salt(env, day, now = Date.now()) {
  if (SALTS.has(day)) return SALTS.get(day);
  if (MISS.get(day) > now) return "";
  if (PENDING.has(day)) return PENDING.get(day);
  const pending = readSalt(env, day, now);
  PENDING.set(day, pending);
  try { return await pending; } finally { PENDING.delete(day); }
}

async function readSalt(env, day, now) {
  const miss = () => { MISS.set(day, now + 60e3); if (MISS.size > 8) MISS.clear(); return ""; };
  let v;
  try { v = await env.SALT.get("salt:" + day); } catch { return miss(); } // an outage: no hash, the view still counts, one read a minute
  if (!v) return miss();
  if (SALTS.size > 3) SALTS.clear();
  SALTS.set(day, v);
  return v;
}

// The day a view belongs to (the owner's calendar day when it was collected) and its people hash.
export async function person(env, ip, ua, site, day) {
  const s = await salt(env, day);
  if (!s) return "";
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${s}|${ip}|${ua}|${site}`));
  return [...new Uint8Array(h).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The cron's job: yesterday, today and tomorrow in the owner's timezone, each made once. Only a
// confirmed missing key is written; a read that fails leaves it for the next hour.
export async function ensureSalts(env, tz, now = Date.now()) {
  const made = [];
  for (const t of [now - 86400e3, now, now + 86400e3]) {
    const k = "salt:" + dayOf(new Date(t), tz);
    let has;
    try { has = await env.SALT.get(k); } catch { continue; }
    if (has) continue;
    await env.SALT.put(k, freshSalt(), { expirationTtl: SALT_TTL });
    made.push(k);
  }
  return made;
}

export const _resetSalts = () => { SALTS.clear(); MISS.clear(); };
