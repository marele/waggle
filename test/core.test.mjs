import { test } from "node:test";
import assert from "node:assert/strict";
import { browser, cleanPath, device, idLike, isBot, neverCount, siteFor, startOfDay, dayOf } from "../shared/clean.js";
import { loadConfig } from "../shared/config.js";
import { row, COL } from "../shared/schema.js";
import { sqlFor, shapeRange } from "../console/src/query.js";
import { checkAccess, teamUrl } from "../console/src/access.js";

const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

test("bots are filtered, people in in-app browsers are not", () => {
  for (const ua of ["Googlebot/2.1 (+http://www.google.com/bot.html)", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)",
    "Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)", "curl/8.4.0", "python-requests/2.31", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0 Safari/537.36",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "", "short"])
    assert.equal(isBot(ua), true, ua);
  for (const ua of [SAFARI, CHROME, SAFARI + " LinkedInApp", SAFARI + " DuckDuckGo/7", "Mozilla/5.0 (Linux; Android 13; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36"])
    assert.equal(isBot(ua), false, ua);
});

test("device and browser", () => {
  assert.equal(device(SAFARI), "mobile");
  assert.equal(device(CHROME), "desktop");
  assert.equal(browser(SAFARI), "Safari");
  assert.equal(browser(CHROME), "Chrome");
  const IPAD_DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  assert.equal(device(IPAD_DESKTOP, true), "tablet"); assert.equal(device(IPAD_DESKTOP, false), "desktop");
  assert.equal(device("Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"), "tablet");
  assert.equal(device("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36"), "mobile");
  assert.equal(browser("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/131.0 Version/18.0 Mobile/15E148 Safari/604.1"), "Edge");
  assert.equal(browser("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 EdgA/131.0"), "Edge");
});

test("paths: slugs stay, IDs and tokens collapse", () => {
  assert.equal(cleanPath("/blog/how-we-built-a-stats-console-in-2026"), "/blog/how-we-built-a-stats-console-in-2026");
  assert.equal(cleanPath("/2026/12/02/hello"), "/2026/12/02/hello");
  assert.equal(cleanPath("/k/3f2a9c1be0d84a7f9e1c2b3a4d5e6f70"), "/k/*");
  assert.equal(cleanPath("/u/550e8400-e29b-41d4-a716-446655440000/edit"), "/u/*/edit");
  assert.equal(cleanPath("/reset/eyJhbGciOiJIUzI1NiJ9xYz12345"), "/reset/*");
  assert.equal(cleanPath("/orders/12345678"), "/orders/*");
  assert.equal(cleanPath("/p?q=secret#x"), "/p");
  assert.equal(cleanPath(""), "/");
  assert.equal(idLike("product_launch_checklist_v2"), false);
  assert.equal(cleanPath("/unsubscribe/jane%40example.com"), "/unsubscribe/*");
});

test("paths, table: real names of any case, script or length stay; real tokens collapse", () => {
  const keep = [
    "/wiki/History_of_the_United_States", "/docs/internationalization-guide", "/allgemeine-geschaeftsbedingungen",
    "/posts/2026-11-30-What-We-Learned.html", "/%D0%BE-%D0%BD%D0%B0%D1%81", "/о-нас", "/%E6%97%A5%E6%9C%AC%E8%AA%9E/%E3%83%9A%E3%83%BC%E3%82%B8",
    "/blog/the-quiet-art-of-counting-people-without-cookies", "/products/iPhone15", "/2026/12/02/hello", "/orders/12345", "/v1.2.3/index.html",
    "/HistoryOfTheUnitedStates", "/Über-uns", "/product_launch_checklist_v2", "/api/v2/users", "/COVID19-updates", "/invite/:code",
    "/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array", "/r/AskReddit/comments", "/sitemap.xml", "/feed.rss",
    "/posts/Chapter12Section3", "/docs/case-1234567-notes", "/Products/Wireless-Noise-Cancelling-Headphones", "/guides/Part2Intro",
    "/blog/abcdefghijklmnopqrstuvwxyz", "/release-notes-2026-11-30-v1234",
  ];
  for (const p of keep) assert.equal(cleanPath(p), p, p);
  const collapse = [
    ["/k/3f2a9c1be0d84a7f9e1c2b3a4d5e6f70", "/k/*"], ["/u/550e8400-e29b-41d4-a716-446655440000/edit", "/u/*/edit"],
    ["/u/550e8400e29b41d4a716446655440000", "/u/*"], ["/orders/12345678", "/orders/*"], ["/call/+40721234567", "/call/*"],
    ["/invite/a8Kz2Q", "/invite/*"], ["/i/x7k2p9", "/i/*"], ["/reset/eyJhbGciOiJIUzI1NiJ9xYz12345", "/reset/*"],
    ["/reset/QwErTyUiOpAsDfGhJkLzXcVbNm", "/reset/*"], ["/unsubscribe/jane%40example.com", "/unsubscribe/*"], ["/u/jane@example.com", "/u/*"],
    ["/auth/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c", "/auth/*"],
    ["/s/Ab3dE-f9GhIj_Kl2mN", "/s/*"], ["/order-12345678-confirm", "/*"], ["/x/abc123def456", "/x/*"], ["/%61%38%4B%7A%32%51", "/*"],
    ["/invite/abcdefghijklmnop123456aa", "/invite/*"], ["/c/k3j4h5g6f7d8s9a0qwer", "/c/*"], ["/orders/1234567", "/orders/*"], ["/x/Ab12Cd34", "/x/*"],
  ];
  for (const [p, want] of collapse) assert.equal(cleanPath(p), want, p);
});

test("sites and never-count hosts", () => {
  const sites = ["example.com", "blog.other.org"];
  assert.equal(siteFor("www.example.com", sites), "example.com");
  assert.equal(siteFor("shop.example.com", sites), "example.com");
  assert.equal(siteFor("badexample.com", sites), "");
  assert.equal(siteFor("other.org", sites), "");
  for (const h of ["localhost", "127.0.0.1", "app.localhost", "waggle-collector.acme.workers.dev", "waggle.acme.workers.dev"]) assert.equal(neverCount(h), true, h);
  for (const h of ["example.com", "my-app.acme.workers.dev"]) assert.equal(neverCount(h), false, h);
});

test("config is cleaned", () => {
  const c = loadConfig({ name: " Studio ", timezone: "Mars/Base", sites: ["https://www.Example.com/", "example.com", "nope", "a.b.co"] });
  assert.deepEqual(c.sites, ["example.com", "a.b.co"]);
  assert.equal(c.timezone, "UTC");
  assert.equal(c.name, "Studio");
});

test("day start in the owner's timezone, DST included", () => {
  const t = new Date("2026-12-02T08:00:00Z");
  assert.equal(startOfDay(t, "Europe/Athens").toISOString(), "2026-12-01T22:00:00.000Z");
  assert.equal(startOfDay(t, "America/Los_Angeles").toISOString(), "2026-12-02T08:00:00.000Z"); // exactly local midnight
  assert.equal(startOfDay(t, "Asia/Kolkata").toISOString(), "2026-12-01T18:30:00.000Z");
  assert.equal(startOfDay(new Date("2026-03-29T12:00:00Z"), "Europe/London").toISOString(), "2026-03-29T00:00:00.000Z"); // spring forward
  assert.equal(startOfDay(new Date("2026-11-01T18:00:00Z"), "America/New_York").toISOString(), "2026-11-01T04:00:00.000Z"); // fall back
  assert.equal(dayOf(t, "Pacific/Kiritimati"), "2026-12-02");
});

test("schema: fixed blob order, version stamped", () => {
  const r = row({ site: "example.com", path: "/", test: "1", day: "2026-12-02" });
  assert.equal(r.blobs.length, 16);
  assert.equal(r.blobs[COL.day - 1], "2026-12-02");
  assert.deepEqual(Object.entries(COL).slice(0, 14).map(([, i]) => i), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]); // never reordered
  assert.equal(r.blobs[COL.site - 1], "example.com");
  assert.equal(r.blobs[COL.test - 1], "1");
  assert.equal(r.blobs[COL.schema - 1], "3");
  assert.deepEqual(r.indexes, ["example.com"]);
});

