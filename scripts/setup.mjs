#!/usr/bin/env node
// Waggle setup: deploys the collector and the console to YOUR Cloudflare account and locks the
// console behind Cloudflare Access. Safe to run again: it reuses what already exists.
//
//   npm run setup          first install, or repair
//   npm run deploy         redeploy both Workers after a code change
//   npm run update         pull the latest Waggle, then redeploy (your settings and data stay)
//   npm run uninstall      remove the Workers and stores from your account
//
// For coding agents (AGENTS.md): add --agent. It never reads the keyboard. Answers come as flags
// (--sites=a.com,b.com|none --timezone=Europe/London --name=Ada --account=<id> --adopt; uninstall
// needs --confirm=uninstall).
// When a person has to click something, it prints the ▶ block, a line `WAGGLE_NEED <what>` and
// exits with code 2; run the same command again once they've done it. It ends with
// `WAGGLE_DONE {json}` (console, collector, snippet, sites) on success.
//
// Settings (sites, timezone, name) live in KV and are changed in the console's Settings screen.
// waggle.config.json is only the first copy: setup writes it, and it seeds KV when KV is empty.
//
// Wrangler’s own browser login deploys without asking for secrets, and Access is switched on in the
// dashboard (a few clicks). Setup then reads the AUD tag and team address (public identifiers) from
// Access's own redirect, so nothing is pasted back. Wrangler's login is read in memory for the few
// API calls wrangler has no command for (zones, the workers.dev address, Worker names and identities,
// the collector's domains and workers.dev switch, and uninstall's deletes), never printed, and
// wrangler's disk log is off for every call (WRANGLER_WRITE_LOGS=false), so it never lands in a log
// file either. One run per checkout at a time (.waggle-lock).
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The Node check comes first, before the modules below load (they use newer APIs).
{
  const [maj, min] = process.versions.node.split(".").map(Number);
  if (!(maj > 22 || (maj === 22 && min >= 12))) {
    process.stdout.write(`\n✗ Waggle needs Node 22.12 or newer (Cloudflare’s wrangler does). This is Node ${process.versions.node}.\n`);
    if (process.argv.includes("--agent") || process.env.WAGGLE_AGENT === "1") process.stdout.write("WAGGLE_FAIL Waggle needs Node 22.12 or newer.\n");
    process.exit(1);
  }
}
const { accessFrom } = await import("../shared/access.js");
const { emit: pageEmit, lockDown, newRun, onAnswer, openInBrowser, pageStart } = await import("./page.mjs");
const { KVS, PRIVATE, WORKERS, replaceFile, accessChange, officialRemote, accountConfig, adoptApproved, ambientToken, collectorCheck, collectorUrl, ensureSeed, foreign, onlyLockfile, pickAccount, releaseLock, renderCollector, resKey, resLabel, saltRead, sameWorker, scanOf, takeLock, tokenFrom, uninstallPlan, workerId } = await import("./lib.mjs");
const { validTz } = await import("../shared/clean.js");
const { saltKeys, SALT_TTL } = await import("../shared/salt.js");
const { cleanSite, loadConfig, validSite } = await import("../shared/config.js");
const { countableSite } = await import("../shared/config.js");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const STATE = join(ROOT, ".waggle-state.json");
const CONFIG = join(ROOT, "waggle.config.json");
const LOCK = join(ROOT, ".waggle-lock"); // one setup run per checkout at a time
const API = "https://api.cloudflare.com/client/v4";
const DEPLOY_ONLY = process.argv.includes("--deploy-only");
const UPDATE = process.argv.includes("--update");
const UNINSTALL = process.argv.includes("--uninstall");
const AGENT = process.argv.includes("--agent") || process.env.WAGGLE_AGENT === "1";
// The setup page (scripts/page.mjs): full setup only; --no-page or CI turns it off.
const PAGE = !UNINSTALL && !UPDATE && !DEPLOY_ONLY && !process.argv.includes("--no-page") && !process.env.CI;
let LOCKED = false; // the setup page belongs to the run that holds the lock: a refused second run tells it nothing
const emit = (o) => { if (PAGE && LOCKED) pageEmit(o); };
// --key=value flags (agent mode answers). undefined when absent.
const flag = (k) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a === undefined ? undefined : a.slice(k.length + 3); };

// Four kinds of line, each with its own look, so it's always clear what's yours to do:
//   Step 3 of 6 · Choose your sites      a section (bold)
//   ▶ Your turn, in the browser          something you do (yellow), numbered, links on their own line
//   ? Your timezone (Europe/London) ›    a question for you (cyan ?, the default dimmed)
//     ✓ created waggle-settings          the script's own progress (dim)
// plus ! for “try again” (yellow) and ✗ for a stop (red). No colour when piped or NO_COLOR is set.
// Blocking writes: on macOS a piped stdout is async, and process.exit() could cut the last lines
// (the WAGGLE_* ones an agent needs) short.
for (const s of [process.stdout, process.stderr]) s._handle && s._handle.setBlocking && s._handle.setBlocking(true);
const TTY = !!process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (t) => (TTY ? `\x1b[${code}m${t}\x1b[0m` : String(t));
const B = paint(1), DIM = paint(2), YEL = paint(33), CYAN = paint(36), GREEN = paint(32), RED = paint(31), LINK = paint("4;36");
const say = (s = "") => process.stdout.write(s + "\n");
const WARNINGS = []; // agent mode: repeated in WAGGLE_DONE so they reach the person, also after a rerun (state.warnings)
let STEP = 0, STEPS = 0; // STEPS > 0 numbers the sections (full setup only)
const step = (s) => { STEP++; say(`\n${B(STEPS ? `Step ${STEP} of ${STEPS} · ${s}` : s)}`); emit({ t: "step", n: STEP, title: s }); };
const done = (s) => { say(DIM(`  ✓ ${s}`)); emit({ t: "done", text: s }); };
const note = (s) => { say(DIM(`  ${s}`)); emit({ t: "note", text: s }); };
const warn = (s) => { say(YEL(`  ! ${s}`)); emit({ t: "warn", text: s }); };
const flagWarn = (s) => { warn(s); if (!WARNINGS.includes(s)) WARNINGS.push(s); if (state) { state.warnings = [...WARNINGS]; save(); } };
const you = (title, lines) => {
  emit({ t: "you", title, lines });
  say(`\n  ${YEL(B("▶ Your turn"))}${title ? YEL(B(", " + title)) : ""}`);
  lines.forEach((l, i) => {
    const [text, url] = Array.isArray(l) ? l : [l];
    say(`  ${YEL(String(i + 1) + ".")} ${text}`);
    if (url) say(`     ${/^https?:/.test(url) ? LINK(url) : CYAN(url)}`); // a link, or a line of code to copy
  });
  say("");
};
const die = (s) => { emit({ t: "fail", text: s }); say(`\n${RED(B("✗ "))}${RED(s)}`); if (AGENT) say(`WAGGLE_FAIL ${s.split("\n")[0]}`); process.exit(1); };

