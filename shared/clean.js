// Pure helpers shared by the collector and the tests: bots, device, browser, paths, hosts, days.

// Crawlers, uptime checkers, link previews, AI fetchers, headless browsers and HTTP libraries.
// Patterns in the spirit of the MIT `isbot` list, kept short enough to read.
export const BOT = new RegExp(
  [
    // Bot names only, never app names: in-app browsers (LinkedInApp, DuckDuckGo, Slack) are real people.
    "(?<!cu)bot\\b", "bot/", "-bot", "_bot", "crawl", "spider", "slurp", "scrape", "headless", "lighthouse", "pagespeed",
    "gtmetrix", "pingdom", "uptime", "monitor", "statuscake", "checkly", "preview", "embedly",
    "facebookexternalhit", "whatsapp/", "skypeuripreview", "vkshare", "w3c_validator", "feedfetcher", "feedly",
    "curl", "wget", "python", "httpclient", "http-client", "okhttp", "go-http", "java/", "libwww", "axios",
    "node-fetch", "undici", "scrapy", "phantom", "puppeteer", "playwright", "selenium",
    "chatgpt-user", "claude-web", "claude-user", "anthropic-ai", "perplexity-user", "cohere-ai", "bytespider",
    "ccbot", "petalbot", "semrush", "ahrefs", "mj12", "dotbot",
  ].join("|"),
  "i",
);

export const isBot = (ua) => !ua || ua.length < 20 || BOT.test(ua);

// iPadOS Safari asks for desktop sites with a Mac user agent; the snippet adds a touch hint (a Mac
// has no touch screen), so those count as tablets. Android tablets drop "Mobile" from the UA.
export const device = (ua, touch = false) => (/ipad|tablet|playbook|silk/i.test(ua) || (touch && /macintosh/i.test(ua)) || (/android/i.test(ua) && !/mobi/i.test(ua)) ? "tablet"
  : /mobi|iphone|ipod|android/i.test(ua) ? "mobile" : "desktop");

// Edge on iOS (EdgiOS) and Android (EdgA) included.
export const browser = (ua) =>
  /edg(e|a|ios)?\//i.test(ua) ? "Edge"
  : /opr\/|opera/i.test(ua) ? "Opera"
  : /firefox|fxios/i.test(ua) ? "Firefox"
  : /samsungbrowser/i.test(ua) ? "Samsung"
  : /chrome|crios/i.test(ua) ? "Chrome"
  : /safari/i.test(ua) ? "Safari"
  : "Other";

