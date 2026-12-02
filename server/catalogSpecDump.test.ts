import { describe, expect, it } from "vitest";
import { isSpecList, specDumpReason } from "../scripts/catalog-content/rules";

describe("specDumpReason", () => {
  it("rejects a description that is only the technical data (product 70870)", () => {
    const d = "Работна част: 530мм Размер на колелата: 250мм Обем на коша: 100л Височината може да се регулира Колела: PVC Покритие: PP Дръжки: Стомана";
    expect(specDumpReason(d, ["Работна част: 530 мм", "Обем на коша: 100 л"])).toMatch(/списък от параметри/);
  });
  it("rejects a description that only repeats the features", () => {
    const f = ["Материал: полиетилен", "Дебелина: 100 µ", "Размер: 60 х 90 см", "Брой в опаковка: 100 бр"];
    expect(specDumpReason("Материал полиетилен дебелина 100 µ размер 60 х 90 см брой в опаковка 100 бр", f)).toMatch(/повтаря характеристиките/);
  });
  it("accepts real prose", () => {
    const d = "Чук с фибърна дръжка и двукомпонентна ръкохватка. Подходящ за общо ползване в къщата и работилницата.";
    expect(specDumpReason(d, ["Дължина: 315 мм", "Тегло: 300 гр"])).toBeNull();
  });
});

describe("isSpecList", () => {
  it("detects a colon-less parameter table (product 69317)", () => {
    const h = "<p>Технически параметри</p><p>Серия CERAMIC LED</p><p>Мощност(W) 3.5W</p><p>Светлинен поток 220lm</p><p>Цокъл E14</p><p>Цветна температура 3000K</p>";
    expect(isSpecList(h)).toBe(true);
  });
  it("accepts a description with a prose line", () => {
    const h = "<p>Серия A</p><p>Мощност 5W</p><p>Цокъл E27</p><p>Лампата осигурява равномерна и приятна светлина във всяко помещение и е подходяща за дома и офиса.</p><p>Гаранция 2 години</p>";
    expect(isSpecList(h)).toBe(false);
  });
});

describe("specDumpReason keeps real descriptions", () => {
  it("accepts prose with a couple of spec lines (product 61791)", () => {
    const d = "ОПИСАНИЕ: Подходяща за всякакви приложения, при които е необходимо сигурно зацепване под краката, напр. ескалатори, стълби, рампи, ремаркета, скелета и др. UV устойчива Ширина: 25 мм. Дължина: 15 м.";
    expect(specDumpReason(d, ["Ширина: 25 мм", "Дължина: 15 м"])).toBeNull();
  });
});