// Agent mode: a person has to do something. Show them what (the ▶ block, for the agent to pass on
// word for word), name it on a machine line, and stop with code 2. A rerun picks up from here.
function need(what, title, lines, data) {
  you(title, lines);
  emit({ t: "need", what });
  say(`WAGGLE_NEED ${what}${data ? " " + JSON.stringify(data) : ""}`);
  say(`WAGGLE_RESUME ${rerun()}`);
  process.exit(2);
}
const shq = (a) => { a = a.replace(/[\x00-\x1f\x7f]/g, " "); return /^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`; }; // one line, safe for sh/zsh/bash
function rerun(extra = {}) {
  const keep = process.argv.slice(2).filter((a) => !Object.keys(extra).some((k) => a.startsWith(`--${k}=`)));
  const args = [...keep, ...Object.entries(extra).map(([k, v]) => `--${k}=${v}`)];
  const script = UNINSTALL ? "uninstall" : DEPLOY_ONLY ? "deploy" : "setup";
  const rest = args.filter((a) => !["--uninstall", "--deploy-only", "--update"].includes(a));
  return `npm run ${script} --${rest.length ? " " + rest.map(shq).join(" ") : ""}`;
}

// One reader for the whole run, so answers typed (or piped) ahead of time are never lost.
let RL = null, CLOSED = false; const LINES = []; const WAITING = [];
function reader() {
  if (RL) return;
  RL = createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY }); // output: without it a TTY reads raw and never shows what you type
  RL.on("line", (l) => (WAITING.length ? WAITING.shift()(l) : LINES.push(l)));
  RL.on("close", () => { CLOSED = true; while (WAITING.length) WAITING.shift()(null); });
  RL.on("SIGINT", interrupted); // a TTY reads raw here: without this, Ctrl+C only pauses the reader and setup carries on
}
// Ctrl+C, at a question or anywhere else: the setup page says so too, instead of waiting on an answer nobody reads.
// Node runs it only when setup yields: a stop asked for while setup waits on wrangler lands at the next
// call's start (wrangler() yields first), so the last call's own bookkeeping is done and no new call starts.
let STOPPING = false, HOLD = 0;
function interrupted() { STOPPING = true; if (!HOLD) stopNow(); }
function stopNow() {
  say("");
  emit({ t: "fail", text: "Setup was stopped (Ctrl+C). Run npm run setup again to pick up." });
  process.exit(130); // the exit handlers still run: the lock and any private temp file go
}
// Bookkeeping that awaits (recording a Worker just deployed): a Ctrl+C meanwhile stops once it is done.
async function held(run) {
  HOLD++;
  try { return await run(); } finally { HOLD--; if (STOPPING && !HOLD) stopNow(); }
}
const settle = () => new Promise((ok) => setImmediate(ok)).then(() => { if (STOPPING && !HOLD) stopNow(); });
// Not in an update: it waits on git, npm and its own child synchronously, so a listener would never run and
// would only swallow the signal; there the default stop is the right one (the child takes its own).
if (!UPDATE) process.on("SIGINT", interrupted);
// Answers typed on the setup page arrive here by question id; whichever comes first wins.
let QN = 0, PAGE_ON = false; const PAGEWAIT = new Map(); let STOPWATCH = null;
const RUN = [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("");
function pageAnswers() { if (PAGE_ON && !STOPWATCH) STOPWATCH = onAnswer((id, v) => { const f = PAGEWAIT.get(id); if (f) { PAGEWAIT.delete(id); f(v); } }); }
function ask(q, { def = "", kind = "text", options, label } = {}) {
  if (AGENT) die(`Setup needed an answer in agent mode and has no flag for it: “${q.trim()}”. Please report this at github.com/marele/waggle/issues.`);
  reader();
  const id = RUN + "-q" + ++QN; // unique across reruns, so a late answer can't land in a new run
  process.stdout.write(`  ${CYAN(B("?"))} ${B(q.trim())}${def ? " " + DIM("(" + def + ")") : ""} ${CYAN("›")} `);
  return new Promise((res) => {
    let settled = false;
    const finish = (a, fromPage) => {
      if (settled) return;
      settled = true;
      PAGEWAIT.delete(id);
      const i = WAITING.indexOf(fromKeys); if (i >= 0) WAITING.splice(i, 1);
      emit({ t: "answered", id });
      if (fromPage) {
        res(String(a).trim()); // first, so nothing below can leave setup waiting
        // Drop anything half typed (cursor anywhere), so it can't answer the next question.
        try { if (RL && !CLOSED && process.stdin.isTTY) { RL.write(null, { ctrl: true, name: "e" }); RL.write(null, { ctrl: true, name: "u" }); } } catch {}
        say(a ? a : DIM("(answered on the setup page)"));
        return;
      } // the page's empty answer means none, not the default
      if (!process.stdin.isTTY) say(a);
      res(String(a).trim() || def);
    };
    const fromKeys = (a) => {
      if (a === null) { if (PAGE_ON) return; die("Setup needs an answer here, but the input ended."); } // with the page open, its answer still counts
      finish(a, false);
    };
    if (PAGE_ON) { PAGEWAIT.set(id, (v) => finish(v, true)); pageAnswers(); } // listening before the page can see the question
    emit({ t: "ask", id, kind, q: q.trim(), def, options, label });
    if (LINES.length) fromKeys(LINES.shift());
    else if (CLOSED) fromKeys(null);
    else WAITING.push(fromKeys);
  });
}

// Wrangler runs as `node node_modules/wrangler/bin/wrangler.js …` (no npx: on Windows that's a .cmd
// file spawn can't start), on one account, with its disk log off. `out` is stdout only (what gets
// parsed); `err` is stderr, kept for error messages; `all` is both, for matching error codes.
// Every call names its config with --config, and each config carries the chosen account_id, so a
// wrangler config in a parent folder can never pick another account: a Worker's own generated
// wrangler.jsonc in collector/ and console/, else .waggle-account.jsonc (account only) here.
const WRANGLER = join(ROOT, "node_modules/wrangler/bin/wrangler.js");
const ACCOUNT_CONFIG = join(ROOT, ".waggle-account.jsonc");
function checkWranglerEnv() {
  for (const dir of ["", "console", "collector"]) {
    for (const name of [".env", ".env.local"]) {
      const file = join(dir, name);
      if (lstatSync(join(ROOT, file), { throwIfNoEntry: false })) die(`Move ${file} out of the Waggle folder before rerunning. Wrangler would load it and Waggle doesn’t need it.`);
    }
  }
  for (const name of ["CLOUDFLARE_API_BASE_URL", "CF_API_BASE_URL"]) if (process.env[name] !== undefined) die(`Unset ${name} before rerunning. Wrangler would use it and Waggle doesn’t need it.`);
}
function wranglerEnv() {
  checkWranglerEnv();
  return { ...process.env, WRANGLER_WRITE_LOGS: "false", ...(state.accountId ? { CLOUDFLARE_ACCOUNT_ID: state.accountId } : {}) };
}
function configFor(args, cwd) {
  if (["login", "logout", "whoami", "auth"].includes(args[0]) || !state.accountId) return [];
  const own = join(cwd, "wrangler.jsonc");
  if (cwd !== ROOT && existsSync(own)) return ["--config", own];
  writeFileSync(ACCOUNT_CONFIG, accountConfig(state.accountId), PRIVATE);
  return ["--config", ACCOUNT_CONFIG];
}
// Async only to yield first (see interrupted()): every call is awaited, and its result is handled before the next.
async function wrangler(args, opts) { await settle(); return wranglerNow(args, opts); }
function wranglerNow(args, { cwd = ROOT, input, quiet = false } = {}) {
  if (!existsSync(WRANGLER)) die("Wrangler isn’t installed in this folder. Run npm ci in the Waggle folder, then run it again.");
  const r = spawnSync(process.execPath, [WRANGLER, ...args, ...configFor(args, cwd)], { cwd, input, env: wranglerEnv(), encoding: "utf8", stdio: [input ? "pipe" : "inherit", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  if (r.error) die(`Couldn’t start wrangler: ${r.error.message}`);
  if (!quiet && r.stderr && r.status !== 0) process.stderr.write(r.stderr);
  const out = r.stdout || "", err = r.stderr || "";
  return { ok: r.status === 0, out, err, all: out + err };
}
// npm, the way the running npm was started (npm_execpath is its JS entry); else npm / npm.cmd.
function npm(args, opts) {
  const viaNode = process.env.npm_execpath && /\.[cm]?js$/.test(process.env.npm_execpath);
  const r = viaNode ? spawnSync(process.execPath, [process.env.npm_execpath, ...args], opts)
    : spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", args, { ...opts, shell: process.platform === "win32" });
  if (r.error) die(`Couldn’t start npm: ${r.error.message}`);
  return r;
}

const readJSON = (p, d) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return d; } };
let state;
function readState() {
  try {
    if (!lstatSync(STATE, { throwIfNoEntry: false })) return {};
    const saved = JSON.parse(readFileSync(STATE, "utf8"));
    if (saved && typeof saved === "object" && !Array.isArray(saved)) return saved;
  } catch {}
  die("Couldn’t read .waggle-state.json. Restore it from a backup or repair it before rerunning Waggle. It records the install’s account and resources.");
}
function save() {
  const tmp = STATE + "." + crypto.randomUUID() + ".tmp";
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { ...PRIVATE, flag: "wx" });
  replaceFile(tmp, STATE);
}

// Wrangler's login, for the few API calls wrangler has no command for. Kept in memory, never printed
// or written; asked for once per run, as JSON, and only an OAuth or API token shape is accepted.
let TOKEN = null;
function token() {
  if (TOKEN) return TOKEN;
  const r = wranglerNow(["auth", "token", "--json"], { quiet: true }); // sync: it reads only the local login, nothing on the account
  TOKEN = r.ok ? tokenFrom(r.out) : null;
  if (!TOKEN) die("Couldn’t use your Cloudflare sign-in. Run npx wrangler login, then run setup again.");
  return TOKEN;
}

async function cf(token, path, init = {}) {
  const r = await fetch(API + path, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok && j.success !== false, result: j.result, errors: j.errors || [] };
}

function render(tpl, out, vars) {
  let s = readFileSync(tpl, "utf8");
  for (const [k, v] of Object.entries(vars)) s = s.replaceAll(k, v);
  writeFileSync(out, s);
}

function urlFrom(out) { const m = out.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/); return m ? m[0] : ""; }

// ── 2. Cloudflare login ──────────────────────────────────────────────────────
// A machine with no browser of its own (SSH, a container, a headless Linux box): wrangler's device
// login prints a link and a code to open on any device, instead of a localhost callback that would
// land on the wrong machine. --device forces it; --no-device turns the guess off.
const REMOTE = process.argv.includes("--device") || (!process.argv.includes("--no-device") && !!(process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.CODESPACES || process.env.REMOTE_CONTAINERS
  || (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)));
async function account() {
  step("Sign in to Cloudflare");
  let who = await wrangler(["whoami", "--json"], { quiet: true });
  if (!who.ok) {
    note(REMOTE ? "Signing in to Cloudflare with a code (this machine has no browser of its own)…" : "Opening Cloudflare in your browser to sign in…");
    if (AGENT) say(REMOTE ? "WAGGLE_WAITING login-code: wrangler printed a link and a code below. Pass both on: the person opens the link on any device, enters the code and clicks Allow."
      : "WAGGLE_WAITING login: a Cloudflare sign-in page opened in the browser. Click Allow there.");
    // Inherited output, so wrangler's own sign-in link (and the device code) shows.
    await settle();
    const r = spawnSync(process.execPath, [WRANGLER, "login", ...(REMOTE ? ["--device"] : [])], { cwd: ROOT, env: wranglerEnv(), stdio: "inherit" });
    if (r.error) die(`Couldn’t start wrangler: ${r.error.message}`);
    if (r.status !== 0) die("Couldn’t sign in to Cloudflare.");
    who = await wrangler(["whoami", "--json"], { quiet: true });
  }
  let j;
  try { j = JSON.parse(who.out.slice(who.out.indexOf("{"))); } catch { die("Couldn’t read your Cloudflare account. Run `npx wrangler whoami` to check."); }
  const accounts = j.accounts || [];
  if (!accounts.length) die("This Cloudflare login has no accounts.");
  // An API token in the environment (CLOUDFLARE_API_TOKEN) wins over the browser login inside wrangler,
  // and may belong to another account than the person expects: say so, and never pick for them.
  const ambient = ambientToken(process.env, j);
  const pick = pickAccount(accounts, { saved: state.accountId, flag: flag("account"), ambient });
  const visible = accounts.map((a) => `${a.name || a.id} (${a.id})`).join(", ");
  if (pick.conflict) die(`--account=${pick.conflict.flag} isn’t the account this folder installed Waggle on (${state.accountName ? state.accountName + ", " : ""}${pick.conflict.saved}). Nothing was changed. Run it without --account to keep using that one, or install to another account from a fresh copy of Waggle.`);
  if (pick.missing) die(`This login can’t see the account Waggle was installed on (${pick.missing})${ambient ? `: wrangler is using an API token from your environment (CLOUDFLARE_API_TOKEN), which sees ${visible}. Unset it to use your browser login` : ". Sign in to that account"}, or delete .waggle-state.json to install fresh.`);
  if (pick.bad) die(`--account=${pick.bad} isn’t one of the accounts this login can see${ambient ? ` (an API token from your environment, CLOUDFLARE_API_TOKEN: ${visible})` : ""}.`);
  let acct = pick.use;
  if (!acct) {
    // Several accounts, or a token from the environment, and none chosen yet: never guess, nothing is written before this.
    const names = pick.ask.map((a) => `${a.name} (${a.id})`);
    const why = pick.ambient ? `Wrangler is signed in with an API token from your environment (CLOUDFLARE_API_TOKEN), not your browser login. That token belongs to: ${names.join(", ")}.` : "";
    if (AGENT) need("account", "pick the Cloudflare account", [...(why ? [why, "If that isn’t the account you expect, unset CLOUDFLARE_API_TOKEN and run it again to use your browser login."] : []), `Which account should Waggle go on? ${names.join(", ")}`], { accounts: pick.ask, ...(pick.ambient ? { token: true } : {}) });
    if (why) { warn(why); note("If that isn’t the account you expect, stop here (Ctrl+C), unset CLOUDFLARE_API_TOKEN and run setup again."); }
    else note("This login has several Cloudflare accounts:");
    names.forEach((n, i) => say(`    ${DIM(String(i + 1).padStart(2) + ".")} ${n}`));
    for (;;) {
      const a = (await ask("Which account should Waggle go on? Its number", { kind: "pick", options: names, label: "Which Cloudflare account should Waggle go on?" })).trim();
      if (/^\d+$/.test(a) && pick.ask[+a - 1]) { acct = pick.ask[+a - 1]; break; }
      warn(`Type a number from 1 to ${pick.ask.length}.`);
    }
  }
  state.accountId = acct.id;
  state.accountName = acct.name;
  state.email = j.email || state.email || "";
  save();
  done(`signed in as ${state.email || "(no email)"} · account “${acct.name}”${ambient ? " · with the API token from your environment" : ""}`);
}

// ── 3. settings: KV first, then waggle.config.json, then ask (with your zones as the list) ───
// → the stored settings, or null only when KV confirms there is no such key. Any other failure stops
// setup, so a hiccup can never write the old file over settings changed in the console.
async function kvGet(key) {
  const r = await wrangler(["kv", "key", "get", key, "--namespace-id", state.settingsKv, "--remote", "--text"], { quiet: true });
  // The namespace was just confirmed by kv(), so a 404 on this key's own address means “no key”.
  if (!r.ok && new RegExp(`/values/${key} - 404`).test(r.all)) return null;
  if (!r.ok) die("Couldn’t read your settings from KV (Cloudflare didn’t answer). Nothing was changed; run it again in a minute.");
  let v = null;
  try { v = JSON.parse(r.out.trim()); } catch {}
  if (!v || typeof v !== "object" || !Array.isArray(v.sites)) die("Your stored settings couldn’t be read. Nothing was changed; check the “config” key in the waggle-settings KV store.");
  return v;
}
// From a private temp file, not the command line: with funnels the JSON can pass Windows' 32,767-character limit.
async function kvPutConfig(c) {
  const dir = mkdtempSync(join(tmpdir(), "waggle-")), file = join(dir, "config.json");
  // Also on exit: wrangler() can die() (it couldn't be started) or stop on Ctrl+C, and process.exit skips finally.
  const clean = () => rmSync(dir, { recursive: true, force: true });
  process.on("exit", clean);
  let w;
  try {
    writeFileSync(file, JSON.stringify(c), PRIVATE);
    const put = (key) => wrangler(["kv", "key", "put", key, "--path", file, "--namespace-id", state.settingsKv, "--remote"], { quiet: true });
    w = await put("config");
    // The copy a cold collector falls back to in a KV outage (shared/settings.js, BACKUP_KEY); best effort.
    if (w.ok) await put("config:last");
  } finally { clean(); process.off("exit", clean); }
  if (!w.ok) die("Couldn’t save your settings to KV. Run setup again.\n" + w.err);
}
// The domains on this account, as a starting list. Read with wrangler's own login (zone read).
async function zones() {
  const t = token();
  const names = [];
  for (let page = 1; page <= 4; page++) {
    const r = await cf(t, `/zones?per_page=50&page=${page}&account.id=${state.accountId}`).catch(() => null);
    if (!r || !r.ok || !Array.isArray(r.result)) break;
    names.push(...r.result.filter((z) => z.status === "active" || z.status === "pending").map((z) => z.name));
    if (r.result.length < 50) break;
  }
  return [...new Set(names)].sort();
}

// waggle.config.json uses the Workers’ validators: IDNs become punycode (bücher.de → xn--bcher-kva.de).
function readSeed() {
  const raw = readJSON(CONFIG, null);
  return { ...checkSeed(raw), origins: loadConfig(raw).origins };
}

function checkSeed(c) {
  if (!c || typeof c !== "object") die("waggle.config.json isn’t valid JSON. Fix it or delete it, then run setup again.");
  const sites = [...new Set((Array.isArray(c.sites) ? c.sites : []).map(cleanSite).filter(Boolean))];
  const bad = sites.filter((h) => !validSite(h));
  if (bad.length) die(`waggle.config.json has addresses Waggle can’t count: ${bad.join(", ")}. Use hosts only, like blog.example.com.`);
  if (sites.length > 100) die(`waggle.config.json lists ${sites.length} sites; Waggle counts up to 100.`);
  if (c.timezone && !validTz(c.timezone)) die(`waggle.config.json: “${c.timezone}” isn’t a timezone name (like Europe/London).`);
  // Every deploy writes the whole of Settings into this file, so a reinstall gets all of it back (funnels,
  // Ask, MCP, Search Console…), not only these three: checked as the Workers check it, known keys only.
  const seed = loadConfig({ ...c, sites });
  // The switches start off: the file is the last deploy's copy, and one turned off in Settings since then
  // (Agent access with a service token still allowed in Access, say) must not come back on by itself.
  const on = [["ask", "Ask AI"], ["mcp", "Agent access"], ["searchConsole", "Search Console"]].filter(([k]) => seed[k]);
  for (const [k] of on) seed[k] = false;
  if (on.length) flagWarn(`${on.map(([, l]) => l).join(", ").replace(/, ([^,]*)$/, " and $1")} ${on.length > 1 ? "start" : "starts"} off after a reinstall. Switch ${on.length > 1 ? "them" : "it"} on again in Settings if you use ${on.length > 1 ? "them" : "it"}.`);
  // Likewise your own visits: a copy from when they were Counted must not start storing them again.
  if (!seed.leaveMeOut) { seed.leaveMeOut = true; flagWarn("Your own visits are left out again after a reinstall; set them to Counted in Settings if you want them."); }
  return seed;
}

async function settings() {
  step("Choose your sites");
  const stored = await kvGet("config");
  if (stored) {
    done(`Waggle counts: ${stored.sites.join(", ") || "no sites yet"}`);
    note("Change sites, timezone and name in the console: Settings.");
    return stored;
  }
  if (existsSync(CONFIG)) {
    const c = readSeed();
    done(`using waggle.config.json: ${(c.sites || []).join(", ") || "no sites yet"}`);
    await kvPutConfig(c);
    return c;
  }
  const found = await zones();
  let sites = [];
  if (AGENT) {
    const f = flag("sites");
    if (f === undefined)
      need("sites", "pick the sites to count", [
        found.length ? `Which of these should Waggle count? ${found.join(", ")} (any, all, or none for now)` : "Which sites should Waggle count? Addresses like blog.example.com, or none for now.",
      ], { domains: found });
    sites = f.toLowerCase() === "none" ? [] : f.toLowerCase() === "all" ? [...found] : f.split(/[\s,]+/);
  } else if (found.length) {
    note("Domains on this account:");
    found.forEach((z, i) => say(`    ${DIM(String(i + 1).padStart(2) + ".")} ${z}`));
    // One domain is the default answer, so there Enter counts it and “none” is the way to skip.
    const a = await ask(`Which should Waggle count? Numbers like 1 3, “all”, or addresses. ${found.length === 1 ? "Enter counts it, “none” skips" : "Enter skips"} (add them later in Settings)`, { def: found.length === 1 ? "1" : "", kind: "sites", options: found });
    for (const part of a.trim().toLowerCase() === "none" ? [] : a.split(/[\s,]+/).filter(Boolean)) {
      if (part.toLowerCase() === "all") sites.push(...found);
      else if (/^\d+$/.test(part) && found[+part - 1]) sites.push(found[+part - 1]);
      else sites.push(part);
    }
  } else {
    note("No domains on this account yet. That’s fine: add sites later in Settings.");
    const a = await ask("Any sites to count now? Addresses like blog.example.com, or Enter to skip", { kind: "sites", options: [] });
    sites = a.trim().toLowerCase() === "none" ? [] : a.split(/[\s,]+/); // as at the prompt above, and --sites=none
  }
  const supplied = sites;
  sites = [...new Set(sites.map(cleanSite).filter(Boolean))];
  const bad = sites.filter((h) => !validSite(h));
  if (bad.length) flagWarn(`Skipped (not a web address): ${bad.join(", ")}`);
  sites = sites.filter(validSite);
  const ignored = sites.filter((s) => !countableSite(s));
  if (ignored.length) flagWarn(`Skipped hosts the collector ignores (use a public production host): ${ignored.join(", ")}.`);
  sites = sites.filter(countableSite);
  if (sites.length > 100) { flagWarn(`Waggle counts up to 100 sites; keeping the first 100 of ${sites.length}.`); sites = sites.slice(0, 100); }
  let tz = "";
  if (AGENT) {
    tz = flag("timezone") || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    if (!validTz(tz)) die(`--timezone=${tz} isn’t a timezone name. Use one like Europe/London.`);
  }
  else for (;;) {
    tz = await ask("Your timezone (days start at midnight here)", { def: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", kind: "tz" });
    if (validTz(tz)) break;
    warn("That isn’t a timezone name. Use one like Europe/London or America/New_York.");
  }
  const name = AGENT ? (flag("name") || "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 60) : await ask("Your name, for the greeting (optional)");
  const { origins } = loadConfig({ sites: supplied.filter((s) => sites.includes(cleanSite(s))) });
  const c = { name, timezone: tz, sites, origins };
  writeFileSync(CONFIG, JSON.stringify(c, null, 2) + "\n", PRIVATE);
  await kvPutConfig(c);
  done("saved. Change these any time in the console: Settings.");
  return c;
}

// ── names: setup never takes over a Worker or KV store this folder didn't make ────────────────────
// state.owned records what this folder created or adopted, by identity (Worker tag, KV id); uninstall
// removes only those. guard() runs before storage is made and again before every deploy, so a Worker
// that appears between runs (a resumed install) is caught too.
async function scan() {
  const list = await wrangler(["kv", "namespace", "list"], { quiet: true });
  let kvs = null;
  try { kvs = JSON.parse(list.out.slice(list.out.indexOf("["))); } catch {}
  if (!list.ok || !Array.isArray(kvs)) die("Couldn’t list the KV stores on this account. Nothing was changed; run it again in a minute.");
  const r = await cf(token(), `/accounts/${state.accountId}/workers/scripts`).catch(() => null);
  if (!r || !r.ok || !Array.isArray(r.result)) die("Couldn’t list the Workers on this account. Nothing was changed; run it again in a minute.");
  return scanOf(r.result, kvs);
}
async function guard() {
  const found = foreign(await scan(), state);
  if (!found.length) { if (state.pendingAdopt) { delete state.pendingAdopt; save(); } return; }
  const names = found.map(resLabel);
  const lines = [
    `This account already has ${names.join(", ")}, and this folder didn’t make ${found.length > 1 ? "them" : "it"}.`,
    "If it’s an earlier Waggle install of yours, setup can adopt it: it updates it in place, and npm run uninstall may remove it later.",
    "If it’s anything else, stop here: setup would overwrite it. Rename or remove it first.",
  ];
  if (AGENT) {
    // --adopt approves exactly what the last WAGGLE_NEED adopt listed; anything new asks again.
    if (!adoptApproved(found, state.pendingAdopt, process.argv.includes("--adopt"))) {
      state.pendingAdopt = found.map(resKey); save();
      need("adopt", "decide about what’s already there", [...lines, "Ask the person. If they say adopt, run it again with --adopt."], { resources: names });
    }
  } else {
    lines.forEach((l) => warn(l));
    const a = await ask("Type adopt to use them, or press Enter to stop");
    if (a !== "adopt") die("Stopped before changing anything. Rename or remove those, or run setup from the folder that made them.");
  }
  state.approved = [...new Set([...(state.approved || []), ...found.map(resKey)])];
  delete state.pendingAdopt;
  save();
  done(`adopting ${names.join(", ")}`);
}
const own = (k, v) => { state.owned = { ...(state.owned || {}), [k]: v }; save(); };
// Right after a Worker's own deploy succeeds: record its identity, as Cloudflare reports it now, before
// anything else can fail (a later step failing must never leave a deployed Worker known only by URL).
async function ownWorker(name) {
  for (let i = 0; i < 3; i++) {
    const r = await cf(token(), `/accounts/${state.accountId}/workers/scripts`).catch(() => null);
    const now = r && r.ok && Array.isArray(r.result) ? scanOf(r.result, []).workers : null;
    if (now && now[name] && (now[name].tag || now[name].created)) { own("worker:" + name, now[name]); return; }
    await new Promise((ok) => setTimeout(ok, 2000));
  }
  flagWarn(`Couldn’t record which Worker ${name} is; the next run asks before touching it, and npm run uninstall leaves it until a deploy records it.`);
}

// ── 4. deploy ────────────────────────────────────────────────────────────────
async function namespace(title, key) {
  if (state[key]) return;
  const list = await wrangler(["kv", "namespace", "list"], { quiet: true });
  let found = null;
  try { found = JSON.parse(list.out.slice(list.out.indexOf("["))).find((n) => n.title === title); } catch {}
  if (found) {
    // Reached only when guard() approved adopting this exact store.
    if (!(state.approved || []).includes(resKey({ kind: "kv", name: title, id: found.id }))) die(`A KV store named ${title} already exists and wasn’t adopted. ${DEPLOY_ONLY || UPDATE ? "Run npm run setup" : "Run it again"} to decide about it.`); // only setup asks; deploy and update would stop here every time
    state[key] = found.id; own("kv:" + title, { id: found.id, how: "adopted" }); done(`reusing ${title}`); return;
  }
  const r = await wrangler(["kv", "namespace", "create", title, "--update-config=false"], { quiet: true });
  const m = r.out.match(/"?id"?\s*[:=]\s*"([0-9a-f]{32})"/);
  if (!m) die(`Couldn’t create the KV namespace ${title}.\n` + r.err);
  state[key] = m[1];
  own("kv:" + title, { id: m[1], how: "created" });
  done(`created ${title}`);
}
async function kv() {
  step("Prepare storage");
  await namespace(KVS.saltKv, "saltKv");
  await namespace(KVS.settingsKv, "settingsKv");
}

// Seed today's and tomorrow's salts once, on the first run only (before the collector exists). The
// collector never makes one in a beacon (one writer per day: the hourly cron, and this first seed), so a fresh install counts people from its first visit. Only a key
// KV confirms is missing is written: a failed read never replaces a salt that may exist.
async function seedSalts(tz) {
  for (const key of saltKeys(tz)) {
    const has = await wrangler(["kv", "key", "get", key, "--namespace-id", state.saltKv, "--remote", "--text"], { quiet: true });
    const r = saltRead(has, key);
    if (r === "keep") continue;
    if (r === "fail") { flagWarn("Couldn’t check today’s people counter (KV didn’t answer); the collector’s hourly job makes it. People may show as incomplete for up to an hour."); continue; }
    const salt = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const w = await wrangler(["kv", "key", "put", key, salt, "--namespace-id", state.saltKv, "--ttl", String(SALT_TTL), "--remote"], { quiet: true });
    if (!w.ok) die("Couldn’t prepare today’s people counter (KV write failed). Run setup again.");
  }
}

// A brand-new account has no workers.dev subdomain yet; wrangler would try to claim one named after
// the folder. Register a neutral random one instead (wrangler's own login is allowed to).
async function subdomain() {
  const t = token();
  const path = `/accounts/${state.accountId}/workers/subdomain`;
  const got = await cf(t, path);
  if (got.ok && got.result && got.result.subdomain) return;
  // Register only when Cloudflare says there is none; any other failure stops here.
  const none = got.status === 404 || (got.errors || []).some((e) => /subdomain/i.test(e.message || "") || e.code === 10007);
  if (!none) die("Couldn’t check your workers.dev address. Try again in a minute.");
  note("Registering your workers.dev address…");
  for (let i = 0; i < 3; i++) {
    const name = "wgl" + [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const r = await cf(t, path, { method: "PUT", body: JSON.stringify({ subdomain: name }) });
    if (r.ok) { done(`${name}.workers.dev`); return; }
  }
  die("Couldn’t register a workers.dev subdomain. Open Workers & Pages in the dashboard once, then run setup again.");
}

// Analytics Engine has to be switched on once per account, in the dashboard (no API for it).
// `stopped` runs whenever the deploy didn't finish, before setup waits or stops.
async function deployWorker(dir, label, stopped = async () => {}) {
  for (;;) {
    const r = await wrangler(["deploy"], { cwd: join(ROOT, dir), quiet: true });
    if (r.ok) return r;
    await held(stopped); // a Ctrl+C meanwhile stops once what the deploy left behind is recorded
    if (/10089|enable Analytics Engine/i.test(r.all)) {
      if (AGENT) need("analytics-engine", "in the browser (one click, free)", [
        ["Open Analytics Engine and click Enable:", `https://dash.cloudflare.com/${state.accountId}/workers/analytics-engine`],
        "Tell your agent when it’s on.",
      ]);
      you("in the browser (one click, free)", [
        ["Open Analytics Engine and click Enable:", `https://dash.cloudflare.com/${state.accountId}/workers/analytics-engine`],
        "Come back here.",
      ]);
      await ask("Press Enter when it’s on", { kind: "enter", label: "It’s on" });
      continue;
    }
    process.stderr.write(r.all);
    die(`${label} deploy failed.`);
  }
}

