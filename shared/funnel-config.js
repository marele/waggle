import { eventName } from "./events.js";

export const MAX_FUNNELS = 30;
export const MAX_STEPS = 10;
const label = (s, max) => typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max).trimEnd() : "";
export const stepId = ({ kind, key }) => kind + ":" + key;

export function funnelConfig(raw, sites) {
  if (!raw || typeof raw.id !== "string" || !/^[a-z0-9-]{1,48}$/.test(raw.id) || !sites.includes(raw.site)) return null;
  if (!Array.isArray(raw.steps) || raw.steps.length > MAX_STEPS || raw.steps.length < 2) return null;
  if (![0, 7, 30].includes(raw.within) || !["people", "visits"].includes(raw.count)) return null;
  const name = label(raw.name, 72);
  if (!name) return null;
  const steps = [];
  const seen = new Set();
  for (const step of raw.steps) {
    if (!step || !["page", "event"].includes(step.kind)) return null;
    const { kind, key } = step;
    if (kind === "event" ? !eventName(key) : typeof key !== "string" || !/^\/[^\s?#\u0000-\u001f]{0,199}$/.test(key)) return null;
    const id = stepId(step);
    if (seen.has(id)) return null;
    seen.add(id);
    steps.push({ kind, key, name: label(step.name, 72) || label(key, 72) });
  }
  const colour = Number.isInteger(raw.colour) && raw.colour >= 0 && raw.colour < 8 ? raw.colour : 0;
  return { id: raw.id, name, site: raw.site, colour, within: raw.within, count: raw.count, steps };
}

export function funnelList(raw, sites) {
  const funnels = new Map();
  if (Array.isArray(raw)) for (const item of raw.slice(0, MAX_FUNNELS)) {
    const f = funnelConfig(item, sites);
    if (f && !funnels.has(f.id)) funnels.set(f.id, f);
  }
  return [...funnels.values()];
}