test("query helper: no values inside the SQL text", () => {
  const q = sqlFor.daily(1, "Europe/London").query;
  assert.match(q, /\$wstart/);
  assert.doesNotMatch(q, /'\d{4}-/);
  assert.match(q, /events\.analyticsEngine\.waggle/);
});

// The real SQL API (unlike the mocks) refuses these; npm run sqlcheck runs every query against it.
test("SQL dialect: no shapes the Analytics SQL API refuses", async () => {
  const { sqlFor, usedParams } = await import("../console/src/query.js");
  const p = { r0: "google.com", p0: "/", p1: "/blog", fp: "/", fc: "US", fd: "mobile", fk: "visit", fr: "utm:x", fru: "x", since: "2026-12-01T00:00:00.000Z" };
  for (const [name, f] of Object.entries(sqlFor)) {
    const q = f(2, "Europe/Helsinki", p).query;
    // a time compared with a parameter inside CASE or OR: “type error”, unless written toDateTime($x)
    assert.doesNotMatch(q, /CASE WHEN timestamp [<>=]+ \$/, name);
    for (const part of q.split(/\bOR\b/).slice(1)) assert.doesNotMatch(part.split(/\)/)[0], /timestamp [<>=]+ \$/, name);
    // startsWith returns UInt8, which can't be ANDed with a boolean
    assert.doesNotMatch(q, /startsWith\([^)]*\)(?! = 1)/, name);
    assert.doesNotMatch(q, /_sample_interval|\bMAX\(|\bMIN\(|\bCAST\(/, name);
  }
  // toDateTime($x) takes "YYYY-MM-DD hh:mm:ss": bound in that form, other times as given
  const q = sqlFor.reads().query, b = usedParams(q, { start: "2026-12-02T00:00:00.000Z", end: "2026-12-02T10:00:00.000Z", day: "2026-12-02T00:00:00.000Z", hour: "2026-12-02T09:00:00.500Z" });
  assert.deepEqual(b, { start: "2026-12-02T00:00:00.000Z", end: "2026-12-02T10:00:00.000Z", day: "2026-12-02 00:00:00", hour: "2026-12-02 09:00:00" });
});

test("range view: tests kept apart, waiting sites listed, days added up", () => {
  const v = shapeRange([
    { site: "a.com", test: "", d: "2026-12-01", views: 6, visits: 2, people: 2, last: "2026-12-01 20:00:00" },
    { site: "a.com", test: "", d: "2026-12-02", views: 4, visits: 2, people: 1, last: "2026-12-02 08:00:00" },
    { site: "a.com", test: "1", d: "2026-12-02", views: 1, visits: 1, people: 0, last: "2026-12-02 08:01:00" },
    { site: "gone.com", test: "", d: "2026-12-02", views: 99, visits: 99, people: 99, last: null },
  ], [{ site: "a.com", test: "", d: "2026-11-30", views: 5, visits: 1, people: 1 }], ["a.com", "b.com"], ["2026-12-01", "2026-12-02"]);
  assert.deepEqual(v.total, { people: 3, visits: 4, views: 10 });
  assert.deepEqual(v.prevTotal, { people: 1, visits: 1, views: 5 });
  assert.equal(v.sites[0].site, "a.com");
  assert.equal(v.sites[0].tests, 1);
  assert.equal(v.sites[0].last, "2026-12-02T08:00:00.000Z");
  assert.equal(v.sites[1].views, 0);
  assert.deepEqual(v.series.map((d) => [d.d, d.views]), [["2026-12-01", 6], ["2026-12-02", 4]]);
  assert.equal(shapeRange([], null, ["a.com"], []).prevTotal, null);
});

// Access: sign real tokens with a throwaway key and serve its JWKS through a stubbed fetch.
const AX = { access: { aud: "aud123" } }; // what the runtime hands over when Access ran
async function rig() {
  const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", kp.publicKey)), kid: "k1", alg: "RS256" };
  const team = "https://acme.cloudflareaccess.com";
  globalThis.fetch = async (u) => (String(u) === team + "/cdn-cgi/access/certs" ? new Response(JSON.stringify({ keys: [jwk] })) : new Response("no", { status: 404 }));
  const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
  const sign = async (body, head = { alg: "RS256", kid: "k1" }) => {
    const data = b64(head) + "." + b64(body);
    const sig = Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(data))).toString("base64url");
    return data + "." + sig;
  };
  const env = { ACCESS_AUD: "aud123", ACCESS_TEAM: "acme" };
  const req = (tok) => new Request("https://waggle.acme.workers.dev/", { headers: tok ? { "cf-access-jwt-assertion": tok } : {} });
  return { sign, env, req, team };
}

