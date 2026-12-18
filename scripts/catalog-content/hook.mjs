// Claude Code SubagentStart/SubagentStop hook → .catalog-work/events.jsonl. Never fails, never blocks, no AI calls.
// Usage in .claude/settings.json: "node scripts/catalog-content/hook.mjs start|stop" (matcher: joan-.*)
// Reads only local batch files to attribute a batch / report the result; see agent-report.mjs.
import path from "node:path";
import { onStart, onStop } from "./agent-report.mjs";
const isStop = process.argv[2] === "stop";
try {
  let raw = ""; for await (const c of process.stdin) raw += c;
  const j = JSON.parse(raw || "{}");
  const work = process.env.CATALOG_WORK_DIR || path.resolve(import.meta.dirname, "../../.catalog-work");
  const agent = j.agent_type ?? j.subagent_type ?? "agent";
  (isStop ? onStop : onStart)(work, agent, j.agent_id ?? j.agent_type);
} catch { /* ignore */ }
if (isStop && process.argv[3] === "--codex") process.stdout.write(`${JSON.stringify({ continue: true })}\n`);
