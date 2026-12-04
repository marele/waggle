// /logo/<site>: a configured site's own icon, found on its home page (apple-touch-icon, then icon,
// then /favicon.ico), fetched by the Worker. No Analytics Engine reads; the console falls back to the
// coloured square when a site has no usable icon. The browser keeps the answer (a week for an icon, a
// day for none); the Worker keeps nothing (the Cache API doesn't run on workers.dev).
//
// What a remote page can make the Worker do is bounded: https only, hostnames only (no IP literals,
// ports, localhost or internal names), every redirect checked against the same rule and capped at 3,
// at most 4 candidate icons, and every body read as a stream with a byte cap and a deadline that hold
// through the whole read, not just until the headers arrive.
const WEEK = 604800, DAY = 86400, MAX_ICON = 256 * 1024, MAX_HTML = 256 * 1024, HOPS = 3;

// A URL the Worker may fetch for an icon.
export function okIconUrl(u) {
  let x; try { x = new URL(u); } catch { return false; }
  if (x.protocol !== "https:" || x.port || x.username || x.password) return false;
  const h = x.hostname.toLowerCase();
  if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(h)) return false; // no IPs, no bare names
  return !/(^|\.)(localhost|local|internal|home\.arpa|invalid|test)$/.test(h);
}

// Fetch with redirects followed by hand (each hop checked) → { res, url } or null. `deadline` is an
// absolute time shared by the fetch and the body read.
async function get(u, deadline, accept) {
  let url = u;
  for (let hop = 0; hop <= HOPS; hop++) {
    if (!okIconUrl(url)) return null;
    const left = deadline - Date.now(); if (left <= 0) return null;
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), left);
    let res;
    try { res = await fetch(url, { redirect: "manual", signal: ac.signal, headers: { "user-agent": "Waggle (site icon)", accept } }); }
    catch { clearTimeout(t); return null; }
    clearTimeout(t);
    if (res.status >= 300 && res.status < 400) {
      const to = res.headers.get("location"); res.body?.cancel().catch(() => {});
      if (!to) return null;
      try { url = new URL(to, url).href; } catch { return null; }
      continue;
    }
    return { res, url };
  }
  return null;
}

// The whole body, or null past `max` bytes or the deadline (the stream is cancelled, never buffered past it).
export async function readUpTo(res, max, deadline) {
  if (!res.body) return new Uint8Array(0);
  if (+(res.headers.get("content-length") || 0) > max) { res.body.cancel().catch(() => {}); return null; }
  const reader = res.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) { reader.cancel().catch(() => {}); return null; }
    let tm;
    const step = await Promise.race([reader.read(), new Promise((r) => { tm = setTimeout(() => r(null), left); })]);
    clearTimeout(tm);
    if (!step) { reader.cancel().catch(() => {}); return null; }
    if (step.done) break;
    n += step.value.byteLength;
    if (n > max) { reader.cancel().catch(() => {}); return null; }
    parts.push(step.value);
  }
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}

// Candidate icon URLs from the page's <link> tags, best first.
export function iconLinks(html, base) {
  const out = [];
  for (const tag of String(html).match(/<link\b[^>]*>/gi) || []) {
    const rel = (tag.match(/\brel\s*=\s*["']?([^"'>]+)/i) || [])[1] || "";
    const href = (tag.match(/\bhref\s*=\s*["']?([^"'\s>]+)/i) || [])[1];
    if (!href || !/\bicon\b/i.test(rel)) continue;
    let u; try { u = new URL(href.replace(/&amp;/g, "&"), base); } catch { continue; }
    if (!okIconUrl(u.href)) continue;
    const size = +(((tag.match(/\bsizes\s*=\s*["']?(\d+)/i) || [])[1]) || 0);
    const score = (/apple-touch-icon/i.test(rel) ? 300 : 0) + (/\.svg(\?|$)/i.test(u.pathname) ? 250 : 0) + Math.min(size, 256) - (/mask-icon/i.test(rel) ? 1000 : 0);
    out.push([score, u.href]);
  }
  return out.sort((a, b) => b[0] - a[0]).map((x) => x[1]);
}

export async function logo(site, _ctx, now = Date.now) {
  const deadline = now() + 6000; // the whole lookup, page and icons together
  let found = null;
  const cands = [];
  const page = await get(`https://${site}/`, deadline, "text/html");
  if (page && page.res.ok && /text\/html/i.test(page.res.headers.get("content-type") || "")) {
    const bytes = await readUpTo(page.res, MAX_HTML, deadline);
    if (bytes) cands.push(...iconLinks(new TextDecoder().decode(bytes), page.url));
  } else if (page) page.res.body?.cancel().catch(() => {});
  cands.push(`https://${site}/favicon.ico`);
  for (const u of [...new Set(cands)].slice(0, 4)) {
    const r = await get(u, deadline, "image/*");
    if (!r) continue;
    const type = (r.res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!r.res.ok || !type.startsWith("image/")) { r.res.body?.cancel().catch(() => {}); continue; }
    const buf = await readUpTo(r.res, MAX_ICON, deadline);
    if (!buf || !buf.byteLength) continue;
    found = [buf, type]; break;
  }
  const res = found
    ? new Response(found[0], { headers: { "content-type": found[1], "cache-control": `private, max-age=${WEEK}` } })
    : new Response(null, { status: 404, headers: { "cache-control": `private, max-age=${DAY}` } });
  // Third-party images, SVG included, can never run anything here.
  res.headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  res.headers.set("x-content-type-options", "nosniff");
  return res;
}