test("access: a valid token opens, everything else stays locked", async () => {
  const { sign, env, req, team } = await rig();
  const exp = Math.floor(Date.now() / 1000) + 600;
  const good = { aud: ["aud123"], iss: team, exp, email: "me@example.com" };
  assert.deepEqual(await checkAccess(req(await sign(good)), env, AX), { ok: true, email: "me@example.com" });
  assert.equal((await checkAccess(req(""), env, AX)).why, "token");
  assert.equal((await checkAccess(req(await sign(good)), {}, AX)).why, "setup");
  assert.equal((await checkAccess(req(await sign({ ...good, aud: ["other"] })), env, AX)).why, "audience");
  assert.equal((await checkAccess(req(await sign({ ...good, iss: "https://evil.cloudflareaccess.com" })), env, AX)).why, "issuer");
  assert.equal((await checkAccess(req(await sign({ ...good, exp: 1 })), env, AX)).why, "expired");
  assert.equal((await checkAccess(req(await sign(good, { alg: "none", kid: "k1" })), env, AX)).why, "token");
  assert.equal((await checkAccess(req(await sign(good, { alg: "RS256", kid: "nope" })), env, AX)).why, "key");
  const t = await sign(good);
  const forged = t.slice(0, t.lastIndexOf(".") + 1) + Buffer.from("x".repeat(256)).toString("base64url");
  assert.equal((await checkAccess(req(forged), env, AX)).why, "signature");
  assert.equal((await checkAccess(req(await sign(good)), env, { access: { aud: "different" } })).why, "audience");
  assert.equal((await checkAccess(req(await sign(good)), env, {})).why, "access-off"); // valid token, but Access didn't run
  assert.equal(teamUrl("acme"), team);
  assert.equal(teamUrl("https://acme.cloudflareaccess.com/"), team);
});

