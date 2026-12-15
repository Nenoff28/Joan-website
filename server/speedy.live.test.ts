// REAL Speedy API tests (test user). Skipped unless SPEEDY_LIVE_TESTS=1. Read-only except the shipment tests in shipments.live section (added with the shipment lifecycle).
import "dotenv/config";
import { describe, expect, it } from "vitest";
import { SpeedyApiError, createSpeedyClient } from "./couriers/speedy/client";
import { createSpeedyProvider } from "./couriers/speedy/provider";

const live = process.env.SPEEDY_LIVE_TESTS === "1" && process.env.SPEEDY_API_USERNAME && process.env.SPEEDY_API_PASSWORD;
const suite = live ? describe : describe.skip;

const cfg = { baseUrl: process.env.SPEEDY_API_BASE_URL ?? "https://api.speedy.bg/v1", username: process.env.SPEEDY_API_USERNAME ?? "", password: process.env.SPEEDY_API_PASSWORD ?? "", mode: "test" as const };
const client = createSpeedyClient(cfg, { timeoutMs: 20_000 });
const provider = createSpeedyProvider(client, { allowedServiceIds: [], payer: "RECIPIENT", sender: null });
let sofiaSiteId = 0;
let officeCode = "";
let lockerCode = "";

suite("Speedy REAL API (test user)", () => {
  it("authenticates and returns the own client", async () => {
    const response = await client.call("client/contract", {}, { operation: "client.contract" });
    expect(response.clients.length).toBeGreaterThan(0);
  });

  it("finds Sofia by name", async () => {
    const sites = await provider.searchSites("София");
    expect(sites.length).toBeGreaterThan(0);
    sofiaSiteId = sites[0].id;
    expect(sofiaSiteId).toBeGreaterThan(0);
  });

  it("lists offices and lockers (automats) in Sofia", async () => {
    const offices = await provider.listOffices(sofiaSiteId);
    expect(offices.some((o) => !o.isLocker)).toBe(true);
    expect(offices.some((o) => o.isLocker)).toBe(true);
    officeCode = offices.find((o) => !o.isLocker)!.code;
    lockerCode = offices.find((o) => o.isLocker)!.code;
  });

  it("quotes delivery to an office, a locker and an address in EUR", async () => {
    for (const input of [
      { deliveryType: "office" as const, officeCode },
      { deliveryType: "locker" as const, officeCode: lockerCode },
      { deliveryType: "address" as const, address: { siteId: sofiaSiteId, city: "София", postcode: "1000" } },
    ]) {
      const quotes = await provider.quote({ ...input, parcels: [{ weightKg: 2 }], payer: "recipient" });
      expect(quotes.length, input.deliveryType).toBeGreaterThan(0);
      for (const q of quotes) { expect(q.priceEur).toBeGreaterThan(0); expect(q.serviceId).toBeGreaterThan(0); }
    }
  });

  it("quotes different weights and several parcels; a heavier load costs at least as much", async () => {
    const light = await provider.quote({ deliveryType: "office", officeCode, parcels: [{ weightKg: 2 }], payer: "recipient" });
    const heavy = await provider.quote({ deliveryType: "office", officeCode, parcels: [{ weightKg: 15 }, { weightKg: 10 }], payer: "recipient" });
    const base = light.find((q) => q.serviceId === 505)!;
    const more = heavy.find((q) => q.serviceId === 505);
    expect(base).toBeDefined();
    if (more) expect(more.priceEur).toBeGreaterThanOrEqual(base.priceEur);
  });

  it("quotes with cash on delivery", async () => {
    const quotes = await provider.quote({ deliveryType: "office", officeCode, parcels: [{ weightKg: 2 }], payer: "recipient", codAmountEur: 100 });
    expect(quotes.length).toBeGreaterThan(0);
  });

  it("rejects an invalid street", async () => {
    const result = await provider.validateAddress({ siteId: sofiaSiteId, city: "София", postcode: "1000", street: "НЕСЪЩЕСТВУВАЩА УЛИЦА ЗЗЗ", streetNo: "1" });
    expect(result.ok).toBe(false);
  });

  it("fails with a SpeedyApiError for a wrong password", async () => {
    const bad = createSpeedyClient({ ...cfg, password: "definitely-wrong" }, { timeoutMs: 20_000 });
    await expect(bad.call("client/contract", {}, { operation: "client.contract" })).rejects.toBeInstanceOf(SpeedyApiError);
  });

  it("reports a timeout as a retryable error", async () => {
    const slow = createSpeedyClient(cfg, { timeoutMs: 1 });
    await expect(slow.call("location/office", { countryId: 100 }, { operation: "office.list" })).rejects.toMatchObject({ retryable: true });
  });

  // Test-user shipments are recognised by Speedy as test waybills: they do not travel and need no cancellation, but we cancel them anyway to keep the account clean.
  describe("shipment lifecycle with synthetic data", () => {
    const recipient = { name: "Тест Тестов", phone: "0888123456", email: "synthetic@example.test" };
    const reference = `J-T${Date.now().toString(36).toUpperCase().slice(-9)}`;
    let shipmentNumber = "";
    let parcelNumbers: string[] = [];

    it("creates an office waybill with two parcels, then finds it by reference", async () => {
      const ref = await provider.createShipment({ deliveryType: "office", officeCode, parcels: [{ weightKg: 2 }, { weightKg: 3 }], payer: "recipient", serviceId: 505, reference, recipient });
      shipmentNumber = ref.shipmentNumber;
      parcelNumbers = ref.parcelNumbers;
      expect(shipmentNumber).toMatch(/^\d+$/);
      expect(parcelNumbers).toHaveLength(2);
      expect(ref.priceEur).toBeGreaterThan(0);
      const found = await provider.findShipmentByRef(reference);
      expect(found?.shipmentNumber).toBeTruthy();
      expect(await provider.findShipmentByRef(`${reference}-NONE`)).toBeNull();
    });

    it("prints the label as a PDF", async () => {
      const pdf = await provider.printLabel(parcelNumbers);
      expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    });

    it("tracks the official test waybill and returns no events for a fresh one", async () => {
      const official = await provider.track("299999990");
      expect(official.length).toBeGreaterThan(0);
      expect(official[0]).toMatchObject({ code: expect.any(String), label: expect.any(String), occurredAt: expect.any(String) });
      expect(await provider.track(parcelNumbers[0])).toEqual([]);
    });

    it("cancels the waybill, and a second cancel is refused", async () => {
      await provider.cancelShipment(shipmentNumber, "Автоматичен тест");
      await expect(provider.cancelShipment(shipmentNumber, "Автоматичен тест")).rejects.toBeInstanceOf(SpeedyApiError);
    });

    it("creates and cancels an address waybill with cash on delivery", async () => {
      const ref = await provider.createShipment({ deliveryType: "address", address: { siteId: sofiaSiteId, city: "София", postcode: "1000", street: "Абагар", streetNo: "22" }, parcels: [{ weightKg: 2 }], payer: "recipient", serviceId: 505, reference: `${reference}A`, recipient, codAmountEur: 50 });
      expect(ref.shipmentNumber).toMatch(/^\d+$/);
      await provider.cancelShipment(ref.shipmentNumber, "Автоматичен тест");
    });
  });
});
