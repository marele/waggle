// Settings and Health for the signed-in owner. Plain JS with no asset imports, so the Worker and the
// local preview server run the same code.
//   GET  /api/settings  → the settings, who's signed in, where to manage sign-in (0 reads)
//   POST /api/settings  → save sites, timezone and name (same checks as setup)
//   GET  /api/health    → snippet seen per site, reads used, settings store, sign-in (2 reads)
import { dayOf, siteFor, startOfDate, validTz } from "../../shared/clean.js";
import { ASK_CAP, MAX_SITES, cleanSite, countableSite, loadConfig, siteAddress, validSite } from "../../shared/config.js";
import { funnelConfig, MAX_FUNNELS } from "../../shared/funnel-config.js";
import { SEARCH_LIMIT, searchReady } from "./search.js";
import { askToday } from "./ask.js";
import { sqlTimestamp } from "./time.js";
import { demoSize, demoReader, demoSites } from "../../shared/demo.js";
import { getSettings, saveSettings } from "../../shared/settings.js";
import { rememberMe } from "../../shared/me.js";
import { read, siteParams } from "./query.js";

export const READ_LIMIT = 10000; // Analytics Engine, Workers Free: read queries a day
const KEPT = 90 * 864e5; // Analytics Engine keeps about 90 days

const sqlIso = (v) => { const t = sqlTimestamp(v, true); return t && !isNaN(t) ? t.toISOString() : null; };

function about(env, cfg, gate, version) {
  const account = /^[0-9a-f]{32}$/.test(String(env.ACCOUNT_ID || "")) ? env.ACCOUNT_ID : "";
  return {
    v: version,
    settings: { name: cfg.name, timezone: cfg.timezone, sites: cfg.sites, origins: cfg.origins || {}, leaveMeOut: cfg.leaveMeOut !== false, ask: cfg.ask === true, askCap: cfg.askCap || ASK_CAP, mcp: cfg.mcp === true, searchConsole: cfg.searchConsole === true, stored: !!cfg.stored, funnels: cfg.funnels || [] },
    aiReady: !!env.AI, // Ask needs the AI binding (wrangler.jsonc); npm run deploy adds it
    searchReady: searchReady(env),
    meReady: !!env.ME_KEY,
    me: gate.email || "",
    // Where the owner changes who can sign in (Access lives in the dashboard; the console holds no API token).
    // The console Worker's Access tab (the same page setup sends you to), where its policy lives.
    access: account ? `https://dash.cloudflare.com/${account}/workers/services/view/waggle/production/access` : "https://dash.cloudflare.com/",
    collector: String(env.COLLECTOR || ""),
    maxSites: MAX_SITES,
  };
}

export function settingsGet(url, env, cfg, gate, version) {
  const q = Object.fromEntries(url.searchParams);
  if (q.demo != null) return [200, { ...about({ ...env, AI: true }, { ...cfg, sites: demoSites(demoSize(q.demo)), name: "Demo", stored: true, ask: q.ask !== "0", searchConsole: q.search === "1" }, gate, version), searchReady: q.search === "1", demo: demoSize(q.demo) }];
  return [200, about(env, cfg, gate, version)];
}

