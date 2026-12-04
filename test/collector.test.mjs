import { test } from "node:test";
import assert from "node:assert/strict";
import { collector } from "../collector/src/collect.js";
import { COL } from "../shared/schema.js";

test("a beacon that crosses midnight while waiting on KV uses its arrival day and salt", async (t) => {
  const worker = collector({});

  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T23:59:59Z") });
  const rows = [], saltReads = [];
  const env = {
    SETTINGS: { async get() {
      t.mock.timers.tick(2000);
      return { sites: ["example.com"], timezone: "UTC", leaveMeOut: false };
    } },
    SALT: { async get(key) { saltReads.push(key); return "test-salt"; } },
    HITS: { writeDataPoint(row) { rows.push(row); } },
  };
  const req = new Request("https://collector.example/v", {
    method: "POST",
    headers: { origin: "https://example.com", "user-agent": "Mozilla/5.0 (Macintosh) Chrome/131.0", "cf-connecting-ip": "203.0.113.1" },
    body: JSON.stringify({ h: "example.com", p: "/" }),
  });
  assert.equal((await worker.fetch(req, env)).status, 204);
  assert.deepEqual(saltReads, ["salt:2026-12-01"]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].blobs[COL.day - 1], "2026-12-01");
  assert.match(rows[0].blobs[COL.person - 1], /^[a-f0-9]{24}$/);
});

test("25 cold requests for the same day's salt share one KV get", async () => {
  const { person, _resetSalts } = await import("../shared/salt.js");
  _resetSalts();
  let reads = 0, release;
  const env = { SALT: { get() { reads++; return new Promise((resolve) => { release = resolve; }); } } };
  const jobs = Array.from({ length: 25 }, () => person(env, "203.0.113.1", "browser", "example.com", "2026-12-02"));
  assert.equal(reads, 1);
  release("test salt");
  const hashes = await Promise.all(jobs);
  assert.equal(new Set(hashes).size, 1);
  assert.match(hashes[0], /^[a-f0-9]{24}$/);
  assert.equal(await person(env, "203.0.113.1", "browser", "example.com", "2026-12-02"), hashes[0]);
  assert.equal(reads, 1);
});
