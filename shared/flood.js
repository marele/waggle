// The collector's flood net: a Workers Rate Limiting binding, counted per Cloudflare location, keyed
// by the visitor's IP + the CONFIGURED site the host resolved to (not the host the page posted, so
// subdomains and made-up hosts share one bucket). The key is never stored.
// There is deliberately no per-site or collector-wide cap: real people are never capped, only
// flood-level traffic from one network (README, Limits).
// → true when the view should be dropped. A binding that errors fails open (the view still counts)
// and logs one line with nothing about the visitor in it.
import { ipKey } from "./me.js";
// IPv6 by /64 (one network, as the own-visits check reads it); keyed server events have their own bucket.
export const floodKey = (ip, site, server = false) => `${server ? "e|" : ""}${ipKey(ip) || ip}|${site}`;

export async function flooded(env, ip, site, server = false) {
  if (!env.FLOOD) return false;
  try {
    const { success } = await env.FLOOD.limit({ key: floodKey(ip, site, server) });
    return !success;
  } catch {
    console.log("rate limit FLOOD unavailable; counting the view");
    return false;
  }
}
