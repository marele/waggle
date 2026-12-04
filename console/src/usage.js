import { accountUsage } from "./cloudflare.js";
import { read } from "./query.js";

export async function usage(env, now = new Date()) {
  const day = now.toISOString().slice(0, 10), start = day + "T00:00:00.000Z";
  const params = { start, end: now.toISOString() };
  const [reads, writes, cloud] = await Promise.all([
    read(env, "reads", { ...params, day: start, hour: start }, "UTC"),
    read(env, "writes", params, "UTC"),
    accountUsage(env, now),
  ]);
  const count = reads?.[0]?.today, hits = writes?.[0]?.hits;
  return {
    day, reads: count == null ? null : +count,
    writes: count == null || hits == null ? null : +count + +hits,
    ...cloud,
  };
}