test("codex round 1 fixes", async () => {
  // days that skip midnight start on the right date
  const s = startOfDay(new Date("2026-09-06T15:00:00Z"), "America/Santiago");
  assert.equal(dayOf(s, "America/Santiago"), "2026-09-06");
  // long alphabetic tokens collapse, long slugs don't
  assert.equal(cleanPath("/reset/QwErTyUiOpAsDfGhJkLzXcVbNm"), "/reset/*");
  assert.equal(cleanPath("/blog/the-quiet-art-of-counting-people-without-cookies"), "/blog/the-quiet-art-of-counting-people-without-cookies");
  // the longest configured site wins, in any order
  assert.equal(siteFor("blog.example.com", ["example.com", "blog.example.com"]), "blog.example.com");
  assert.equal(siteFor("shop.example.com", ["example.com", "blog.example.com"]), "example.com");
  // empty hashes never count as people
  assert.match(sqlFor.daily(1, "UTC").query, /CASE WHEN blob8 != ''/);
  // a JWT whose header decodes to null is refused, not thrown
  const { env, req } = await rig();
  const nul = Buffer.from("null").toString("base64url");
  assert.equal((await checkAccess(req(nul + "." + nul + ".x"), env, AX)).why, "token");
});

test("Live and hourly charts accept Unix seconds and milliseconds as numbers or strings", async () => {
  const { shapeHours, shapeVisits } = await import("../console/src/query.js");
  const start = new Date("2026-12-02T00:00:00Z");
  const now = new Date("2026-12-02T08:00:00Z");
  for (const t of [+now / 1000, String(+now / 1000), +now, String(+now)]) {
    assert.equal(shapeVisits([{ t, site: "a.com" }])[0][0], now.toISOString());
    assert.equal(shapeHours([{ b: t, views: 3 }], start, "UTC", now).hours[8].views, 3);
  }
});