// The collector's address as the owner left it: Custom Domains on the Worker and whether its
// workers.dev route is on. Read from Cloudflare before every deploy, so an update keeps a collector
// moved behind a WAF rule there (README, Limits). A Worker that doesn't exist yet: workers.dev, no domains.
async function collectorNow() {
  const t = token(), base = `/accounts/${state.accountId}/workers`;
  const [sub, dom] = await Promise.all([
    cf(t, `${base}/scripts/waggle-collector/subdomain`).catch(() => null),
    cf(t, `${base}/domains?service=waggle-collector`).catch(() => null),
  ]);
  if (sub && sub.status === 404 && dom && dom.ok && Array.isArray(dom.result) && !dom.result.length) return { workersDev: true, hosts: [], fresh: true }; // not deployed yet
  // Can't tell: fail closed. Never a cached or guessed value, since either could switch a workers.dev
  // route back on that the owner turned off (and let a WAF rule be bypassed).
  if (!sub || !sub.ok || !dom || !dom.ok || !Array.isArray(dom.result)) return null;
  const hosts = dom.result.filter((d) => d && d.service === "waggle-collector" && typeof d.hostname === "string").map((d) => d.hostname.toLowerCase());
  return { workersDev: sub.result ? sub.result.enabled !== false : true, hosts: [...new Set(hosts)].sort() };
}
// A Worker as Cloudflare lists it now: { tag, created }, null when there is none, undefined when unreadable.
async function workerNow(name) {
  const r = await cf(token(), `/accounts/${state.accountId}/workers/scripts`).catch(() => null);
  return r && r.ok && Array.isArray(r.result) ? scanOf(r.result, []).workers[name] || null : undefined;
}
// A first collector deploy that didn't finish: record by identity the Worker it left behind, if any, so only
// that Worker counts as this folder's own later (an adopted one with the same name keeps the owner's settings).
// `fresh`: no collector existed before this deploy, so any Worker there now is the one it made.
async function collectorStopped(fresh) {
  if (!fresh || state.collectorStarted !== true || state.collectorRoute) return;
  const w = await workerNow("waggle-collector");
  if (w === undefined) return; // can't tell: the next run treats it as someone else's
  if (w) state.collectorHalfMade = w; else state.collectorStarted = false; // nothing was made
  save();
}
async function checkRoute(want) {
  const got = await collectorNow().catch(() => null);
  if (!got) die("The collector is deployed, but its address settings (Custom Domains, workers.dev) couldn’t be read back from Cloudflare to confirm them. Check them in the dashboard (Workers & Pages → waggle-collector → Settings → Domains & Routes), then run it again.");
  if (got.fresh) return;
  const same = got.workersDev === want.workersDev && want.hosts.every((h) => got.hosts.includes(h));
  if (!same) flagWarn(`The collector’s address settings didn’t come out as expected (workers.dev ${got.workersDev ? "on" : "off"}, domains: ${got.hosts.join(", ") || "none"}). Check them in the dashboard: Workers & Pages → waggle-collector → Settings → Domains & Routes.`);
}

