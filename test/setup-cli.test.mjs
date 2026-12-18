import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const aud = "a".repeat(64);
const team = "owner.cloudflareaccess.com";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "waggle-cli-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["scripts", "shared", "collector", "console"]) mkdirSync(join(root, dir));
  for (const file of ["package.json", "scripts/setup.mjs", "scripts/console-build.mjs", "scripts/lib.mjs", "scripts/page.mjs",
    "collector/wrangler.template.jsonc", "console/wrangler.template.jsonc"]) {
    cpSync(new URL("../" + file, import.meta.url), join(root, file));
  }
  cpSync(new URL("../shared", import.meta.url), join(root, "shared"), { recursive: true }); // every shared module setup may import

  mkdirSync(join(root, "node_modules/wrangler/bin"), { recursive: true });
  cpSync(new URL("../console/src", import.meta.url), join(root, "console/src"), { recursive: true, filter: (path) => !path.endsWith(".waggle-console.js") });
  cpSync(new URL("../console/client", import.meta.url), join(root, "console/client"), { recursive: true });
  symlinkSync(fileURLToPath(new URL("../node_modules/esbuild", import.meta.url)), join(root, "node_modules/esbuild"), "junction");
  const calls = join(root, "calls.jsonl");
  writeFileSync(join(root, "node_modules/wrangler/bin/wrangler.js"), `
    const { appendFileSync, readFileSync } = require("node:fs");
    const [cmd, sub, key] = process.argv.slice(2);
    appendFileSync(${JSON.stringify(calls)}, JSON.stringify([process.cwd(), cmd, sub, key,
      cmd === "secret" && sub === "put" ? readFileSync(0, "utf8") : null]) + "\\n");
    if (cmd === "whoami") console.log(JSON.stringify({ accounts: [{ id: "acme", name: "Acme" }] }));
    else if (cmd === "auth") console.log(JSON.stringify({ type: "oauth", token: "fake_token_for_local_tests_only" }));
    else if (cmd === "kv" && sub === "namespace") console.log("[]");
    else if (cmd === "kv" && sub === "key") console.log('{"sites":["example.com"]}');
    else if (cmd === "deploy") console.log("https://" + (process.cwd().endsWith("collector") ? "waggle-collector" : "waggle") + ".acme.workers.dev");
    else if (cmd === "secret" && sub === "list") console.log('[{"name":"ME_KEY"}]');
    else if (cmd !== "secret" || sub !== "put") process.exit(99);
  `);
  writeFileSync(join(root, "fetch.mjs"), `
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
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
  const env = { ...process.env };
  for (const k of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_BASE_URL", "NODE_OPTIONS"]) delete env[k];
  return {
    root, calls, state: join(root, ".waggle-state.json"),
    run(args, extraEnv) {
      const r = spawnSync(process.execPath, ["--import", "./fetch.mjs", "scripts/setup.mjs", "--agent", "--no-page", ...args],
        { cwd: root, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 10_000 });
      assert.ifError(r.error);
      return r;
    },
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