test("slice 1b: hours, boards, latest", async () => {
  const { shapeHours, shapeBoards, shapeLatest } = await import("../console/src/query.js");
  // Kolkata (+5:30): UTC buckets land in the right local hour; hours to come are null.
  const now = new Date("2026-12-02T08:10:00Z"); // 13:40 local
  const start = startOfDay(now, "Asia/Kolkata");
  const h = shapeHours([
    { b: "2026-12-01 18:30:00", views: 2, visits: 1 }, // 00:00 local
    { b: "2026-12-02 07:45:00", views: 3, visits: 2 }, // 13:15 local
    { b: "2026-12-02 08:00:00", views: 1, visits: 1 }, // 13:30 local
    { b: "2026-12-01 18:15:00", views: 9, visits: 9 }, // yesterday: ignored
  ], start, "Asia/Kolkata", now);
  assert.equal(h.now, 13);
  assert.deepEqual(h.hours[0], { views: 2, visits: 1 });
  assert.deepEqual(h.hours[13], { views: 4, visits: 3 });
  assert.equal(h.hours[14], null);
  // clock change: an hour with data stays even when its label is later than "now"
  const fb = shapeHours([{ b: "2026-12-02 08:00:00", views: 1, visits: 1 }], start, "Asia/Kolkata", new Date("2026-12-02T07:00:00Z"));
  assert.deepEqual(fb.hours[13], { views: 1, visits: 1 });
  // Boards: three ranked results; unknown countries merge into one row.
  const b = shapeBoards(
    [{ site: "a.com", path: "/", views: 8 }, { site: "b.com", path: "/", views: 2 }, { site: "a.com", path: "/blog", views: 0 }],
    [{ src: "news.ycombinator.com", kind: "r", visits: 4 }, { src: "", kind: "", visits: 2 }, { src: "newsletter", kind: "u", visits: 2 }],
    [{ country: "US", visits: 6 }, { country: "", visits: 4 }],
    true);
  assert.deepEqual(b.pages.map((p) => [p.site, p.path, p.views]), [["a.com", "/", 8], ["b.com", "/", 2]]);
  assert.deepEqual(b.sources.map((s) => [s.key, s.visits]), [["news.ycombinator.com", 4], ["", 2], ["utm:newsletter", 2]]);
  assert.deepEqual(b.countries.map((c) => [c.key, c.visits]), [["US", 6], ["", 4]]);
  assert.equal(shapeBoards(null, [], null, false).pages, null); // a failed part stays null
  assert.equal(shapeLatest([{ t: "2026-12-02 08:00:00", site: "a.com", path: "/x", visit: "1" }])[0].t, "2026-12-02T08:00:00.000Z");
});

test("1b round 2: one window, configured sites only, bound as parameters", async () => {
  const { sqlFor, siteParams } = await import("../console/src/query.js");
  for (const name of ["daily", "hours", "pages", "sources", "countries", "latest"]) {
    const q = sqlFor[name](2, "UTC").query;
    assert.match(q, name === "daily" ? /timestamp >= \$wstart AND timestamp < \$wend/ : /timestamp >= \$start AND timestamp < \$end/, name);
    assert.match(q, /blob1 IN \(\$s0, \$s1\)/, name);
    assert.doesNotMatch(q, /example\.com/, name);
  }
  assert.match(sqlFor.daily(undefined, "UTC").query, /IN \(\$s0\)/); // never an empty IN ()
  const { tzLiteral } = await import("../console/src/query.js");
  assert.equal(tzLiteral("America/Argentina/Buenos_Aires"), "America/Argentina/Buenos_Aires");
  assert.equal(tzLiteral("UTC'); DROP"), "UTC"); // nothing odd ever reaches the SQL text
  assert.deepEqual(siteParams(["a.com", "b.com"]), { s0: "a.com", s1: "b.com" });
});

test("site icon links: apple-touch-icon and svg first, mask-icon never", async () => {
  const { iconLinks } = await import("../console/src/logo.js");
  const html = `<link rel="icon" href="/favicon-16.png" sizes="16x16"><link rel="mask-icon" href="/m.svg"><link rel="apple-touch-icon" href="/apple.png" sizes="180x180"><link rel="icon" href="javascript:alert(1)"><link rel="stylesheet" href="/a.css">`;
  const out = iconLinks(html, "https://example.com/");
  assert.equal(out[0], "https://example.com/apple.png");
  assert.ok(!out.some((u) => u.startsWith("javascript")));
  assert.ok(!out.some((u) => u.endsWith(".css")));
  assert.equal(out[out.length - 1], "https://example.com/m.svg");
});

