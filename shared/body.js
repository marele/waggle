// Reads at most `max` bytes of a request body; longer (or unsized, streamed) bodies are cancelled.
export async function readCapped(req, max) {
  if (!req.body) return "";
  if (+(req.headers.get("content-length") || 0) > max) return null;
  const reader = req.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const buf = new Uint8Array(n); let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.byteLength; }
  return new TextDecoder().decode(buf);
}
