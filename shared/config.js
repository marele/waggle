// Settings → a checked config object. Used by both Workers (KV first, waggle.config.json as the
// seed), by setup and by the console's Settings screen, so every door applies the same rules.
import { bareHost, neverCount, siteFor, validTz } from "./clean.js";

import { funnelList } from "./funnel-config.js";

export const MAX_SITES = 100;
export const ASK_CAP = 100; // Ask: questions a day, unless the settings say otherwise (1–1000)
// A hostname in its ASCII form; internationalised TLDs are punycode too (xn--p1ai).
export const validSite = (h) => /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(h);

// Enforce collector eligibility on addition only. Existing entries must stay removable.
export const countableSite = (site) => validSite(site) && !neverCount(site) && siteFor(site, [site]) === site;

// "https://www.Example.com/blog?x" → "example.com"; "bücher.de" → "xn--bcher-kva.de" (the form browsers
// send and Cloudflare lists zones in). Anything URL can't read as a host is left as typed, to be refused.
const ascii = (h) => { if (!h || /^[\x00-\x7f]*$/.test(h)) return h; try { return new URL("http://" + h).hostname; } catch { return h; } };
export function siteAddress(s) {
  const host = ascii(String(s || "").trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[/?#:].*$/, ""));
  const site = bareHost(host);
  const origin = host.toLowerCase().replace(/\.$/, "") === "www." + site ? "www." + site : undefined;
  return { site, origin };
}
export const cleanSite = (s) => siteAddress(s).site;

export function loadConfig(raw) {
  const c = raw && typeof raw === "object" ? raw : {};
  const addresses = (Array.isArray(c.sites) ? c.sites : []).map(siteAddress);
  const sites = [...new Set(addresses.map((a) => a.site).filter(validSite))].slice(0, MAX_SITES);
  const timezone = validTz(c.timezone) ? c.timezone : "UTC";
  const name = typeof c.name === "string" ? c.name.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 40).trimEnd() : "";
  // The address a site is really served from, when it isn't the bare host (www.example.com), so the
  // “Ignored” link opens the origin whose storage the snippet reads.
  const origins = {};
  for (const { site, origin } of addresses) if (origin && sites.includes(site)) origins[site] = origin;
  for (const [k, v] of Object.entries(c.origins && typeof c.origins === "object" ? c.origins : {}))
    if (sites.includes(k) && v === "www." + k) origins[k] = v;
  const leaveMeOut = c.leaveMeOut !== false; // your own visits, by network (shared/me.js); on unless switched off
  const ask = c.ask === true; // Ask AI: off unless switched on in Settings
  const askCap = Number.isInteger(c.askCap) && c.askCap >= 1 && c.askCap <= 1000 ? c.askCap : ASK_CAP;
  return { sites, timezone, name, origins, leaveMeOut, ask, askCap, mcp: c.mcp === true, searchConsole: c.searchConsole === true, funnels: funnelList(c.funnels, sites) };
}