test("visits filters: hostile values refused, values never in the SQL text", async () => {
  const { parseFilters, sqlFor } = await import("../console/src/query.js");
  const { filterParams } = await import("../shared/filters.js");
  const sites = ["example.com", "blog.example.com"];
  for (const bad of [{ fc: "US' OR 1=1" }, { fc: "us" }, { fd: "fridge" }, { fk: "all" }, { fk: "visit,view" }, { fp: "no-slash" }, { fs: "evil.com" }, { fr: "a b" }, { fr: "x'y" }, { fp: "/a\u0000" },
    { fc: "US,us" }, { fs: "example.com,evil.com" }, { fp: "/a," }, { fc: Array.from({ length: 21 }, (_, i) => "A" + String.fromCharCode(65 + i)).join(",") }])
    assert.equal(parseFilters(bad, sites), null, JSON.stringify(bad));
  const f = parseFilters({ fc: "US", fr: "utm:news", fp: "/pricing", fd: "mobile", fk: "visit", fs: "example.com" }, sites);
  assert.deepEqual(f, { fs: ["example.com"], fp: ["/pricing"], fr: ["utm:news"], fc: ["US"], fd: ["mobile"], fk: "visit" });
  const p = { ...filterParams(f), off: 50 };
  for (const name of ["visits", "visitsBy"]) {
    const text = sqlFor[name](1, "UTC", p).query;
    for (const v of ["US", "news", "/pricing", "mobile"]) assert.ok(!text.includes(`'${v}'`), `${name} has ${v} inline`);
    for (const ph of ["$fc0", "$fu0", "$fp0", "$fd0", "$until"]) assert.ok(text.includes(ph), `${name} misses ${ph}`);
  }
  assert.ok(sqlFor.visits(1, "UTC", { off: 99999 }).query.includes("OFFSET 5000"));
});

test("visits filters: lists are OR inside a key, AND across keys; commas inside a value survive", async () => {
  const { parseFilters, sqlFor, usedParams } = await import("../console/src/query.js");
  const { filterParams, joinF, splitF, paramLists } = await import("../shared/filters.js");
  const sites = ["example.com", "blog.example.com"];
  assert.deepEqual(splitF(joinF(["/a,b", "/50%,off", "/x"])), ["/a,b", "/50%,off", "/x"]);
  const f = parseFilters({ fs: "example.com,blog.example.com", fc: "US,XX,DE", fr: "google.com,utm:news,(direct)", fd: "mobile,unknown", fp: joinF(["/a,b", "/c"]) }, sites);
  assert.deepEqual(f.fp, ["/a,b", "/c"]);
  const p = filterParams(f);
  assert.deepEqual(p, { fp0: "/a,b", fp1: "/c", fc0: "US", fcx: 1, fc1: "DE", fr0: "google.com", fu0: "news", frd: 1, fd0: "mobile", fdu: 1 });
  assert.deepEqual(paramLists(p), { fp: ["/a,b", "/c"], fc: ["US", "DE", "XX"], fr: ["google.com", "utm:news", "(direct)"], fd: ["mobile", "unknown"], fk: "" });
  const text = sqlFor.visitsBy(2, "UTC", p).query.replace(/\s+/g, " ");
  assert.ok(text.includes("blob3 IN ($fp0, $fp1)") || /IN \(\$fp0, \$fp1\)/.test(text));
  assert.match(text, /\(blob\d+ IN \(\$fc0, \$fc1\) OR blob\d+ IN \('XX', 'T1', ''\)\)/);
  assert.match(text, /\(\(blob\d+ IN \(\$fr0\) AND blob\d+ = ''\) OR blob\d+ IN \(\$fu0\) OR \(blob\d+ = '' AND blob\d+ = ''\)\)/);
  assert.match(text, /\(blob\d+ IN \(\$fd0\) OR blob\d+ = ''\)/);
  // every value bound, no sentinel flag bound, and $fp1 never mistaken for $fp10
  const many = filterParams(parseFilters({ fp: Array.from({ length: 12 }, (_, i) => "/p" + i).join(",") }, sites));
  const bound = usedParams(sqlFor.visits(1, "UTC", many).query, { ...many, fcx: 1 });
  assert.equal(Object.keys(bound).length, 12); assert.ok(!("fcx" in bound));
  assert.deepEqual(parseFilters({ fc: "US,US" }, sites).fc, ["US"]); // duplicates fold
  assert.ok(parseFilters({ fc: Array.from({ length: 20 }, (_, i) => "A" + String.fromCharCode(65 + i)).join(",") }, sites));
});

