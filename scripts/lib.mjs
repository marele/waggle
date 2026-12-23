// Setup's decisions, kept apart from the script so tests can check them without Cloudflare:
// which account, whether names collide, what the Workers build from, what a credential looks like.
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Every file setup writes in this folder is owner-only (state, setup events, answers, the page's port).
export const PRIVATE = { mode: 0o600 };

// Moves a finished temp file over its target, atomically. On Windows a rename onto a file another process
// has open (a virus scanner, an editor) can fail with EPERM/EBUSY for a moment, so it retries briefly there.
export function replaceFile(tmp, target, { platform = process.platform, rename = renameSync } = {}) {
  try {
    for (let i = 0; ; i++) {
      try { rename(tmp, target); return; } catch (e) {
        if (platform !== "win32" || i >= 9 || !["EPERM", "EBUSY", "EACCES"].includes(e?.code)) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  } finally { rmSync(tmp, { force: true }); }
}

// The names a Waggle install uses in a Cloudflare account.
export const WORKERS = ["waggle", "waggle-collector"];
export const KVS = { saltKv: "waggle-salt", settingsKv: "waggle-settings" };

// `wrangler auth token --json` → the token, or null. Only an OAuth token (wrangler's own login) or an
// API token is accepted, and only in a plain token shape; nothing else is ever sent anywhere.
export function tokenFrom(stdout) {
  let j = null;
  try { const s = String(stdout || ""); j = JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1)); } catch { return null; }
  if (!j || (j.type !== "oauth" && j.type !== "api_token")) return null;
  return typeof j.token === "string" && /^[A-Za-z0-9._~+/=-]{20,4096}$/.test(j.token) ? j.token : null;
}

// Which Cloudflare account to install on. Never a silent first pick when there are several, never a
// silent switch away from the account this folder installed on, and never a silent pick when the
// credential is an API token from the environment (CLOUDFLARE_API_TOKEN) rather than the browser login:
// that token may belong to another account than the one the person expects.
//   → { use } | { missing: id } (saved account not visible) | { bad: id } (unknown --account)
//     | { conflict: { saved, flag } } (--account names another account than the install's)
//     | { ask: accounts, ambient? } (choose; ambient = the token's accounts, even when there's one)
export function pickAccount(accounts, { saved, flag, ambient = false } = {}) {
  const list = (accounts || []).filter((a) => a && typeof a.id === "string");
  if (saved && flag !== undefined && flag !== saved) return { conflict: { saved, flag } };
  if (saved) { const a = list.find((x) => x.id === saved); return a ? { use: a } : { missing: saved }; }
  if (flag !== undefined) { const a = list.find((x) => x.id === flag); return a ? { use: a } : { bad: flag }; }
  const ask = list.map((a) => ({ id: a.id, name: a.name || a.id }));
  if (ambient) return { ask, ambient: true };
  if (list.length === 1) return { use: list[0] };
  return { ask };
}
// The credential wrangler uses: true when it's an API token from the environment, not the browser login.
export const ambientToken = (env, whoami) => !!(env.CLOUDFLARE_API_TOKEN || env.CF_API_TOKEN || env.CLOUDFLARE_API_KEY)
  || !!(whoami && whoami.authType && whoami.authType !== "OAuth Token");

// One setup run per checkout at a time: a lock file holding the run's pid. A lock whose process is
// gone is stale and taken over. → true when this run holds it.
export function takeLock(path, pid = process.pid, alive = pidAlive) {
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(path, "wx", 0o600);
      writeSync(fd, String(pid)); closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let other = 0; try { other = parseInt(readFileSync(path, "utf8"), 10) || 0; } catch {}
      if (other && other !== pid && alive(other)) return false;
      try { rmSync(path, { force: true }); } catch {} // stale: the run that held it is gone
    }
  }
  return false;
}
export function releaseLock(path, pid = process.pid) {
  try { if ((parseInt(readFileSync(path, "utf8"), 10) || 0) === pid) rmSync(path, { force: true }); } catch {}
}
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } }

// `git status --porcelain` → only package-lock.json changed (including staged edits).
export const onlyLockfile = (porcelain) => { const l = String(porcelain || "").split(/\r?\n/).filter((x) => x.trim()); return l.length > 0 && l.every((x) => /^ ?M\s+package-lock\.json$/.test(x.trim()) || /^.M package-lock\.json$/.test(x)); };

// ── Ownership ────────────────────────────────────────────────────────────────────────────────────
// state.owned records what this folder created or adopted, by identity, not by name:
//   "worker:waggle": { tag, created }   the script's immutable tag and creation time (from the API)
//   "kv:waggle-salt": { id }            the namespace id
// A Worker whose name matches but whose identity doesn't is someone else's (a replacement): setup
// asks before touching it and uninstall leaves it alone.
export const workerId = (s) => ({ tag: String((s && s.tag) || ""), created: String((s && s.created_on) || "") });
export function sameWorker(a, b) {
  if (!a || !b || typeof a !== "object") return false;
  if (a.tag && b.tag) return a.tag === b.tag;
  return !!(a.created && b.created) && a.created === b.created;
}
const URLKEY = { waggle: "console", "waggle-collector": "collector" };

// Account scan → { workers: { name: { tag, created } }, kvs: { title: id } }
export function scanOf(scripts, namespaces) {
  const workers = {}, kvs = {};
  for (const s of scripts || []) if (s && WORKERS.includes(s.id)) workers[s.id] = workerId(s);
  for (const n of namespaces || []) if (n && Object.values(KVS).includes(n.title)) kvs[n.title] = n.id;
  return { workers, kvs };
}
// One resource as a stable key: what an adoption approves, exactly.
export const resKey = (r) => (r.kind === "worker" ? `worker:${r.name}@${r.tag || r.created}` : `kv:${r.name}@${r.id}`);
export const resLabel = (r) => (r.kind === "worker" ? `Worker ${r.name}` : `KV store ${r.name}`);

// The Waggle-named resources in the account this folder doesn't own (nor has approved adopting).
// Ownership is identity only: a Worker known to this folder only by its URL (deployed, but its
// identity never recorded) could have been replaced since, so it needs an explicit adoption too.
export function foreign(scan, state) {
  const o = state.owned || {}, ok = new Set(state.approved || []), out = [];
  for (const name of WORKERS) {
    const cur = scan.workers[name];
    if (!cur) continue;
    const mine = o["worker:" + name];
    const r = { kind: "worker", name, ...cur };
    if (mine && typeof mine === "object" && sameWorker(mine, cur)) continue;
    if (!ok.has(resKey(r))) out.push(r);
  }
  for (const [key, title] of Object.entries(KVS)) {
    const id = scan.kvs[title];
    if (!id || state[key]) continue; // a store this folder already uses (by id) is never re-adopted
    const r = { kind: "kv", name: title, id };
    if (!ok.has(resKey(r))) out.push(r);
  }
  return out;
}
// Agent mode: --adopt approves only the exact resources the last WAGGLE_NEED adopt listed.
export const adoptApproved = (found, pending, flagged) => !!flagged && found.length > 0 && found.every((r) => (pending || []).includes(resKey(r)));

// Uninstall: a Worker goes only when its current identity matches the one recorded.
//   → [{ name, act: "delete" | "gone" | "changed" | "unknown" }]
export function uninstallPlan(state, scan) {
  const o = state.owned || {};
  return WORKERS.map((name) => {
    const mine = o["worker:" + name], cur = scan.workers[name];
    if (!mine && !state[URLKEY[name]]) return null; // never ours
    if (!cur) return { name, act: "gone" };
    if (!mine || typeof mine !== "object" || !(mine.tag || mine.created)) return { name, act: "unknown" };
    return { name, act: sameWorker(mine, cur) ? "delete" : "changed" };
  }).filter(Boolean);
}

