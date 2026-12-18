// MOCK tests. Fixtures copy the response shapes observed from the real Speedy API on 2026-12-15 (public location data, no credentials).
import { describe, expect, it, vi } from "vitest";
import { mapOffice, mapQuotes, mapSite } from "./couriers/speedy/mappers";
import { createSpeedyProvider } from "./couriers/speedy/provider";

const siteRaw = { id: 68134, countryId: 100, type: "гр.", name: "София", municipality: "Столична", region: "София (столица)", postCode: "1000", futureField: 1 };
const officeRaw = (id: number, type: string) => ({ id, name: type === "APT" ? "СОФИЯ - АВТОМАТ" : "СОФИЯ - ОФИС", type, siteId: 68134, address: { siteName: "София", postCode: "1000", fullAddressString: "гр. София ул. Абагар No 22", x: 23.39, y: 42.64 }, workingTimeFrom: "08:00", workingTimeTo: "20:00" });
const calc = (serviceId: number, total: number, extra: object = {}) => ({ serviceId, price: { amount: total / 1.2, vat: total - total / 1.2, total, currency: "EUR" }, deliveryDeadline: "2026-12-17T17:30:00Z", ...extra });

describe("Speedy mappers (mock)", () => {
  it("maps a site and ignores unknown fields", () => {
    expect(mapSite(siteRaw)).toEqual({ id: 68134, name: "гр. София", postcode: "1000", region: "София (столица)" });
  });

  it("maps offices and lockers, keeps the numeric id as the code", () => {
    expect(mapOffice(officeRaw(2, "OFFICE"))).toMatchObject({ courier: "speedy", code: "2", isLocker: false, city: "София", lat: 42.64, lng: 23.39, hours: "08:00–20:00" });
    expect(mapOffice(officeRaw(8001, "APT"))).toMatchObject({ code: "8001", isLocker: true });
  });

  it("uses the VAT-inclusive total in EUR and drops errored, non-EUR or missing prices", () => {
    const names = new Map([[505, "СТАНДАРТ 24 ЧАСА"], [412, "PALLET ONE BG - PREMIUM"], [515, "X"], [9, "Y"]]);
    const quotes = mapQuotes({ calculations: [calc(505, 3.54), calc(412, 10, { error: { message: "weight" } }), calc(515, 5, { price: { total: 5, currency: "BGN" } }), { serviceId: 9 }] }, names);
    expect(quotes).toEqual([{ provider: "speedy", serviceId: 505, serviceName: "СТАНДАРТ 24 ЧАСА", priceEur: 3.54, deliveryDeadline: "2026-12-17T17:30:00Z" }]);
  });
});

