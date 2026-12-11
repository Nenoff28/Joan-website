import { describe, expect, it } from "vitest";
import { brandFromName } from "../scripts/lib/brand-from-name.mjs";

const makers = ["Premium", "Хром", "PHILIPS", "Plantella", "Bio Plantella", "Timmer", "Effect", "Moment", "Tangit", "Roto"].map((name) => ({ name }));

describe("brandFromName", () => {
  it("finds a brand named as a whole word, any case", () => {
    expect(brandFromName("Ножица за арматура 30/750мм PREMIUM", makers).brand).toBe("Premium");
    expect(brandFromName("Декоративна саксия Roto Количка", makers).brand).toBe("Roto");
  });
  it("ignores words that only look like brands", () => {
    expect(brandFromName("Закачалка хром 4-ка спирали", makers).brand).toBeNull();
    expect(brandFromName("Отвертки С+ 4бр. к-т 1000V Philips CF", makers).brand).toBeNull();
    expect(brandFromName("Rotor за помпа", makers).brand).toBeNull();
  });
  it("resolves overlapping names and leaves real ties unassigned", () => {
    expect(brandFromName("Гранулиран тор Bio Plantella NUTRIVIT", makers).brand).toBe("Bio Plantella");
    expect(brandFromName("Timmer Effect Coating, антик", makers).brand).toBe("Timmer");
    expect(brandFromName("Лепило MOMENT TANGIT за РVС", makers)).toEqual({ brand: null, reason: "ambiguous: Moment + Tangit" });
  });
});