// ── The collector's address ─────────────────────────────────────────────────────────────────────
// An owner may move the collector to a Custom Domain (behind a WAF rule) and switch workers.dev off.
// Setup reads both back from Cloudflare before every deploy and writes them into the config, so an
// update never re-opens the workers.dev route. → the template's text with both filled in.
export function renderCollector(tpl, vars, { workersDev = true, hosts = [] } = {}) {
  let s = tpl;
  for (const [k, v] of Object.entries(vars)) s = s.replaceAll(k, v);
  const clean = [...new Set((hosts || []).filter((h) => /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(h)))].sort();
  s = s.replace(/"workers_dev": (true|false|__WORKERS_DEV__)/, `"workers_dev": ${workersDev ? "true" : "false"}`);
  s = s.replace(/\/\*__ROUTES__\*\//, clean.length ? `"routes": ${JSON.stringify(clean.map((h) => ({ pattern: h, custom_domain: true })))},` : "");
  return s;
}
// The address the snippet and the console use: a Custom Domain when there is one, else workers.dev.
export const collectorUrl = ({ hosts = [], workersDev = true, devUrl = "" } = {}) => (hosts && hosts.length ? `https://${[...hosts].sort()[0]}` : workersDev ? devUrl : "");

// ── Salts: setup seeds today's and tomorrow's, only where KV confirms there is none ─────────────────
// `wrangler kv key get` → "keep" (a salt is there), "write" (KV said 404: no key), "fail" (anything else:
// an outage must never replace a salt that may exist, or one person would count twice that day).
export function saltRead(r, key) {
  if (r.ok && String(r.out).trim().length >= 64) return "keep";
  const esc = (k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!r.ok && new RegExp(`/values/(${esc(key)}|${esc(encodeURIComponent(key))}) - 404`, "i").test(r.all || "")) return "write"; // wrangler names the key's address
  if (r.ok && !String(r.out).trim()) return "write";
  return "fail";
}

// Access on a redeploy: the redirect is the truth; a different app (audience or team) means the
// console's own sign-in check has to be updated, or signed-in requests would be refused.
export function accessChange(saved, got) {
  if (!got) return "none";
  if (!saved || !saved.aud) return "new";
  return saved.aud === got.aud && saved.team === got.team ? "same" : "changed";
}

// The account every wrangler call uses, written into its config (an inherited wrangler config in a
// parent folder could otherwise name another account, and wrangler prefers it over the env).
export const accountConfig = (accountId) => JSON.stringify({ name: "waggle-setup", account_id: accountId, compatibility_date: "2026-11-20" }, null, 2) + "\n";

// The Workers import waggle.config.json at build time (their settings seed). It's git-ignored, so a
// fresh clone of an existing install has none: write it from the stored settings, else the tracked
// default (no sites). An existing file is left alone unless `refresh`; KV wins over it at runtime anyway.
export const DEFAULT_SEED = join(ROOT, "shared/seed.default.json");
// With `refresh` (every deploy that has stored settings), the file is rewritten from them, so the
// bundled seed the collector falls back to in a KV outage is as fresh as the last deploy.
export function ensureSeed(path, stored, { refresh = false } = {}) {
  if (existsSync(path) && !(refresh && stored && typeof stored === "object" && Array.isArray(stored.sites))) return false;
  const c = stored && typeof stored === "object" && Array.isArray(stored.sites) ? stored : JSON.parse(readFileSync(DEFAULT_SEED, "utf8"));
  writeFileSync(path, JSON.stringify(c, null, 2) + "\n", PRIVATE);
  return true;
}

// The collector answers /w.js itself: 200, JavaScript, no redirect. A redirect to
// *.cloudflareaccess.com means an Access policy covers the collector too (sites can't load it).
export function collectorCheck(status, type, location) {
  if (status >= 300 && status < 400) return /cloudflareaccess\.com/i.test(location || "") ? "access" : "redirect";
  if (status !== 200) return "status";
  return /javascript/i.test(type || "") ? "ok" : "type";
}


// ── verify: does a site's Content-Security-Policy let the collector in? ──────────────────────────────
// → the policies in force: the header (several may be joined with ",") plus any <meta http-equiv>.
export function cspOf(header, html) {
  const list = String(header || "").split(",").map((x) => x.trim()).filter(Boolean);
  for (const m of String(html || "").matchAll(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi)) {
    const c = m[0].match(/\bcontent\s*=\s*("([^"]*)"|'([^']*)')/i);
    if (c) list.push((c[2] ?? c[3] ?? "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"));
  }
  return list;
}
// CSP3 path matching: a source path ending in / is a folder that covers everything under it, any other
// names one file; segment by segment, each compared after percent-decoding.
const pathCovers = (a, b) => {
  const dec = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
  const A = a.split("/"), B = b.split("/"), folder = a.endsWith("/");
  if (A.length > B.length || (!folder && A.length !== B.length)) return false;
  if (folder) A.pop();
  return A.every((x, i) => dec(x) === dec(B[i]));
};
// Every policy must allow `origin` for `dir` (falling back to default-src). Host sources: *, https:, http:,
// the exact origin or host, *.domain and https://* wildcards (an http source matches the https address too,
// as CSP3 allows the upgrade). Nonces and hashes can't vouch for an external URL by themselves, so
// 'strict-dynamic' policies are treated as allowing it (the snippet is static).
// → null when the collector gets in, else what blocks it: the directive a browser read (script-src-elem,
// script-src, connect-src or default-src) and `near`: it names the collector, but a port or path leaves the file out.
export function cspBlock(policies, dir, origin) {
  const u = new URL(origin), path = dir === "script-src" ? "/w.js" : "/v"; // what a page loads from the collector under this directive
  for (const p of policies || []) {
    // .reverse(): when a directive is written twice, browsers keep the first and ignore the rest
    const ds = Object.fromEntries(p.split(";").map((x) => x.trim().split(/\s+/)).filter((x) => x[0]).map(([k, ...v]) => [k.toLowerCase(), v]).reverse());
    const name = [dir === "script-src" && "script-src-elem", dir, "default-src"].find((k) => k && ds[k]); // a <script src> is checked against script-src-elem first
    if (!name) continue;
    let near = false;
    const ok = ds[name].some((t) => {
      const v = t.toLowerCase(); // keywords, schemes and hosts match in any case; a path doesn't
      if (v === "*" || v === "https:" || v === "http:" || v === "'strict-dynamic'") return true;
      const m = t.match(/^(?:(https?):\/\/)?(\*|(\*\.)?([a-z0-9.-]+))(?::(\d+|\*))?(?:(\/[^?#]*)(?:[?#].*)?)?$/i); // host: *, *.domain or a name; a query or fragment after the path is ignored, as browsers do
      if (!m || v.startsWith("'")) return false;
      const host = m[2] === "*" || (m[3] ? u.hostname.endsWith("." + m[4].toLowerCase()) : u.hostname === m[4].toLowerCase());
      if (!host) return false;
      // a port in the source must be the collector's, a path must cover the file
      if ((m[5] && m[5] !== "*" && +m[5] !== +(u.port || 443)) || (m[6] && !pathCovers(m[6], path))) { near = true; return false; }
      return true;
    });
    if (!ok) return { dir: name, near };
  }
  return null;
}
export const cspAllows = (policies, dir, origin) => !cspBlock(policies, dir, origin);

// The official Waggle remote: https or ssh, .git optional. Provenance is checked against this only.
// GitHub ignores case in the host and the name, so those match in any case; the scheme and the ssh user don't.
export function officialRemote(u) {
  const m = String(u || "").trim().match(/^(?:https:\/\/([^/@:\s]+)\/|git@([^/@:\s]+):|ssh:\/\/git@([^/@:\s]+)\/)([^/\s]+\/[^/\s]+?)(\.git)?\/?$/);
  return !!m && (m[1] || m[2] || m[3]).toLowerCase() === "github.com" && m[4].toLowerCase() === "marele/waggle";
}
