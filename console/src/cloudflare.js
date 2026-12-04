// Optional account metadata. This uses a separate read-only secret and never spends Analytics SQL reads.
import { siteFor } from "../../shared/clean.js";

const DAY = 864e5;
const HISTORY_WINDOW = 90 * DAY;
const TTL = 5 * 60e3;
const BATCH = 18;
const API = "https://api.cloudflare.com/client/v4";
const CACHES = new WeakMap();
const permission = (status) => status === 401 || status === 403;
const id = (value) => typeof value === "string" && /^[0-9a-f]{32}$/i.test(value);
const disabled = (env) => !env.CF_READ_TOKEN ? "token" : !id(env.ACCOUNT_ID) ? "account" : "";

function cached(env, key, run, until = Infinity) {
  let cache = CACHES.get(env);
  if (!cache) { cache = new Map(); CACHES.set(env, cache); }
  const now = Date.now(), old = cache.get(key);
  if (old && now < old.until) return old.value;
  if (cache.size >= 256) cache.delete(cache.keys().next().value);
  const value = run();
  const entry = { until: Math.min(now + TTL, until), value };
  cache.set(key, entry);
  value.then((data) => {
    if (data.reason === "unavailable") entry.until = Math.min(entry.until, Date.now() + 30e3);
  });
  return value;
}

