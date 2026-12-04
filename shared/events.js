import { dayOf } from "./clean.js";

export const eventName = (s) => typeof s === "string" && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(s) && s.length <= 64 && s !== "boot";
export const currencyCode = (s) => typeof s === "string" && /^[A-Z]{3}$/.test(s);

export function eventFields(d, { server = false, timezone = "UTC", now = new Date() } = {}) {
  if (!eventName(d?.event) || (!server && d.event === "paid")) return null;
  const { event, amount, currency, since } = d;
  const fields = { event };
  if (amount !== undefined || currency !== undefined) {
    if (!server || typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > 1e9 || !currencyCode(currency)) return null;
    fields.value = amount;
    fields.currency = currency;
  }
  // A start date only from a keyed server event: from a browser anyone could send one, and a dated step
  // switches a saved funnel to counting by sign-up day. Browser events are kept, undated.
  if (since !== undefined && server) {
    if (typeof since !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(since)) return null;
    const start = new Date(since);
    if (!Number.isFinite(+start) || start.toISOString().slice(0, 10) !== since.slice(0, 10)) return null;
    const dateOnly = since.length === 10;
    const cohort = dateOnly ? since : dayOf(start, timezone);
    const today = dayOf(now, timezone);
    const age = (Date.parse(today) - Date.parse(cohort)) / 864e5;
    if (age < 0 || age > 90 || (!dateOnly && start > now)) return null;
    Object.assign(fields, { cohort, age });
  }
  return fields;
}

export async function eventKeyMatches(secret, authorization) {
  if (typeof secret !== "string" || !secret || !authorization?.startsWith("Bearer ") || authorization.length > 1024) return false;
  const encode = new TextEncoder();
  const [wanted, got] = await Promise.all([secret, authorization.slice(7)].map(async (s) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", encode.encode(s)))));
  if (typeof crypto.subtle.timingSafeEqual === "function") return crypto.subtle.timingSafeEqual(wanted, got);
  let diff = 0;
  for (let i = 0; i < wanted.length; i++) diff |= wanted[i] ^ got[i];
  return diff === 0;
}
