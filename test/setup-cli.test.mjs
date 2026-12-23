import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const aud = "a".repeat(64);
const team = "owner.cloudflareaccess.com";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "waggle-cli-")));
  for (const dir of ["scripts", "shared", "collector", "console"]) mkdirSync(join(root, dir));
  for (const file of ["package.json", "scripts/setup.mjs", "scripts/console-build.mjs", "scripts/lib.mjs", "scripts/page.mjs", "scripts/verify.mjs",
    "collector/wrangler.template.jsonc", "console/wrangler.template.jsonc"]) {
    cpSync(new URL("../" + file, import.meta.url), join(root, file));
  }
  cpSync(new URL("../shared", import.meta.url), join(root, "shared"), { recursive: true }); // every shared module setup may import

  mkdirSync(join(root, "node_modules/wrangler/bin"), { recursive: true });
  cpSync(new URL("../console/src", import.meta.url), join(root, "console/src"), { recursive: true, filter: (path) => !path.endsWith(".waggle-console.js") });
  cpSync(new URL("../console/client", import.meta.url), join(root, "console/client"), { recursive: true });
  symlinkSync(fileURLToPath(new URL("../node_modules/esbuild", import.meta.url)), join(root, "node_modules/esbuild"), "junction");
  const calls = join(root, "calls.jsonl");
  // With a scenario.json (scene()), wrangler and the API act like one account that changes between runs:
  // Workers appear when deployed, KV is files under kv/, and a deploy can fail (half-made or not).
  const SCENE = join(root, "scenario.json");
  writeFileSync(join(root, "node_modules/wrangler/bin/wrangler.js"), `
    const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
    const { join } = require("node:path");
    const argv = process.argv.slice(2), [cmd, sub, key] = argv;
    appendFileSync(${JSON.stringify(calls)}, JSON.stringify([process.cwd(), cmd, sub, key,
      cmd === "secret" && sub === "put" ? readFileSync(0, "utf8") : null]) + "\\n");
    const SC = ${JSON.stringify(SCENE)}, KV = ${JSON.stringify(join(root, "kv"))};
    if (existsSync(SC)) {
      const sc = JSON.parse(readFileSync(SC, "utf8")); sc.workers = sc.workers || [];
      appendFileSync(${JSON.stringify(join(root, "argv.jsonl"))}, JSON.stringify(argv) + "\\n");
      const opt = (k) => { const i = argv.indexOf(k); return i < 0 ? undefined : argv[i + 1]; };
      const file = (k) => join(KV, encodeURIComponent(k));
      const name = process.cwd().endsWith("collector") ? "waggle-collector" : "waggle";
      const save = () => writeFileSync(SC, JSON.stringify(sc));
      if (cmd === "whoami") console.log(JSON.stringify({ accounts: [{ id: "acme", name: "Acme" }] }));
      else if (cmd === "auth") console.log(JSON.stringify({ type: "oauth", token: "fake_token_for_local_tests_only" }));
      else if (cmd === "kv" && sub === "namespace" && key === "list") console.log(JSON.stringify(sc.namespaces || []));
      else if (cmd === "kv" && sub === "namespace" && key === "create") console.log('id = "' + (argv[3] === "waggle-salt" ? "a" : "b").repeat(32) + '"');
      else if (cmd === "kv" && sub === "key" && key === "get") {
        if (existsSync(file(argv[3]))) process.stdout.write(readFileSync(file(argv[3]), "utf8"));
        else { console.error("/values/" + argv[3] + " - 404"); process.exit(1); }
      } else if (cmd === "kv" && sub === "key" && key === "put") {
        if (sc.flood) process.stdout.write("x".repeat(65 * 1024 * 1024)); // past setup's maxBuffer: wrangler() can't read it
        else {
          mkdirSync(KV, { recursive: true });
          writeFileSync(file(argv[3]), opt("--path") !== undefined ? readFileSync(opt("--path"), "utf8") : argv[4]);
        }
      } else if (cmd === "deploy") {
        const fail = (sc.fail || {})[name];
        if (fail) {
          if (fail.halfMade && !sc.workers.some((w) => w.id === name)) { sc.workers.push({ id: name, tag: name + "-half" }); if (name === "waggle-collector") sc.collectorDev = false; save(); }
          console.error(fail.text || "deploy failed"); process.exit(1);
        }
        const dev = name !== "waggle-collector" || /"workers_dev": true/.test(readFileSync("wrangler.jsonc", "utf8"));
        if (!sc.workers.some((w) => w.id === name)) sc.workers.push({ id: name, tag: name + "-tag" });
        if (name === "waggle-collector") sc.collectorDev = dev;
        save();
        console.log(dev ? "https://" + name + ".acme.workers.dev" : "Deployed " + name);
      } else if (cmd === "secret" && sub === "list") console.log('[{"name":"ME_KEY"}]');
      else if (cmd !== "secret" || sub !== "put") process.exit(99);
    }
    else if (cmd === "whoami") console.log(JSON.stringify({ accounts: [{ id: "acme", name: "Acme" }] }));
    else if (cmd === "auth") console.log(JSON.stringify({ type: "oauth", token: "fake_token_for_local_tests_only" }));
    else if (cmd === "kv" && sub === "namespace") console.log("[]");
    else if (cmd === "kv" && sub === "key") console.log('{"sites":["example.com"]}');
    else if (cmd === "deploy") console.log("https://" + (process.cwd().endsWith("collector") ? "waggle-collector" : "waggle") + ".acme.workers.dev");
    else if (cmd === "secret" && sub === "list") console.log('[{"name":"ME_KEY"}]');
    else if (cmd !== "secret" || sub !== "put") process.exit(99);
  `);
  writeFileSync(join(root, "fetch.mjs"), `
    import { existsSync, readFileSync } from "node:fs";
    const real = globalThis.fetch, SC = ${JSON.stringify(SCENE)};
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      if (existsSync(SC)) {
        const sc = JSON.parse(readFileSync(SC, "utf8")), workers = sc.workers || [];
        if (url.hostname === "127.0.0.1") return real(input, init); // the setup page's own server
        if (url.hostname === "api.cloudflare.com") {
          if (url.pathname.endsWith("/workers/scripts")) return Response.json({ success: true, result: workers });
          if (url.pathname.endsWith("/scripts/waggle-collector/subdomain")) return workers.some((w) => w.id === "waggle-collector")
            ? Response.json({ success: true, result: { enabled: sc.collectorDev !== false } }) : Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 });
          if (url.pathname.endsWith("/workers/domains")) return Response.json({ success: true, result: [] });
          if (url.pathname.endsWith("/workers/subdomain")) return Response.json({ success: true, result: { subdomain: "acme" } });
          if (url.pathname.endsWith("/zones")) return Response.json({ success: true, result: (sc.zones || []).map((name) => ({ name, status: "active" })) });
        }
        if (url.hostname === "waggle.acme.workers.dev" && sc.access === false) return new Response("not behind Access yet");
      }
      if (url.hostname === "api.cloudflare.com") {
        if (init?.method === "DELETE") return Response.json({ success: false }, { status: 403 });
        if (url.pathname.endsWith("/workers/scripts")) {
          const workers = process.env.WAGGLE_TEST_SCENARIO === "kv" ? [] : [
            { id: "waggle", tag: "console-tag" }, { id: "waggle-collector", tag: "collector-tag" },
          ];
          return Response.json({ result: workers });
        }
        if (url.pathname.endsWith("/domains")) return Response.json({ result: [] });
        if (url.pathname.endsWith("/subdomain")) return Response.json({ result: { subdomain: "acme", enabled: true } });
      }
      if (url.hostname === "waggle-collector.acme.workers.dev") {
        if (url.pathname === "/w.js") return new Response("", { headers: { "content-type": "application/javascript" } });
        if (url.pathname === "/v") return new Response(null, { status: 204 });
      }
      if (url.hostname === "waggle.acme.workers.dev") {
        return Response.redirect("https://${team}/cdn-cgi/access/login/" + url.hostname + "?kid=${aud}");
      }
      if (url.hostname === "${team}" && url.pathname === "/cdn-cgi/access/certs") return new Response();
      throw new Error("Unexpected mocked request: " + input);
    };
  `);
  const env = { ...process.env, WAGGLE_NO_OPEN: "1" };
  for (const k of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_BASE_URL", "NODE_OPTIONS", "CI", "WAGGLE_AGENT"]) delete env[k];
  t.after(() => {
    try { process.kill(JSON.parse(readFileSync(join(root, ".waggle-page.json"), "utf8")).pid); } catch {} // a setup page a test started
    rmSync(root, { recursive: true, force: true });
  });
  const raw = (args, { env: extraEnv, input } = {}) => {
    const r = spawnSync(process.execPath, ["--import", "./fetch.mjs", "scripts/setup.mjs", ...args],
      { cwd: root, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 20_000, input });
    assert.ifError(r.error);
    return r;
  };
  const lines = (file) => existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return {
    root, calls, state: join(root, ".waggle-state.json"), env, raw,
    run: (args, extraEnv) => raw(["--agent", "--no-page", ...args], { env: extraEnv }),
    scene(o) { if (o) writeFileSync(SCENE, JSON.stringify(o)); return JSON.parse(readFileSync(SCENE, "utf8")); },
    kv: (key) => existsSync(join(root, "kv", encodeURIComponent(key))) ? JSON.parse(readFileSync(join(root, "kv", encodeURIComponent(key)), "utf8")) : null,
    argv: () => lines("argv.jsonl"),
    events: () => lines(".waggle-setup.jsonl"),
    readState: () => JSON.parse(readFileSync(join(root, ".waggle-state.json"), "utf8")),
    workersDev: () => (readFileSync(join(root, "collector/wrangler.jsonc"), "utf8").match(/"workers_dev": (true|false)/) || [])[1],
  };
}

