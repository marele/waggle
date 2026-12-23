import { addDays } from "../../shared/range.js";
import { dayOf } from "../../shared/clean.js";

export const SEARCH_LIMIT = 10;
const CACHE_MS = 15 * 60e3;
let oauth = null;
const results = new Map();

export function searchReady(env) {
  return !!(env.GSC_CLIENT_ID && env.GSC_CLIENT_SECRET && env.GSC_REFRESH_TOKEN);
}

async function gscToken(env, now, send) {
  if (oauth && now < oauth.until) return oauth.token;
  const response = await send("https://oauth2.googleapis.com/token", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token", client_id: env.GSC_CLIENT_ID,
      client_secret: env.GSC_CLIENT_SECRET, refresh_token: env.GSC_REFRESH_TOKEN,
    }),
  });
  if (!response.ok) { await response.body?.cancel(); return null; }
  const data = await response.json();
  if (typeof data.access_token !== "string" || !data.access_token) return null;
  const life = Math.min(3600, Number(data.expires_in) || 0);
  oauth = { token: data.access_token, until: now + Math.max(0, life - 60) * 1000 };
  return oauth.token;
}

export async function search(url, env, cfg, now = Date.now(), send = fetch) {
  if (url.searchParams.has("demo") || !cfg?.searchConsole || !searchReady(env)) return [404, { error: "off" }];
  const site = url.searchParams.get("site");
  if (!cfg.sites.includes(site)) return [404, { error: "site" }];
  const origin = cfg.origins?.[site] || site;
  const children = cfg.sites.filter((s) => s.endsWith("." + site)).sort();
  const today = dayOf(now, "America/Los_Angeles");
  const cacheKey = [today, site, origin, ...children].join(",");
  const cached = results.get(cacheKey);
  if (cached && now < cached.until) return [200, cached.data];
  try {
    const token = await gscToken(env, now, send);
    if (!token) return [502, { error: "google-sign-in" }];
    // Search Console reports calendar dates in Pacific time. Leave the two most recent days out.
    const startDate = addDays(today, -29), endDate = addDays(today, -2);
    const filters = children.map((child) => ({
      dimension: "page", operator: "excludingRegex",
      expression: `(?i)^https?://(?:[^./:]+\\.)*${child.replaceAll(".", "\\.")}(?:[/:?#]|$)`,
    }));
    for (const property of [`sc-domain:${site}`, `https://${origin}/`, `https://${origin === site ? "www." + site : site}/`]) {
      const query = { startDate, endDate, dimensions: ["query"], rowLimit: SEARCH_LIMIT };
      if (filters.length && property.startsWith("sc-domain:")) query.dimensionFilterGroups = [{ filters }];
      const response = await send(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
        headers: { Authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(query),
      });
      if (!response.ok) {
        if (response.status === 403) {
          const { error } = await response.json().catch(() => ({})) || {};
          const propertyDenied = (message) => /^User does not have sufficient permission for site\b/i.test(message || "");
          if (propertyDenied(error?.message) || error?.errors?.some((detail) => detail.reason === "forbidden" && propertyDenied(detail.message))) continue;
        } else {
          await response.body?.cancel();
          if (response.status === 404) continue;
        }
        if (response.status === 401) oauth = null;
        return [502, { error: "google-unavailable" }];
      }
      const payload = await response.json();
      const rows = (Array.isArray(payload.rows) ? payload.rows : []).slice(0, SEARCH_LIMIT)
        .filter((r) => typeof r?.keys?.[0] === "string" && [r.clicks, r.impressions, r.position].every((n) => Number.isFinite(n) && n >= 0))
        .map((r) => [r.keys[0].slice(0, 250), r.clicks, r.impressions, Math.round(r.position * 10) / 10]);
      const data = { from: startDate, to: endDate, rows };
      if (results.size >= 100) results.delete(results.keys().next().value);
      results.set(cacheKey, { until: now + CACHE_MS, data });
      return [200, data];
    }
    return [404, { error: "property" }];
  } catch { return [502, { error: "google-unavailable" }]; }
}
