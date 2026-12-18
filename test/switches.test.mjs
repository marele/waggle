import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../shared/config.js";
import { applyPatch, health, holds, settingsGet, settingsPost } from "../console/src/settings.js";
import { search } from "../console/src/search.js";
import { view } from "../console/src/view.js";
import { fakeKV } from "./fake-kv.mjs";

const config = loadConfig({ sites: ["example.com", "blog.example.com"] });
const enabled = { ...config, searchConsole: true };
const envKeys = {
  GSC_CLIENT_ID: "fixture-client", GSC_CLIENT_SECRET: "fixture-secret", GSC_REFRESH_TOKEN: "fixture-refresh",
};
const noNetwork = () => assert.fail("unexpected outbound request");
const url = (path) => new URL(path, "https://console.example.com");

test("Search Console defaults off, including old settings, and preferences preserve it", async () => {
  assert.equal(config.searchConsole, false);
  assert.deepEqual(loadConfig({ searchConsole: 1 }), loadConfig({}));
  const change = { op: "prefs", searchConsole: true };
  const { next } = applyPatch(config, change);
  assert.ok(holds(next, change));
  assert.equal(applyPatch(next, { op: "prefs", name: "You" }).next.searchConsole, true);
  assert.equal(applyPatch(next, { op: "prefs", searchConsole: "yes" }).error[0], 400);
  const SETTINGS = fakeKV();
  await SETTINGS.put("config", JSON.stringify(config));
  const env = { ...envKeys, SETTINGS, DEMO: () => [] };
  const u = url("/api/settings");
  const [, body] = settingsGet(u, env, config, {}, "test");
  assert.equal(body.settings.searchConsole, false);
  const [, limits] = await health(url("/api/health"), env, config, {}, "test");
  assert.equal(limits.searchLimit, 10);
  assert.equal((await settingsPost(u, change, { SETTINGS }, {}, "test", config))[0], 409);
  assert.equal((await settingsPost(u, change, env, {}, "test", config))[1].settings.searchConsole, true);
  const [, off] = await view(url("/api/view?site=example.com"), env, config, "test");
  const [, missing] = await view(url("/api/view?site=example.com"), { DEMO: () => [] }, enabled, "test");
  assert.equal(off.searchConsole, false);
  assert.equal(missing.searchConsole, false);
});

test("Search Console does not send for disabled settings, missing credentials, demos or unknown sites", async () => {
  const u = url("/api/search?site=example.com");
  for (const [request, bindings, cfg] of [[u, envKeys, config], [u, {}, enabled], [url("/api/search?demo=7&site=example.com"), envKeys, enabled]]) {
    assert.equal((await search(request, bindings, cfg, 0, noNetwork))[1].error, "off");
  }
  assert.equal((await search(url("/api/search?site=other.example"), envKeys, enabled, 0, noNetwork))[1].error, "site");
});

test("Search Console exchanges OAuth, tries only configured properties and caches ranked results", async () => {
  const calls = [], u = url("/api/search?site=blog.example.com");
  const now = Date.parse("2026-12-03T02:00:00Z");
  const fake = async (address, init) => {
    calls.push(address);
    assert.equal(init.redirect, "error");
    if (calls.length === 1) {
      assert.equal(address, "https://oauth2.googleapis.com/token");
      assert.equal(init.body.get("grant_type"), "refresh_token");
      assert.equal(init.body.get("refresh_token"), envKeys.GSC_REFRESH_TOKEN);
      return Response.json({ access_token: "fixture-access", expires_in: 3600 });
    }
    assert.equal(init.headers.Authorization, "Bearer fixture-access");
    assert.deepEqual(JSON.parse(init.body), { startDate: "2026-11-03", endDate: "2026-11-30", dimensions: ["query"], rowLimit: 10 });
    if (calls.length === 2) {
      assert.match(address, /sc-domain%3Ablog\.example\.com/);
      return Response.json({ error: { errors: [{ reason: "forbidden", message: "User does not have sufficient permission for site 'sc-domain:blog.example.com'." }] } }, { status: 403 });
    }
    assert.match(address, /https%3A%2F%2Fblog\.example\.com%2F/);
    return Response.json({ rows: [{ keys: ["<script>"], clicks: 4, impressions: 9, position: 4.216 }, { keys: ["invalid"], clicks: -1 }] });
  };
  const wanted = [200, { from: "2026-11-03", to: "2026-11-30", rows: [["<script>", 4, 9, 4.2]] }];
  assert.deepEqual(await search(u, envKeys, enabled, now, fake), wanted);
  assert.deepEqual(await search(u, envKeys, enabled, now + 100, noNetwork), wanted);
  assert.equal((await search(u, envKeys, config, now + 200, noNetwork))[0], 404);
  assert.equal(calls.length, 3);
});

test("Search Console excludes configured child hosts and stops on quota and API errors", async () => {
  const parent = url("/api/search?site=example.com");
  const now = Date.parse("2026-12-03T02:01:00Z");
  for (const reason of ["dailyLimitExceeded", "accessNotConfigured"]) {
    let queries = 0;
    const result = await search(parent, envKeys, enabled, now, async (address, init) => {
      if (address === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "fixture-access", expires_in: 3600 });
      queries++;
      const { dimensionFilterGroups: [{ filters: [filter] }] } = JSON.parse(init.body);
      assert.equal(filter.dimension, "page");
      assert.equal(filter.operator, "excludingRegex");
      const match = new RegExp(filter.expression.slice(4), "i");
      assert.equal(match.test("https://www.blog.example.com/post"), true);
      assert.equal(match.test("http://blog.example.com/"), true);
      assert.equal(match.test("https://example.com/blog.example.com"), false);
      assert.equal(match.test("https://blog.example.com.example.com/"), false);
      return Response.json({ error: { errors: [{ reason }] } }, { status: 403 });
    });
    assert.deepEqual(result, [502, { error: "google-unavailable" }]);
    assert.equal(queries, 1);
  }
});

test("console JSON POST guard preserves rejection order, body caps and route-specific parsing", async () => {
  const { postBody } = await import("../console/src/body.js");
  const url = "https://console.example.com/api/test", origin = new URL(url).origin;
  const req = (body, headers = {}) => new Request(url, { method: "POST", headers: { origin, "content-type": "application/json", ...headers }, body });
  assert.deepEqual(await postBody(req("bad", { origin: "https://other.example", "content-type": "text/plain" }), origin, 2), { error: [403, { error: "origin" }] });
  assert.deepEqual(await postBody(req("bad", { "content-type": "text/plain" }), origin, 2), { error: [415, { error: "type" }] });
  assert.deepEqual(await postBody(req("🍯"), origin, 3), { error: [413, { error: "size" }] });
  assert.deepEqual(await postBody(req("{}", { "content-length": "5000" }), origin, 2048), { error: [413, { error: "size" }] });
  assert.deepEqual(await postBody(req("bad"), origin, 10), { body: null });
  assert.deepEqual(await postBody(req("{}", { "content-type": "text/plain" }), origin, 10, { json: false }), { body: {} });
});

test("Search Console advances the cached window at Pacific midnight", async () => {
  const request = url("/api/search?site=blog.example.com");
  const midnight = Date.parse("2026-12-04T08:00:00Z");
  const fake = async (address) => address.includes("oauth2.googleapis.com")
    ? Response.json({ access_token: "fixture-access", expires_in: 3600 }) : Response.json({ rows: [] });
  assert.equal((await search(request, envKeys, enabled, midnight - 1, fake))[1].to, "2026-12-01");
  assert.equal((await search(request, envKeys, enabled, midnight, fake))[1].to, "2026-12-02");
});