async function deploy(stored) {
  await subdomain();
  step("Deploy Waggle");
  await guard(); // a Worker that appeared since the last run is never overwritten unasked
  // The Workers build from waggle.config.json (git-ignored): written from your stored settings on every
  // deploy, so the bundled seed (the collector's last resort in a KV outage) is as fresh as this deploy.
  if (ensureSeed(CONFIG, stored, { refresh: !!stored })) note("wrote waggle.config.json from your settings (the build needs it)");
  try {
    const { buildConsole } = await import("./console-build.mjs");
    await buildConsole(ROOT);
  } catch (error) { die(`Couldn’t build the console: ${error.message}`); }
  note("the collector (public, write-only)…");
  let route = await collectorNow().catch(() => null);
  if (!route) die("Couldn’t read the collector’s address settings (Custom Domains, workers.dev) from Cloudflare. Nothing was deployed; run it again in a minute.");
  // A first deploy that stopped half way (Analytics Engine still off on a new account) leaves the Worker
  // with workers.dev off. That isn't the owner's choice: until a collector deploy has finished once, it goes public.
  // Whose Worker it is comes from the record, not from this run's flags: none existed when this folder started its
  // first deploy (fresh), and the one that deploy left behind was recorded by identity (collectorStopped). --adopt is
  // also passed to approve that very Worker, and by hand adoption is typed, so the flag said neither. With no record
  // (an install begun before this release) it could be an owner's: it keeps its settings, and NO_ADDRESS says what to switch on.
  const fresh = !!route.fresh;
  if (fresh) { state.collectorStarted = true; delete state.collectorHalfMade; save(); }
  const halfMade = !state.collectorRoute && !route.workersDev && !route.hosts.length && !!state.collectorHalfMade
    && sameWorker(state.collectorHalfMade, await workerNow("waggle-collector"));
  if (halfMade) route = { workersDev: true, hosts: [] }; // an adopted collector keeps the owner’s settings
  const NO_ADDRESS = "Waggle can’t tell the collector’s address: its workers.dev address is off and it has no Custom Domain. Add a Custom Domain to waggle-collector (Workers & Pages → waggle-collector → Settings → Domains & Routes) or switch its workers.dev route on, then run this again.";
  if (!route.workersDev && !route.hosts.length) {
    // Without an address the console would be deployed pointing at “undefined”: stop before deploying anything.
    if (!state.collector) die(NO_ADDRESS);
    flagWarn("The collector’s workers.dev address is off and it has no Custom Domain; setup keeps it that way, so check your sites reach it through a route of your own.");
  } else if (!route.workersDev || route.hosts.length) note(`keeping the collector’s address: ${route.hosts.join(", ") || "workers.dev"}${route.workersDev ? "" : " (workers.dev off)"}`);
  writeFileSync(join(ROOT, "collector/wrangler.jsonc"), renderCollector(readFileSync(join(ROOT, "collector/wrangler.template.jsonc"), "utf8"), { __SALT_KV_ID__: state.saltKv, __SETTINGS_KV_ID__: state.settingsKv, __ACCOUNT_ID__: state.accountId }, route));
  let r = await deployWorker("collector", "Collector", () => collectorStopped(fresh));
  await held(() => ownWorker("waggle-collector")); // before anything else can fail, Ctrl+C included
  delete state.collectorHalfMade;
  state.collectorRoute = { workersDev: route.workersDev, hosts: route.hosts };
  state.collectorDev = urlFrom(r.out) || state.collectorDev || (state.collector && /\.workers\.dev$/.test(state.collector) ? state.collector : "");
  state.collector = collectorUrl({ ...route, devUrl: state.collectorDev }) || state.collector;
  save();
  await checkRoute(route);
  if (!state.collector) die(NO_ADDRESS); // wrangler printed no workers.dev address
  done(`collector: ${state.collector}`);

  note("the console (private)…");
  render(join(ROOT, "console/wrangler.template.jsonc"), join(ROOT, "console/wrangler.jsonc"), {
    __COLLECTOR_URL__: state.collector, __SETTINGS_KV_ID__: state.settingsKv, __SALT_KV_ID__: state.saltKv, __ACCOUNT_ID__: state.accountId,
  });
  r = await deployWorker("console", "Console");
  await held(() => ownWorker("waggle"));
  state.console = urlFrom(r.out) || state.console;
  save();
  await meSecret();
  done(`console: ${state.console}${DEPLOY_ONLY ? "" : " (locked until the next step)"}`);
}