test("visits filters: the demo filters with the same OR/AND rules, and vals leave their own key out", async () => {
  const { view } = await import("../console/src/view.js");
  const NOW = new Date("2026-12-02T15:30:00Z"), cfg = { sites: [], timezone: "UTC", name: "" };
  const get = async (s) => (await view(new URL("https://x/api/view?demo=7&r=7d&v=visits" + s), {}, cfg, "t", NOW))[1];
  const all = await get(""), one = await get("&fd=mobile"), two = await get("&fd=mobile%2Cdesktop");
  const views = (b) => b.visits.by.reduce((a, x) => a + x[3], 0);
  assert.ok(views(one) > 0 && views(two) > views(one) && views(two) <= views(all));
  const desk = await get("&fd=desktop"); assert.equal(views(two), views(one) + views(desk));
  const both = await get("&fd=mobile&fc=US"); assert.ok(views(both) < views(one));
  assert.ok(two.visits.rows.every((r) => ["mobile", "desktop"].includes(r[5])));
  const sites = [...new Set(all.visits.by.map((x) => x[0]))].slice(0, 2);
  const s2 = await get("&fs=" + encodeURIComponent(sites.join(",")));
  assert.deepEqual([...new Set(s2.visits.by.map((x) => x[0]))].sort(), [...sites].sort());
  const vals = await get("&fd=mobile&vals=fd");
  assert.ok(vals.vals.list.length >= 2, "a filter's own values ignore that filter");
  assert.equal((await get("&fd=fridge")).error, "filter");
});

test("visits count the same rows as the boards (window, real page views, sites, visit flag)", async () => {
  const { sqlFor } = await import("../console/src/query.js");
  const by = sqlFor.visitsBy(2, "UTC", { fc: "US" }).query, ct = sqlFor.countries(2, "UTC").query;
  const where = (q) => q.slice(q.indexOf("WHERE"), q.search(/GROUP BY|ORDER BY/)).replace(/\s+/g, " ");
  for (const part of where(ct).replace("WHERE ", "").split(" AND ")) assert.ok(where(by).includes(part.trim()), "missing " + part);
  assert.ok(by.includes(`SUM(CASE WHEN blob7 = '1' THEN 1 ELSE 0 END) AS visits`) && ct.includes(`SUM(CASE WHEN blob7 = '1' THEN 1 ELSE 0 END) AS visits`));
});

test("every placeholder is bound and nothing else, for every filter combination", async () => {
  const { sqlFor, usedParams } = await import("../console/src/query.js");
  const combos = [{}, { fc: "XX" }, { fc: "US" }, { fr: "(direct)" }, { fr: "utm:news", fru: "news" }, { fr: "google.com" }, { fd: "unknown" }, { fd: "mobile" }, { fk: "visit" }, { fk: "view" }, { fp: "/" },
    { fc: "XX", fr: "(direct)", fd: "unknown", fk: "visit", fp: "/a" }, { since: "2026-01-01T00:00:00Z" }];
  for (const name of ["visits", "visitsBy", "vals_fs", "vals_fp", "vals_fr", "vals_fc", "vals_fd", "vals_fk"]) for (const f of combos) {
    const p = { start: "a", end: "b", until: "c", off: 3, s0: "x", s1: "y", ...f };
    const text = sqlFor[name](2, "UTC", p).query, bound = usedParams(text, p);
    const holders = new Set((text.match(/\$[A-Za-z_][A-Za-z0-9_]*/g) || []).map((x) => x.slice(1)));
    assert.deepEqual(new Set(Object.keys(bound)), holders, `${name} ${JSON.stringify(f)}`);
  }
});

