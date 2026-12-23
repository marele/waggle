// Your own visits, left out by network (an approach proven in production before it came here).
// Opening the console adds a keyed hash of the IP it's opened from to ONE small list in KV
// ("me", up to 20 networks, each with its own expiry, 7 days after you last opened Waggle there).
// The collector reads that list at most once every 5 minutes per isolate, whatever the traffic, and
// matches beacons in memory, so visitor networks never cost a KV read. A view from your network is
// stored as a bare marker (site, time, test = "me") so the waiting screen can say it arrived; no
// count, board or Visits list includes it, and no path or source is kept for it.
// IPv6 is taken by /64 (a home or office network), IPv4-mapped IPv6 as IPv4. No ME_KEY secret = no
// exclusion: the hash is always keyed, so the list can't be turned back into IPs.
export const ME_TTL = 7 * 86400e3, ME_KEY_NAME = "me", MAX_NETS = 20;
const REFRESH = 60e3, COLLECTOR_REFRESH = 300e3, RENEW_WITHIN = 6 * 86400e3; // renew once the entry has less than 6 days left

export function ipKey(ip) {
  ip = String(ip || "").trim();
  if (!ip || !ip.includes(":")) return ip;
  // Dotted IPv4 tails occupy two IPv6 words. Expand before testing the mapped prefix.
  ip = ip.replace(/:(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
    ":" + ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16));
  const [a, b = ""] = ip.toLowerCase().split("::");
  const L = a ? a.split(":") : [], R = b ? b.split(":") : [];
  const full = ip.includes("::") ? [...L, ...Array(Math.max(0, 8 - L.length - R.length)).fill("0"), ...R] : L;
  if (full.length === 8 && full[5] === "ffff" && full.slice(0, 5).every((x) => /^0+$/.test(x)))
    return full.slice(6).flatMap((x) => [parseInt(x, 16) >> 8, parseInt(x, 16) & 255]).join(".");
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

let HMAC = null; // { secret, key }: re-imported when the secret changes; a failed import is never cached
export async function meKey(env, ip) {
  const k = ipKey(ip);
  if (!k || !env.ME_KEY) return null;
  if (!HMAC || HMAC.secret !== env.ME_KEY) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.ME_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    HMAC = { secret: env.ME_KEY, key };
  }
  const sig = await crypto.subtle.sign("HMAC", HMAC.key, new TextEncoder().encode(k));
  return [...new Uint8Array(sig).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The list, cached per isolate: { nets: { hash: expiresAtMs }, at }. One read per `refresh` at most
// (a minute in the console, 5 in the collector); a failed read keeps the last list (entries still
// expire on their own dates) and waits as long before trying again.
let LIST = null, PENDING = null, writes = 0;
const clean = (nets, now) => Object.fromEntries(Object.entries(nets && typeof nets === "object" ? nets : {}).filter(([h, e]) => /^[0-9a-f]{32}$/.test(h) && +e > now));
async function list(env, now, fresh, refresh = REFRESH) {
  if (!fresh && LIST && now - LIST.at < refresh) return LIST.nets;
  if (!fresh && PENDING) return PENDING;
  const before = LIST, version = writes; // even a fresh read may predate a local mutation
  const run = (async () => {
    try {
      const raw = await env.SETTINGS.get(ME_KEY_NAME, fresh ? { type: "json" } : { type: "json", cacheTtl: 60 });
      if (version === writes && (fresh || LIST === before)) LIST = { nets: clean(raw && raw.nets, now), at: now };
    } catch (e) {
      if (fresh) throw e;
      if (LIST === before) LIST = { nets: LIST ? LIST.nets : {}, at: now };
    }
    return LIST.nets;
  })();
  if (fresh) return run;
  PENDING = run;
  try { return await run; } finally { PENDING = null; }
}

// Collector: is this network the owner's?
export async function isMine(env, ip, now = Date.now()) {
  if (!env.SETTINGS || !env.ME_KEY) return false;
  const h = await meKey(env, ip);
  if (!h) return false;
  const nets = await list(env, now, false, COLLECTOR_REFRESH);
  return +nets[h] > now; // expiry checked on every match, whatever the cache's age
}

// Console: remember the network it's opened from. Writes only when the entry is missing or has less
// than 6 days left (about once a day per network), and one write at a time per isolate.
let WRITING = null, joining = null;
export async function rememberMe(env, ip, now = Date.now()) {
  if (!env.SETTINGS || !env.ME_KEY) return false;
  const h = await meKey(env, ip);
  if (!h) return false;
  const nets = await list(env, now, false);
  if (+nets[h] - now > RENEW_WITHIN) return true;
  // Join a fresh read in progress. Once the put starts, check its result before writing again.
  while (WRITING && !joining) {
    await WRITING;
    if (+LIST.nets[h] - now > RENEW_WITHIN) return true;
  }
  if (joining) {
    joining[h] = now + ME_TTL;
    await WRITING;
    return +LIST.nets[h] > now;
  }
  joining = { [h]: now + ME_TTL };
  WRITING = (async () => {
    try {
      const cur = await list(env, now, true); // read fresh before writing, so another network isn't dropped
      const next = { ...cur, ...joining };
      joining = null;
      const keep = Object.entries(next).sort((a, b) => b[1] - a[1]).slice(0, MAX_NETS);
      const nets2 = Object.fromEntries(keep);
      await env.SETTINGS.put(ME_KEY_NAME, JSON.stringify({ nets: nets2 }), { expiration: Math.ceil(keep[0][1] / 1000) });
      writes++;
      LIST = { nets: nets2, at: now };
    } finally { WRITING = null; joining = null; }
  })();
  await WRITING;
  return +LIST.nets[h] > now;
}

// Shared relays: iCloud Private Relay and Cloudflare WARP leave through these networks (Cloudflare,
// Akamai, Fastly), shared with many strangers. Marking one as “yours” would leave out everyone else on
// it, so the console never registers a network it's opened from through one. Cheap: req.cf.asn.
export const RELAY_ASNS = new Set([13335, 36183, 54113]);
export const isRelay = (asn) => RELAY_ASNS.has(+asn);

// Settings → Your own visits: the networks on the list (a short id, never the hash or the IP) and
// which one this request comes from.
export async function myNetworks(env, ip, now = Date.now()) {
  if (!env.SETTINGS || !env.ME_KEY) return { nets: [], here: null };
  const h = await meKey(env, ip);
  const nets = await list(env, now, true);
  return {
    nets: Object.entries(nets).sort((a, b) => b[1] - a[1]).map(([k, e]) => ({ id: k.slice(0, 6), until: new Date(+e).toISOString(), here: k === h })),
    here: h && nets[h] ? h.slice(0, 6) : null,
  };
}
// …and forget every network but the one this request comes from (an office or a café you won't be in again).
export async function forgetOthers(env, ip, now = Date.now()) {
  if (!env.SETTINGS || !env.ME_KEY) return false;
  const h = await meKey(env, ip);
  while (WRITING) await WRITING;
  WRITING = forget(env, h, now);
  try { return await WRITING; } finally { WRITING = null; }
}

async function forget(env, h, now) {
  const cur = await list(env, now, true);
  const keep = h && cur[h] ? { [h]: cur[h] } : {};
  // The expiry rememberMe sets: the list goes when its last network does (an empty one after 60 s, KV's shortest).
  // A TTL, not a date: KV counts it from the write, so slow reads above can't push it under KV's 60 s minimum.
  await env.SETTINGS.put(ME_KEY_NAME, JSON.stringify({ nets: keep }), { expirationTtl: Math.max(60, Math.ceil(((+keep[h] || now) - now) / 1000)) });
  writes++;
  LIST = { nets: keep, at: now };
  return true;
}

export const _resetMe = () => { HMAC = null; writes = 0; LIST = null; PENDING = null; WRITING = null; joining = null; };
