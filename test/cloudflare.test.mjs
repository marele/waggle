import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { accountUsage, deployMarks } from "../console/src/cloudflare.js";
import { usage } from "../console/src/usage.js";

const env = () => ({
  ACCOUNT_ID: "a".repeat(32), SETTINGS_KV_ID: "b".repeat(32), SALT_KV_ID: "c".repeat(32),
  CF_READ_TOKEN: "mock-binding",
});
const now = new Date("2026-07-03T20:00:00Z");
const at = "2026-07-03T19:00:00Z";
const reply = (data) => Response.json(data);
const result = (data) => reply({ success: true, result: data });
const graphql = (usage) => reply({ data: { viewer: { accounts: [{ usage }] } } });
const path = (url) => new URL(url).pathname.replace(/^\/client\/v4\/accounts\/[^/]+\//, "/");

test("missing secret uses no Cloudflare requests and keeps Waggle’s Analytics meters", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected fetch"); });
  const marked = await deployMarks({}, ["example.com"]);
  assert.deepEqual(marked, { marks: [], reasons: { all: "token" } });
  const calls = [];
  const data = await usage({ DEMO: (name, p) => {
    calls.push(name);
    assert.equal(p.start, "2026-07-03T00:00:00.000Z");
    return name === "reads" ? [{ today: "8" }] : [{ hits: "123" }];
  } }, now);
  assert.deepEqual(calls, ["reads", "writes"]);
  assert.deepEqual(data, { day: "2026-07-03", reads: 8, writes: 131, workers: { reason: "token" }, kv: { reason: "token" } });
  assert.equal(fetch.mock.callCount(), 0);
});

test("Worker and Pages scopes fail independently and only production releases become pins", async (t) => {
  const pages = [
    { environment: "production", created_on: "2026-07-03T18:50:00Z", latest_stage: { name: "deploy", status: "success", ended_on: at } },
    { environment: "preview", created_on: at, latest_stage: { name: "deploy", status: "success" } },
    { environment: "production", created_on: at, latest_stage: { name: "deploy", status: "failure" } },
  ];
  t.mock.method(globalThis, "fetch", async (url) => {
    switch (path(url)) {
      case "/workers/domains": return new Response(null, { status: 403 });
      case "/pages/projects": return result([{ name: "blog", domains: ["blog.example.com", "www.blog.example.com", "elsewhere.example.org"] }]);
      case "/pages/projects/blog/deployments": return result(pages);
      default: throw new Error("unexpected path");
    }
  });
  const data = await deployMarks(env(), ["example.com", "blog.example.com"], 0, +now);
  assert.deepEqual(data.reasons, { worker: "scope" });
  assert.deepEqual(data.marks, [{ at: new Date(at).toISOString(), sites: ["blog.example.com"], type: "pages" }]);
});

test("recent incomplete deployment history is reported and preview-only domains are skipped", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    switch (path(url)) {
      case "/workers/domains": return result([{ hostname: "example.com", service: "preview", enabled: false }]);
      case "/pages/projects": return result([{ name: "blog", domains: ["example.com"] }]);
      case "/pages/projects/blog/deployments": return result(Array.from({ length: 25 }, () => ({
        environment: "production", created_on: at, latest_stage: { name: "deploy", status: "failure" },
      })));
      default: throw new Error("unexpected path");
    }
  });
  const e = env();
  const recent = await deployMarks(e, ["example.com"], 0, +now);
  assert.deepEqual(recent, { marks: [], reasons: { pages: "partial" }, next: null });
  assert.equal(fetch.mock.callCount(), 3);
  const older = await deployMarks(e, ["example.com"], 0, +now + 91 * 864e5);
  assert.deepEqual(older.reasons, {});
});