// The key that hashes your own network's IP (Settings → Your own visits). Made here, set on both
// Workers, never printed or written to a file; a rerun keeps the one already set.
async function meSecret() {
  // Skip only when both Workers really have it (a reinstall or a deleted Worker loses its secrets).
  const has = async (dir) => /"name":\s*"ME_KEY"/.test((await wrangler(["secret", "list"], { cwd: join(ROOT, dir), quiet: true })).out);
  if (state.meKey && await has("collector") && await has("console")) return;
  note("a key for leaving out your own visits…");
  const key = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
  for (const dir of ["collector", "console"]) {
    const s = await wrangler(["secret", "put", "ME_KEY"], { cwd: join(ROOT, dir), input: key, quiet: true });
    if (!s.ok) die(`Couldn’t set the key for your own visits on the ${dir}. Run it again.`);
  }
  state.meKey = true;
  save();
  done("your own visits are left out on the networks you open Waggle from");
}

// ── 5. Access: the dashboard does it in a few clicks; setup reads the result itself ───────────
// Once Access protects the console, opening it without a sign-in redirects to
// https://<team>.cloudflareaccess.com/cdn-cgi/access/login/<console host>?kid=<AUD>&meta=<signed JWT>.
// That redirect is the truth about what guards the console, so the AUD tag and the team address come
// from it (both are public identifiers). The policy has to cover every path, so the data API
// (/api/health) must redirect to the same Access app too. → { team, aud } or null while it isn't.
async function guarded(path) {
  const r = await fetch(state.console + path, { redirect: "manual" }).catch(() => null);
  return r && r.status >= 300 && r.status < 400 ? accessFrom(r.headers.get("location"), state.console) : null;
}
async function accessNow(tries) {
  for (let i = 0; i < tries; i++) {
    const got = await guarded("/");
    const api = got ? await guarded("/api/health") : null;
    if (got && api && api.aud === got.aud && api.team === got.team) {
      const k = await fetch(`https://${got.team}/cdn-cgi/access/certs`).catch(() => null); // the keys the Worker checks against
      if (k && k.ok) return got;
    }
    if (i === 0 && tries > 1) note("waiting for Access to take effect…");
    if (i < tries - 1) await new Promise((ok) => setTimeout(ok, 3000));
  }
  return null;
}
// The Access clicks. Your email by default; Cloudflare’s preset “Cloudflare account” policy lets in every
// member of the account, so it’s offered only for a sole owner or a team.
const ACCESS_CLICKS = (url, email) => [
  ["Open your console’s Access tab:", url],
  "If it says “Set up Zero Trust”: click it, pick any team name and the Free plan (the card asked for isn’t charged), then reopen the link.",
  `Click Protect this Worker behind Access → All traffic. For the policy, let in only ${email ? email : "your email address"}: a policy with Include → Emails → that address → Apply.`,
  "If the list only offers presets: in Zero Trust → Access controls → Policies, create an Allow policy with Include → Emails → that address, then pick it here.",
  "The preset Cloudflare account policy lets in every member of this Cloudflare account: fine when you’re the only one, or for a team that should all see the stats.",
];
async function lock() {
  step("Lock your console (Cloudflare Access, free)");
  const url = `https://dash.cloudflare.com/${state.accountId}/workers/services/view/waggle/production/access`;
  const clicks = ACCESS_CLICKS(url, state.email);
  // Read before this run marks it: only a person who was already shown the clicks (an earlier run) can
  // have just clicked Apply, so only then is it worth waiting for Access to take effect.
  const shownBefore = !!state.accessShown;
  let got = await accessNow(1); // already protected (a rerun, or done ahead of time)
  if (got && state.aud !== got.aud && !shownBefore) {
    // Protected before this install asked for it: an account-wide or older policy decides who gets in.
    flagWarn(`Access already guards this console with a policy setup didn’t make. Check who it lets in: Zero Trust → Access → Applications → the one for ${new URL(state.console).hostname} → Policies.`);
  }
  if (!got) {
    note("Only you (and the people you allow) can open the console. Access is part of Zero Trust,");
    note("free for up to 50 people.");
    state.accessShown = true; save(); // the person is shown the clicks; Access found after this is theirs
    if (AGENT) {
      // A rerun after “done”: they may have just clicked Apply, and it takes a few seconds. A first run
      // returns at once with the clicks to pass on, never a silent 90-second wait.
      if (shownBefore) got = await accessNow(30);
      if (!got) need("access", "in the browser", [...clicks, "Tell your agent when it says the Worker is protected."]);
    } else {
      you("in the browser", clicks);
      for (;;) {
        await ask("Press Enter once you’ve clicked Apply", { kind: "enter", label: "I’ve clicked Apply" });
        got = await accessNow(30);
        if (got) break;
        warn("The console isn’t fully behind Access yet (the page and its /api/ paths both need it). Check that you clicked Apply with All traffic, then press Enter again.");
      }
    }
  }
  // The Worker checks Access's token itself too; it stays locked until these two values exist.
  // Set every time (cheap): a secret deleted from the Worker would otherwise lock you out after sign-in.
  await accessSecrets(got);
  done(`locked: only people your Access policy allows can open it (${got.team})`);
  await checkCollector();
}

