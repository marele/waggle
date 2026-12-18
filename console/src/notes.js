// Chart notes: short lines you pin on the charts (“Newsletter went out”), shown as ink diamonds.
// KV SETTINGS key "notes" = [{ id, t, text }], newest first, at most 300. No Analytics reads.
// A missing key is an empty list; a failed read or a value that isn't a list is an error, and a
// write never replaces notes it couldn't read.
import { validInstant } from "../../shared/range.js";
import { postBody } from "./body.js";

export const NOTES_KEY = "notes", NOTES_MAX = 300, NOTE_LEN = 80;
const DAY = 864e5;
const ID = /^[a-z0-9-]{1,36}$/i;

async function readNotes(env) {
  const v = await env.SETTINGS.get(NOTES_KEY, { type: "json" });
  if (v == null) return [];
  if (!Array.isArray(v)) throw new Error("notes");
  return v;
}

// The demo's notes: three moments relative to now, so Today, 7 and 30 days each show one or more.
export function demoNotes(now = new Date()) {
  const at = (days, h, m) => { const d = new Date(now.getTime() - days * DAY); d.setUTCHours(h, m, 0, 0); return d; };
  return [
    { id: "demo-1", t: new Date(Math.floor((now.getTime() - 2.5 * 3600e3) / 600e3) * 600e3).toISOString(), text: "Newsletter went out" },
    { id: "demo-2", t: at(3, 9, 40).toISOString(), text: "Posted on Hacker News" },
    { id: "demo-3", t: at(12, 14, 0).toISOString(), text: "New pricing page" },
  ];
}

// → [status, body]
export async function notesGet(url, env, now = new Date()) {
  if (url.searchParams.has("demo")) return [200, { notes: demoNotes(now) }];
  if (!env.SETTINGS) return [503, { error: "store" }];
  try { return [200, { notes: await readNotes(env) }]; } catch { return [503, { error: "read" }]; }
}

// One change at a time: { op: "add", text, t } · { op: "edit", id, text, t } · { op: "del", id }.
export async function notesPost(url, b, env, now = new Date()) {
  if (url.searchParams.has("demo")) return [400, { error: "demo" }];
  if (!env.SETTINGS) return [503, { error: "store" }];
  if (!b || typeof b !== "object" || Array.isArray(b)) return [400, { error: "body" }];
  if (!["add", "edit", "del"].includes(b.op)) return [400, { error: "op" }];
  if (b.op !== "add" && !(typeof b.id === "string" && ID.test(b.id))) return [400, { error: "id" }];
  let note = null;
  if (b.op !== "del") {
    const text = String(b.text ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, NOTE_LEN);
    const t = validInstant(b.t, true) ? Date.parse(b.t) : NaN;
    if (!text || !Number.isFinite(t) || Math.abs(t - now.getTime()) > 400 * DAY) return [400, { error: "input" }];
    note = { id: b.op === "edit" ? b.id : crypto.randomUUID().slice(0, 8), t: new Date(t).toISOString(), text };
  }
  let list;
  try { list = await readNotes(env); } catch { return [503, { error: "read" }]; }
  if (b.op === "del") list = list.filter((n) => n.id !== b.id);
  else {
    if (b.op === "edit") { if (!list.some((n) => n.id === note.id)) return [404, { error: "gone" }]; list = list.filter((n) => n.id !== note.id); }
    list = [note, ...list].sort((a, c) => (a.t < c.t ? 1 : a.t > c.t ? -1 : 0)).slice(0, NOTES_MAX);
    if (!list.includes(note)) return [409, { error: "limit" }];
  }
  try { await env.SETTINGS.put(NOTES_KEY, JSON.stringify(list)); } catch { return [503, { error: "write" }]; }
  return [200, { notes: list }];
}

// /api/notes: GET the list; POST one change, same origin only (postBody), a small JSON body.
export async function notesRoute(req, env, url = new URL(req.url), now = new Date()) {
  if (req.method === "GET") return notesGet(url, env, now);
  if (req.method !== "POST") return [405, { error: "method" }];
  const { body, error } = await postBody(req, url.origin, 2048);
  if (error) return error;
  return notesPost(url, body, env, now);
}