test("fifty zones can load both histories within the subrequest and connection budgets", async (t) => {
  const sites = Array.from({ length: 50 }, (_, i) => `example-${i}.com`);
  const projects = sites.map((host, i) => ({ domains: [host], name: `pages-${i}` }));
  let active = 0, peak = 0;
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    active++; peak = Math.max(peak, active);
    await Promise.resolve();
    active--;
    switch (path(url)) {
      case "/workers/domains": return result(sites.map((hostname, i) => ({ hostname, service: `worker-${i}` })));
      case "/pages/projects": {
        const params = new URL(url).searchParams;
        if (params.get("per_page") !== "10") return new Response(null, { status: 400 });
        const start = (Number(params.get("page")) - 1) * 10;
        return result(projects.slice(start, start + 10));
      }
      default: return path(url).startsWith("/workers/") ? result({ deployments: [{ created_on: at }] }) :
        result([{ created_on: at, environment: "production", latest_stage: { name: "deploy", status: "success" } }]);
    }
  });
  const e = env();
  let next = 0;
  const marks = [];
  do {
    const before = fetch.mock.callCount();
    const batch = await deployMarks(e, sites, next, +now);
    assert.ok(fetch.mock.callCount() - before <= 28);
    assert.deepEqual(batch.reasons, {});
    marks.push(...batch.marks);
    next = batch.next;
  } while (next !== null);
  assert.equal(peak, 6);
  assert.equal(marks.length, 100);
  assert.equal(new Set(marks.flatMap((m) => m.sites)).size, 50);
  assert.equal(fetch.mock.callCount(), 107);
  await deployMarks(e, sites, 0, +now);
  assert.equal(fetch.mock.callCount(), 107);
});

test("Usage keeps independent scope states and totals only Waggle’s resources", async (t) => {
  const e = env();
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new URL(url).pathname, "/client/v4/graphql");
    const { query } = JSON.parse(init.body);
    assert.match(query, /date_geq:"2026-07-03",date_leq:"2026-07-03"/);
    if (query.includes("workersInvocationsAdaptive")) return reply({ errors: [{ message: "does not have access to this dataset" }] });
    assert.ok(query.includes(`namespaceId_in:${JSON.stringify([e.SETTINGS_KV_ID, e.SALT_KV_ID])}`));
    const row = (namespaceId, actionType, requests) => ({ dimensions: { namespaceId, actionType }, sum: { requests } });
    return graphql([row(e.SETTINGS_KV_ID, "read", 12), row(e.SALT_KV_ID, "write", 5), row("d".repeat(32), "read", 900)]);
  });
  assert.deepEqual(await accountUsage(e, now), {
    workers: { reason: "scope" }, kv: { values: { read: 12, write: 5, delete: 0, list: 0 } },
  });
  assert.equal(fetch.mock.callCount(), 2);
  fetch.mock.mockImplementation(async (url, init) => {
    const { query } = JSON.parse(init.body);
    if (query.includes("kvOperationsAdaptiveGroups")) return new Response(null, { status: 403 });
    return graphql(["waggle", "waggle-collector", "other"].map((scriptName, i) => ({ dimensions: { scriptName }, sum: { requests: [49, 51, 900][i] } })));
  });
  assert.deepEqual(await accountUsage(env(), now), { workers: { values: { requests: 100 } }, kv: { reason: "scope" } });
});

test("pins use the chart’s local day and containing hour, including the last hour and repeated hours", () => {
  const source = readFileSync(new URL("../console/client/app.js.txt", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("  function marksFor("), source.indexOf("  // ── where we are"));
  const marksFor = runInNewContext(code + "\nmarksFor");
  const releases = [
    { at: "2026-11-02T03:59:00Z", sites: ["example.com", "blog.example.com"] }, // 22:59 local
    { at: "2026-11-02T04:59:00Z", sites: ["example.com"] }, // 23:59 local
    { at: "2026-11-02T05:00:00Z", sites: ["example.com"] }, // next local day
    { at: "2026-11-01T05:30:00Z", sites: ["example.com"] }, // both 01:30 on the clock change
    { at: "2026-11-01T06:30:00Z", sites: ["example.com"] },
    { at: "2026-11-02T04:00:00Z", sites: ["other.example.org"] },
  ];
  const tz = "America/New_York";
  const hours = marksFor(releases, ["example.com"], ["2026-11-01"], true, tz);
  assert.deepEqual([...hours.keys()].sort((a, b) => a - b), [1, 22, 23]);
  assert.equal(hours.get(1).length, 2);
  const daily = marksFor(releases, ["example.com"], ["2026-11-01", "2026-11-02"], false, tz);
  assert.equal(daily.get(0).length, 4);
  assert.equal(daily.get(1).length, 1);
  const site = marksFor(releases, ["blog.example.com"], ["2026-11-01"], true, tz);
  assert.deepEqual([...site.keys()], [22]);
  assert.deepEqual(Array.from(site.get(22)[0].sites), ["blog.example.com"]);
});