// The collector must stay public: sites load /w.js from it without a sign-in. An account-wide Access
// policy can cover it too; then every page view would bounce to a login page.
async function checkCollector() {
  let why = "";
  for (let i = 0; i < 6; i++) {
    const r = await fetch(state.collector + "/w.js", { redirect: "manual" }).catch(() => null);
    why = r ? collectorCheck(r.status, r.headers.get("content-type"), r.headers.get("location")) : "network";
    if (why === "ok" || why === "access") break;
    await new Promise((ok) => setTimeout(ok, 3000)); // a fresh workers.dev address can take a few seconds
  }
  if (why === "ok") {
    // The script loading isn't enough: page views go to /v, and a policy can cover just that path.
    // Only the collector's own success counts (204 for this empty beacon); a 403, 429, 5xx or no answer
    // means something in front of it (or an outage) would drop real page views.
    let v = null;
    for (let i = 0; i < 3; i++) {
      v = await fetch(state.collector + "/v", { method: "POST", body: "{}", redirect: "manual", headers: { "content-type": "text/plain" } }).catch(() => null);
      if (v && v.status >= 200 && v.status < 400) break;
      await new Promise((ok) => setTimeout(ok, 3000));
    }
    const vs = v ? collectorCheck(v.status, "javascript", v.headers.get("location")) : "network";
    const host = new URL(state.collector).hostname;
    if (vs === "access") die(`Cloudflare Access guards the collector’s /v path, so page views can’t reach it. In Zero Trust → Access → Applications, exclude ${host} from that policy (only the console should be behind Access), then run it again.`);
    if (v && v.status >= 300 && v.status < 400) die(`The collector’s /v path redirects (${v.status}), so page views can’t reach it. Check the rules in front of ${host}, then run it again.`);
    if (!v) die(`The collector’s /v path didn’t answer, so page views can’t reach it. Run it again in a minute; if it repeats, check the rules in front of ${host}.`);
    if (v.status < 200 || v.status >= 300) die(`The collector’s /v path answered ${v.status} instead of accepting a page view, so page views can’t reach it. ${v.status === 403 || v.status === 429 ? `Check the WAF and rate-limit rules in front of ${host}` : "Run it again in a minute; if it repeats, run npm run deploy"}, then run it again.`);
    done("collector answers publicly (/w.js and /v)"); return;
  }
  if (why === "access") die(`Cloudflare Access also guards the collector, so your sites can’t load it. In Zero Trust → Access → Applications, exclude ${new URL(state.collector).hostname} from the policy that covers it (only the console should be behind Access), then run it again.`);
  die(`The collector didn’t answer ${state.collector}/w.js with the script (${why}). Run it again in a minute; if it repeats, run npm run deploy.`);
}
// Redeploys check the same two things setup did, so an update never leaves a false “installed”.
// The console's own check of Access's token needs the app's audience and team.
async function accessSecrets(got) {
  for (const [k, v] of [["ACCESS_AUD", got.aud], ["ACCESS_TEAM", got.team]]) {
    const s = await wrangler(["secret", "put", k], { cwd: join(ROOT, "console"), input: v, quiet: true });
    if (!s.ok) die(`Couldn’t set ${k} on the console.\n` + s.err);
  }
  Object.assign(state, { team: got.team, aud: got.aud });
  save();
}
async function checkLive() {
  await checkCollector();
  const got = await accessNow(3);
  if (!got) die("The console isn’t fully behind Access (its page and its /api/ paths both need it). Open the console’s Access tab in the dashboard, check the policy covers All traffic, then run it again (npm run setup if it was never locked).");
  const ch = accessChange({ aud: state.aud, team: state.team }, got);
  await accessSecrets(got);
  if (ch !== "same") done(ch === "changed" ? `Access app changed; updated the console’s sign-in check (${got.team})` : `console’s sign-in check set (${got.team})`);
  done("console still locked, /api/ included");
}

