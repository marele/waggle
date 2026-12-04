import { logo } from "./logo.js";
// Waggle console: private. Cloudflare Access in front, checked again here (access.js).
// Stats reads go through the Analytics SQL binding. Optional account metadata uses a Worker secret.
import seed from "../../waggle.config.json"; // the first settings; Settings (KV) win once saved
import { getSettings } from "../../shared/settings.js";
import { forgetOthers, isRelay, myNetworks, rememberMe } from "../../shared/me.js";
import { health, settingsGet, settingsPost } from "./settings.js";
import { cleanPath, siteFor } from "../../shared/clean.js";
import { row } from "../../shared/schema.js";
import { checkAccess } from "./access.js";
import { view } from "./view.js";
import { ask } from "./ask.js";
import { mcp } from "./mcp.js";
import { postBody } from "./body.js";
import { deployMarks } from "./cloudflare.js";
import { search } from "./search.js";
import { notesRoute } from "./notes.js";
import { usage } from "./usage.js";
import PAGE from "../client/index.html";
import APP from "../client/app.js.txt"; // the page script, served as text (a .js import would be bundled as code)
import ASK from "../client/ask.js.txt";
import FUNNEL_VIEWS from "../client/funnel-views.js.txt";
import FUNNEL_MATH from "../client/funnel-math.js.txt";
import CSS from "../client/app.css.txt"; // text, not an esbuild CSS bundle
import FONT from "../client/inter.woff2";
import { lockedPage } from "./locked.js";
import FLAGS from "./flags.js"; // flag-icons (MIT), ISO alpha-2 → SVG
import WORLD from "../client/world.json"; // dot map of the world (world-atlas ISC, from Natural Earth; THIRD-PARTY-NOTICES.md)

export { McpReadBudget } from "./mcp-budget.js";

const VERSION = "0.3.0";
let BOOTED = false;
const WORLD_JSON = JSON.stringify(WORLD);

const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "img-src 'self' data:",
  "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join("; ");

function secure(res, { cache = "private, no-store" } = {}) {
  const h = new Headers(res.headers);
  h.set("content-security-policy", CSP);
  h.set("x-content-type-options", "nosniff");
  h.set("referrer-policy", "no-referrer");
  h.set("x-frame-options", "DENY");
  h.set("cross-origin-opener-policy", "same-origin");
  h.set("x-robots-tag", "noindex, nofollow");
  h.set("cache-control", cache);
  return new Response(res.body, { status: res.status, headers: h });
}

const json = (data, status = 200) => secure(new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } }));

// Public files: the open-source page code, its stylesheet and the font. No data in any of them.
const PUBLIC = {
  "/ask.js": [ASK, "text/javascript; charset=utf-8"],
  "/funnel-views.js": [FUNNEL_VIEWS, "text/javascript; charset=utf-8"],
  "/funnel-math.js": [FUNNEL_MATH, "text/javascript; charset=utf-8"],
  "/app.js": [APP, "text/javascript; charset=utf-8"],
  "/app.css": [CSS, "text/css; charset=utf-8"],
  "/inter.woff2": [FONT, "font/woff2"],
};

