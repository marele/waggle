// The public collector, hardened (4 Dec 2026 audit): what a stranger can and can't do to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { collector } from "../collector/src/collect.js";
import { floodKey } from "../shared/flood.js";
import { cleanPath } from "../shared/clean.js";
import { eventFields } from "../shared/events.js";

test("/e answers the same whether no key is set up or the key is wrong", async () => {
  const worker = collector({});
  const req = () => new Request("https://collector.example/e", { method: "POST", headers: { authorization: "Bearer nope" }, body: "{}" });
  const off = await worker.fetch(req(), { HITS: { writeDataPoint() { throw Error("no write"); } } });
  const wrong = await worker.fetch(req(), { EVENT_WRITE_KEY: "the-real-key", HITS: { writeDataPoint() { throw Error("no write"); } } });
  assert.equal(off.status, 401);
  assert.equal(wrong.status, 401);
});

test("flood buckets: IPv6 by /64, keyed server events apart from browsers", () => {
  assert.equal(floodKey("2001:db8:1:2:aaaa::1", "example.com"), floodKey("2001:db8:1:2:bbbb::9", "example.com"));
  assert.notEqual(floodKey("2001:db8:1:2::1", "example.com"), floodKey("2001:db8:1:3::1", "example.com"));
  assert.notEqual(floodKey("203.0.113.1", "example.com", true), floodKey("203.0.113.1", "example.com"));
});

test("paths lose text-direction controls, keep other scripts and emoji", () => {
  assert.equal(cleanPath("/inv‮oice/⁦x⁩"), "/invoice/x");
  assert.equal(cleanPath("/блог/🐝"), "/блог/🐝");
});

test("a browser can't date an event; a keyed server can", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  assert.deepEqual(eventFields({ event: "signup", since: "2026-12-08" }, { now }), { event: "signup" });
  assert.equal(eventFields({ event: "signup", since: "2026-12-08" }, { now, server: true }).cohort, "2026-12-08");
});

test("opting out holds on that page even when the browser refuses storage", () => {
  const calls = [];
  const blocked = { getItem() { throw Error("denied"); }, setItem() { throw Error("denied"); }, removeItem() {} };
  const cfg = {};
  runInNewContext(readFileSync(new URL("../collector/public/w.js", import.meta.url), "utf8"), {
    URL, URLSearchParams, window: { waggle: cfg },
    document: { currentScript: { src: "https://collector.example.com/w.js", getAttribute: () => "" }, documentElement: { getAttribute: () => "" }, referrer: "", body: null, addEventListener() {} },
    location: { hostname: "example.com", search: "?waggle-ignore=1", pathname: "/" }, localStorage: blocked,
    navigator: {}, performance: { getEntriesByType: () => [] }, addEventListener() {}, setTimeout() {},
    fetch(url, req) { calls.push(req); return Promise.resolve(); },
  });
  assert.equal(calls.length, 0);
});

test("percent-encoded text-direction controls go too", () => {
  assert.equal(cleanPath("/inv%E2%80%AEoice/%e2%81%a6x"), "/invoice/x");
  assert.equal(cleanPath("/caf%C3%A9"), "/caf%C3%A9");
});

test("replacing a file retries a locked rename on Windows only, and never leaves the temp file", async () => {
  const { replaceFile } = await import("../scripts/lib.mjs");
  const { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, renameSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "waggle-replace-"));
  try {
    const tmp = join(dir, "a.tmp"), target = join(dir, "a");
    writeFileSync(target, "old"); writeFileSync(tmp, "new");
    let tries = 0;
    const locked = () => { tries++; throw Object.assign(new Error("locked"), { code: "EPERM" }); };
    assert.throws(() => replaceFile(tmp, target, { platform: "win32", rename: locked }), /locked/);
    assert.equal(tries, 10);
    assert.equal(readFileSync(target, "utf8"), "old");
    assert.equal(existsSync(tmp), false);
    writeFileSync(tmp, "new"); tries = 0;
    assert.throws(() => replaceFile(tmp, target, { platform: "linux", rename: locked }), /locked/);
    assert.equal(tries, 1);
    writeFileSync(tmp, "new"); tries = 0;
    replaceFile(tmp, target, { platform: "win32", rename: (a, b) => { if (++tries < 3) locked(); return renameSync(a, b); } });
    assert.equal(readFileSync(target, "utf8"), "new");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
