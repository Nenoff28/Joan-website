import { describe, expect, it } from "vitest";
import { protectedFeatureRows, restoreEditorialFeatures } from "../shared/catalogueProtectedFeatures";

describe("commercial metadata in legacy catalogue features", () => {
  it("keeps variant prices, stock, delivery and structured rows verbatim", () => {
    const rows = [
      "radio:Размер:8:+1.8000:10:1:|radio:Размер:12:+8.6000:9:1:",
      "Default:Доставка:До адрес",
      { type: "select", values: [{ size: 8, price: 1.8, stock: 10 }] },
      "Смесен ред|select:Размер:X:0.00:5:1:",
    ];
    const featuresJson = JSON.stringify(["Материал: стомана", ...rows]);
    expect(protectedFeatureRows(featuresJson)).toStrictEqual(rows);
    expect(protectedFeatureRows(JSON.stringify([...protectedFeatureRows(featuresJson), "Материал: хромирана стомана"]))).toStrictEqual(rows);
  });

  it("fails safely if an unstructured legacy row contains variant or delivery data", () => {
    expect(() => protectedFeatureRows("Материал: стомана\nDefault:Доставка:До адрес")).toThrow();
    expect(() => protectedFeatureRows("radio:Размер:8:+1.8000:10:1:")).toThrow();
  });

  it("restores the editorial backup without reverting newer variant or delivery rows", () => {
    const newSize = "radio:Размер:12:+8.6000:9:1:";
    const delivery = { type: "select", values: [{ value: "До адрес" }] };
    const current = JSON.stringify(["Материал: стомана", newSize, delivery]);
    const backup = JSON.stringify(["radio:Размер:8:+1.8000:10:1:", "Материал: хромирана стомана", "Default:Доставка:До офис"]);
    const restored = restoreEditorialFeatures(current, backup);
    expect(JSON.parse(restored)).toEqual([newSize, delivery, "Материал: хромирана стомана"]);
    expect(restoreEditorialFeatures("[]", backup)).toBe(JSON.stringify(["Материал: хромирана стомана"]));
  });
});

describe("public technical data", () => {
  it("never shows legacy option rows (delivery terms, variant options) as technical data", async () => {
    const { publicProductFeatures } = await import("./catalogueService");
    const rows = ["Мощност: 500 W", "Default:Доставка:Описание на доставка:СРОК НА ДОСТАВКА: Всяка доставка…", "radio:Размер:M:+0.0000:0:1:", "Смесен ред|select:Размер:X:0.00:5:1:"];
    expect(publicProductFeatures(JSON.stringify(rows))).toStrictEqual(["Мощност: 500 W"]);
  });
});