// ── update and uninstall ─────────────────────────────────────────────────────────────────────
function update() {
  step("Get the latest Waggle");
  if (!existsSync(join(ROOT, ".git"))) die("This folder isn’t a git clone. Download the latest Waggle, copy .waggle-state.json and waggle.config.json into it, then run npm run deploy.");
  const git = (args) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  const origin = git(["remote", "get-url", "origin"]);
  if (origin.error) die(`Couldn’t start git: ${origin.error.message}`);
  if (origin.status !== 0 || !officialRemote(origin.stdout)) die("This folder’s git origin isn’t github.com/marele/waggle, so its updates can’t be trusted. Nothing was changed.");
  const dirty = git(["status", "--porcelain", "--untracked-files=no"]);
  if (dirty.status !== 0) die("Couldn’t check for local changes. Run git status before updating.");
  if (onlyLockfile(dirty.stdout)) {
    // npm rewrote package-lock.json (an `npm install` instead of `npm ci`): put it back, then pull.
    git(["checkout", "--", "package-lock.json"]);
    note("put package-lock.json back as released (npm had rewritten it)");
  } else if (dirty.stdout.trim()) die("You have local changes to Waggle’s files. Commit or stash them, then run npm run update again.");
  const before = readJSON(join(ROOT, "package.json"), {}).version;
  // Pull Waggle's own main explicitly (never whatever upstream the branch tracks).
  const pull = spawnSync("git", ["pull", "--ff-only", "origin", "main"], { cwd: ROOT, stdio: "inherit" });
  if (pull.error) die(`Couldn’t start git: ${pull.error.message}`);
  if (pull.status !== 0) die("Couldn’t pull the latest version (git pull --ff-only origin main).");
  // Provenance: the code about to be installed and run is exactly Waggle's released main.
  const heads = git(["rev-parse", "HEAD", "origin/main"]);
  const [head, main] = String(heads.stdout || "").trim().split(/\s+/);
  if (heads.status !== 0 || !head || head !== main) die("After the pull, this folder isn’t on Waggle’s released main (github.com/marele/waggle). Nothing was installed or deployed; check the folder (git log, git status).");
  const inst = npm(["ci", "--no-audit", "--no-fund"], { cwd: ROOT, stdio: "inherit" });
  if (inst.status !== 0) die("npm ci failed.");
  const after = readJSON(join(ROOT, "package.json"), {}).version;
  done(before === after ? `already on ${after}; redeploying anyway` : `${before} → ${after}`);
  // Re-run with the new code (this file may have changed too). The child takes the lock itself.
  releaseLock(LOCK);
  // The sign-in and account choices the person gave carry over to the child.
  const pass = process.argv.slice(2).filter((a) => a.startsWith("--account=") || a === "--device" || a === "--no-device");
  const r = spawnSync(process.execPath, [join(ROOT, "scripts/setup.mjs"), "--deploy-only", ...(AGENT ? ["--agent"] : []), ...pass], { cwd: ROOT, stdio: "inherit" });
  if (r.error) die(`Couldn’t restart setup: ${r.error.message}`);
  process.exit(r.status ?? 1);
}

