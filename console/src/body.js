import { readCapped } from "../../shared/body.js";

// Some callers handle a malformed body themselves. The test-visit route also accepts plain text.
export async function postBody(req, origin, max, { json = true } = {}) {
  if (req.headers.get("origin") !== origin) return { error: [403, { error: "origin" }] };
  if (json && !/^application\/json\b/i.test(req.headers.get("content-type") || "")) return { error: [415, { error: "type" }] };
  const text = await readCapped(req, max);
  if (text === null) return { error: [413, { error: "size" }] };
  try { return { body: JSON.parse(text) }; }
  catch { return { body: null }; }
}
