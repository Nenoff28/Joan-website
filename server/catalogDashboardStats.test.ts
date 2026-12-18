import { describe, expect, it } from "vitest";
import { computeStats } from "../scripts/catalog-content/stats";

const summary = { totalProducts: 100, eligible: 6, skippedByReason: { "непубликуван/скрит": 20, "архивиран": 2, "Баня (основна категория)": 10, "изключена категория „… за баня“ (напр. Лири за баня)": 1, "всички полета са валидни": 3, "вече обработен (AI published)": 58 } };
const ids = new Set([1, 2, 3, 4, 5, 6]);

describe("dashboard stats", () => {
  it("counts unique products and separates drafts, rejected and pending", () => {
    const state = { 1: { status: "imported" }, 2: { status: "staged_low" }, 3: { status: "rejected" }, 4: { status: "skipped", note: "конфликт: x" }, 5: { status: "generated" } };
    const s: any = computeStats(summary, ids, state, new Map([[1, "imported"], [2, "staged_low"]]));
    expect(s).toMatchObject({ published: 78, eligible: 67, readyBefore: 61, success: 1, drafts: 1, rejected: 2, conflicts: 1, pendingAuto: 2, remaining: 5, manual: 3 });
    expect(s.warnings).toEqual([]);
  });
  it("warns when state and import.json disagree and shows no data without audit", () => {
    const s: any = computeStats(summary, ids, { 1: { status: "imported" } }, new Map());
    expect(s.success).toBe(0);
    expect(s.warnings.join()).toContain("import.json");
    expect(computeStats(null, null, {}, new Map())).toMatchObject({ confirmed: false });
  });
});