test("Cloudflare Pages counts only the configured production host", () => {
  const sites = ["project.pages.dev", "pages.dev", "branch.project.pages.dev"];
  assert.equal(siteFor("project.pages.dev", sites), "project.pages.dev");
  assert.equal(siteFor("other.pages.dev", sites), "");
  for (const host of ["4ef3ab12.project.pages.dev", "branch.project.pages.dev", "WWW.Project.Pages.Dev."]) {
    assert.equal(siteFor(host, sites), "", host);
  }
  assert.equal(siteFor("www.example.com", ["example.com"]), "example.com");
});

test("day and wall-clock formatters are reused per timezone and bounded", async (t) => {
  const { dayOf, startOfDate, validTz } = await import("../shared/clean.js?formatter-cache-test");
  const Original = Intl.DateTimeFormat;
  const calls = t.mock.method(Intl, "DateTimeFormat", Original);
  const zone = "Pacific/Marquesas", time = new Date("2026-12-02T03:30:00Z");
  const expected = new Original("en-CA", { timeZone: zone }).format(time);
  for (let i = 0; i < 10; i++) {
    assert.equal(dayOf(time, zone), expected);
    assert.equal(startOfDate(expected, zone).toISOString(), "2026-12-01T09:30:00.000Z");
    assert.equal(validTz(zone), true);
  }
  assert.equal(calls.mock.callCount(), 3);
  for (const tz of ["UTC", "Asia/Tokyo", "Africa/Lagos", "Europe/Rome", "Pacific/Fiji", "Europe/London", "America/Phoenix", "Asia/Dubai"]) dayOf(time, tz);
  const before = calls.mock.callCount();
  assert.equal(dayOf(time, zone), expected);
  assert.equal(calls.mock.callCount(), before + 1);
});

test("a path part with @ is collapsed when it holds an address; handles and package scopes are names", () => {
  const cases = [
    ["/@alice", "/@alice"], ["/@alice/my-first-post", "/@alice/my-first-post"], ["/package/@babel/core", "/package/@babel/core"], ["/users/@me/settings", "/users/@me/settings"], // were /*, /*/my-first-post, /package/*/core, /users/*/settings
    ["/u/jane@example.com", "/u/*"], ["/unsubscribe/jane%40example.com", "/unsubscribe/*"], ["/invite/jane@localhost", "/invite/*"], ["/@alice@mastodon.social", "/*"],
    // A token behind a leading @ is still a token, as it was before the @ rule changed.
    ["/invite/@a8Kz2Q", "/invite/*"], ["/invite/%40a8Kz2Q", "/invite/*"], ["/reset/@abcdefghijklmnop123456aa", "/reset/*"], ["/invite/@abcdefabcdefabcdef", "/invite/*"],
    ["/@eyJhbGciOiJIUzI1NiJ9xYz12345", "/*"], ["/reset/@3f2a9c1be0d84a7f9e1c2b3a4d5e6f70", "/reset/*"], ["/@1234567", "/*"], ["/@x7k2p9", "/*"], ["/@12345678", "/*"],
    // Only a clean handle or scope keeps its leading @: an encoded separator, a space or a broken escape
    // after it is hidden, as before the @ rule changed (these were kept verbatim).
    ["/reset/@a8Kz2Q%2F", "/reset/*"], ["/invite/@abcdefabcdefabcdef%20", "/invite/*"], ["/@a8Kz2Q%3F", "/*"], ["/@a8Kz2Q%2Fx", "/*"],
    ["/@alice%40example.org%FF", "/*"], ["/u/alice%40example.org%FF", "/u/*"], // an address behind an escape that can't be decoded
  ];
  for (const [p, want] of cases) assert.equal(cleanPath(p), want, p);
});

test("a handle or scope sent encoded is stored as the same page as the plain one, and Ask reads it back", async () => {
  const { safe, askPaths } = await import("../console/src/ask.js");
  for (const p of ["/package/%40babel/core", "/%40alice", "/%40alice/my-first-post"])
    assert.equal(cleanPath(p), cleanPath(decodeURIComponent(p)), p); // was /package/%40babel/core: two rows for one page
  const stored = cleanPath("/package/%40babel/core");
  assert.equal(safe(stored, 80), stored); // was /package/40babel/core in Ask's answer
  assert.deepEqual(askPaths(`how is ${stored} doing`), [stored]); // asking about the page Ask named reads that one page
});
