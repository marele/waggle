import { test } from "node:test";
import assert from "node:assert/strict";
import { notesGet, notesPost, notesRoute, demoNotes, NOTES_MAX } from "../console/src/notes.js";
import { fakeKV } from "./fake-kv.mjs";

const ORIGIN = "https://waggle.example";
const U = (s = "") => new URL(ORIGIN + "/api/notes" + s);
const NOW = new Date("2026-12-04T12:00:00Z");
const post = (body, headers = {}) => new Request(ORIGIN + "/api/notes", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

test("notes: an empty store is an empty list; add keeps newest first", async () => {
  const env = { SETTINGS: fakeKV() };
  assert.deepEqual(await notesGet(U(), env, NOW), [200, { notes: [] }]);
  let [st, b] = await notesPost(U(), { op: "add", text: "  Newsletter\n went   out ", t: "2026-12-04T09:00:00Z" }, env, NOW);
  assert.equal(st, 200); assert.equal(b.notes[0].text, "Newsletter went out"); assert.match(b.notes[0].id, /^[a-z0-9-]{8}$/);
  [st, b] = await notesPost(U(), { op: "add", text: "Earlier", t: "2026-12-01T09:00:00Z" }, env, NOW);
  [st, b] = await notesPost(U(), { op: "add", text: "Latest", t: "2026-12-04T11:00:00Z" }, env, NOW);
  assert.deepEqual(b.notes.map((n) => n.text), ["Latest", "Newsletter went out", "Earlier"]);
  assert.deepEqual((await notesGet(U(), env, NOW))[1].notes.map((n) => n.text), ["Latest", "Newsletter went out", "Earlier"]);
});

test("notes: edit keeps the id, delete removes, an unknown id is gone", async () => {
  const env = { SETTINGS: fakeKV() };
  const [, a] = await notesPost(U(), { op: "add", text: "Launch", t: "2026-12-03T09:00:00Z" }, env, NOW);
  const id = a.notes[0].id;
  const [st, b] = await notesPost(U(), { op: "edit", id, text: "Launch day", t: "2026-12-02T09:00:00Z" }, env, NOW);
  assert.equal(st, 200); assert.deepEqual(b.notes, [{ id, t: "2026-12-02T09:00:00.000Z", text: "Launch day" }]);
  assert.deepEqual(await notesPost(U(), { op: "edit", id: "nope1234", text: "x", t: "2026-12-02T09:00:00Z" }, env, NOW), [404, { error: "gone" }]);
  assert.deepEqual(await notesPost(U(), { op: "del", id }, env, NOW), [200, { notes: [] }]);
});

test("notes: limits on text, time, op, id and count", async () => {
  const env = { SETTINGS: fakeKV() };
  const [, b] = await notesPost(U(), { op: "add", text: "x".repeat(200), t: NOW.toISOString() }, env, NOW);
  assert.equal(b.notes[0].text.length, 80);
  for (const bad of [{ op: "add", text: "", t: NOW.toISOString() }, { op: "add", text: "  \n ", t: NOW.toISOString() }, { op: "add", text: "x", t: "yesterday" },
    { op: "add", text: "x", t: "2020-01-01T00:00:00Z" }, { op: "add", text: "x" }, { op: "add", text: "x", t: 5 }])
    assert.deepEqual(await notesPost(U(), bad, env, NOW), [400, { error: "input" }], JSON.stringify(bad));
  assert.deepEqual(await notesPost(U(), { op: "wipe" }, env, NOW), [400, { error: "op" }]);
  assert.deepEqual(await notesPost(U(), { op: "del", id: "<b>" }, env, NOW), [400, { error: "id" }]);
  assert.deepEqual(await notesPost(U(), null, env, NOW), [400, { error: "body" }]);
  assert.deepEqual(await notesPost(U(), [], env, NOW), [400, { error: "body" }]);
  const full = { SETTINGS: fakeKV() };
  full.SETTINGS.m.set("notes", JSON.stringify(Array.from({ length: NOTES_MAX }, (_, i) => ({ id: "n" + i, t: new Date(NOW.getTime() - (i + 1) * 60e3).toISOString(), text: "n" + i }))));
  const before = full.SETTINGS.m.get("notes");
  const old = { op: "add", text: "too old", t: new Date(NOW.getTime() - 864e5).toISOString() };
  assert.deepEqual(await notesPost(U(), old, full, NOW), [409, { error: "limit" }]);
  assert.equal(full.SETTINGS.m.get("notes"), before);
  const [, c] = await notesPost(U(), { op: "add", text: "new", t: NOW.toISOString() }, full, NOW);
  assert.equal(c.notes.length, NOTES_MAX); assert.equal(c.notes[0].text, "new"); assert.equal(c.notes.at(-1).id, "n" + (NOTES_MAX - 2));
});

test("notes: a failed read or a bad value is 503 and never overwrites", async () => {
  let wrote = false;
  const down = { SETTINGS: { get: async () => { throw new Error("kv down"); }, put: async () => { wrote = true; } } };
  assert.deepEqual(await notesGet(U(), down, NOW), [503, { error: "read" }]);
  assert.deepEqual(await notesPost(U(), { op: "add", text: "x", t: NOW.toISOString() }, down, NOW), [503, { error: "read" }]);
  assert.deepEqual(await notesPost(U(), { op: "del", id: "abc" }, down, NOW), [503, { error: "read" }]);
  assert.equal(wrote, false);
  const env = { SETTINGS: fakeKV() };
  env.SETTINGS.m.set("notes", "{not json");
  assert.deepEqual(await notesPost(U(), { op: "add", text: "x", t: NOW.toISOString() }, env, NOW), [503, { error: "read" }]);
  assert.equal(env.SETTINGS.m.get("notes"), "{not json");
  env.SETTINGS.m.set("notes", JSON.stringify({ a: 1 }));
  assert.deepEqual(await notesGet(U(), env, NOW), [503, { error: "read" }]);
  assert.deepEqual(await notesPost(U(), { op: "add", text: "x", t: NOW.toISOString() }, { SETTINGS: { get: async () => null, put: async () => { throw new Error("full"); } } }, NOW), [503, { error: "write" }]);
  assert.deepEqual(await notesGet(U(), {}, NOW), [503, { error: "store" }]);
});

test("notes route: same origin JSON only; demo reads generated notes and saves nothing", async () => {
  const env = { SETTINGS: fakeKV() };
  assert.deepEqual(await notesRoute(post({ op: "add", text: "x", t: NOW.toISOString() }, { origin: "https://evil.example" }), env, undefined, NOW), [403, { error: "origin" }]);
  assert.deepEqual(await notesRoute(post("{}", { "content-type": "text/plain" }), env, undefined, NOW), [415, { error: "type" }]);
  assert.deepEqual(await notesRoute(post("x".repeat(3000)), env, undefined, NOW), [413, { error: "size" }]);
  assert.deepEqual(await notesRoute(post("{bad"), env, undefined, NOW), [400, { error: "body" }]);
  assert.deepEqual(await notesRoute(new Request(ORIGIN + "/api/notes", { method: "DELETE" }), env, undefined, NOW), [405, { error: "method" }]);
  const [st, b] = await notesRoute(post({ op: "add", text: "ok", t: NOW.toISOString() }), env, undefined, NOW);
  assert.equal(st, 200); assert.equal(b.notes[0].text, "ok");
  assert.deepEqual((await notesRoute(new Request(ORIGIN + "/api/notes"), env, undefined, NOW))[1].notes.map((n) => n.text), ["ok"]);
  const demoReq = new Request(ORIGIN + "/api/notes?demo=7", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ op: "add", text: "x", t: NOW.toISOString() }) });
  assert.deepEqual(await notesRoute(demoReq, env, undefined, NOW), [400, { error: "demo" }]);
  const [ds, db] = await notesRoute(new Request(ORIGIN + "/api/notes?demo=7"), {}, undefined, NOW);
  assert.equal(ds, 200); assert.deepEqual(db.notes, demoNotes(NOW));
  assert.ok(db.notes.every((n) => Date.parse(n.t) <= NOW.getTime() && n.text.length <= 80));
  assert.ok(db.notes.some((n) => n.t.slice(0, 10) === NOW.toISOString().slice(0, 10)), "one demo note today");
});

test("notes reject impossible dates and keep valid ISO offsets", async () => {
  const env = { SETTINGS: fakeKV() };
  const add = (t) => notesPost(U(), { op: "add", text: "Launch", t }, env, NOW);
  assert.equal((await add("2026-02-30T12:00:00Z"))[0], 400);
  assert.equal(env.SETTINGS.m.size, 0);
  assert.equal((await add("2026-02-28T12:00:00+02:00"))[1].notes[0].t, "2026-02-28T10:00:00.000Z");
});