test("setup stops on corrupt state before Wrangler and preserves it for recovery", (t) => {
  const f = fixture(t);
  for (const invalid of ["", '{"accountId":', "null", "[]"]) {
    writeFileSync(f.state, invalid);
    const r = f.run([]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /WAGGLE_FAIL .*\.waggle-state\.json.*Restore it from a backup or repair it/);
    assert.equal(readFileSync(f.state, "utf8"), invalid);
    assert.equal(existsSync(f.calls), false);
  }
});

test("setup saves state by replacing the file with a private sibling", (t) => {
  const f = fixture(t);
  const old = '{"accountId":"acme","keep":true}';
  const original = join(f.root, "original-state");
  writeFileSync(f.state, old, { mode: 0o644 });
  linkSync(f.state, original);
  const r = f.run(["--deploy-only"]);
  assert.match(r.stdout, /WAGGLE_FAIL Run npm run setup first/);
  assert.equal(readFileSync(original, "utf8"), old);
  assert.deepEqual(JSON.parse(readFileSync(f.state, "utf8")), { accountId: "acme", keep: true, accountName: "Acme", email: "" });
  if (process.platform !== "win32") assert.equal(statSync(f.state).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(f.root).filter((name) => name.startsWith(".waggle-state")), [".waggle-state.json"]);
});

