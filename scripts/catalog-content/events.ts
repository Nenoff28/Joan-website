// Event log for the monitoring page: .catalog-work/events.jsonl (append-only, no AI involved).
// The CLI emits events itself; the optional Claude Code hook (hook.mjs) emits agent_start/agent_stop.
import fs from "node:fs";
import path from "node:path";

export type Ev = { ts: string; type: string; pid?: number; [k: string]: any };

export function emit(work: string, type: string, data: Record<string, unknown> = {}) {
  try {
    fs.mkdirSync(work, { recursive: true });
    fs.appendFileSync(path.join(work, "events.jsonl"), JSON.stringify({ ts: new Date().toISOString(), type, pid: process.pid, ...data }) + "\n");
  } catch { /* monitoring must never break the pipeline */ }
}

export function readEvents(work: string, limit = 2000): Ev[] {
  try {
    const lines = fs.readFileSync(path.join(work, "events.jsonl"), "utf8").split("\n").filter(Boolean);
    return lines.slice(-limit).flatMap(l => { try { return [JSON.parse(l) as Ev]; } catch { return []; } });
  } catch { return []; }
}

export type Activity = {
  state: "running" | "idle" | "interrupted" | "error";
  who: string | null; batch?: string; step?: string;
  product?: { id: number; name?: string; sku?: string }; done?: number; total?: number; note?: string; since?: string;
};

/** Derives the real current status from the event log. A run/agent that never ended is "running" only while its process is alive / recently active. */
export function currentActivity(events: Ev[], nowMs: number, alive: (pid: number) => boolean, staleMs = 15 * 60_000): Activity {
  const runs = new Map<string, Ev>(); const agents = new Map<string, Ev>(); const lastProduct = new Map<string, Ev>();
  let lastEnd: Ev | undefined;
  for (const e of events) {
    const key = `${e.pid}:${e.command}`;
    if (e.type === "run_start") runs.set(key, e);
    else if (e.type === "run_end") { runs.delete(key); lastProduct.delete(String(e.pid)); lastEnd = e; }
    else if (e.type === "product_start" || e.type === "product_end") lastProduct.set(String(e.pid), e);
    else if (e.type === "agent_start") agents.set(String(e.agent_id ?? e.agent), e);
    else if (e.type === "agent_stop") { agents.delete(String(e.agent_id ?? e.agent)); lastEnd = e; }
  }
  const open: Array<{ e: Ev; kind: "run" | "agent" }> = [];
  runs.forEach(e => open.push({ e, kind: "run" })); agents.forEach(e => open.push({ e, kind: "agent" }));
  open.sort((a, b) => b.e.ts.localeCompare(a.e.ts));
  const top = open[0];
  if (top) {
    const { e, kind } = top;
    if (kind === "run") {
      const p = lastProduct.get(String(e.pid));
      const base: Activity = { state: "running", who: `catalog ${e.command}`, batch: e.batch, step: e.step ?? e.command, since: e.ts };
      if (p) { base.product = { id: p.productId, name: p.name, sku: p.sku }; base.done = p.type === "product_end" ? p.done : Math.max(0, (p.index ?? 1) - 1); base.total = p.total; if (p.type === "product_end") base.step = `${e.command}: ${p.result}`; }
      if (!alive(e.pid!)) return { ...base, state: "interrupted", note: "процесът е спрян, без да е завършил" };
      return base;
    }
    const idle = nowMs - Date.parse(e.ts);
    const stage = e.role === "generation" ? "генерира" : e.role === "review" ? "рецензира" : "работи";
    // the agent handles a whole batch: the current product is NOT known, so only batch + stage are shown
    const a: Activity = { state: "running", who: String(e.agent), batch: e.batch, step: e.batch ? `${stage} партидата (${e.total ?? "?"} продукта, текущият не е известен)` : `${stage} (партидата не е установена${e.note ? ": " + e.note : ""})`, since: e.ts };
    return idle > staleMs ? { ...a, state: "interrupted", note: `няма край на агента ${Math.round(idle / 60000)} мин` } : a;
  }
  if (lastEnd?.type === "agent_stop") return lastEnd.ok === false
    ? { state: "error", who: String(lastEnd.agent), batch: lastEnd.batch, step: "агентът приключи без резултат", note: String(lastEnd.note ?? ""), since: lastEnd.ts }
    : { state: "idle", who: null, batch: lastEnd.batch, step: `последно: ${lastEnd.agent} приключи${lastEnd.detail ? " — " + lastEnd.detail : ""}`, since: lastEnd.ts };
  if (lastEnd) return lastEnd.ok === false
    ? { state: "error", who: `catalog ${lastEnd.command}`, batch: lastEnd.batch, step: "грешка", note: String(lastEnd.error ?? ""), since: lastEnd.ts }
    : { state: "idle", who: null, batch: lastEnd.batch, step: `последно: ${lastEnd.command} приключи${lastEnd.detail ? " — " + lastEnd.detail : ""}`, since: lastEnd.ts };
  return { state: "idle", who: null };
}