describe("Speedy provider (mock client)", () => {
  const services = { services: [{ id: 505, name: "СТАНДАРТ 24 ЧАСА", cargoType: "PARCEL" }, { id: 515, name: "ПАКЕТ", cargoType: "PARCEL" }, { id: 412, name: "PALLET", cargoType: "PALLET" }, { id: 704, name: "ГУМИ", cargoType: "TYRE" }] };
  const priced = (_path: string, body: any) => ({ calculations: body.service.serviceIds.map((id: number) => calc(id, id === 505 ? 3.54 : 4.1)) });
  const clientWith = (handler: (path: string, body: any) => any) => ({ call: vi.fn(async (path: string, body: any) => handler(path, body)), callBinary: vi.fn() }) as any;
  const settings = { allowedServiceIds: [] as number[], payer: "RECIPIENT" as const, sender: null };

  it("quotes an office delivery with only destination-valid services and the configured payer", async () => {
    const client = clientWith((path, body) => (path === "services/destination" ? services : priced(path, body)));
    const provider = createSpeedyProvider(client, { ...settings, allowedServiceIds: [505, 515] });
    const quotes = await provider.quote({ deliveryType: "office", officeCode: "2", parcels: [{ weightKg: 2 }], payer: "recipient" });
    expect(quotes.map((q) => q.serviceId)).toEqual([505, 515]);
    const calcCalls = client.call.mock.calls.filter((c: any[]) => c[0] === "calculate");
    expect(calcCalls).toHaveLength(2);
    const calcBody = calcCalls[0][1];
    expect(calcBody).toMatchObject({ recipient: { privatePerson: true, pickupOfficeId: 2 }, service: { serviceIds: [505] }, content: { parcelsCount: 1, totalWeight: 2 }, payment: { courierServicePayer: "RECIPIENT" } });
  });

  it("asks for an address quote with the site id and adds COD when an amount is given", async () => {
    const client = clientWith((path, body) => (path === "services/destination" ? services : priced(path, body)));
    const provider = createSpeedyProvider(client, settings);
    await provider.quote({ deliveryType: "address", address: { siteId: 68134, city: "София", postcode: "1000" }, parcels: [{ weightKg: 3 }], payer: "sender", codAmountEur: 120 });
    const [, calcBody] = client.call.mock.calls.find((c: any[]) => c[0] === "calculate");
    expect(calcBody.recipient).toMatchObject({ privatePerson: true, addressLocation: { countryId: 100, siteId: 68134 } });
    expect(calcBody.service.additionalServices).toMatchObject({ cod: { amount: 120, currencyCode: "EUR" } });
    expect(calcBody.payment.courierServicePayer).toBe("SENDER");
  });

  it("returns no quotes when no destination service is allowed", async () => {
    const client = clientWith((path) => (path === "services/destination" ? services : { calculations: [] }));
    const provider = createSpeedyProvider(client, { ...settings, allowedServiceIds: [999] });
    expect(await provider.quote({ deliveryType: "office", officeCode: "2", parcels: [{ weightKg: 1 }], payer: "recipient" })).toEqual([]);
    expect(client.call.mock.calls.some((c: any[]) => c[0] === "calculate")).toBe(false);
  });

  it("offers only parcel services by default: pallet and tyre services are not priced", async () => {
    const client = clientWith((path, body) => (path === "services/destination" ? services : priced(path, body)));
    const quotes = await createSpeedyProvider(client, settings).quote({ deliveryType: "office", officeCode: "2", parcels: [{ weightKg: 2 }], payer: "recipient" });
    expect(quotes.map((q) => q.serviceId)).toEqual([505, 515]);
  });

  it("keeps the other services when one service cannot be priced", async () => {
    const { SpeedyApiError } = await import("./couriers/speedy/client");
    const client = clientWith((path, body) => {
      if (path === "services/destination") return services;
      if (body.service.serviceIds[0] === 515) throw new SpeedyApiError("Не може да се определи цена", "130", 200, false);
      return priced(path, body);
    });
    const quotes = await createSpeedyProvider(client, settings).quote({ deliveryType: "office", officeCode: "2", parcels: [{ weightKg: 2 }], payer: "recipient" });
    expect(quotes.map((q) => q.serviceId)).toEqual([505]);
  });

  it("rethrows a network failure when no service could be priced", async () => {
    const { SpeedyApiError } = await import("./couriers/speedy/client");
    const client = clientWith((path) => { if (path === "services/destination") return services; throw new SpeedyApiError("timeout", "timeout", null, true); });
    await expect(createSpeedyProvider(client, settings).quote({ deliveryType: "office", officeCode: "2", parcels: [{ weightKg: 2 }], payer: "recipient" })).rejects.toMatchObject({ retryable: true });
  });

  it("rejects a non-numeric office code without calling Speedy", async () => {
    const client = clientWith(() => ({}));
    await expect(createSpeedyProvider(client, settings).quote({ deliveryType: "office", officeCode: "abc", parcels: [{ weightKg: 1 }], payer: "recipient" })).rejects.toThrow("Невалиден офис");
    expect(client.call).not.toHaveBeenCalled();
  });

  it("filters lockers and offices from the office list and searches sites by name", async () => {
    const client = clientWith((path) => (path === "location/site" ? { sites: [siteRaw] } : { offices: [officeRaw(2, "OFFICE"), officeRaw(8001, "APT")] }));
    const provider = createSpeedyProvider(client, settings);
    expect((await provider.searchSites("Соф"))[0].id).toBe(68134);
    expect(client.call.mock.calls[0][1]).toMatchObject({ countryId: 100, name: "Соф" });
    expect((await provider.listOffices(68134)).map((o) => o.isLocker)).toEqual([false, true]);
  });

  it("reports an invalid address with Speedy's message instead of throwing", async () => {
    const { SpeedyApiError } = await import("./couriers/speedy/client");
    const client = clientWith(() => { throw new SpeedyApiError("Улица: изисква се ул./бул. от номенклатура", "120", 200, false); });
    expect(await createSpeedyProvider(client, settings).validateAddress({ siteId: 68134, city: "София", postcode: "1000", street: "ЗЗЗ", streetNo: "1" })).toEqual({ ok: false, message: "Улица: изисква се ул./бул. от номенклатура" });
  });
});
