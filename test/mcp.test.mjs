import { before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { checkAccess } from "../console/src/access.js";
import { mcp } from "../console/src/mcp.js";
import { sqlFor, usedParams } from "../console/src/query.js";
import { McpReadBudget } from "../console/src/mcp-budget.js";
import { view } from "../console/src/view.js";
import { settingsPost } from "../console/src/settings.js";
import { loadConfig } from "../shared/config.js";

const NOW = new Date("2026-12-02T03:30:00Z");
const CFG = { sites: ["a.example.com", "b.example.com"], timezone: "America/New_York", mcp: true };
const HOST = "https://waggle.example.com/mcp";
const TEAM = "fixture.cloudflareaccess.com";
const AUD = "fixture-audience";
const CTX = { access: { aud: AUD } };
let signer, service, human;
const base64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
async function sign(claims) {
  const data = base64({ alg: "RS256", kid: "fixture" }) + "." + base64({
    iss: "https://" + TEAM, aud: [AUD], exp: NOW.getTime() / 1000 + 100, type: "app", ...claims,
  });
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signer, Buffer.from(data));
  return data + "." + Buffer.from(signature).toString("base64url");
}

before(async () => {
  const keys = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
  }, true, ["sign", "verify"]);
  signer = keys.privateKey;
  const jwk = { ...await crypto.subtle.exportKey("jwk", keys.publicKey), kid: "fixture" };
  mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "https://" + TEAM + "/cdn-cgi/access/certs");
    return Response.json({ keys: [jwk] });
  });
  service = await sign({ common_name: "test-client.access", sub: "" });
  human = await sign({ email: "owner@example.com" });
});

function fixture(overrides = {}) {
  const calls = [], writes = [];
  const budget = new Map();
  const kv = { get: (key) => budget.get(key), put: (key, value) => budget.set(key, value) };
  const counter = new McpReadBudget({ storage: { kv, transactionSync: (run) => run() } });
  const daily = [
    { d: "2026-12-01", site: CFG.sites[0], people: 5, visits: 6, views: 10, np: 1 },
    { d: "2026-11-30", site: CFG.sites[0], people: 2, visits: 3, views: 4 },
    { d: "2026-11-29", site: CFG.sites[1], people: 3, visits: 3, views: 6, sx: 1 },
    { d: "2026-11-30", site: CFG.sites[1], people: 2, visits: 3, views: 10, test: "1" },
    { d: "2026-11-30", site: CFG.sites[0], people: 2, visits: 2, views: 8, test: "me" },
  ];
  const boards = {
    totals: [{ site: CFG.sites[0], people: 4, visits: 4, views: 8 }, { site: CFG.sites[0], people: 9, visits: 9, views: 9, test: "1" }],
    pages: [{ site: CFG.sites[0], path: "/posts", views: 10 }],
    sources: [{ kind: "u", src: "news", visits: 4 }, { kind: "r", src: "source.example.com", visits: 2 }],
    utmSources: [{ src: "news", visits: 4 }, { src: "small-campaign", visits: 1 }],
    countries: [{ country: "US", visits: 3 }],
    visits: [{ t: "2026-12-02 02:50:00", site: CFG.sites[0], path: "/posts", utm: "news", country: "US", device: "mobile", browser: "Firefox", visit: "1" }],
    ...overrides,
  };
  return {
    calls, writes, budget,
    env: {
      ACCESS_AUD: AUD, ACCESS_TEAM: TEAM,
      SETTINGS: { get: async () => CFG, put: async () => assert.fail("MCP wrote to KV") },
      MCP_READ_BUDGET: { getByName: (name) => {
        assert.equal(name, "analytics");
        return { fetch: (url, init) => counter.fetch(new Request(url, init)) };
      } },
      READS: { writeDataPoint: ({ blobs }) => writes.push(blobs[0]) },
      DEMO(name, params) {
        calls.push([name, params]);
        if (name === "daily") return daily.filter((r) => params.dfrom <= r.d && r.d <= params.dto);
        return Object.hasOwn(boards, name) ? boards[name] : [];
      },
    },
  };
}

