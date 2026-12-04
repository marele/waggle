// Waggle collector: the only public part. It can write page views and events; it holds no
// read access to the data. One beacon per page view from the snippet (/w.js, a static file).
//
// Stored per view: site, path, referrer host, country, device, browser, a visit flag and a daily
// people hash. No IP, no cookie, no ID. The hash = SHA-256(random daily salt | IP | user agent | site),
// cut to 96 bits. The salt lives in KV for about 49 hours and is then gone, so hashes can't be
// recomputed or linked across days or sites.
import { COLLECTOR_TTL, getSettings } from "../../shared/settings.js";
import { isMine } from "../../shared/me.js";
import { bareHost, beacon, browser, cleanPath, dayOf, device, isBot, neverCount, siteFor } from "../../shared/clean.js";
import { eventFields, eventKeyMatches } from "../../shared/events.js";
import { row } from "../../shared/schema.js";
import { flooded } from "../../shared/flood.js";
import { ensureSalts, person } from "../../shared/salt.js";

import { readCapped } from "../../shared/body.js";

const MAX_BODY = 4096;

const none = (status = 204, origin) =>
  new Response(null, { status, headers: origin ? { "access-control-allow-origin": origin, vary: "origin" } : {} });

export function collector(seed) {
  return {
    async scheduled(_e, env) {
      const cfg = await getSettings(env, seed, { fresh: true });
      await ensureSalts(env, cfg.timezone);
    },

    async fetch(req, env, ctx) {
      const now = new Date(); // arrival time: the day is fixed before any KV read can push it past midnight
      const url = new URL(req.url);
      if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: { "content-type": "text/plain" } });
      const server = url.pathname === "/e";
      if (!server && url.pathname !== "/v") return new Response(null, { status: 404 });
      if (req.method !== "POST") return new Response(null, { status: 405 });

      // No key set up and a wrong key answer alike: nobody learns whether server events are switched on.
      if (server && !await eventKeyMatches(env.EVENT_WRITE_KEY, req.headers.get("authorization"))) return none(401);
      const ua = req.headers.get("user-agent") || "";
      const origin = req.headers.get("origin") || "";
      if (+(req.headers.get("content-length") || 0) > MAX_BODY) return none(413);
      let d;
      try {
        const body = await readCapped(req, MAX_BODY);
        if (body === null) return none(413);
        d = JSON.parse(body);
      } catch { return none(400); }
      if (!d || typeof d !== "object" || Array.isArray(d)) return none(400);

      // Site check: the page's host and the browser's Origin must both be a configured site.
      let oh = "";
      try { oh = bareHost(new URL(origin).hostname); } catch {}
      const inputHost = server ? d.site : d.h;
      const host = typeof inputHost === "string" ? bareHost(inputHost) : "";
      if (!host || neverCount(host) || (!server && (oh !== host || isBot(ua)))) return none(server ? 400 : 204);
      const cfg = await getSettings(env, seed, { ttl: COLLECTOR_TTL }); // one KV read per isolate per 5 minutes; an outage keeps the last good copy
      const site = siteFor(host, cfg.sites);
      // `npm run verify` sends a probe: it passes every check above and is then answered, never stored, so
      // a site's owner can tell “the collector accepts this site's beacons” apart from “the script loads”.
      if (!server && d.event === undefined && d.probe === 1) return new Response(null, { status: 204, headers: { "x-waggle-probe": site ? "ok" : "not-a-site" } });
      if (!site) return none(server ? 400 : 204);
      const event = server || d.event !== undefined ? eventFields(d, { server, timezone: cfg.timezone, now }) : undefined;
      if (event === null) return none(400, server ? undefined : origin);
      // Flood net (shared/flood.js): one network on one configured site, far above any person, so real
      // views are never dropped. Rejected requests still count as Worker requests (README, Limits).
      const ip = req.headers.get("cf-connecting-ip") || "";
      if (await flooded(env, ip, site, server)) return none(429, server ? undefined : origin);

      // The owner's own network: stored, marked "me", never counted (the waiting screen can say it arrived).
      let me = false;
      if (!server && cfg.leaveMeOut) { try { me = await isMine(env, ip); } catch {} }
      if (me) {
        if (!event) env.HITS.writeDataPoint(row({ site, test: "me" }));
        return none(204, server ? undefined : origin);
      }
      const p = server ? d.path : d.p;
      const day = dayOf(now, cfg.timezone);
      if (event?.cohort || server) {
        const fields = event.cohort ? {} : { path: typeof p === "string" ? cleanPath(p) : "", day, received: +now };
        env.HITS.writeDataPoint(row({ site, ...fields, ...event }));
        return none(204, server ? undefined : origin);
      }
      let who = "";
      try { who = await person(env, ip, ua, site, day); } catch {} // a KV hiccup never loses the view

      const { ref, utm, visit, nav } = beacon({ ...d, r: typeof d.r === "string" ? d.r : "", u: typeof d.u === "string" ? d.u : "" }, cfg.sites, site);
      env.HITS.writeDataPoint(row({
        ...event,
        site,
        received: +now,
        path: cleanPath(typeof p === "string" ? p : "/"),
        ref,
        country: req.cf?.country || "",
        device: device(ua, d.m === 1),
        browser: browser(ua),
        visit: event ? "" : visit,
        person: who,
        nav,
        utm,
        day,
      }));
      return none(204, origin);
    },
  };
}