test("deploy restores both console Access secrets even when the live values match local state", (t) => {
  const f = fixture(t);
  writeFileSync(f.state, JSON.stringify({
    accountId: "acme", saltKv: "salt", settingsKv: "settings", meKey: true, aud, team,
    owned: { "worker:waggle": { tag: "console-tag" }, "worker:waggle-collector": { tag: "collector-tag" } },
  }));
  const r = f.run(["--deploy-only"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /WAGGLE_DONE /);
  const writes = readFileSync(f.calls, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    .filter(([, cmd, sub]) => cmd === "secret" && sub === "put");
  assert.deepEqual(writes, [
    [join(f.root, "console"), "secret", "put", "ACCESS_AUD", aud],
    [join(f.root, "console"), "secret", "put", "ACCESS_TEAM", team],
  ]);
});

test("uninstall reports remaining Workers and failed KV deletions through WAGGLE_FAIL", (t) => {
  const f = fixture(t);
  writeFileSync(f.state, JSON.stringify({ accountId: "acme", saltKv: "salt", console: "https://waggle.acme.workers.dev",
    owned: { "kv:waggle-salt": { id: "salt" } } }));
  for (const [scenario, message] of [
    ["worker", /WAGGLE_FAIL .*still on the account.*the stores stay too/],
    ["kv", /WAGGLE_FAIL Some stores are left; run npm run uninstall again to finish\./],
  ]) {
    const r = f.run(["--uninstall", "--confirm=uninstall"], { WAGGLE_TEST_SCENARIO: scenario });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, message);
  }
});

test("setup rejects every Wrangler dotenv file and the API endpoint override before invoking Wrangler", (t) => {
  const f = fixture(t);
  for (const dir of ["", "console", "collector"]) {
    for (const name of [".env", ".env.local"]) {
      const file = join(dir, name);
      writeFileSync(join(f.root, file), "");
      const r = f.run([]);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.ok(r.stdout.includes(`WAGGLE_FAIL Move ${file} out of the Waggle folder`), r.stdout);
      rmSync(join(f.root, file));
    }
  }
  for (const args of [[], ["--update"], ["--deploy-only"], ["--uninstall"]]) {
    const r = f.run(args, { CLOUDFLARE_API_BASE_URL: "" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /WAGGLE_FAIL Unset CLOUDFLARE_API_BASE_URL/);
  }
  assert.equal(existsSync(f.calls), false);
});

const FUNNEL = { id: "signup", name: "Signup", site: "example.com", within: 7, count: "people", steps: [{ kind: "page", key: "/" }, { kind: "page", key: "/thanks" }] };

test("a reinstall seeds Settings from waggle.config.json with known, checked keys only", (t) => {
  const f = fixture(t);
  f.scene({});
  writeFileSync(join(f.root, "waggle.config.json"), JSON.stringify({ name: "Ada", timezone: "UTC", sites: ["example.com"], funnels: [FUNNEL], askCap: 99999, privateNote: "local only", junk: { a: "<script>" } }));
  const r = f.run(["--timezone=UTC"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const key of ["config", "config:last"]) {
    const c = f.kv(key);
    assert.equal(c.privateNote, undefined, key);
    assert.equal(c.junk, undefined, key);
    assert.equal(c.askCap, 100, key);
    assert.deepEqual(c.sites, ["example.com"], key);
    assert.deepEqual(c.funnels.map((x) => x.id), ["signup"], key); // a reinstall keeps funnels
  }
});

test("a reinstall starts Ask AI, Agent access and Search Console off, and says so", (t) => {
  const f = fixture(t);
  f.scene({});
  // The file is the last deploy's copy: a switch turned off in Settings since then is still on here.
  writeFileSync(join(f.root, "waggle.config.json"), JSON.stringify({ name: "", timezone: "UTC", sites: ["example.com"], funnels: [FUNNEL], ask: true, mcp: true, searchConsole: true }));
  const r = f.run(["--timezone=UTC"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const key of ["config", "config:last"]) {
    const c = f.kv(key);
    assert.deepEqual([c.ask, c.mcp, c.searchConsole], [false, false, false], key);
    assert.equal(c.funnels.length, 1, key);
  }
  const done = JSON.parse(r.stdout.match(/^WAGGLE_DONE (.*)$/m)[1]);
  assert.ok(done.warnings.some((w) => /Ask AI, Agent access and Search Console.*Settings/.test(w)), done.warnings);
});

test("a reinstall leaves your own visits out again, and says so", (t) => {
  const f = fixture(t);
  f.scene({});
  // An old copy from when “Your own visits” was Counted: a reinstall must not start storing them by itself.
  writeFileSync(join(f.root, "waggle.config.json"), JSON.stringify({ name: "", timezone: "UTC", sites: ["example.com"], leaveMeOut: false }));
  const r = f.run(["--timezone=UTC"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const key of ["config", "config:last"]) assert.equal(f.kv(key).leaveMeOut, true, key);
  const done = JSON.parse(r.stdout.match(/^WAGGLE_DONE (.*)$/m)[1]);
  assert.ok(done.warnings.some((w) => /own visits.*Settings/.test(w)), done.warnings);
});

test("Settings reach KV from a private file, never as one long command-line argument", (t) => {
  const f = fixture(t);
  f.scene({});
  writeFileSync(join(f.root, "waggle.config.json"), JSON.stringify({ name: "Ada", timezone: "UTC", sites: ["example.com"], funnels: [FUNNEL] }));
  const r = f.run(["--timezone=UTC"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const puts = f.argv().filter((a) => a[0] === "kv" && a[1] === "key" && a[2] === "put" && /^config/.test(a[3]));
  assert.deepEqual(puts.map((a) => a[3]), ["config", "config:last"]);
  for (const a of puts) {
    assert.ok(!a.some((x) => x.includes("{")), a.join(" ")); // Windows caps a command line at 32,767 characters
    assert.equal(existsSync(a[a.indexOf("--path") + 1]), false); // removed once wrangler has read it
  }
  assert.equal(f.kv("config").name, "Ada");
});

test("the private Settings file is removed when wrangler can't be run for it, too", (t) => {
  const f = fixture(t);
  f.scene({ flood: true });
  const tmp = join(f.root, "tmp");
  mkdirSync(tmp);
  writeFileSync(join(f.root, "waggle.config.json"), JSON.stringify({ name: "Ada", timezone: "UTC", sites: ["example.com"], funnels: [FUNNEL] }));
  const r = f.run(["--timezone=UTC"], { TMPDIR: tmp });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /WAGGLE_FAIL Couldn’t start wrangler/);
  assert.deepEqual(readdirSync(tmp), []);
});

const AE = { halfMade: true, text: "code: 10089 You need to enable Analytics Engine" };
const ARGS = ["--sites=none", "--timezone=UTC"];

test("a collector this folder's stopped first deploy left behind gets its workers.dev address", (t) => {
  const f = fixture(t);
  f.scene({ fail: { "waggle-collector": AE } });
  let r = f.run(ARGS);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /WAGGLE_NEED analytics-engine/);
  f.scene({ ...f.scene(), fail: {} }); // Analytics Engine is on now; the half-made Worker has workers.dev off
  r = f.run(ARGS);
  assert.match(r.stdout, /WAGGLE_NEED adopt/);
  r = f.run([...ARGS, "--adopt"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(f.workersDev(), "true");
  assert.match(r.stdout, /WAGGLE_DONE .*waggle-collector\.acme\.workers\.dev/);
});

test("a collector adopted after a half-made one never takes its place as this folder's own", (t) => {
  const f = fixture(t);
  f.scene({ fail: { "waggle-collector": AE } });
  let r = f.run(ARGS); // leaves a half-made collector, recorded by identity
  assert.match(r.stdout, /WAGGLE_NEED analytics-engine/);
  // The owner replaces it with their own (workers.dev on); it is adopted, and its deploy fails.
  f.scene({ workers: [{ id: "waggle-collector", tag: "owner-B" }], collectorDev: true, fail: { "waggle-collector": { text: "network error" } } });
  assert.match(f.run(ARGS).stdout, /WAGGLE_NEED adopt/);
  r = f.run([...ARGS, "--adopt"]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  // They switch its workers.dev off (a route of their own); the next run keeps it that way.
  f.scene({ ...f.scene(), collectorDev: false, fail: {} });
  r = f.run([...ARGS, "--adopt"]);
  if (/WAGGLE_NEED adopt/.test(r.stdout)) r = f.run([...ARGS, "--adopt"]);
  assert.equal(f.scene().collectorDev, false, r.stdout);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /WAGGLE_FAIL Waggle can’t tell the collector’s address/);
});

test("a first deploy that made nothing never makes a later, adopted collector this folder's own", (t) => {
  const f = fixture(t);
  f.scene({ fail: { "waggle-collector": { text: "network error" } } });
  let r = f.run(ARGS);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  // Someone's own collector appears, with workers.dev switched off on purpose (behind a route of theirs).
  f.scene({ workers: [{ id: "waggle-collector", tag: "owner-tag" }], collectorDev: false });
  r = f.run(ARGS);
  assert.match(r.stdout, /WAGGLE_NEED adopt/);
  r = f.run([...ARGS, "--adopt"]);
  assert.equal(f.scene().collectorDev, false, r.stdout); // its workers.dev address stays off
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /WAGGLE_FAIL Waggle can’t tell the collector’s address/);
});

test("an install begun under the previous release never switches on a collector's workers.dev address it can't place", (t) => {
  // What the previous release left after its stores were made: it recorded nothing about the collector, so a
  // waggle-collector with workers.dev off is either the one its stopped first deploy left behind or an owner's.
  const created = (id) => ({ id, how: "created" });
  const legacy = { accountId: "acme", accountName: "Acme", saltKv: "a".repeat(32), settingsKv: "b".repeat(32),
    owned: { "kv:waggle-salt": created("a".repeat(32)), "kv:waggle-settings": created("b".repeat(32)) } };
  for (const how of ["agent --adopt", "adopt typed"]) {
    const f = fixture(t);
    writeFileSync(f.state, JSON.stringify(legacy));
    f.scene({ workers: [{ id: "waggle-collector", tag: "owner-tag" }], collectorDev: false });
    mkdirSync(join(f.root, "kv"));
    writeFileSync(join(f.root, "kv/config"), JSON.stringify({ name: "", timezone: "UTC", sites: [] }));
    let r;
    if (how === "agent --adopt") {
      assert.match(f.run(ARGS).stdout, /WAGGLE_NEED adopt/);
      r = f.run([...ARGS, "--adopt"]);
    } else r = f.raw(["--no-page"], { input: "adopt\n" });
    assert.equal(r.status, 1, how + "\n" + r.stdout + r.stderr);
    assert.match(r.stdout, /Waggle can’t tell the collector’s address/, how);
    assert.equal(f.scene().collectorDev, false, how); // the owner's choice stays
    assert.equal(f.argv().some((a) => a[0] === "deploy"), false, how);
  }
});

test("a collector adopted after this release's own install stopped before its deploy keeps the owner's settings", (t) => {
  const f = fixture(t);
  f.scene({});
  let r = f.run(["--timezone=UTC"]); // stops at the sites question, after the stores are made
  assert.match(r.stdout, /WAGGLE_NEED sites/);
  f.scene({ workers: [{ id: "waggle-collector", tag: "owner-tag" }], collectorDev: false });
  r = f.run(ARGS);
  assert.match(r.stdout, /WAGGLE_NEED adopt/);
  r = f.run([...ARGS, "--adopt"]);
  assert.equal(f.scene().collectorDev, false, r.stdout);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /WAGGLE_FAIL Waggle can’t tell the collector’s address/);
});

test("a collector with no address stops setup with the reason before it is deployed", (t) => {
  const f = fixture(t);
  f.scene({ fail: { "waggle-collector": { text: "network error" } } });
  f.run(ARGS);
  f.scene({ workers: [{ id: "waggle-collector", tag: "owner-tag" }], collectorDev: false });
  f.run(ARGS);
  const before = readFileSync(f.calls, "utf8");
  const r = f.run([...ARGS, "--adopt"]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /WAGGLE_FAIL Waggle can’t tell the collector’s address/);
  assert.doesNotMatch(r.stdout, /route of your own/);
  const after = readFileSync(f.calls, "utf8").slice(before.length).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(after.filter(([, cmd]) => cmd === "deploy"), []);
  assert.equal(existsSync(join(f.root, "console/wrangler.jsonc")), false);
});

test("“none” skips at the sites question, with one domain on the account or none", (t) => {
  for (const zones of [["solo.example"], []]) {
    const f = fixture(t);
    f.scene({ zones });
    const r = f.raw(["--no-page"], { input: "none\nUTC\n\n" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    if (zones.length) assert.match(r.stdout, /Enter counts it, “none” skips/);
    assert.deepEqual(JSON.parse(readFileSync(join(f.root, "waggle.config.json"), "utf8")).sites, []);
    assert.doesNotMatch(r.stdout, /Skipped/);
  }
});

test("agent mode: a warning from a run that stopped for the person reaches the WAGGLE_DONE that follows, once", (t) => {
  const f = fixture(t);
  f.scene({ access: false });
  const args = ["--sites=example.com,bad", "--timezone=UTC"];
  let r = f.run(args);
  assert.match(r.stdout, /Skipped \(not a web address\): bad/);
  assert.match(r.stdout, /WAGGLE_NEED access/); // the usual first stop: Access isn't switched on yet
  f.scene({ ...f.scene(), access: true });
  const done = (out) => JSON.parse(out.match(/^WAGGLE_DONE (.*)$/m)[1]);
  r = f.run(args);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(done(r.stdout).warnings, ["Skipped (not a web address): bad"]);
  r = f.run(["--deploy-only"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(done(r.stdout).warnings, undefined);
});

test("the setup page hears every stop of the run that holds the lock, and nothing from a refused second run", (t) => {
  const f = fixture(t);
  const log = join(f.root, ".waggle-setup.jsonl");
  const earlier = [{ t: "run", run: "aaaa", at: 1 }, { t: "need", what: "access", at: 2 }];
  writeFileSync(log, earlier.map((e) => JSON.stringify(e) + "\n").join(""));
  writeFileSync(join(f.root, ".waggle-lock"), String(process.pid)); // a run in progress
  let r = f.raw(["--agent", "--sites=none"]);
  assert.match(r.stdout, /WAGGLE_FAIL Another Waggle setup is already running/);
  assert.deepEqual(f.events(), earlier);
  rmSync(join(f.root, ".waggle-lock"));
  writeFileSync(join(f.root, ".env"), "");
  r = f.raw(["--agent", "--sites=none"]);
  assert.match(r.stdout, /WAGGLE_FAIL Move \.env out/);
  assert.deepEqual(f.events().slice(-1).map((e) => [e.t, e.text]), [["fail", "Move .env out of the Waggle folder before rerunning. Wrangler would load it and Waggle doesn’t need it."]]);
  assert.equal(existsSync(join(f.root, ".waggle-lock")), false);
});

test("Ctrl+C at a question stops setup and tells the setup page", { skip: process.platform === "win32" && "no SIGINT to a child on Windows" }, async (t) => {
  const f = fixture(t);
  f.scene({ zones: ["solo.example"] });
  const p = spawn(process.execPath, ["--import", "./fetch.mjs", "scripts/setup.mjs"], { cwd: f.root, env: f.env, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => p.kill("SIGKILL"));
  const exited = new Promise((ok) => p.once("exit", (code, signal) => ok({ code, signal })));
  let out = "";
  await new Promise((ok, no) => {
    p.stdout.on("data", (d) => { out += d; if (/Which should Waggle count/.test(out)) ok(); });
    setTimeout(() => no(new Error("never asked: " + out)), 15_000);
  });
  p.kill("SIGINT");
  assert.deepEqual(await exited, { code: 130, signal: null });
  const last = f.events().pop();
  assert.equal(last.t, "fail");
  assert.match(last.text, /stopped \(Ctrl\+C\).*npm run setup/);
  assert.equal(existsSync(join(f.root, ".waggle-lock")), false);
});

test("Ctrl+C while setup waits on wrangler stops it before the next wrangler call", { skip: process.platform === "win32" && "no SIGINT to a child on Windows" }, async (t) => {
  const f = fixture(t);
  f.scene({});
  // Storage's first lookup takes a while, as a real one can: Ctrl+C lands while setup waits on it.
  const bin = join(f.root, "node_modules/wrangler/bin"), mark = join(f.root, "listing");
  cpSync(join(bin, "wrangler.js"), join(bin, "real.cjs"));
  writeFileSync(join(bin, "wrangler.js"), `
    const fs = require("node:fs"), a = process.argv.slice(2);
    if (a[0] === "kv" && a[1] === "namespace" && a[2] === "list") {
      fs.appendFileSync(${JSON.stringify(mark)}, "x");
      if (fs.readFileSync(${JSON.stringify(mark)}, "utf8").length === 2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
    }
    require("./real.cjs");
  `);
  const p = spawn(process.execPath, ["--import", "./fetch.mjs", "scripts/setup.mjs", "--agent", "--no-page", "--sites=none", "--timezone=UTC"], { cwd: f.root, env: f.env, stdio: "ignore" });
  t.after(() => p.kill("SIGKILL"));
  const exited = new Promise((ok) => p.once("exit", (code, signal) => ok({ code, signal })));
  const count = () => existsSync(mark) ? readFileSync(mark, "utf8").length : 0;
  for (let i = 0; i < 150 && count() < 2; i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(count(), 2, "never reached storage");
  p.kill("SIGINT"); // to setup itself, as an agent harness or kill -INT sends it
  const { code, signal } = await exited;
  assert.deepEqual({ code, signal }, { code: 130, signal: null });
  await new Promise((ok) => setTimeout(ok, 2000)); // the lookup finishes on its own
  assert.deepEqual(f.argv().filter((a) => a[0] === "kv" && a[2] === "create"), []);
});

// One wrangler call (the first whose arguments pass `when`, a JS expression over `a`) takes a while, as a real
// one can; it writes its arguments to `mark` as it starts. Ctrl+C goes to setup itself while it waits there.
async function ctrlCDuring(t, f, when, args) {
  const bin = join(f.root, "node_modules/wrangler/bin"), mark = join(f.root, "slow-call");
  cpSync(join(bin, "wrangler.js"), join(bin, "real.cjs"));
  writeFileSync(join(bin, "wrangler.js"), `
    const fs = require("node:fs"), a = process.argv.slice(2), mark = ${JSON.stringify(mark)};
    if ((${when}) && !fs.existsSync(mark)) { fs.writeFileSync(mark, JSON.stringify(a)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); }
    require("./real.cjs");
  `);
  const p = spawn(process.execPath, ["--import", "./fetch.mjs", "scripts/setup.mjs", ...args], { cwd: f.root, env: f.env, stdio: "ignore" });
  t.after(() => p.kill("SIGKILL"));
  const exited = new Promise((ok) => p.once("exit", (code, signal) => ok({ code, signal })));
  for (let i = 0; i < 150 && !existsSync(mark); i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.ok(existsSync(mark), "never reached the slow call");
  p.kill("SIGINT");
  const end = await exited;
  await new Promise((ok) => setTimeout(ok, 2000)); // the slow call finishes on its own
  return { ...end, call: JSON.parse(readFileSync(mark, "utf8")) };
}

test("Ctrl+C while settings upload to KV still removes the private temp copy", { skip: process.platform === "win32" && "no SIGINT to a child on Windows" }, async (t) => {
  const f = fixture(t);
  f.scene({});
  const { code, signal, call } = await ctrlCDuring(t, f, `a[0] === "kv" && a[2] === "put" && a[3] === "config"`, ["--agent", "--no-page", "--sites=none", "--timezone=UTC"]);
  assert.deepEqual({ code, signal }, { code: 130, signal: null });
  const file = call[call.indexOf("--path") + 1];
  assert.match(file, /config\.json$/);
  assert.equal(existsSync(file), false, "the temp settings file stayed on disk");
  assert.equal(existsSync(join(file, "..")), false, "the temp folder stayed on disk");
  assert.deepEqual(f.argv().filter((a) => a[0] === "kv" && a[2] === "put" && a[3] === "config:last"), []); // nothing more after Ctrl+C
});

test("Ctrl+C while a KV store is created still records it as this folder’s own", { skip: process.platform === "win32" && "no SIGINT to a child on Windows" }, async (t) => {
  const f = fixture(t);
  f.scene({});
  const { code, signal } = await ctrlCDuring(t, f, `a[0] === "kv" && a[2] === "create" && a[3] === "waggle-salt"`, ["--agent", "--no-page", "--sites=none", "--timezone=UTC"]);
  assert.deepEqual({ code, signal }, { code: 130, signal: null });
  const s = f.readState();
  assert.equal(s.saltKv, "a".repeat(32));
  assert.deepEqual(s.owned["kv:waggle-salt"], { id: "a".repeat(32), how: "created" });
  assert.deepEqual(f.argv().filter((a) => a[0] === "kv" && a[2] === "create").map((a) => a[3]), ["waggle-salt"]); // not the settings store
});

test("Ctrl+C while setup looks up the login tells the setup page and frees the folder", { skip: process.platform === "win32" && "no SIGINT to a child on Windows" }, async (t) => {
  const f = fixture(t);
  f.scene({});
  const { code, signal } = await ctrlCDuring(t, f, `a[0] === "whoami"`, ["--agent", "--sites=none", "--timezone=UTC"]);
  assert.deepEqual({ code, signal }, { code: 130, signal: null });
  const last = f.events().pop();
  assert.equal(last.t, "fail");
  assert.match(last.text, /stopped \(Ctrl\+C\).*npm run setup/);
  assert.equal(existsSync(join(f.root, ".waggle-lock")), false);
  assert.deepEqual(f.argv().filter((a) => a[0] !== "whoami"), []);
});

// A real terminal: the question reads it raw, so Ctrl+C arrives as a key for readline, not as a signal.
const PTY = [
  "import os, pty, select, sys, time",
  "root, node = sys.argv[1], sys.argv[2]",
  "pid, fd = pty.fork()",
  "if pid == 0:",
  "    os.chdir(root); os.execv(node, [node, '--import', './fetch.mjs', 'scripts/setup.mjs', '--no-page'])",
  "buf, t0, sent = b'', time.time(), None",
  "while time.time() - t0 < 30:",
  "    if select.select([fd], [], [], 0.2)[0]:",
  "        try: buf += os.read(fd, 4096)",
  "        except OSError: pass",
  "    if sent is None and b'Which should Waggle count' in buf:",
  "        time.sleep(0.3); os.write(fd, b'\\x03'); sent = time.time()",
  "    if sent is not None:",
  "        p, st = os.waitpid(pid, os.WNOHANG)",
  "        if p: print('EXIT', os.waitstatus_to_exitcode(st)); sys.exit(0)",
  "        if time.time() - sent > 8: break",
  "print('RUNNING' if sent else 'NEVER-ASKED'); os.kill(pid, 9)",
].join("\n");
test("Ctrl+C at a question in a real terminal stops setup", { skip: process.platform === "win32" && "no pty on Windows" }, (t) => {
  const f = fixture(t);
  f.scene({ zones: ["solo.example"] });
  const r = spawnSync("python3", ["-I", "-c", PTY, f.root, process.execPath], { env: f.env, encoding: "utf8", timeout: 45_000 });
  if (r.error && r.error.code === "ENOENT") return t.skip("no python3 for a pty");
  assert.match(r.stdout, /^EXIT 130$/m, r.stdout + r.stderr);
  assert.equal(existsSync(join(f.root, ".waggle-lock")), false);
});

test("Ctrl+C during npm run update stops it before anything is installed or deployed", { skip: process.platform === "win32" && "no SIGINT to a child on Windows" }, async (t) => {
  const f = fixture(t);
  mkdirSync(join(f.root, ".git"));
  const bin = join(f.root, "fakebin"), log = join(f.root, "steps.log");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh
echo "git $1" >> ${JSON.stringify(log)}
case "$1" in
  remote) echo https://github.com/marele/waggle.git;;
  pull) sleep 2;;
  rev-parse) echo abc; echo abc;;
esac
`, { mode: 0o755 });
  writeFileSync(join(f.root, "fakenpm.cjs"), `require("node:fs").appendFileSync(${JSON.stringify(log)}, "npm " + process.argv.slice(2).join(" ") + "\\n");`);
  const env = { ...f.env, PATH: bin + ":" + process.env.PATH, npm_execpath: join(f.root, "fakenpm.cjs") };
  const p = spawn(process.execPath, ["--import", "./fetch.mjs", "scripts/setup.mjs", "--update", "--agent", "--no-page"], { cwd: f.root, env, stdio: "ignore" });
  t.after(() => p.kill("SIGKILL"));
  const exited = new Promise((ok) => p.once("exit", (code, signal) => ok({ code, signal })));
  const steps = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  for (let i = 0; i < 150 && !steps().includes("git pull"); i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.ok(steps().includes("git pull"), steps().join(", "));
  p.kill("SIGINT"); // to setup itself, as an agent harness or kill -INT sends it (a terminal signals git too)
  const { code, signal } = await exited;
  assert.ok(signal === "SIGINT" || code === 130, `exit ${code} ${signal}`);
  await new Promise((ok) => setTimeout(ok, 2500)); // the pull finishes on its own
  assert.deepEqual(steps().filter((s) => !s.startsWith("git") || s === "git rev-parse"), []);
});

test("npm run deploy by hand prints the script line, with the collector's current address", (t) => {
  const f = fixture(t);
  writeFileSync(f.state, JSON.stringify({
    accountId: "acme", saltKv: "salt", settingsKv: "settings", meKey: true, aud, team,
    owned: { "worker:waggle": { tag: "console-tag" }, "worker:waggle-collector": { tag: "collector-tag" } },
  }));
  const r = f.raw(["--deploy-only"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /<script defer referrerpolicy="no-referrer" src="https:\/\/waggle-collector\.acme\.workers\.dev\/w\.js"><\/script>/);
});

test("deploy and update send a KV store they can't adopt to npm run setup", (t) => {
  const f = fixture(t);
  f.scene({ namespaces: [{ id: "c".repeat(32), title: "waggle-settings" }] });
  writeFileSync(f.state, JSON.stringify({ accountId: "acme", saltKv: "a".repeat(32) })); // from before Settings existed
  const r = f.run(["--deploy-only"]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /WAGGLE_FAIL A KV store named waggle-settings already exists and wasn’t adopted\. Run npm run setup to decide about it\./);
});

test("verify: a page that answers with an error is unreachable, not missing the line", (t) => {
  const f = fixture(t);
  const C = "https://waggle-collector.acme.workers.dev";
  writeFileSync(f.state, JSON.stringify({ collector: C }));
  writeFileSync(join(f.root, "verify-fetch.mjs"), `
    const tag = '<script defer src="${C}/w.js"></script>';
    globalThis.fetch = async (input) => {
      const u = new URL(input);
      if (u.origin === "${C}" && u.pathname === "/w.js") return new Response("", { headers: { "content-type": "application/javascript" } });
      if (u.origin === "${C}") return new Response(null, { status: 204, headers: { "x-waggle-probe": "ok" } });
      if (u.hostname === "blocked.test") return new Response("<html>Forbidden</html>", { status: 403 });
      if (u.hostname === "down.test") return new Response("<html>Unavailable</html>", { status: 503 });
      if (u.hostname === "bare.test") return new Response("<html></html>");
      if (u.hostname === "ok.test") return new Response("<html><head>" + tag + "</head></html>");
      throw new Error("Unexpected mocked request: " + input);
    };
  `);
  const r = spawnSync(process.execPath, ["--import", "./verify-fetch.mjs", "scripts/verify.mjs", "blocked.test", "down.test", "bare.test", "ok.test"], { cwd: f.root, encoding: "utf8", timeout: 10_000 });
  assert.deepEqual(JSON.parse(r.stdout.match(/^WAGGLE_VERIFY (.*)$/m)[1]), { "blocked.test": "unreachable", "down.test": "unreachable", "bare.test": "missing", "ok.test": "ok" });
  assert.match(r.stdout, /blocked\.test: .* answered 403/);
});

test("verify checks the script once and continues past an interrupted site response", async () => {
  const src = readFileSync(new URL("../scripts/verify.mjs", import.meta.url), "utf8");
  const lib = await import("../scripts/lib.mjs");
  const run = new Function("state", "sites", "fetch", "console", ...Object.keys(lib),
    "return (async () => {" + src.slice(src.indexOf("const bases ="), src.lastIndexOf("process.exit(")) + "return out; })()");
  const collector = "https://collector.example";
  for (const type of ["text/html", "application/javascript"]) {
    let scripts = 0;
    const fake = async (url) => {
      if (url === collector + "/w.js") { scripts++; return new Response("body", { headers: { "content-type": type } }); }
      if (url === collector + "/v") return new Response(null, { headers: { "x-waggle-probe": "ok" } });
      if (url === "https://broken.example/") return { text: async () => { throw Error("interrupted"); } };
      if (url === "https://wrong.example/") return new Response(`<script src="${collector}/W.JS"></script>`);
      if (url === "https://inert.example/") return new Response(`<script src="${collector}/w.js" type="application/json"></script>`);
      return new Response(`<SCRIPT defer SRC="//COLLECTOR.example/w.js?v=1"></SCRIPT>`);
    };
    const out = await run({ collector }, ["broken.example", "ok.example", "wrong.example", "inert.example"], fake, { log() {} }, ...Object.values(lib));
    assert.equal(out["broken.example"], "unreachable");
    assert.equal(out["wrong.example"], "missing");
    assert.equal(out["inert.example"], "missing");
    assert.equal(out["ok.example"], type === "text/html" ? "collector" : "ok");
    assert.equal(scripts, 1);
  }
});

test("verify finds a Waggle tag whose type an optimizer or consent tool rewrote", async () => {
  const src = readFileSync(new URL("../scripts/verify.mjs", import.meta.url), "utf8");
  const active = new Function(src.slice(src.indexOf("function activeScript("), src.indexOf("const esc =")) + "return activeScript")();
  const found = (type) => active(`src="https://collector.example/w.js"${type == null ? "" : ` type="${type}"`}`, "https://ok.example/") !== "";
  for (const type of [null, "", "module", "text/javascript", "application/ecmascript", "text/javascript; charset=utf-8",
    "3f1a2b4c5d6e7f8091a2b3c4-text/javascript", "text/partytown", "text/plain"]) assert.equal(found(type), true, String(type));
  for (const type of ["application/json", "application/ld+json", "importmap", "speculationrules", "text/template", "text/x-handlebars-template", "text/html"]) assert.equal(found(type), false, type);
});