// A path segment is collapsed to * only on a real token signal; names stay whatever their case,
// script or length (/wiki/History_of_the_United_States, /allgemeine-geschaeftsbedingungen, Cyrillic,
// CJK, /posts/2026-11-30-What-We-Learned.html). Each segment is percent-decoded before it's judged.
// Heuristic by nature: a site sends a route template (/invite/:code) for anything it can't guess
// (data-waggle-path or window.waggle.path, PRIVACY.md).
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
// Runs of letters vs digits: "a8Kz2Q" has 5 changes, "iPhone15" 1, "2026" 0.
const runs = (s) => { let n = 0; for (let i = 1; i < s.length; i++) if (/\d/.test(s[i]) !== /\d/.test(s[i - 1])) n++; return n; };
const caseFlips = (s) => { let n = 0; for (let i = 1; i < s.length; i++) { const a = s[i - 1], b = s[i]; if (/[a-z]/.test(a) && /[A-Z]/.test(b) || /[A-Z]/.test(a) && /[a-z]/.test(b)) n++; } return n; };
// One run of characters with no separator: is it a token?
function tokenPart(p) {
  if (UUID.test(p)) return true;
  if (/^[0-9a-f]{16,}$/i.test(p)) return true; // hashes and hex ids
  if (/\d{8,}/.test(p)) return true; // long numbers inside a name (order-12345678-confirm); case-1234567-notes stays
  if (!/^[A-Za-z0-9]{6,}$/.test(p)) return false; // anything else (words in any script, short parts) is a name
  const digit = /\d/.test(p), lower = /[a-z]/.test(p), upper = /[A-Z]/.test(p);
  // Capitalised words around numbers (Chapter12Section3, Part2Intro) are a name, not a token.
  if (digit && p.split(/\d+/).filter(Boolean).every((w) => /^(?:[A-Z][a-z]{2,})+$/.test(w))) return false;
  if (digit && lower && upper && runs(p) >= 2) return true; // a8Kz2Q, eyJhbGci…: mixed case with digits inside
  if (digit && (lower || upper) && runs(p) >= 3) return true; // x7k2p9, abc123def456: letters and digits interleaved
  if (!digit && lower && upper && p.length >= 12 && caseFlips(p) / p.length >= 0.5) return true; // QwErTyUiOp…: case noise, not CamelCase
  return false;
}
export function idLike(seg) {
  const raw = String(seg || ""), d = decode(raw);
  if (!d) return false;
  const broken = raw.includes("%") && d === raw; // a valid escape always changes the string, so this one failed to decode
  if (broken && /%40/i.test(raw)) return true; // an encoded @ that can't be read: treated as an address
  if (d.lastIndexOf("@") > 0) return true; // email addresses in invite or unsubscribe links; /@handle and /@scope/pkg are names
  if (d[0] === "@" && (broken || !/^@[A-Za-z0-9][A-Za-z0-9._-]*$/.test(d))) return true; // only a clean handle or scope keeps its @
  const t = d.replace(/^@/, ""); // a leading @ is judged by what follows it: /@a8Kz2Q is still a token
  if (UUID.test(t)) return true;
  if (/^\+?\d{7,}$/.test(t)) return true; // a long number on its own (order ids, phone numbers); /2026 and /12345 stay
  // A long lowercase run with digits and no separator (/invite/abcdefghijklmnop123456aa): a code, not a slug.
  if (/^[a-z0-9]{20,}$/.test(t) && (t.match(/\d/g) || []).length >= 4) return true;
  // JWT-like: two or three dotted base64url parts, each long (index.html and v1.2.3 stay)
  if (/^[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(\.[A-Za-z0-9_-]{6,})?$/.test(t) && /\d/.test(t) && /[A-Z]/.test(t) && /[a-z]/.test(t)) return true;
  return t.split(/[-_.~+,;=:]/).some(tokenPart);
}

export function cleanPath(p) {
  let s = String(p || "/").split(/[?#]/)[0]
    .replace(/%E2%80%(?:8E|8F|A[A-E])|%E2%81%A[6-9]|%D8%9C/gi, "") // text-direction controls, percent-encoded
    .replace(/[\s\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, "").slice(0, 300); // no whitespace or control characters

  if (!s.startsWith("/")) s = "/" + s;
  // A kept handle or scope is stored as it reads (@babel, not %40babel), so both spellings are one page.
  s = s.split("/").map((seg) => (idLike(seg) ? "*" : decode(seg)[0] === "@" ? decode(seg) : seg)).join("/");
  return s.slice(0, 200) || "/";
}

export function bareHost(host) {
  const h = String(host || "").toLowerCase().trim().replace(/\.$/, "");
  return h.endsWith(".pages.dev") ? h : h.replace(/^www\./, "");
}

// A referrer is stored only as a hostname (example.com, news.ycombinator.com); anything else, "".
// The snippet sends a hostname; an older or hand-made beacon may send a URL, which is reduced first.
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
export function cleanRef(r) {
  let s = String(r || "").trim().slice(0, 2048);
  if (!s) return "";
  if (s.includes("/")) { try { s = new URL(s).hostname; } catch { return ""; } }
  s = bareHost(s);
  return HOSTNAME.test(s) ? s : "";
}

// A beacon's source and visit flag. utm_source wins when present: a tagged link names the campaign,
// even when the click came from the site itself, and it's a visit. Otherwise a referrer on the same
// configured site (or the snippet's same-site hint) is a move within the site: no source, not a visit.
// Reloads and back/forward moves are page views, never visits.
const NAV = new Set(["navigate", "reload", "back_forward", "prerender", "spa"]);
export function beacon(d, sites, site) {
  let ref = "";
  try { ref = cleanRef(d.r); } catch {}
  const utm = String(d.u || "").toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 64);
  const own = !!ref && siteFor(ref, sites) === site;
  const nav = NAV.has(d.n) ? d.n : "navigate";
  const visit = (utm || !own) && (nav === "navigate" || nav === "prerender") ? "1" : "0";
  return { ref: own ? "" : ref, utm, visit, nav };
}

// The configured site this hostname belongs to (exact or a subdomain of it), or "".
export function siteFor(host, sites) {
  const h = bareHost(host);
  if (!h) return "";
  // Pages projects count on their production host only, even if a preview is itself configured.
  if (h.endsWith(".pages.dev")) return /^[^.]+\.pages\.dev$/.test(h) && sites.includes(h) ? h : "";
  let best = ""; // the longest configured match wins: blog.example.com before example.com
  for (const s of sites) if ((h === s || h.endsWith("." + s)) && s.length > best.length) best = s;
  return best;
}

// Hosts that never count: local, private, previews and Waggle's own Workers.
export function neverCount(host) {
  const h = bareHost(host);
  return (
    !h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")
    || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":")
    || /(^|\.)waggle[a-z0-9-]*\.[a-z0-9-]+\.workers\.dev$/.test(h)
  );
}

const FORMATTERS = new Map(); // per isolate, bounded by timezone
const DATE = ["en-CA", {}];
const ZONE = ["en-US", {}];
const WALL = ["en-US", { hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }];
function formatter(tz, preset) {
  let byOptions = FORMATTERS.get(tz);
  if (!byOptions) {
    if (FORMATTERS.size >= 8) FORMATTERS.delete(FORMATTERS.keys().next().value);
    FORMATTERS.set(tz, byOptions = new Map());
  }
  if (!byOptions.has(preset)) {
    const [locale, options] = preset;
    byOptions.set(preset, new Intl.DateTimeFormat(locale, { ...options, timeZone: tz }));
  }
  return byOptions.get(preset);
}

// The calendar day (YYYY-MM-DD) and the UTC instant it starts at, in the owner's timezone.
export const dayOf = (t, tz) => formatter(tz, DATE).format(t);

function offsetMs(t, tz) {
  const parts = Object.fromEntries(
    formatter(tz, WALL)
      .formatToParts(t).map((x) => [x.type, x.value]),
  );
  const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUTC - Math.floor(t.getTime() / 1000) * 1000;
}

// The instant a given local date shows a given clock time (h, m, s) in tz, with one explicit rule for
// the two DST cases (the same as Temporal's "compatible"):
//   · a time the clock skips (New York 02:30 on the spring-forward day) moves forward by the gap: 03:30;
//   · a time the clock shows twice (01:30 on the fall-back day) is the first of the two.
export function atLocal(date, h, m, s, tz) {
  const [y, mo, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, m, s);
  // Look a full day either side: in UTC+13, wall minus 12 hours can already be past the jump.
  const before = offsetMs(new Date(wall - 864e5), tz), after = offsetMs(new Date(wall + 864e5), tz);
  if (before === after) return new Date(wall - before);
  const shows = (t) => t + offsetMs(new Date(t), tz) === wall;
  const ok = [wall - before, wall - after].filter(shows);
  if (ok.length) return new Date(Math.min(...ok));
  return new Date(wall - before); // skipped: read with the offset in force before the jump, i.e. moved forward by the gap
}

export function startOfDay(t, tz) {
  return startOfDate(dayOf(t, tz), tz);
}

// The first instant of calendar date "YYYY-MM-DD" in tz (works far from UTC and on days that skip midnight).
export function startOfDate(date, tz) {
  const [y, m, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  // Two passes settle DST days, where the offset at midnight differs from the offset now.
  let s = guess - offsetMs(new Date(guess), tz);
  s = guess - offsetMs(new Date(s), tz);
  // Days that skip midnight (DST at 00:00, e.g. America/Santiago): the guess lands on the previous
  // date, so step forward to the first instant that carries the target date.
  const want = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  for (let i = 0; i < 4 && dayOf(new Date(s), tz) < want; i++) s += 3600e3;
  return new Date(s);
}

// A timezone must be an IANA name (Area/City or UTC): the same rule the SQL side uses, so day
// boundaries in JS and SQL always agree. Offsets like "+05:30" are refused.
export const TZ_NAME = /^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+){0,2}$/;
export function validTz(tz) {
  if (!TZ_NAME.test(String(tz || ""))) return false;
  try { formatter(tz, ZONE); return true; } catch { return false; }
}
