import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Form } from "./manual";
import type { SourceProduct } from "./rules";

const text = z.string().trim().min(1).max(2000);
const url = z.string().url().refine(value => /^https?:\/\//i.test(value));
const evidence = z.object({
  productId: z.number().int().positive(),
  baseline: z.string().regex(/^[a-f0-9]{40}$/),
  version: z.number().int().positive(),
  identity: z.object({ sku: z.string().nullable(), imageUrl: z.string().nullable() }),
  facts: z.array(z.object({
    label: text,
    value: text,
    unit: text.optional(),
    url: url.optional(),
    identityProof: text,
    photoProof: text.optional(),
    researchedAt: z.string().datetime(),
    review: z.object({
      result: z.literal("confirmed"),
      variant: z.literal("matched"),
      conflicts: z.array(text).length(0),
      researcher: text,
      reviewer: text,
      note: text,
    }),
  })).min(1).max(30),
});

type Identity = { sku: string | null; imageUrl: string | null };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

// Only the server-side reviewed file is trusted. There is no HTTP write route for evidence.
export function readManualEvidence(work: string, productId: number, baseline: string, identity: Identity) {
  let raw: string;
  try {
    raw = readFileSync(join(work, "manual", "evidence", `${productId}.json`), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const parsed = evidence.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error("Доказателствата са непълни, противоречиви или нерецензирани.");
  const data = parsed.data;
  if (data.productId !== productId || data.baseline !== baseline ||
      data.identity.sku !== identity.sku || data.identity.imageUrl !== identity.imageUrl) {
    throw new Error("Доказателствата са за различен продукт, вариант или baseline.");
  }
  const labels = new Map<string, string>();
  const facts = data.facts.map(fact => {
    if (fact.review.researcher.toLowerCase() === fact.review.reviewer.toLowerCase() ||
        (!fact.url && !(fact.photoProof && identity.imageUrl))) {
      throw new Error("Липсва независима рецензия или проверим източник.");
    }
    const value = [fact.value, fact.unit].filter(Boolean).join(" ");
    const label = fact.label.normalize("NFKC").toLowerCase();
    if (labels.has(label) && labels.get(label) !== value) {
      throw new Error("Доказателствата съдържат противоречиви стойности.");
    }
    labels.set(label, value);
    return { label: fact.label, value, url: fact.url ?? "" };
  });
  return { version: data.version, digest: digest(raw), facts };
}

export function manualEvidenceContext(source: SourceProduct, form: Form, baseline: string, reviewed: ReturnType<typeof readManualEvidence>, revision?: unknown) {
  if (!reviewed) return { source, token: null };
  return {
    source: { ...source, research: { facts: reviewed.facts } },
    token: digest(JSON.stringify([source.productId, baseline, reviewed.digest, form, revision])),
  };
}