async function uninstall() {
  // Only what this folder made or adopted: Workers whose current identity matches the recorded one,
  // KV stores by their recorded ids. Each through the API, one resource at a time (never wrangler's
  // delete, which also clears legacy Workers Sites stores by name, and never a forced delete).
  const plan = uninstallPlan(state, await scan());
  const del = plan.filter((x) => x.act === "delete").map((x) => x.name);
  const kvs = Object.keys(KVS).filter((k) => state[k] && state.owned && state.owned["kv:" + KVS[k]] && state.owned["kv:" + KVS[k]].id === state[k]);
  const unrecorded = Object.keys(KVS).filter((k) => state[k] && !kvs.includes(k));
  say(`\n${B("This removes from Cloudflare account “" + (state.accountName || state.accountId) + "”:")}`);
  if (del.length) note(`· the Workers ${del.join(" and ")}`);
  if (kvs.length) note(`· the KV stores ${kvs.map((k) => KVS[k]).join(" and ")} (salts and settings)`);
  for (const k of unrecorded) note(`· not the KV store ${KVS[k]}: this folder has no record of making or adopting it, so it stays`);
  for (const x of plan) {
    if (x.act === "changed") note(`· not ${x.name}: it isn’t the Worker this folder deployed (it was replaced since), so it stays`);
    if (x.act === "unknown") note(`· not ${x.name}: this folder has no record of which Worker it deployed; run npm run deploy once to record it, or delete it in the dashboard`);
  }
  you("afterwards (it can’t do these)", [
    "Take the script line off your sites, or it keeps calling a Worker that’s gone.",
    "Delete the console’s Access app: Zero Trust → Access → Applications → the one for the waggle Worker.",
    "Counted page views can’t be deleted early; Cloudflare drops them after about 90 days.",
  ]);
  if (AGENT && flag("confirm") !== "uninstall") need("confirm", "", ["Ask the person to confirm removing Waggle, then run it again with --confirm=uninstall."]);
  const a = AGENT ? "uninstall" : await ask("Type uninstall to go ahead");
  if (a !== "uninstall") { note("Nothing removed."); return; }
  // Workers first; the stores go only once no Waggle Worker is left (a live Worker would lose its data).
  // The identity is checked again right before each delete.
  let failed = 0;
  const urlKey = { waggle: "console", "waggle-collector": "collector" };
  const t = token(), base = `/accounts/${state.accountId}`;
  const now = (await scan()).workers;
  for (const x of plan) {
    const forget = () => { delete state[urlKey[x.name]]; if (state.owned) delete state.owned["worker:" + x.name]; save(); };
    if (x.act === "gone" || !now[x.name]) { done(`${x.name} was already gone`); forget(); continue; }
    if (x.act !== "delete" || !sameWorker(state.owned && state.owned["worker:" + x.name], now[x.name])) continue;
    const r = await cf(t, `${base}/workers/scripts/${x.name}`, { method: "DELETE" }).catch(() => null);
    if (r && (r.ok || r.status === 404)) { done(`removed ${x.name}`); forget(); }
    else { failed++; say(RED(`  ✗ couldn’t remove ${x.name}: ${((r && r.errors[0] && r.errors[0].message) || "Cloudflare didn’t answer").slice(0, 200)}`)); }
  }
  // Any Waggle-named Worker still there (one this folder can't confirm, or one made just before an
  // interrupted setup) may use the stores: they stay until it's resolved.
  const left = Object.keys((await scan()).workers);
  if (failed || left.length) die(`${failed ? "Couldn’t remove a Worker" : `${left.join(" and ")} ${left.length > 1 ? "are" : "is"} still on the account (see above)`}, so the stores stay too: a live Worker would lose its data. ${failed ? "Run npm run uninstall again." : "Delete it in the dashboard if it’s yours, then run npm run uninstall again."}`);
  for (const key of kvs) {
    const r = await cf(t, `${base}/storage/kv/namespaces/${state[key]}`, { method: "DELETE" }).catch(() => null);
    if (r && (r.ok || r.status === 404)) { done(`removed KV ${KVS[key]}`); delete state[key]; if (state.owned) delete state.owned["kv:" + KVS[key]]; save(); }
    else { failed++; say(RED(`  ✗ couldn’t remove a KV store: ${((r && r.errors[0] && r.errors[0].message) || "Cloudflare didn’t answer").slice(0, 200)}`)); }
  }
  if (failed) die("Some stores are left; run npm run uninstall again to finish.");
  for (const k of ["team", "aud", "installed", "accessShown", "meKey", "adopted", "approved", "pendingAdopt", "owned", "collectorRoute", "collectorDev", "collectorStarted", "collectorHalfMade", "warnings"]) delete state[k];
  save();
  say(`\n${GREEN(B("✓ Waggle is removed."))} ${DIM("Your waggle.config.json stays here if you install again.")}`);
}

const donePayload = (sites) => ({ console: state.console, collector: state.collector, snippet: `<script defer referrerpolicy="no-referrer" src="${state.collector}/w.js"></script>`, sites, ...(WARNINGS.length ? { warnings: WARNINGS } : {}) });

// ── run ──────────────────────────────────────────────────────────────────────
(async () => {
  say(B(UNINSTALL ? "Waggle uninstall" : UPDATE ? "Waggle update" : "Waggle setup"));
  // One run per checkout: two at once could both deploy, or both record what they made.
  if (!takeLock(LOCK)) die("Another Waggle setup is already running in this folder. Let it finish (or stop it), then run this again.");
  LOCKED = true; // from here every stop reaches the setup page (a refused run above tells it nothing)
  process.on("exit", () => releaseLock(LOCK));
  checkWranglerEnv();
  state = readState();
  for (const w of Array.isArray(state.warnings) ? state.warnings : []) if (typeof w === "string" && !WARNINGS.includes(w)) WARNINGS.push(w); // from runs that stopped for the person
  try { if (existsSync(STATE)) chmodSync(STATE, 0o600); } catch {} lockDown(); // owner-only, also for files from older versions
  if (!UNINSTALL && !UPDATE && !DEPLOY_ONLY) { STEPS = 5; note("Five steps, about 5 minutes. Lines marked ▶ are yours to do; ? asks you something."); }
  if (PAGE) {
    newRun({ run: RUN, steps: ["Sign in to Cloudflare", "Prepare storage", "Choose your sites", "Deploy Waggle", "Lock your console"], agent: AGENT });
    const pg = await pageStart().catch(() => null);
    if (pg) {
      PAGE_ON = true;
      say(`  ${DIM("Follow along in your browser:")} ${LINK(pg.url)}`);
      if (AGENT) say(`WAGGLE_PAGE ${pg.url}`);
      if (pg.fresh) openInBrowser(pg.url); // once per install; reruns reuse the open tab
    }
  }
  if (UPDATE) return update();
  if (UNINSTALL && !(state.accountId && (state.saltKv || state.settingsKv || state.console || state.collector))) die("This folder has no record of a Waggle install (.waggle-state.json), so nothing was removed. Run it from the folder you installed from.");
  await account();
  if (UNINSTALL) return uninstall();
  if (DEPLOY_ONLY) {
    if (!state.saltKv) die("Run npm run setup first.");
    await kv(); // installs from before Settings get their settings store here
    let stored = await kvGet("config");
    if (!stored && existsSync(CONFIG)) { stored = readSeed(); await kvPutConfig(stored); done("moved waggle.config.json into Settings"); }
    await deploy(stored);
    await checkLive();
    delete state.warnings; save(); // they reach the person below
    say(`\n${GREEN(B("✓ Deployed"))}${state.console ? "  " + LINK(state.console) : ""}`);
    if (AGENT) say(`WAGGLE_DONE ${JSON.stringify(donePayload((stored || {}).sites || []))}`);
    else say(`  ${DIM("Script line")}  ${donePayload([]).snippet}`); // the README's “prints the new script line”: after a move to a Custom Domain the sites need it
    return;
  }
  await guard();
  await kv();
  const c = await settings();
  // Salts have two writers only: this first seed, before any collector exists, and the collector's
  // hourly cron after. A resumed setup with a collector already deployed leaves them to the cron.
  if (!state.collector && !(state.owned && state.owned["worker:waggle-collector"])) await seedSalts(c.timezone || "UTC");
  else note("people counter: kept by the collector’s hourly job");
  await deploy(c);
  await lock();

  state.installed = true; delete state.warnings; save(); // they reach the person below
  say(`\n${GREEN(B("✓ Waggle is installed"))}`);
  say(`  ${DIM("Your console")}  ${LINK(state.console)}`);
  say(`  ${DIM("Sign in with")}  your Cloudflare login`);
  you("last step, on your sites", [
    ...(!(c.sites || []).length ? ["Open the console and add your sites in Settings."] : []),
    ["Add this line to every page, just before </head>:", donePayload(c.sites || []).snippet],
    "Open your site once. The visit shows in the console in about a minute.",
  ]);
  note("Your own visits are left out once you’ve opened the console (Settings → You).");
  emit({ t: "finish", ...donePayload(c.sites || []) });
  if (AGENT) say(`WAGGLE_DONE ${JSON.stringify(donePayload(c.sites || []))}`);
})().then(() => { if (RL) RL.close(); if (STOPWATCH) STOPWATCH(); }).catch((e) => die(e && e.message || String(e)));