function request(body, { auth = service, headers = {}, method = "POST" } = {}) {
  return new Request(HOST, {
    method,
    headers: {
      "cf-access-jwt-assertion": auth, "content-type": "application/json",
      accept: "application/json, text/event-stream", ...headers,
    },
    body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
}

const rpc = (method, params) => ({ jsonrpc: "2.0", id: 8, method, params });
const receive = (body, env, options, ctx = CTX) => mcp(request(body, options), env, ctx, {}, "fixture", NOW);
async function call(env, name, args) {
  const response = await receive(rpc("tools/call", { name, arguments: args }), env);
  assert.equal(response.status, 200);
  const { result } = await response.json();
  return result.isError ? result : JSON.parse(result.content[0].text);
}

test("MCP verifies each service JWT and reuses the Access key import", async (t) => {
  const imports = t.mock.method(crypto.subtle, "importKey");
  const verifies = t.mock.method(crypto.subtle, "verify");
  const { env, calls } = fixture();
  const body = rpc("tools/list");
  const sig = service.lastIndexOf(".") + 1;
  const tampered = service.slice(0, sig) + (service[sig] === "A" ? "B" : "A") + service.slice(sig + 1);
  for (const auth of ["", human, tampered, await sign({ aud: ["other"], common_name: "test-client.access" }),
    await sign({ exp: NOW.getTime() / 1000 - 1, common_name: "test-client.access" })]) {
    assert.equal((await receive(body, env, { auth })).status, 403);
  }
  assert.equal((await receive(body, env, {}, {})).status, 403);
  assert.equal((await receive(body, env, { headers: { origin: "null" } })).status, 403);
  assert.equal((await receive(body, env, { headers: { origin: "https://another.example.com" } })).status, 403);
  assert.equal((await receive(body, env, { headers: { origin: new URL(HOST).origin } })).status, 200);
  assert.deepEqual(await checkAccess(request(body), env, CTX, NOW.getTime()), { ok: false, why: "service" });
  const gate = await checkAccess(request(body), env, CTX, NOW.getTime(), { allowService: true });
  assert.equal(gate.service, true);
  assert.equal(imports.mock.callCount(), 1);
  assert.equal(verifies.mock.callCount(), 5);
  assert.deepEqual(calls, []);
});

test("MCP requires stored opt-in and closes on a store outage", async () => {
  const { env } = fixture();
  const list = (bindings) => mcp(request(rpc("tools/list")), bindings, CTX, CFG, "fixture", NOW);
  assert.equal((await list({ ...env, SETTINGS: undefined })).status, 403);
  for (const settings of [null, { sites: CFG.sites }]) {
    env.SETTINGS.get = async () => settings;
    assert.equal((await list(env)).status, 403);
  }
  env.SETTINGS.get = async () => { throw new Error("KV unavailable"); };
  assert.equal((await list(env)).status, 503);
});

test("MCP negotiates JSON transport, lists read-only tools and accepts notifications", async () => {
  const { env, calls } = fixture();
  const get = await receive(null, env, { method: "GET" });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
  for (const version of ["2025-11-25", "2025-06-18", "2025-03-26", "future"]) {
    const response = await receive(rpc("initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "Fixture", version: "1" } }), env);
    assert.equal(response.headers.get("mcp-session-id"), null);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const { id, result } = await response.json();
    assert.equal(id, 8);
    assert.equal(result.protocolVersion, version === "2025-06-18" ? version : "2025-11-25");
    assert.deepEqual(result.capabilities, { tools: {} });
  }
  const response = await receive(rpc("tools/list"), env, { headers: { "mcp-protocol-version": "2025-11-25" } });
  const { result } = await response.json();
  assert.deepEqual(result.tools.map((t) => t.name), ["overview", "top", "live", "sites"]);
  assert.ok(result.tools.every((t) => t.annotations.readOnlyHint && t.inputSchema.type === "object"));
  for (const method of ["notifications/initialized", "tools/call"]) {
    const notification = await receive({ jsonrpc: "2.0", method, params: { name: "overview" } }, env);
    assert.equal(notification.status, 202);
    assert.equal(await notification.text(), "");
  }
  assert.deepEqual(await call(env, "sites"), { sites: CFG.sites });
  assert.deepEqual(calls, []);
});

test("MCP rejects malformed, oversized and unsupported requests before making reads", async () => {
  const { env, calls } = fixture();
  const cases = [
    ["{", {}, 400, -32700],
    [[rpc("tools/list")], {}, 400, -32600],
    [{ ...rpc("tools/list"), id: null }, {}, 400, -32600],
    [rpc("tools/list", []), {}, 200, -32602],
    [rpc("unknown"), {}, 200, -32601],
    [rpc("tools/list"), { "mcp-protocol-version": "future" }, 400, -32600],
    [rpc("tools/list"), { "mcp-protocol-version": "2025-03-26" }, 400, -32600],
    [rpc("tools/list"), { "content-type": "application/jsonp" }, 415],
    [rpc("tools/list"), { accept: "text/event-stream" }, 406],
    [" ".repeat(16385), {}, 413],
  ];
  for (const [body, headers, status, code] of cases) {
    const response = await receive(body, env, { headers });
    assert.equal(response.status, status);
    if (code) assert.equal((await response.json()).error.code, code);
  }
  for (const [name, args] of [
    ["overview", { range: "span", from: "2026-11-31", to: "2026-12-01" }],
    ["overview", { range: "span", from: "2026-11-30", to: "2026-12-02" }],
    ["overview", { range: "7d", from: "2026-11-30" }],
    ["top", { site: "outside.example.com", by: "pages" }],
    ["live", { filters: { fs: "outside.example.com" } }],
    ["live", { filters: { fc: "bad" } }],
    ["live", { filters: { fs: "" } }],
    ["live", { filters: { fp: "" } }],
    ["live", { filters: { fr: "utm:" } }],
    ["live", { limit: 51 }],
    ["sites", null],
  ]) assert.equal((await call(env, name, args)).isError, true);
  assert.deepEqual(calls, []);
});

test("MCP reserves the full query cost before dispatch and shares a UTC daily limit", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { env, calls, budget } = fixture();
  budget.set("reads", { day: "2026-12-02", used: 1439 });

  const denied = await call(env, "overview");
  assert.match(denied.content[0].text, /daily agent read limit/);
  assert.deepEqual(calls, []);
  const args = { site: CFG.sites[0], by: "pages" };
  const results = await Promise.all([call(env, "top", args), call(env, "top", args)]);
  assert.equal(results.filter((r) => r.isError).length, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(await call(env, "sites"), { sites: CFG.sites });

  t.mock.timers.setTime(NOW.getTime() + 864e5);
  assert.deepEqual((await call(env, "overview")).total, { people: 5, visits: 6, views: 10 });
  assert.deepEqual(budget.get("reads"), { day: "2026-12-03", used: 2 });
  await call(env, "overview", { range: "90d" });
  assert.equal(budget.get("reads").used, 3);

  calls.length = 0;
  delete env.MCP_READ_BUDGET;
  const unavailable = await call(env, "top", args);
  assert.match(unavailable.content[0].text, /read budget is unavailable/);
  assert.deepEqual(calls, []);
});

test("MCP overview equals Home on the same fixtures, windows and previous periods", async () => {
  for (const [range, query, day, expected] of [
    ["today", "r=day", "2026-12-01", { people: 5, visits: 6, views: 10 }],
    ["yesterday", "r=day&to=2026-11-30", "2026-11-30", { people: 2, visits: 3, views: 4 }],
    ["7d", "r=7d", "2026-11-25", { people: 10, visits: 12, views: 20 }],
    ["30d", "r=30d", "2026-11-02", { people: 10, visits: 12, views: 20 }],
    ["span", "r=span&from=2026-11-29&to=2026-11-30", "2026-11-29", { people: 5, visits: 6, views: 10 }],
    ["90d", "r=90d", "2026-09-03", { people: 10, visits: 12, views: 20 }],
  ]) {
    const { env, calls, writes } = fixture();
    const args = range === "span" ? { range, from: "2026-11-29", to: "2026-11-30" } : { range };
    const data = await call(env, "overview", args);
    const mcpCalls = calls.splice(0);
    assert.deepEqual(writes.splice(0), range === "90d" ? ["daily"] : ["daily", "totals"]);
    const [, home] = await view(new URL("https://waggle.example.com/api/view?" + query), env, CFG, "fixture", NOW);
    assert.deepEqual(mcpCalls, calls.slice(0, mcpCalls.length));
    assert.deepEqual(data.total, home.total);
    assert.deepEqual(data.total, expected);
    assert.equal(data.period.from, day);
    assert.deepEqual(data.previous, home.prevTotal);
    assert.equal(data.peopleEstimated, home.peopleEst);
    assert.deepEqual(data.sites.map(({ site, people, visits, views, previous }) => [site, people, visits, views, previous]),
      home.sites.map(({ site, people, visits, views, prev }) => [site, people, visits, views, prev]));
    if (range === "yesterday") assert.deepEqual(data.changePercent, { people: -50, visits: -25, views: -50 });
    if (range === "90d") assert.equal(data.changePercent, null);
  }
});

test("MCP distinguishes failed reads, a missing comparison and empty sites", async () => {
  const brokenTotal = fixture();
  brokenTotal.env.DEMO = (name) => name === "daily" ? null : [];
  assert.equal((await call(brokenTotal.env, "overview")).isError, true);
  const { env } = fixture({ totals: null, pages: null, visits: null });
  const data = await call(env, "overview");
  assert.equal(data.previous, null);
  assert.equal(data.complete, false);
  assert.equal((await call(env, "top", { site: CFG.sites[0], by: "pages" })).isError, true);
  assert.equal((await call(env, "live")).isError, true);
  env.SETTINGS.get = async () => ({ ...CFG, sites: [] });
  assert.deepEqual((await call(env, "overview")).total, { people: 0, visits: 0, views: 0 });
  assert.deepEqual((await call(env, "live")).rows, []);
});

test("MCP top and Live reuse site scope, the boards and the Live filters", async () => {
  const { env, calls } = fixture();
  const url = new URL("https://waggle.example.com/api/view?r=7d&site=" + CFG.sites[0]);
  const [, home] = await view(url, env, CFG, "fixture", NOW);
  for (const by of ["pages", "sources", "countries", "utm_source"]) {
    calls.length = 0;
    const data = await call(env, "top", { site: CFG.sites[0], by, range: "7d" });
    if (by === "utm_source") assert.deepEqual(data.rows, [{ key: "news", visits: 4 }, { key: "small-campaign", visits: 1 }]);
    else assert.deepEqual(data.rows, home.boards[by]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].s0, CFG.sites[0]);
    assert.equal(calls[0][1].s1, undefined);
  }
  const filters = { fs: CFG.sites[0], fp: "/posts", fr: "utm:news", fc: "US", fd: "mobile", fk: "visit" };
  calls.length = 0;
  const data = await call(env, "live", { filters, range: "7d", limit: 1 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "visits");
  assert.deepEqual(usedParams(sqlFor.visits(1, CFG.timezone, calls[0][1]).query, calls[0][1]), {
    start: "2026-11-25T05:00:00.000Z", end: NOW.toISOString(), until: NOW.toISOString(),
    s0: CFG.sites[0], fp0: "/posts", fc0: "US", fd0: "mobile", fu0: "news",
  });
  assert.deepEqual(data.rows, [{
    time: "2026-12-02T02:50:00.000Z", site: CFG.sites[0], path: "/posts",
    source: "utm:news", country: "US", device: "mobile", browser: "Firefox", visit: true,
  }]);
  assert.equal(data.more, false);
});

test("MCP Live looks one row ahead at its maximum limit", async () => {
  for (const count of [50, 51]) {
    const row = { t: "2026-12-02 02:50:00", site: CFG.sites[0], path: "/posts" };
    const { env, calls } = fixture({ visits: Array(count).fill(row) });
    const data = await call(env, "live", { limit: 50 });
    assert.equal(data.rows.length, 50);
    assert.equal(data.more, count === 51);
    assert.equal(calls.length, 1);
    assert.match(sqlFor.visits(CFG.sites.length, CFG.timezone, calls[0][1]).query, /LIMIT 51 OFFSET 0/);
  }
});

test("agent access can be enabled and disabled through Settings without losing other preferences", async () => {
  assert.equal(loadConfig({}).mcp, false);
  let current = { ...CFG, mcp: false, ask: true };
  const env = { SETTINGS: { get: async () => current, put: async (k, v) => { if (k === "config") current = JSON.parse(v); } } };
  const url = new URL("https://waggle.example.com/api/settings");
  const update = (patch) => settingsPost(url, { op: "prefs", ...patch }, env, { email: "owner@example.com" }, "fixture", {});
  assert.equal((await update({ mcp: "true" }))[0], 400);
  assert.equal((await update({ mcp: true }))[1].settings.mcp, true);
  assert.equal((await update({ name: "Example" }))[1].settings.mcp, true);
  assert.equal((await update({ mcp: false }))[1].settings.mcp, false);
  assert.equal(current.ask, true);
});

test("MCP Live takes each filter as one exact value: a comma or % is part of the path", async () => {
  const { env, calls } = fixture();
  await call(env, "live", { filters: { fp: "/search/a,/b" }, range: "7d" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].fp0, "/search/a,/b"); // was two pages, /search/a or /b
  assert.equal(calls[0][1].fp1, undefined);
  calls.length = 0;
  await call(env, "live", { filters: { fp: "/docs/a,b%2Cc%25" }, range: "7d" }); // was refused (“b%2Cc%25” is no path)
  assert.equal(calls[0][1].fp0, "/docs/a,b%2Cc%25");
});

test("MCP Live refuses a comma list in any filter but the page path", async () => {
  const { env, calls } = fixture();
  for (const filters of [{ fr: "a.com,b.com" }, { fc: "US,DE" }, { fd: "mobile,desktop" }, { fs: CFG.sites[0] + "," + CFG.sites[0] }])
    assert.equal((await call(env, "live", { filters, range: "7d" })).isError, true, JSON.stringify(filters));
  assert.deepEqual(calls, []); // fr: "a.com,b.com" was read as one literal source
  await call(env, "live", { filters: { fp: "/search/a,/b", fr: "a.com" }, range: "7d" });
  assert.equal(calls.length, 1); assert.equal(calls[0][1].fp0, "/search/a,/b"); assert.equal(calls[0][1].fr0, "a.com");
});