// A strong ETag per public file, computed once per isolate (FNV-1a over its bytes), so a revalidation
// is a 304 with no body, and any change to a file (an update) is a new tag.
const TAGS = new Map();
function etag(path, body) {
  let t = TAGS.get(path);
  if (!t) {
    const b = typeof body === "string" ? new TextEncoder().encode(body) : new Uint8Array(body);
    let h = 0x811c9dc5; for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193); }
    t = `"${VERSION}-${(h >>> 0).toString(36)}-${b.length.toString(36)}"`; TAGS.set(path, t);
  }
  return t;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const pub = PUBLIC[url.pathname];
    if (pub && req.method === "GET") {
      // Always revalidated (an update never sticks), and a revalidation costs a 304, not the file.
      const tag = etag(url.pathname, pub[0]);
      if ((req.headers.get("if-none-match") || "").split(/\s*,\s*/).includes(tag)) return secure(new Response(null, { status: 304, headers: { etag: tag } }), { cache: "no-cache" });
      return secure(new Response(pub[0], { headers: { "content-type": pub[1], etag: tag } }), { cache: "no-cache" });
    }
    if (url.pathname === "/world.json" && req.method === "GET") return secure(new Response(WORLD_JSON, { headers: { "content-type": "application/json" } }), { cache: "public, max-age=86400" });
    const fl = url.pathname.match(/^\/flag\/([a-z]{2})\.svg$/);
    if (fl && req.method === "GET") {
      // Unknown codes get an empty flag, never a broken image.
      const svg = FLAGS[fl[1]] || '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"/>';
      return secure(new Response(svg, { headers: { "content-type": "image/svg+xml" } }), { cache: "public, max-age=604800" });
    }
    if (url.pathname === "/robots.txt") return secure(new Response("User-agent: *\nDisallow: /\n", { headers: { "content-type": "text/plain" } }));

    if (url.pathname === "/mcp") return secure(await mcp(req, env, ctx, seed, VERSION));

    const gate = await checkAccess(req, env, ctx);
    if (!gate.ok) {
      if (url.pathname.startsWith("/api/")) return json({ error: "locked", why: gate.why }, 403);
      return secure(new Response(lockedPage(gate.why), { status: 403, headers: { "content-type": "text/html; charset=utf-8" } }));
    }

    if (url.pathname === "/api/search") {
      let current = null;
      if (!url.searchParams.has("demo") && env.SETTINGS) {
        try {
          const saved = await getSettings(env, seed, { fresh: true, strict: true });
          if (saved.stored) current = saved;
        } catch {}
      }
      if (req.method !== "GET") return json({ error: "method" }, 405);
      const [status, data] = await search(url, env, current);
      return json(data, status);
    }

    const CFG = await getSettings(env, seed);
    // Opening the console marks this network as yours (keyed hash, 7 days), so your own visits are left out.
    // Never through a shared relay (iCloud Private Relay, WARP): that would leave out strangers on it too.
    if (url.pathname === "/" && req.method === "GET" && CFG.leaveMeOut && !CFG.unavailable && !url.searchParams.has("demo") && !isRelay(req.cf && req.cf.asn)) ctx.waitUntil(rememberMe(env, req.headers.get("cf-connecting-ip")).catch((e) => console.log("own-visits write failed", String(e && e.message || e).slice(0, 120))));
    // Analytics Engine makes the dataset's table with its first write, and reads fail until then. On a
    // brand-new account that first write would otherwise wait for a real visit (or the test visit on a
    // screen the failed read hides), so the console writes one marker per isolate: an event row, which
    // no count, board or Health line includes.
    if (url.pathname === "/" && req.method === "GET" && !BOOTED) { try { env.HITS.writeDataPoint({ ...row({ event: "boot" }), indexes: ["boot"] }); BOOTED = true; } catch {} } // a failed write is tried again on the next open
    if (url.pathname === "/" && req.method === "GET") return secure(new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } }));

    const lg = url.pathname.match(/^\/logo\/([^/]+)$/);
    if (lg && req.method === "GET") {
      let site = ""; try { site = decodeURIComponent(lg[1]); } catch {}
      if (!(CFG.sites || []).includes(site)) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } }); // configured sites only
      return logo(site, ctx);
    }

    if (url.pathname === "/api/view" && req.method === "GET") {
      // Demo data is generated page view by page view: far past the Free plan's 10 ms of CPU a request,
      // so it runs only in the local preview (npm run preview) and the screenshot suite.
      if (url.searchParams.has("demo")) return json({ error: "demo", why: "The demo runs on your machine: npm run preview." }, 404);
      const [status, body] = await view(url, env, CFG, VERSION);
      const cc = req.cf && req.cf.country; if (body && /^[A-Z]{2}$/.test(cc || "") && cc !== "XX" && cc !== "T1") body.here = cc; // the viewer's own country, for the empty map
      return json(body, status);
    }

    if (url.pathname === "/api/settings" && req.method === "GET") { const [st, b] = settingsGet(url, env, CFG, gate, VERSION); return json(b, st); }
    if (url.pathname === "/api/settings" && req.method === "POST") {
      const { body, error } = await postBody(req, url.origin, 16384); // one change, including up to ten funnel steps
      if (error) return json(error[1], error[0]);
      const [st, b] = await settingsPost(url, body, env, gate, VERSION, seed, isRelay(req.cf && req.cf.asn) ? "" : req.headers.get("cf-connecting-ip"));
      return json(b, st);
    }
    // Ask AI (off by default): the page's own numbers + a short lookup → Workers AI in this account.
    if (url.pathname === "/api/ask" && req.method === "POST") {
      const { body, error } = await postBody(req, url.origin, 32768); // question + on-screen numbers (≤16k) + 6 turns
      if (error) return json(error[1], error[0]);
      // The switch is read fresh from KV (not the 60 s copy), so Off holds on every edge at once; a KV
      // error counts as Off. (KV's own edge cache can still lag a write by up to about a minute.)
      let cur = null;
      if (!url.searchParams.has("demo")) { try { cur = await getSettings(env, seed, { fresh: true, strict: true }); } catch {} }
      const [st, b] = await ask(url, body, env, cur || (url.searchParams.has("demo") ? CFG : { ...CFG, ask: false }));
      return json(b, st);
    }
    // Settings → Your own visits: the networks on the list (short ids only), and “forget the others”.
    if (url.pathname === "/api/me" && req.method === "GET") {
      if (url.searchParams.has("demo")) return json({ nets: [{ id: "3fa9c1", until: new Date(Date.now() + 6 * 864e5).toISOString(), here: true }, { id: "b07e42", until: new Date(Date.now() + 2 * 864e5).toISOString(), here: false }], here: "3fa9c1", relay: false });
      try { return json({ ...(await myNetworks(env, req.headers.get("cf-connecting-ip"))), relay: isRelay(req.cf && req.cf.asn) }); } catch { return json({ error: "store" }, 503); }
    }
    if (url.pathname === "/api/me" && req.method === "POST") {
      if (req.headers.get("origin") !== url.origin) return json({ error: "origin" }, 403);
      if (url.searchParams.has("demo")) return json({ error: "demo" }, 400);
      try { await forgetOthers(env, req.headers.get("cf-connecting-ip")); return json({ ...(await myNetworks(env, req.headers.get("cf-connecting-ip"))), relay: isRelay(req.cf && req.cf.asn) }); } catch { return json({ error: "store" }, 503); }
    }
    // Chart notes: KV only (no Analytics reads); the demo gets generated notes and saves nothing.
    if (url.pathname === "/api/notes") { const [st, b] = await notesRoute(req, env, url); return json(b, st); }
    if (url.pathname === "/api/health" && req.method === "GET") { const [st, b] = await health(url, env, CFG, gate, VERSION); return json(b, st); }
    if (url.pathname === "/api/usage" && req.method === "GET") {
      if (url.searchParams.has("demo")) return json({ error: "demo" }, 404);
      return json(await usage(env));
    }
    if (url.pathname === "/api/deploys" && req.method === "GET") {
      if (url.searchParams.has("demo")) return json({ error: "demo" }, 404);
      const offset = Number(url.searchParams.get("offset") || 0);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 800) return json({ error: "offset" }, 400);
      return json(await deployMarks(env, CFG.sites, offset));
    }

    // Test visits are written here, by the signed-in console, and marked as tests. The public
    // collector never accepts a test flag, so nobody outside can fake or hide one.
    if (url.pathname === "/api/test" && req.method === "POST") {
      const { body, error } = await postBody(req, url.origin, 1024, { json: false }); // a hostname, nothing more
      if (error) return json(error[1], error[0]);
      let site = "";
      try { site = siteFor(String(body?.site || ""), CFG.sites); } catch {}
      if (!site) return json({ error: "site" }, 400);
      env.HITS.writeDataPoint(row({ site, path: cleanPath("/waggle-test"), device: "desktop", browser: "Other", visit: "1", nav: "navigate", test: "1" }));
      return json({ ok: true, site, at: new Date().toISOString() });
    }

    return json({ error: "not found" }, 404);
  },
};
