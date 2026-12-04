#!/usr/bin/env node
// npm run sqlcheck: runs every console query (console/src/query.js, sqlFor) once against Cloudflare's
// real Analytics SQL API on your own install's account, with the parameters the console builds, and
// prints ok / fail per query (a reply whose rows don't have the shape the console checks for fails too). Unit tests mock the API, so they can't catch a query the real dialect
// refuses; run this after changing any query. It only reads: no writes, no deploys, no settings.
//
// The account and sites come from this folder's install (.waggle-state.json, the settings store,
// waggle.config.json as a fallback); another install folder: `npm run sqlcheck -- --from=<folder>`.
// --offline checks the query parameters without reading credentials or contacting Cloudflare.
// Only some queries: `npm run sqlcheck -- daily seen`. Wrangler's login token is asked for once, kept
// in memory, and sent only to api.cloudflare.com; wrangler's disk log is off.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tokenFrom } from "./lib.mjs";
import { SHAPE, dayWindow, sqlFor, siteParams, usedParams } from "../console/src/query.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const fromArg = args.find((a) => a.startsWith("--from="));
const windows = process.platform === "win32";
const homePrefix = windows ? /^~(?=[/\\]|$)/ : /^~(?=\/|$)/;
const DIR = fromArg ? resolve(fromArg.slice(7).replace(homePrefix, () => windows ? homedir() : process.env.HOME || "~")) : ROOT;
const offline = args.includes("--offline");
const only = args.filter((a) => !a.startsWith("--"));
const readJSON = (p, d) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return d; } };
const die = (m) => { console.error(m); process.exit(1); };

const state = offline ? {} : readJSON(join(DIR, ".waggle-state.json"), {});
if (!offline && !/^[0-9a-f]{32}$/.test(String(state.accountId || ""))) die(`No install found in ${DIR} (.waggle-state.json has no account). Run it from the folder you installed from, or pass --from=<folder>.`);
const WRANGLER = [join(DIR, "node_modules/wrangler/bin/wrangler.js"), join(ROOT, "node_modules/wrangler/bin/wrangler.js")].find(existsSync);
if (!offline && !WRANGLER) die("Wrangler isn’t installed. Run npm ci in the Waggle folder first.");
for (const name of ["CLOUDFLARE_API_BASE_URL", "CF_API_BASE_URL"]) if (!offline && process.env[name] !== undefined) die(`Unset ${name} first. Wrangler would send your sign-in there.`);
if (!offline) for (const dir of ["", "console", "collector"]) for (const f of [".env", ".env.local"]) if (existsSync(join(DIR, dir, f))) die(`Move ${join(dir, f)} out of the Waggle folder first. Wrangler would load it.`);
const env = { ...process.env, WRANGLER_WRITE_LOGS: "false", CLOUDFLARE_ACCOUNT_ID: state.accountId };
const wrangler = (a) => spawnSync(process.execPath, [WRANGLER, ...a], { cwd: DIR, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 });

const token = offline ? null : tokenFrom(wrangler(["auth", "token", "--json"]).stdout);
if (!offline && !token) die("Couldn’t use your Cloudflare sign-in. Run npx wrangler login, then run this again.");

// The sites and timezone the console uses now (the settings store), else the seed file.
let cfg = null;
if (!offline && state.settingsKv) {
  const cfgFile = join(DIR, ".waggle-account.jsonc");
  const r = wrangler(["kv", "key", "get", "config", "--namespace-id", state.settingsKv, "--remote", "--text", ...(existsSync(cfgFile) ? ["--config", cfgFile] : [])]);
  if (r.status === 0) { try { cfg = JSON.parse(r.stdout); } catch {} }
}
cfg = offline ? {} : cfg || readJSON(join(DIR, "waggle.config.json"), {});
const sites = Array.isArray(cfg.sites) && cfg.sites.length ? cfg.sites : ["example.com"];
const tz = typeof cfg.timezone === "string" ? cfg.timezone : "UTC";