// One change per request, applied as a field-level patch to the settings as they are now (read fresh
// right before the write), so a tab opened earlier never puts back what another tab changed:
//   { op: "add", site }   { op: "remove", site }   { op: "prefs", name?, timezone?, leaveMeOut?, ask?, mcp?, searchConsole? }
// Anything that isn't a clean hostname is refused by name, never silently dropped.
// After the write it reads the settings back; if another write landed over this one in between, the
// patch is applied once more on top of it. Residual (README, Settings): KV has no compare-and-swap and
// its edge copies can lag about a minute, so two changes made from different places within that
// minute can still lose one; the screen always shows what was saved.
export function applyPatch(cur, body) {
  const next = { name: cur.name, timezone: cur.timezone, sites: [...cur.sites], origins: { ...(cur.origins || {}) }, leaveMeOut: cur.leaveMeOut !== false, ask: cur.ask === true, askCap: cur.askCap, mcp: cur.mcp === true, searchConsole: cur.searchConsole === true, funnels: [...(cur.funnels || [])] };
  let under = "";
  if (body.op === "add" || body.op === "remove") {
    if (typeof body.site !== "string" || body.site.length > 300) return { error: [400, { error: "sites", bad: [String(body.site ?? "").slice(0, 60)] }] };
    const { site, origin } = siteAddress(body.site);
    if (!validSite(site)) return { error: [400, { error: "sites", bad: [body.site.slice(0, 60)] }] };
    if (body.op === "add") {
      if (!countableSite(site)) return { error: [400, { error: "ignored", why: "Waggle ignores this host. Use a public production address instead." }] };
      if (!next.sites.includes(site)) { if (next.sites.length >= MAX_SITES) return { error: [400, { error: "too-many", max: MAX_SITES }] }; next.sites.push(site); }
      if (origin) next.origins[site] = origin; else delete next.origins[site];
    } else {
      next.sites = next.sites.filter((x) => x !== site);
      delete next.origins[site];
      next.funnels = next.funnels.filter((f) => f.site !== site);
      under = siteFor(site, next.sites); // a removed subdomain keeps counting under its parent site
    }
  } else if (body.op === "funnel") {
    const f = funnelConfig(body.funnel, next.sites);
    if (!f) return { error: [400, { error: "funnel", why: "Give the funnel a name and at least two different steps." }] };
    if (f.steps[0].kind === "event" && f.steps[0].key === "paid")
      return { error: [400, { error: "funnel", why: "Start with a page or browser event. Paid has no visitor to follow." }] };
    const i = next.funnels.findIndex((x) => x.id === f.id);
    if (i >= 0) next.funnels[i] = f;
    else if (next.funnels.length < MAX_FUNNELS) next.funnels.push(f);
    else return { error: [400, { error: "funnel", why: "This install already has 30 funnels." }] };
  } else if (body.op === "prefs") { // only the field that changed, so an older tab can't undo the other one
    if (body.name == null && body.timezone == null && body.leaveMeOut == null && body.ask == null && body.mcp == null && body.searchConsole == null) return { error: [400, { error: "body" }] };
    for (const key of ["ask", "mcp", "searchConsole", "leaveMeOut"]) {
      if (body[key] == null) continue;
      if (typeof body[key] !== "boolean") return { error: [400, { error: "body" }] };
      next[key] = body[key];
    }
    if (body.name != null) { if (typeof body.name !== "string") return { error: [400, { error: "body" }] }; next.name = body.name; }
    if (body.timezone != null) { if (typeof body.timezone !== "string" || !validTz(body.timezone)) return { error: [400, { error: "timezone" }] }; next.timezone = body.timezone; }
  } else return { error: [400, { error: "op" }] };
  return { next, under };
}
// Does `cfg` carry this patch? (the re-check after the write)
export function holds(cfg, body) {
  if (body.op === "add") {
    const { site, origin } = siteAddress(body.site);
    return cfg.sites.includes(site) && cfg.origins?.[site] === origin;
  }
  if (body.op === "remove") return !cfg.sites.includes(cleanSite(body.site));
  if (body.op === "funnel") return JSON.stringify(cfg.funnels.find((f) => f.id === body.funnel.id)) === JSON.stringify(funnelConfig(body.funnel, cfg.sites));
  const c = loadConfig({ name: body.name, timezone: body.timezone }); // compare as stored (name trimmed and cleaned)
  return (body.ask == null || cfg.ask === body.ask) && (body.mcp == null || cfg.mcp === body.mcp) && (body.leaveMeOut == null || cfg.leaveMeOut === body.leaveMeOut)
    && (body.searchConsole == null || cfg.searchConsole === body.searchConsole)
    && (body.name == null || cfg.name === c.name) && (body.timezone == null || cfg.timezone === body.timezone);
}

