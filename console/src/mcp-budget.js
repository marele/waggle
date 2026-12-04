const DAILY_READS = 1440;

// All agents on this console reserve from one counter before sending queries to Analytics.
export class McpReadBudget {
  constructor(ctx) {
    this.storage = ctx.storage;
  }

  async fetch(request) {
    const cost = Number(await request.text());
    if (cost !== 1 && cost !== 2) return new Response(null, { status: 400 });
    const day = new Date().toISOString().slice(0, 10);
    const allowed = this.storage.transactionSync(() => {
      const current = this.storage.kv.get("reads");
      const used = current?.day === day ? current.used : 0;
      if (used + cost > DAILY_READS) return false;
      this.storage.kv.put("reads", { day, used: used + cost });
      return true;
    });
    return new Response(null, { status: allowed ? 204 : 429 });
  }
}

export async function reserveReads(env, cost) {
  const budget = env.MCP_READ_BUDGET.getByName("analytics");
  const response = await budget.fetch("https://waggle.invalid/reserve", { method: "POST", body: String(cost) });
  if (response.status === 204) return true;
  if (response.status === 429) return false;
  throw new Error("Agent read budget unavailable");
}
