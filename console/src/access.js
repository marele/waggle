// The second lock. Cloudflare Access sits in front of this Worker; this file checks Access's signed
// token again inside the Worker, so a missing or wrong Access policy fails closed instead of open.
// There is no switch that turns this off.

const IMPORTED = new WeakMap(); // JWK object (per kid in the current cert set) → import
let KEYS = null, KEYS_AT = 0, KEYS_TEAM = "";

const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const json = (s) => JSON.parse(new TextDecoder().decode(b64u(s)));

async function keys(team, force) {
  if (!force && KEYS && KEYS_TEAM === team && Date.now() - KEYS_AT < 3600e3) return KEYS;
  const r = await fetch(team + "/cdn-cgi/access/certs", { cf: { cacheTtl: 300 } });
  if (!r.ok) throw new Error("certs " + r.status);
  KEYS = (await r.json()).keys || [];
  KEYS_AT = Date.now();
  KEYS_TEAM = team;
  return KEYS;
}

export function teamUrl(team) {
  const t = String(team || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!t) return "";
  return "https://" + (t.includes(".") ? t : t + ".cloudflareaccess.com");
}

// → { ok: true, email, service? } or { ok: false, why }
export async function checkAccess(req, env, ctx, now = Date.now(), { allowService = false } = {}) {
  const aud = String(env.ACCESS_AUD || "").trim();
  const team = teamUrl(env.ACCESS_TEAM);
  if (!aud || !team) return { ok: false, why: "setup" };

  // Belt: Access must have handled this very request; the runtime says so in ctx.access. A token
  // alone isn't enough (an old but unexpired token would still open the console if Access were off).
  if (!ctx || !ctx.access) return { ok: false, why: "access-off" };
  if (ctx.access.aud && ctx.access.aud !== aud) return { ok: false, why: "audience" };

  // Braces: verify the token ourselves.
  const tok = req.headers.get("cf-access-jwt-assertion") || "";
  const parts = tok.split(".");
  if (parts.length !== 3) return { ok: false, why: "token" };
  let head, body;
  try { head = json(parts[0]); body = json(parts[1]); } catch { return { ok: false, why: "token" }; }
  if (!head || typeof head !== "object" || !body || typeof body !== "object") return { ok: false, why: "token" };
  if (head.alg !== "RS256" || !head.kid) return { ok: false, why: "token" };

  const auds = Array.isArray(body.aud) ? body.aud : [body.aud];
  if (!auds.includes(aud)) return { ok: false, why: "audience" };
  if (body.iss !== team) return { ok: false, why: "issuer" };
  const t = now / 1000;
  if (!(body.exp > t) || (body.nbf && body.nbf > t + 60)) return { ok: false, why: "expired" };

  let jwk;
  try {
    jwk = (await keys(team)).find((k) => k.kid === head.kid);
    if (!jwk) jwk = (await keys(team, true)).find((k) => k.kid === head.kid); // rotated: refetch once
  } catch { return { ok: false, why: "certs" }; }
  if (!jwk) return { ok: false, why: "key" };

  try {
    let imported = IMPORTED.get(jwk);
    if (!imported) {
      imported = crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
      IMPORTED.set(jwk, imported);
    }
    let key;
    try { key = await imported; } catch (error) { IMPORTED.delete(jwk); throw error; }
    const good = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
    if (!good) return { ok: false, why: "signature" };
  } catch { return { ok: false, why: "signature" }; }

  // Access uses common_name for the client ID in a signed service-token application JWT.
  const service = typeof body.common_name === "string" && body.common_name.length > 0;
  if (service && !allowService) return { ok: false, why: "service" };
  return { ok: true, email: String(body.email || ""), ...(service ? { service: true } : {}) };
}