// KV takes one write per key per second, so a lost write is re-applied only after a pause. Tests swap it.
export const pause = { ms: 1100, wait: (ms) => new Promise((ok) => setTimeout(ok, ms)) };
export async function settingsPost(url, body, env, gate, version, seed, ip = "") {
  if (url.searchParams.has("demo")) return [400, { error: "demo" }]; // the demo never writes
  if (!env.SETTINGS) return [503, { error: "store", why: "The settings store isn’t connected. Run npm run deploy once to add it." }];
  if (!body || typeof body !== "object" || Array.isArray(body)) return [400, { error: "body" }];
  if (body.op === "prefs" && body.searchConsole === true && !searchReady(env)) return [409, { error: "search-keys", why: "Add the Google credentials to the console Worker first." }];
  try {
    let cfg = null, under = "", ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      if (attempt) await pause.wait(pause.ms); // never a second write to the key inside the same second
      const cur = await getSettings(env, seed, { fresh: true, strict: true }); // right before the write
      const r = applyPatch(cur, body);
      if (r.error) return r.error;
      under = r.under;
      await saveSettings(env, r.next);
      cfg = await getSettings(env, seed, { fresh: true, strict: true }); // and right after it
      ok = holds(cfg, body);
    }
    // The final read says the change didn't stick (another save landed over it twice): say so, never “Saved”.
    if (!ok) return [409, { error: "conflict", why: "Another change to the settings landed at the same moment, so this one didn’t stick. Reload the page and try again." }];
    // Switching “Left out” on registers the network you're on now, so it takes effect at once.
    if (body.op === "prefs" && body.leaveMeOut === true && ip) { try { await rememberMe(env, ip); } catch {} }
    return [200, { ...about(env, cfg, gate, version), ...(under ? { under } : {}) }];
  } catch (e) {
    console.log("settings save failed", String(e && e.message || e).slice(0, 200));
    return [503, { error: "store" }];
  }
}

export async function health(url, env, cfg, gate, version, now = new Date()) {
  const q = Object.fromEntries(url.searchParams);
  let sites = cfg.sites, src = env, name = cfg.name, askOn = cfg.ask === true;
  if (q.demo != null) {
    const n = demoSize(q.demo);
    sites = demoSites(n);
    const gen = demoReader({ sites, tz: cfg.timezone, now, waiting: n >= 7 ? [sites[n - 1]] : [], quiet: n >= 50 ? sites.slice(n - 14, n - 1) : n >= 7 ? [sites[n - 2]] : [] });
    src = { ...env, READS: null, DEMO: (k, p) => (q.fail ? null : gen(k, p)) };
    name = "Demo";
    askOn = q.ask !== "0";
  }
  const tz = cfg.timezone;
  const [seenRows, readRows, asked, store] = await Promise.all([
    sites.length ? read(src, "seen", { start: new Date(now.getTime() - KEPT).toISOString(), end: now.toISOString(), day: startOfDate(dayOf(now, tz), tz).toISOString(), ...siteParams(sites) }, tz) : Promise.resolve([]),
    // Cloudflare's free read allowance resets at midnight UTC, so the meter's “today” does too.
    (() => { const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()), hour = now.getTime() - 3600e3;
      return read(src, "reads", { start: new Date(Math.min(day, hour)).toISOString(), end: now.toISOString(), day: new Date(day).toISOString(), hour: new Date(hour).toISOString() }, tz); })(),
    !askOn ? null : q.demo != null ? 3 : askToday(env, cfg, now), // Ask: questions today (a KV read, no Analytics read)
    // The settings store, read once now: the collector keeps its last copy through an outage, but the
    // owner should know. (The collector itself reads it about once every 5 minutes per location.)
    q.demo != null ? (q.fail ? false : true) : !env.SETTINGS ? false : env.SETTINGS.get("config").then(() => true, () => false),
  ]);
  const by = Object.fromEntries(sites.map((s) => [s, { site: s, last: null, testLast: null, mineLast: null, mineToday: 0, views: 0 }]));
  for (const r of seenRows || []) {
    const s = by[r.site]; if (!s) continue;
    const at = sqlIso(r.last);
    if (r.test === "me") { if (!s.mineLast || at > s.mineLast) s.mineLast = at; s.mineToday += Math.round(+r.today || 0); }
    else if (r.test) { if (!s.testLast || at > s.testLast) s.testLast = at; }
    else { s.views += Math.round(+r.views || 0); if (!s.last || at > s.last) s.last = at; }
  }
  const rr = readRows && readRows[0];
  const base = about(q.demo != null ? { ...env, AI: true } : { ...env }, { ...cfg, sites, name, ask: askOn }, gate, version);
  return [200, {
    ...base,
    at: now.toISOString(),
    demo: q.demo != null ? sites.length : null,
    data: seenRows !== null,
    seen: seenRows === null ? null : sites.map((s) => by[s]),
    reads: rr ? { today: Math.round(+rr.today || 0), hour: Math.round(+rr.hour || 0), limit: READ_LIMIT } : null,
    cost: q.demo != null ? 0 : sites.length ? 2 : 1,
    ask: askOn ? { today: asked, cap: cfg.askCap || ASK_CAP } : null,
    searchLimit: SEARCH_LIMIT,
    store,
  }];
}
