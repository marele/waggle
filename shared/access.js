// Reads what guards the console from Cloudflare Access's own redirect (used by setup; tested).
// Once Access protects the console, opening it without a sign-in redirects to
// https://<team>.cloudflareaccess.com/cdn-cgi/access/login/<console host>?kid=<AUD>&meta=<signed JWT>.
// Both values are public identifiers. → { team, aud }, or null when it isn't that redirect.
const b64json = (s) => { try { return JSON.parse(Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")); } catch { return null; } };
export function accessFrom(location, consoleUrl) {
  let to, host;
  try { to = new URL(location); host = new URL(consoleUrl).hostname; } catch { return null; }
  if (to.protocol !== "https:" || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(to.hostname)) return null;
  if (to.pathname !== `/cdn-cgi/access/login/${host}`) return null;
  const aud = (to.searchParams.get("kid") || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(aud)) return null;
  const meta = to.searchParams.get("meta");
  if (meta) { // when Access sends its signed note, it has to name the same app and host
    const p = b64json(meta.split(".")[1] || "");
    if (!p || String(p.aud).toLowerCase() !== aud || p.hostname !== host) return null;
  }
  return { team: to.hostname, aud };
}
