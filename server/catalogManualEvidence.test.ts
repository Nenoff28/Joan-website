import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import mysql from "mysql2/promise";
import { createHash } from "node:crypto";
import { manualEvidenceContext, readManualEvidence } from "../scripts/catalog-content/manual-evidence";
import { approve, checkForm, makeStore } from "../scripts/catalog-content/manual";

const baseline = "a".repeat(40);
const identity = { sku: "sku", imageUrl: "/photo.jpg" };
const source = { productId: 42, name: "Лепило Loctite", brand: "Loctite", sku: "sku", category: "Лепила", description: "", features: [] };
const form = { name: source.name, description: "Гелообразното лепило Loctite в туба от 2 г се нанася върху вертикални повърхности.", features: "Разфасовка: 2 г", seo_title: "Гелообразно лепило Loctite, 2 г", seo_description: "Гелообразно лепило за вертикални повърхности.", keywords: "лепило, Loctite" };
const fact = { label: "Разфасовка", value: "2", unit: "г", url: "https://example.com/sku", identityProof: "Сверена опаковка и вариант", photoProof: "На тубата се чете 2 г", researchedAt: "2026-11-27T08:00:00Z", review: { result: "confirmed", variant: "matched", conflicts: [], researcher: "A", reviewer: "B", note: "Сверено с опаковката" } };
let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "manual-evidence-"));
  mkdirSync(join(work, "manual", "evidence"), { recursive: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(work, { recursive: true, force: true });
});
const write = (patch: object = {}) => writeFileSync(join(work, "manual", "evidence", "42.json"), JSON.stringify({ productId: 42, baseline, identity, version: 1, facts: [fact], ...patch }));
const read = () => readManualEvidence(work, 42, baseline, identity);

describe("manual reviewed evidence", () => {
  it("grounds a confirmed fact through the existing validator", () => {
    expect(checkForm(form, source).errors).not.toHaveLength(0);
    write();
    expect(checkForm(form, manualEvidenceContext(source, form, baseline, read()).source).errors).toEqual([]);
  });
  it.each([
    ["unconfirmed", { facts: [{ ...fact, review: { ...fact.review, result: "uncertain" } }] }],
    ["different variant", { facts: [{ ...fact, review: { ...fact.review, variant: "different" } }] }],
    ["wrong product", { productId: 43 }],
    ["old baseline", { baseline: "b".repeat(40) }],
    ["different image", { identity: { ...identity, imageUrl: "/other.jpg" } }],
    ["reviewer conflict", { facts: [{ ...fact, review: { ...fact.review, conflicts: ["Different package"] } }] }],
    ["contradictory values", { facts: [fact, { ...fact, value: "4" }] }],
  ])("blocks %s", (_, patch) => {
    write(patch);
    expect(read).toThrow();
  });
  it("changes the check token on version, content and form changes", () => {
    const token = (f = form) => manualEvidenceContext(source, f, baseline, read()).token;
    write();
    const checked = token();
    expect(token({ ...form, keywords: "други" })).not.toBe(checked);
    write({ version: 2 });
    expect(token()).not.toBe(checked);
    write({ facts: [{ ...fact, value: "4" }] });
    expect(token()).not.toBe(checked);
  });
});

describe("locked manual approval", () => {
  it.each(["success", "competing baseline", "competing manual edit", "changed evidence", "protected field", "variant removed", "promotion changed"])("handles %s", async scenario => {
    vi.stubEnv("DATABASE_URL", "mysql://fixture:fixture@127.0.0.1/joan_local");
    vi.stubEnv("CATALOG_MANUAL_DRYRUN", "0");
    const options = ["radio:Размер:20мм:+7.90:8:1:|radio:Размер:26мм:+15.40:5:1:", "select:Размер:L:+3.00:2:1:", "Default:Доставка:данни", { name: "Size", value: "XL", price: 12, stock: 4 }];
    const before = { name: source.name, description: "", featuresJson: JSON.stringify([...options, "Стара характеристика: текст"]), legacyMetaTitleBg: "", legacyMetaDescriptionBg: "", legacySeoKeywordBg: "", isActive: 1, isArchived: 0, ...identity, priceEur: "5", slug: "loctite" };
    const currentBaseline = createHash("sha1").update(JSON.stringify([before.name, "", before.featuresJson, "", "", "", 1, 0])).digest("hex");
    const row = scenario === "competing baseline" ? { ...before, description: "Друг автор" } : before;
    const store = makeStore(work);
    if (scenario === "competing manual edit") store.patch(42, entry => ({ ...entry, draft: form }));
    let updatedFeatures = before.featuresJson;
    let promotionReads = 0;
    const c = {
      beginTransaction: vi.fn(async () => {}),
      rollback: vi.fn(async () => {}),
      commit: vi.fn(async () => {}),
      end: vi.fn(async () => {}),
      query: vi.fn(async (sql: string, params?: any[]) => {
        if (sql.startsWith("UPDATE catalogue_products")) updatedFeatures = params?.[0].featuresJson;
        if (sql.includes("FROM catalogue_products")) return [[sql.includes("FOR UPDATE") ? row : { ...row, featuresJson: scenario === "variant removed" ? '["Разфасовка: 2 г"]' : updatedFeatures, priceEur: scenario === "protected field" ? "6" : "5" }]];
        if (sql.includes("FROM promotion_campaign_products")) return [[{ id: 1, fixedPriceEur: ++promotionReads > 1 && scenario === "promotion changed" ? "4" : "3" }]];
        return [[]];
      }),
    };
    vi.spyOn(mysql, "createConnection").mockResolvedValue(c as any);
    write();
    const reviewed = read()!;
    const src = manualEvidenceContext(source, form, baseline, reviewed).source;
    let checks = 0;
    const run = () => approve(store, 42, form, currentBaseline, src, false, {
      expectedAi: null, expectedManual: "null",
      verifyEvidence: () => ++checks === 1 || scenario !== "changed evidence",
      reviewed: { version: reviewed.version, digest: reviewed.digest, urls: [fact.url] },
    });
    if (["protected field", "variant removed", "promotion changed"].includes(scenario)) await expect(run()).rejects.toThrow();
    else expect((await run()).ok).toBe(scenario === "success");
    if (scenario === "success") {
      expect(c.commit).toHaveBeenCalledOnce();
      expect(store.history(42)[0]).toMatchObject({ evidence: { version: 1, digest: reviewed.digest }, override: false });
      expect(store.load()[42].approved?.before.description).toBe("");
      expect(JSON.parse(updatedFeatures)).toEqual([...options, "Разфасовка: 2 г"]);
      const update = c.query.mock.calls.find(([sql]) => sql.startsWith("UPDATE catalogue_products"));
      expect((update as unknown as [string, [object]])[1][0]).not.toHaveProperty("priceEur");
    } else {
      expect(c.commit).not.toHaveBeenCalled();
      expect(c.rollback).toHaveBeenCalled();
      expect(store.history(42)).toEqual([]);
    }
  });
});
