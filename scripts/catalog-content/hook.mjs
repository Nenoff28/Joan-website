// Claude Code SubagentStart/SubagentStop hook → .catalog-work/events.jsonl. Never fails, never blocks, no AI calls.
// Usage in .claude/settings.json: "node scripts/catalog-content/hook.mjs start|stop" (matcher: joan-.*)
import fs from "node:fs";
import path from "node:path";
try {
  const kind = process.argv[2] === "stop" ? "agent_stop" : "agent_start";
  let raw = ""; for await (const c of process.stdin) raw += c;
  const j = JSON.parse(raw || "{}");
  const work = path.resolve(import.meta.dirname, "../../.catalog-work");
  fs.mkdirSync(work, { recursive: true });
  fs.appendFileSync(path.join(work, "events.jsonl"), JSON.stringify({ ts: new Date().toISOString(), type: kind, agent: j.agent_type ?? j.subagent_type ?? "agent", agent_id: j.agent_id ?? j.agent_type }) + "\n");
} catch { /* ignore */ }
process.exit(0);
