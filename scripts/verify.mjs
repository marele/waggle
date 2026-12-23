#!/usr/bin/env node
// Checks that Waggle works on a live site:  npm run verify -- example.com [blog.example.com …]
// For each site: the line is on the home page (this install's /w.js, by its workers.dev address or a
// Custom Domain), the site's Content-Security-Policy lets the script load and its beacon through, and
// the collector accepts a beacon from that site (a probe: checked like a page view, never stored).
// Ends with `WAGGLE_VERIFY {json}` for agents. Exit 1 when any site isn't "ok".
import { collectorCheck } from "./lib.mjs";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cspBlock, cspOf } from "./lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let state = {};
try { state = JSON.parse(readFileSync(join(ROOT, ".waggle-state.json"), "utf8")); } catch {}
if (!state.collector) { console.log("✗ No install found here (.waggle-state.json). Run npm run setup first."); process.exit(1); }
const sites = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!sites.length) { console.log("Usage: npm run verify -- example.com [more sites]"); process.exit(1); }

// Every address this install's collector answers on: the one setup prints, workers.dev, Custom Domains.
const bases = [...new Set([state.collector, state.collectorDev, ...((state.collectorRoute && state.collectorRoute.hosts) || []).map((h) => "https://" + h)].filter(Boolean))];
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 (Waggle verify)";
const out = {};
const scripts = {}; // origin → "ok" or what went wrong, fetched once each
async function checkScript(origin) {
  const r = await fetch(`${origin}/w.js`).catch(() => null);
  if (!r) return "no answer";
  const type = r.headers.get("content-type");
  const check = collectorCheck(r.status, type);
  return check === "type" ? type || "missing content type" : check === "ok" ? "ok" : String(r.status);
}
const main = scripts[state.collector] = await checkScript(state.collector);
const live = main === "ok";
if (!live) console.log(`✗ ${state.collector}/w.js didn’t load (${main}). Run npm run deploy, then verify again.`);
// A real <script src=…> tag for this install's w.js, outside HTML comments.
function activeScript(attrs, page) {
  const fields = {};
  for (const [, name, quoted, single, plain] of attrs.matchAll(/(?:^|\s)([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
    fields[name.toLowerCase()] ??= (quoted ?? single ?? plain).trim();
  // Data blocks never run. Other types count: optimizers and consent tools rewrite them and run the tag later.
  if (!fields.src || /json\b|^importmap$|^speculationrules$|template|^text\/html\b/i.test(fields.type || "")) return "";
  try {
    const url = new URL(fields.src, page);
    return url.pathname === "/w.js" ? `<script src="${url.origin}/w.js">` : "";
  } catch { return ""; }
}
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tags = bases.map((b) => [b, new RegExp(`<script\\b(?:[^>]*\\s)?src\\s*=\\s*["']?(?:https:)?${esc(b.replace(/^https:/, ""))}/w\\.js(?:[?#][^"'\\s>]*)?["'\\s>]`, "i")]);
for (const s of sites) {
  const url = /^https?:\/\//.test(s) ? s : `https://${s}/`;
  const r = await fetch(url, { headers: { "user-agent": UA, accept: "text/html" } }).catch(() => null);
  const html = r && await r.text().catch(() => null);
  if (html == null) { out[s] = "unreachable"; console.log(`✗ ${s}: couldn’t open ${url}`); continue; }
  // The tag can be written any way (quotes, order, async/defer); the address is what matters.
  const bare = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<template\b[\s\S]*?<\/template>/gi, "")
    .replace(/<script\s+([^>]*)>/gi, (_, attrs) => activeScript(attrs, r.url || url));
  const hit = tags.find(([, re]) => re.test(bare));
  if (!hit && !r.ok) { out[s] = "unreachable"; console.log(`✗ ${s}: ${r.url || url} answered ${r.status}, so its page couldn’t be read (a bot rule, a challenge or an error page?)`); continue; }
  if (!hit) { out[s] = "missing"; console.log(`✗ ${s}: no Waggle line on ${r.url} (deployed yet? cached?)`); continue; }
  const origin = new URL(hit[0]).origin;
  // The script from the address this site's tag names (a Custom Domain can differ from the main one).
  scripts[origin] ??= await checkScript(origin);
  if (scripts[origin] !== "ok") { out[s] = "collector"; console.log(`✗ ${s}: the line is live, but ${origin}/w.js didn’t load (${scripts[origin]}). Check the collector’s address (Custom Domain, WAF rules), or run npm run deploy.`); continue; }
  // Content-Security-Policy, from the header and any <meta http-equiv>: the script needs script-src, its
  // beacon needs connect-src (a script that loads but can't send counts nothing).
  const csp = cspOf(r.headers.get("content-security-policy"), bare);
  // The fix names the directive a browser read, and says so when a port or path in it leaves the file out.
  // A block in default-src gets the line's own directive: listing the collector in default-src opens it to frames, images and fonts too.
  const fix = (b, want, file) => {
    const add = b.dir === "default-src" ? `add a ${want} directive with default-src’s sources plus ${origin}` : b.near ? `list ${origin} there without one` : `add ${origin} to ${b.dir}`;
    return b.near ? `Its ${b.dir} names ${origin} with a port or path that leaves out ${file}: ${add}.` : `${add[0].toUpperCase()}${add.slice(1)}.`;
  };
  const bs = cspBlock(csp, "script-src", origin), bc = !bs && cspBlock(csp, "connect-src", origin);
  if (bs) { out[s] = "csp-script"; console.log(`✗ ${s}: its Content-Security-Policy blocks the script. ${fix(bs, "script-src", "/w.js")}`); continue; }
  if (bc) { out[s] = "csp-connect"; console.log(`✗ ${s}: its Content-Security-Policy blocks the beacon. ${fix(bc, "connect-src", "/v")}`); continue; }
  // The collector's own answer for a beacon from this site (checked like a page view, nothing stored).
  const host = new URL(r.url || url).hostname;
  const p = await fetch(`${origin}/v`, { method: "POST", headers: { origin: new URL(r.url || url).origin, "user-agent": UA, "content-type": "text/plain" }, body: JSON.stringify({ probe: 1, h: host, p: "/", n: "navigate" }) }).catch(() => null);
  const said = p ? p.headers.get("x-waggle-probe") : null;
  if (said !== "ok") {
    out[s] = said === "not-a-site" ? "not-counted" : "collector";
    console.log(said === "not-a-site" ? `✗ ${s}: the line is live, but Waggle doesn’t count ${host}. Add it in the console: Settings → Sites (changes reach the collector within about six minutes).`
      : `✗ ${s}: the line is live, but the collector didn’t accept a test beacon (${p ? p.status : "no answer"}). Run npm run deploy, or check an Access or WAF rule isn’t blocking ${origin}/v.`);
    continue;
  }
  out[s] = "ok";
  console.log(`✓ ${s}: the Waggle line is live and the collector accepts its page views`);
  // 'strict-dynamic' (nonce-based) policies: whether a static tag runs depends on the page's own
  // loader, which a fetch can't see. Said plainly instead of guessed (README, Known limits).
  if (csp.some((p) => /'strict-dynamic'/i.test(p))) console.log(`  ! ${s}: its Content-Security-Policy uses 'strict-dynamic', which a fetch can’t check. Open the site and look for a page view in the console’s Live screen.`);
}
if (!live) out["w.js"] = "not loading";
console.log(`WAGGLE_VERIFY ${JSON.stringify(out)}`);
process.exit(live && Object.values(out).every((v) => v === "ok") ? 0 : 1);