async function cf(env, path, body) {
  try {
    const res = await fetch(API + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: "Bearer " + env.CF_READ_TOKEN, ...(body ? { "content-type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(3500),
    });
    if (permission(res.status)) return { reason: "scope" };
    if (!res.ok) return { reason: "unavailable" };
    const data = await res.json();
    if (data.success === false || data.errors?.length) {
      // GraphQL can return permission failures with HTTP 200. Never surface upstream errors.
      const denied = data.errors?.some((e) => [9109, 10000].includes(e.code) ||
        /authoriz|authoris|permission|access denied|does not have access|not entitled/i.test(e.message || ""));
      return { reason: denied ? "scope" : "unavailable" };
    }
    return data;
  } catch {
    return { reason: "unavailable" };
  }
}

const endpoint = (env, path) => `/accounts/${env.ACCOUNT_ID}/${path}`;
const TYPES = { worker: "workers/domains", pages: "pages/projects" };

async function catalog(env, type) {
  const rows = [];
  const size = type === "pages" ? 10 : 100;
  const maxPages = type === "pages" ? 6 : 4;
  for (let page = 1; page <= maxPages; page++) {
    const data = await cf(env, endpoint(env, `${TYPES[type]}?page=${page}&per_page=${size}`));
    if (!Array.isArray(data.result)) return { rows, reason: data.reason || "unavailable" };
    rows.push(...data.result);
    const info = data.result_info;
    if (!data.result.length || (info?.total_pages != null ? page >= info.total_pages :
      info?.total_count != null ? rows.length >= info.total_count :
      data.result.length < (info?.per_page || size))) return { rows };
  }
  return { rows, reason: "partial" };
}

function targets(rows, type, sites) {
  const by = new Map();
  for (const row of rows) {
    if (type === "worker" && row?.enabled === false) continue;
    const name = type === "worker" ? row?.service : row?.name;
    if (typeof name !== "string" || !/^[\w-]{1,128}$/.test(name)) continue;
    const hosts = type === "worker" ? [row.hostname] : Array.isArray(row.domains) ? row.domains : [];
    for (const host of hosts) {
      const site = typeof host === "string" && siteFor(host, sites);
      if (!site) continue;
      if (!by.has(name)) by.set(name, { type, name, sites: new Set() });
      by.get(name).sites.add(site);
    }
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function history(env, { type, name }) {
  const resource = encodeURIComponent(name);
  const pagesSize = 25;
  const limit = 100;
  const path = type === "worker" ? `workers/scripts/${resource}/deployments` :
    `pages/projects/${resource}/deployments?env=production&per_page=${pagesSize}`;
  const data = await cf(env, endpoint(env, path));
  const rows = type === "worker" ? data.result?.deployments : data.result;
  if (!Array.isArray(rows)) return { reason: data.reason || "unavailable", times: [] };
  const times = [];
  const shown = rows.slice(0, limit);
  for (const row of shown) {
    if (!row) continue;
    if (type === "pages" && (row.environment !== "production" || row.latest_stage?.name !== "deploy" || row.latest_stage.status !== "success")) continue;
    const at = Date.parse(type === "pages" ? row.latest_stage.ended_on || row.created_on : row.created_on);
    if (Number.isFinite(at)) times.push(at);
  }
  const info = data.result_info;
  const more = rows.length > limit || (info?.total_pages != null ? info.total_pages > (info.page || 1) :
    info?.total_count != null ? info.total_count > rows.length : rows.length >= (info?.per_page || (type === "pages" ? pagesSize : Infinity)));
  if (!more) return { times };
  // Use all attempts to determine coverage, including builds that never became releases.
  const oldest = Math.min(...shown.map((row) => Date.parse(row?.latest_stage?.ended_on || row?.created_on)));
  return { times, oldest };
}

export async function deployMarks(env, sites, offset = 0, now = Date.now()) {
  const off = disabled(env);
  if (off || !sites.length) return { marks: [], ...(off ? { reasons: { all: off } } : {}) };
  const lists = await Promise.all(Object.keys(TYPES).map(async (type) => ({
    type, ...await cached(env, type, () => catalog(env, type)),
  })));
  const reasons = {};
  const all = lists.flatMap(({ type, rows, reason }) => {
    if (reason) reasons[type] = reason;
    return targets(rows, type, sites);
  });
  const selected = all.slice(offset, offset + BATCH);
  const marks = [];
  // Up to ten catalog calls and eighteen histories. Leave room for Access and KV.
  for (let i = 0; i < selected.length; i += 6) {
    await Promise.all(selected.slice(i, i + 6).map(async (target) => {
      const { type, name, sites } = target;
      const result = await cached(env, `deploy/${type}/${name}`, () => history(env, target));
      const reason = result.reason || ("oldest" in result && !(result.oldest < now - HISTORY_WINDOW) ? "partial" : "");
      if (reason) {
        if (!reasons[type] || reason === "scope") reasons[type] = reason;
      }
      for (const at of result.times) {
        if (at >= now - HISTORY_WINDOW && at <= now) marks.push({ at: new Date(at).toISOString(), sites: [...sites], type });
      }
    }));
  }
  marks.sort((a, b) => a.at.localeCompare(b.at));
  return { marks, reasons, next: offset + BATCH < all.length ? offset + BATCH : null };
}

const SCRIPT_NAMES = new Set(["waggle", "waggle-collector"]);
const QUERIES = {
  workers: (filter) => `workersInvocationsAdaptive(limit:5000,filter:${filter}){sum{requests} dimensions{scriptName}}`,
  kv: (filter) => `kvOperationsAdaptiveGroups(limit:2000,filter:${filter}){sum{requests} dimensions{actionType namespaceId}}`,
};
const LIMIT = { workers: 5000, kv: 2000 };
const ACTIONS = { read: "read", get: "read", get_bulk: "read", write: "write", put: "write", delete: "delete", list: "list" };

async function accountMetric(env, kind, day) {
  const namespaces = new Set([env.SETTINGS_KV_ID, env.SALT_KV_ID]);
  if (kind === "kv" && (![...namespaces].every(id) || namespaces.size !== 2)) return { reason: "bindings" };
  const onlyWaggle = kind === "kv" ? `,namespaceId_in:${JSON.stringify([...namespaces])}` : "";
  // Each dataset gets its own request so a GraphQL error can’t hide the other metric.
  const data = await cf(env, "/graphql", {
    query: `query($account:String!){viewer{accounts(filter:{accountTag:$account}){usage:${QUERIES[kind](`{date_geq:"${day}",date_leq:"${day}"${onlyWaggle}}`)}}}}`,
    variables: { account: env.ACCOUNT_ID },
  });
  const rows = data.data?.viewer?.accounts?.[0]?.usage;
  if (!Array.isArray(rows)) return { reason: data.reason || "scope" };
  if (rows.length >= LIMIT[kind]) return { reason: "partial" };
  const values = kind === "workers" ? { requests: 0 } : { read: 0, write: 0, delete: 0, list: 0 };
  for (const row of rows) {
    const amount = row?.sum?.requests;
    if (!Number.isFinite(amount) || amount < 0 || !row.dimensions) return { reason: "unavailable" };
    if (kind === "workers" && SCRIPT_NAMES.has(row.dimensions.scriptName)) values.requests += amount;
    if (kind === "kv" && namespaces.has(row.dimensions.namespaceId)) {
      const action = ACTIONS[String(row.dimensions.actionType || "").toLowerCase()];
      if (Object.hasOwn(values, action)) values[action] += amount;
      else if (amount) return { reason: "unavailable" };
    }
  }
  return { values };
}

export async function accountUsage(env, now = new Date()) {
  const off = disabled(env);
  if (off) return { workers: { reason: off }, kv: { reason: off } };
  const day = now.toISOString().slice(0, 10);
  const until = Date.parse(day) + DAY;
  const [workers, kv] = await Promise.all(["workers", "kv"].map((kind) =>
    cached(env, `usage/${kind}/${day}`, () => accountMetric(env, kind, day), until)));
  return { workers, kv };
}
