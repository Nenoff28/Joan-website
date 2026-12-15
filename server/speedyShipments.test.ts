// MOCK tests for the shipment half of the Speedy provider. Response shapes copied from real test-user calls on 2026-12-15.
import { describe, expect, it, vi } from "vitest";
import { createSpeedyProvider } from "./couriers/speedy/provider";

const created = { id: "63876808155", parcels: [{ id: "63876808155", seqNo: 1 }], pickupDate: "2026-12-15", deliveryDeadline: "2026-12-16T17:30:00+0200", price: { amount: 2.95, vat: 0.59, total: 3.54, currency: "EUR" } };
const clientWith = (handler: (path: string, body: any) => any) => ({ call: vi.fn(async (path: string, body: any) => handler(path, body)), callBinary: vi.fn(async () => Buffer.from("%PDF-1.5 fake")) }) as any;
const settings = { allowedServiceIds: [], payer: "RECIPIENT" as const, sender: null };
const base = { serviceId: 505, reference: "J-20261215-AB123", recipient: { name: "Тест Тестов", phone: "0888123456", email: "synthetic@example.test" }, parcels: [{ weightKg: 2 }], payer: "recipient" as const };

describe("Speedy provider shipments (mock client)", () => {
  it("creates an office shipment with the order reference and one parcel per planned parcel", async () => {
    const client = clientWith(() => created);
    const ref = await createSpeedyProvider(client, settings).createShipment({ ...base, deliveryType: "office", officeCode: "2", parcels: [{ weightKg: 2 }, { weightKg: 3.5 }] });
    const [path, body, opts] = client.call.mock.calls[0];
    expect(path).toBe("shipment");
    expect(body).toMatchObject({
      ref1: "J-20261215-AB123",
      service: { serviceId: 505 },
      recipient: { pickupOfficeId: 2, privatePerson: true, clientName: "Тест Тестов", phone1: { number: "0888123456" }, email: "synthetic@example.test" },
      content: { parcelsCount: 2, totalWeight: 5.5, parcels: [{ seqNo: 1, weight: 2 }, { seqNo: 2, weight: 3.5 }] },
      payment: { courierServicePayer: "RECIPIENT" },
    });
    expect(opts.retries ?? 0).toBe(0);
    expect(ref).toEqual({ shipmentNumber: "63876808155", parcelNumbers: ["63876808155"], priceEur: 3.54, pickupDate: "2026-12-15", deliveryDeadline: "2026-12-16T17:30:00+0200" });
  });

  it("creates an address shipment and adds COD only when asked", async () => {
    const client = clientWith(() => created);
    const address = { siteId: 68134, city: "София", postcode: "1000", street: "Абагар", streetNo: "22", details: "вх. А" };
    await createSpeedyProvider(client, settings).createShipment({ ...base, deliveryType: "address", address, codAmountEur: 120 });
    const body = client.call.mock.calls[0][1];
    expect(body.recipient.address).toMatchObject({ countryId: 100, siteId: 68134, streetName: "Абагар", streetNo: "22", addressNote: "вх. А" });
    expect(body.recipient.pickupOfficeId).toBeUndefined();
    expect(body.service.additionalServices.cod).toMatchObject({ amount: 120, currencyCode: "EUR" });
    await createSpeedyProvider(client, settings).createShipment({ ...base, deliveryType: "office", officeCode: "2" });
    expect(client.call.mock.calls[1][1].service.additionalServices).toBeUndefined();
  });

  it("refuses a reference longer than Speedy allows and an invalid office", async () => {
    const provider = createSpeedyProvider(clientWith(() => created), settings);
    await expect(provider.createShipment({ ...base, reference: "X".repeat(21), deliveryType: "office", officeCode: "2" })).rejects.toThrow("Невалиден референтен номер.");
    await expect(provider.createShipment({ ...base, deliveryType: "office", officeCode: "abc" })).rejects.toThrow("Невалиден офис или автомат.");
  });

  it("finds a shipment by reference, also while Speedy has not indexed shipments only", async () => {
    const client = clientWith(() => ({ barcodes: ["63876809864"] }));
    const found = await createSpeedyProvider(client, settings).findShipmentByRef("J-20261215-AB123");
    expect(client.call.mock.calls[0][0]).toBe("shipment/search");
    expect(client.call.mock.calls[0][1]).toMatchObject({ ref: "J-20261215-AB123", searchInRef: 0, shipmentsOnly: false });
    expect(found).toMatchObject({ shipmentNumber: "63876809864", parcelNumbers: ["63876809864"] });
    expect(await createSpeedyProvider(clientWith(() => ({ barcodes: [] })), settings).findShipmentByRef("J-1")).toBeNull();
  });

  it("prints parcels as an A6 PDF", async () => {
    const client = clientWith(() => ({}));
    const pdf = await createSpeedyProvider(client, settings).printLabel(["1", "2"]);
    expect(client.callBinary).toHaveBeenCalledWith("print", { paperSize: "A6", format: "pdf", parcels: [{ parcel: { id: "1" } }, { parcel: { id: "2" } }] }, expect.anything());
    expect(pdf.toString()).toContain("%PDF");
  });

  it("maps tracking operations and tolerates a parcel without any", async () => {
    const operations = [{ dateTime: "2022-02-24T08:59:12+0200", operationCode: 148, description: "Получена информация за пратка", place: "София", exceptionCodes: [] }];
    const events = await createSpeedyProvider(clientWith(() => ({ parcels: [{ parcelId: "299999990", operations }] })), settings).track("299999990");
    expect(events).toEqual([{ code: "148", label: "Получена информация за пратка", place: "София", occurredAt: "2022-02-24T08:59:12+0200" }]);
    expect(await createSpeedyProvider(clientWith(() => ({ parcels: [{ parcelId: "1", operations: [] }] })), settings).track("1")).toEqual([]);
  });

  it("cancels with a comment", async () => {
    const client = clientWith(() => ({}));
    await createSpeedyProvider(client, settings).cancelShipment("63876808155", "Отказана поръчка");
    expect(client.call.mock.calls[0].slice(0, 2)).toEqual(["shipment/cancel", { shipmentId: "63876808155", comment: "Отказана поръчка" }]);
  });
});