// Parameters as console/src/view.js, settings.js and ask.js build them: ISO timestamps, a range of the
// last 7 days in the owner's timezone, sites as $s0…; a few extra cases cover every filter branch.
const now = new Date(), iso = (t) => new Date(t).toISOString();
const day = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(t));
const start = iso(now.getTime() - 7 * 864e5), end = iso(now), S = siteParams(sites);
const base = { start, end, ...S };
const live = { ...base, until: end, off: 0 };
const utcDay = iso(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())), hour = iso(now.getTime() - 3600e3);
const cases = [
  ["daily", { ...base, ...dayWindow(day(start), day(end), start, end) }],
  ["funnelRows", { end, s0: sites[0], ...dayWindow(day(start), day(end), start, end) }], ["funnelTail", { start, end, s0: sites[0], first: day(start), last: day(end) }],
  ["totals", base], ["hours", base], ["pages", base], ["sources", base], ["utmSources", base], ["countries", base], ["devices", base], ["latest", base],
  ["visits", live], ["visitsBy", live],
  ["visits", { ...live, since: start, fp0: "/", fcx: 1, fdu: 1, fk: "visit", frd: 1 }, "direct + unknowns"],
  ["visits", { ...live, fc0: "RO", fd0: "mobile", fk: "view", fu0: "newsletter" }, "utm + values"],
  ["visitsBy", { ...live, fr0: "google.com" }, "referrer"],
  ["visits", { ...live, fp0: "/", fp1: "/a,b", fc0: "RO", fc1: "DE", fcx: 1, fr0: "google.com", fu0: "hn", frd: 1, fd0: "mobile", fdu: 1 }, "lists: OR inside a key"],
  ...["fs", "fp", "fr", "fc", "fd", "fk"].map((k) => ["vals_" + k, live]),
  ["seen", { start: iso(now.getTime() - 90 * 864e5), end, day: iso(now.getTime() - 864e5), ...S }],
  ["reads", { start: iso(Math.min(Date.parse(utcDay), Date.parse(hour))), end, day: utcDay, hour }],
  ["writes", { start: utcDay, end }],
  ["askRefs", { start: iso(now.getTime() - 92 * 864e5), end, ...S }],
  ["askRows", { start: iso(now.getTime() - 30 * 864e5), end, ...S, r0: "google.com", p0: "/" }],
  ["askDays", { start: iso(now.getTime() - 92 * 864e5), end, ...S, r0: "google.com", r1: "news.ycombinator.com", p0: "/", p1: "/blog" }],
  ["askRows", { start: iso(now.getTime() - 30 * 864e5), end, ...S }, "no lookup filters"],
];
const missing = Object.keys(sqlFor).filter((k) => !cases.some(([n]) => n === k));
if (missing.length) die(`sqlcheck has no parameters for: ${missing.join(", ")}. Add a case above.`);

let failed = 0, ran = 0;
if (!offline) console.log(`Checking ${only.length ? only.join(", ") : "every console query"} on account ${state.accountName || state.accountId} (${sites.length} site${sites.length === 1 ? "" : "s"}, ${tz})`);
for (const [name, params, note] of cases) {
  if (only.length && !only.includes(name)) continue;
  ran++;
  const built = sqlFor[name](Object.keys(params).filter((k) => /^s\d+$/.test(k)).length, tz, params); // as the Worker counts them
  if (offline) {
    const paramsUsed = usedParams(built.query, params);
    const placeholders = [...new Set(built.query.match(/\$[a-z][a-z0-9]*/gi) || [])];
    const missing = placeholders.filter((k) => !Object.hasOwn(paramsUsed, k.slice(1)));
    if (missing.length) failed++;
    console.log(`${missing.length ? "FAIL " + missing.join(", ") : "ok"}  ${name}`);
    continue;
  }
  let status = 0, body = "";
  try {
    const res = await fetch(`https://api.cloudflare.com/client/v4/analytics/sql`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ query: built.query, params: usedParams(built.query, params), scope: { accountTag: state.accountId } }),
    });
    status = res.status; body = await res.text();
  } catch (e) { body = String(e && e.message || e); }
  let j = null; try { j = JSON.parse(body); } catch {}
  const rows = j && (Array.isArray(j.data) ? j.data : Array.isArray(j.result?.data) ? j.result.data : Array.isArray(j.result) ? j.result : null);
  const label = name + (note ? ` (${note})` : "");
  const shaped = rows && rows.every((x) => x && typeof x === "object" && SHAPE[name](x));
  if (status === 200 && rows && j.success !== false && shaped) console.log(`ok    ${label.padEnd(34)} ${rows.length} row${rows.length === 1 ? "" : "s"}`);
  else {
    failed++;
    const msg = rows && !shaped ? "rows don’t have the shape the console expects: " + JSON.stringify(rows[0]).slice(0, 300) : (j && (j.errors || []).map((e) => e.message).join("; ")) || body.slice(0, 400);
    console.log(`FAIL  ${label.padEnd(34)} ${status} ${msg.replace(/\s+/g, " ").slice(0, 400)}`);
  }
}
if (!ran) die(`No query named ${only.join(", ")}.`);
console.log(failed ? `\n${failed} of ${ran} failed.` : `\nAll ${ran} ok${offline ? " (parameter binding only)" : ""}.`);
process.exit(failed ? 1 : 0);
