// pnpm catalog:coord <cmd> --agent <id> ...   (JSON on stdout; same file for Claude Code and Codex)
import path from "node:path";
import fs from "node:fs";
import { Coord, sha1, queueClass, type Cls } from "./coord";

const a = process.argv.slice(2), cmd = a[0];
const opt = (k: string) => { const i = a.indexOf(`--${k}`); return i >= 0 ? a[i + 1] : undefined; };
const need = (k: string) => opt(k) ?? (() => { throw new Error(`--${k} is required`); })();
const dir = process.env.CATALOG_WORK_DIR ?? path.resolve(process.cwd(), ".catalog-work");
fs.mkdirSync(dir, { recursive: true });
const c = new Coord(process.env.COORD_DB ?? path.join(dir, "coord.db"));
const out = (x: unknown) => console.log(JSON.stringify(x, null, 1));
const agent = () => need("agent");

if (cmd === "register") { c.registerAgent(agent(), need("kind")); out({ ok: true }); }
else if (cmd === "enqueue") { // --file ids.json: [{productId, cls, hash}] — hash = sha1 of the product's current source row, computed by the caller
  const items = JSON.parse(fs.readFileSync(need("file"), "utf8")) as { productId: number; cls: Cls; hash: string }[];
  for (const i of items) c.enqueue(i.productId, i.cls, i.hash); out({ enqueued: items.length, status: c.status() });
} else if (cmd === "hashes") { // --batch b0001: sourceHash (audit snapshot) and resultHash (generated output) per product, to use in enqueue/submit/review
  const b = path.join(dir, "batches", need("batch")), rd = (f: string) => fs.existsSync(path.join(b, f)) ? JSON.parse(fs.readFileSync(path.join(b, f), "utf8")) : { items: [] };
  const res: Record<string, { source: string; result?: string }> = {};
  for (const i of rd("input.json").items) res[i.productId] = { source: sha1(i.snapshot) };
  for (const g of rd("output.json").items) if (res[g.productId]) res[g.productId].result = sha1(g);
  out(res);
} else if (cmd === "seed") { // from the latest audit queue + state.json; --dry prints counts only
  const state = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")).products as Record<string, { status: string }>;
  const n: Record<string, number> = {}; let skipped = 0;
  for (const line of fs.readFileSync(path.join(dir, "audit", "queue.jsonl"), "utf8").split("\n").filter(Boolean)) {
    const q = JSON.parse(line), cls = queueClass(state[q.productId]?.status);
    if (!cls) { skipped++; continue; }
    n[cls] = (n[cls] ?? 0) + 1; if (!a.includes("--dry")) c.enqueue(q.productId, cls, sha1(q.snapshot));
  }
  out({ queued: n, notQueued: skipped, dry: a.includes("--dry"), status: c.status() });
} else if (cmd === "submit-batch" || cmd === "review-batch") { // per product: submit (author, from claims.json) / review (other agent, from review.json); result hash = sha1(output item)
  const b = path.join(dir, "batches", need("batch")), rd = (f: string) => JSON.parse(fs.readFileSync(path.join(b, f), "utf8"));
  const claims = rd("claims.json"), gen = new Map<number, unknown>(rd("output.json").items.map((g: any) => [Number(g.productId), g]));
  const res: Record<string, string> = {};
  if (cmd === "submit-batch") for (const [pid, cl] of Object.entries<any>(claims)) res[pid] = gen.has(+pid) && c.submit(+pid, cl.agent, cl.token, sha1(gen.get(+pid))) ? "submitted" : "no_output_or_refused";
  else { const ag = agent(); for (const d of rd("review.json").decisions) if (gen.has(+d.productId)) { const r = c.review(+d.productId, ag, d.decision, sha1(gen.get(+d.productId)), Date.now(), (d.reasons ?? []).join("; ")); res[d.productId] = r.ok ? d.decision : r.reason!; } }
  out(res);
} else if (cmd === "claim") out(c.claim(agent(), Number(opt("n") ?? 20), Number(opt("lease") ?? 900)));
else if (cmd === "heartbeat") out({ ok: c.heartbeatTask(Number(need("product")), agent(), need("token"), Number(opt("lease") ?? 900)) });
else if (cmd === "submit") out({ ok: c.submit(Number(need("product")), agent(), need("token"), need("result")) });
else if (cmd === "review") out(c.review(Number(need("product")), agent(), need("verdict") as "approve" | "reject", need("result"), Date.now(), opt("note") ?? ""));
else if (cmd === "begin-publish") out(c.beginPublish(Number(need("product")), agent(), need("token"), need("hash"), need("result")));
else if (cmd === "finish-publish") out({ ok: c.finishPublish(Number(need("product")), agent(), need("token")) });
else if (cmd === "reconcile") { c.reconcile(Number(need("product")), need("outcome") as "queued" | "published", agent()); out({ ok: true }); }
else if (cmd === "send") out({ id: c.send(agent(), need("to"), need("kind"), JSON.parse(opt("body-file") ? fs.readFileSync(opt("body-file")!, "utf8") : need("body"))) });
else if (cmd === "inbox") { c.agentSeen(agent()); out(c.inbox(agent())); }
else if (cmd === "ack") { c.ack(Number(need("id")), agent()); out({ ok: true }); }
else if (cmd === "status") out({ tasks: c.status(), agents: c.agents(), byAgent: c.byAgent() });
else { console.error("cmd: register|enqueue|claim|heartbeat|submit|review|begin-publish|finish-publish|reconcile|send|inbox|ack|status"); process.exit(2); }
c.close();
