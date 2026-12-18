// Settings live in KV (key "config"), so the console can change them without a redeploy. Both
// Workers read them through here, with a per-isolate copy: the console keeps it 60 s, the collector
// 5 minutes (its KV reads must not grow with traffic: one read per isolate per 5 minutes, whatever
// the page views). KV itself caches at the edge for up to a minute more, so a change reaches the
// console within about two minutes and the collector within about six.
//
// waggle.config.json is the bundled seed: used while KV has no "config" key at all (an install from
// before Settings, until its next deploy moves the file in), and as the last resort in an outage.
// Every deploy rewrites it from KV, so it is as fresh as the last deploy. When KV can't be read, the
// last good copy is kept for as long as the outage lasts; with no copy at all, the backup key below,
// then the seed.
// Views are never dropped just because the settings store is unreachable.
import { loadConfig } from "./config.js";

export const SETTINGS_KEY = "config";
// The last saved settings again, under a second key that is read only when "config" can't be: a cold
// collector in an outage falls back to it (with an edge-cached read) before the deploy-time seed, so
// a site added in Settings after the deploy keeps counting. Written on every save.
export const BACKUP_KEY = "config:last";
export const COLLECTOR_TTL = 300e3;
const TTL = 60e3;
let C = null, GOOD = 0, RETRY = 0, PENDING = null; // C = last value read from KV (or KV said “no key”), GOOD = when
// Only the latest successful read or save may update this isolate’s cache.
let sequence = 0, applied = 0;

async function fetchKv(env, fresh) {
  if (!env.SETTINGS) return { raw: null, missing: true };
  const raw = await env.SETTINGS.get(SETTINGS_KEY, fresh ? { type: "json" } : { type: "json", cacheTtl: 60 });
  return { raw, missing: raw === null };
}

// → { sites, timezone, name, stored, unavailable? }. With `strict`, a KV error throws instead of using
// a fallback (the console's save path must never build on a guess). `ttl`: how long this isolate's
// copy is used before KV is asked again.
export async function getSettings(env, seed, { fresh = false, strict = false, now = Date.now(), ttl = TTL } = {}) {
  const outage = () => (C ? { ...C, unavailable: true } : { ...loadConfig(seed), stored: false, unavailable: true });
  if (!fresh && !strict && C && now - GOOD < ttl) return C;
  if (!fresh && !strict && now < RETRY) return outage(); // KV failed a moment ago: don't hammer it
  if (!fresh && !strict && PENDING) return PENDING; // one KV read per isolate at a time
  const id = ++sequence;
  const run = (async () => {
    try {
      const { raw, missing } = await fetchKv(env, fresh || strict);
      if (id < applied) return C;
      C = { ...loadConfig(missing ? seed : raw), stored: !missing };
      applied = id; GOOD = now; RETRY = 0;
      return C;
    } catch (e) {
      if (strict) throw e;
      if (id < applied) return C;
      RETRY = now + 30e3;
      if (!C && env.SETTINGS) { // cold: no good copy in this isolate yet
        try {
          const b = await env.SETTINGS.get(BACKUP_KEY, { type: "json", cacheTtl: 300 });
          if (!C && b) C = { ...loadConfig(b), stored: true };
        } catch {}
        if (id < applied) return C;
      }
      return outage();
    }
  })();
  if (fresh || strict) return run;
  PENDING = run;
  try { return await run; } finally { PENDING = null; }
}

// → the saved config. Throws when KV refuses the write.
export async function saveSettings(env, next, now = Date.now()) {
  const c = loadConfig(next);
  const text = JSON.stringify({ ...c, saved: new Date(now).toISOString() });
  await env.SETTINGS.put(SETTINGS_KEY, text);
  const saved = { ...c, stored: true };
  C = saved;
  applied = ++sequence;
  GOOD = now; RETRY = 0;
  try { await env.SETTINGS.put(BACKUP_KEY, text); } catch {} // the outage copy; the save itself already landed
  return saved;
}

export const _reset = () => { C = null; GOOD = 0; RETRY = 0; PENDING = null; sequence = applied = 0; }; // tests
