import type { CreateShipmentInput, QuoteInput, ShippingProvider } from "../provider";
import { finiteNumber, text, type ShipmentRef, type ShippingAddress, type TrackingEvent } from "../types";
import { SpeedyApiError, type SpeedyClient } from "./client";
import { mapOffice, mapQuotes, mapSite } from "./mappers";

/** Speedy's id for Bulgaria (ISO 3166 numeric). Confirmed by real responses: every Bulgarian site and office carries countryId 100. */
export const SPEEDY_BULGARIA_ID = 100;

export type SpeedySender = { dropoffOfficeId?: number } | null;
export type SpeedySettings = { allowedServiceIds: number[]; payer: "RECIPIENT" | "SENDER"; sender: SpeedySender };
export type SpeedyReadProvider = Pick<ShippingProvider, "searchSites" | "listOffices" | "quote" | "validateAddress">;
/** Speedy accepts at most 20 characters in ref1. */
const MAX_REFERENCE_LENGTH = 20;

function recipientFor(input: QuoteInput) {
  if (input.deliveryType === "address") {
    if (!input.address?.siteId) throw new Error("Изберете населено място от списъка.");
    return { privatePerson: true, addressLocation: { countryId: SPEEDY_BULGARIA_ID, siteId: input.address.siteId } };
  }
  const pickupOfficeId = Number(input.officeCode);
  if (!Number.isInteger(pickupOfficeId) || pickupOfficeId <= 0) throw new Error("Невалиден офис или автомат.");
  return { privatePerson: true, pickupOfficeId };
}

function shipmentRecipient(input: CreateShipmentInput) {
  const person = { privatePerson: true, clientName: input.recipient.name, phone1: { number: input.recipient.phone }, ...(input.recipient.email ? { email: input.recipient.email } : {}) };
  if (input.deliveryType === "address") {
    const address = input.address;
    if (!address?.siteId) throw new Error("Изберете населено място от списъка.");
    return { ...person, address: { countryId: SPEEDY_BULGARIA_ID, siteId: address.siteId, postCode: address.postcode, ...(address.street ? { streetName: address.street } : {}), ...(address.streetNo ? { streetNo: address.streetNo } : {}), ...(address.details ? { addressNote: address.details } : {}) } };
  }
  return { ...person, ...recipientFor(input) };
}

function shipmentRef(raw: any, fallback: Partial<ShipmentRef> = {}): ShipmentRef {
  const parcelNumbers: string[] = Array.isArray(raw?.parcels) ? raw.parcels.map((p: any) => String(p?.id)) : fallback.parcelNumbers ?? [];
  return { shipmentNumber: String(raw?.id ?? fallback.shipmentNumber ?? parcelNumbers[0] ?? ""), parcelNumbers, priceEur: raw?.price?.currency === "EUR" ? finiteNumber(raw.price.total) : null, pickupDate: raw?.pickupDate ? String(raw.pickupDate) : null, deliveryDeadline: raw?.deliveryDeadline ? String(raw.deliveryDeadline) : null };
}

export function createSpeedyProvider(client: SpeedyClient, settings: SpeedySettings): ShippingProvider {
  const senderBody = settings.sender?.dropoffOfficeId ? { sender: { dropoffOfficeId: settings.sender.dropoffOfficeId } } : {};
  return {
    async searchSites(query) {
      const name = query.trim();
      if (name.length < 2) return [];
      const response = await client.call("location/site", { countryId: SPEEDY_BULGARIA_ID, name }, { operation: "site.find", retries: 1 });
      return (response.sites ?? []).map(mapSite);
    },

    async listOffices(siteId) {
      const response = await client.call("location/office", { countryId: SPEEDY_BULGARIA_ID, ...(siteId ? { siteId } : {}) }, { operation: "office.list", retries: 1 });
      return (response.offices ?? []).map(mapOffice).filter((office: { code: string }) => office.code !== "NaN");
    },

    async quote(input) {
      const recipient = recipientFor(input);
      const destination = await client.call("services/destination", { ...senderBody, recipient }, { operation: "services.destination", retries: 1 });
      // Pallet and tyre services need pallet/tyre data we do not have; Speedy's own cargoType marks them. They stay out until pallets are planned.
      const available: { id: number; name: string }[] = (destination.services ?? [])
        .filter((s: any) => s.cargoType === "PARCEL")
        .map((s: any) => ({ id: Number(s.id), name: String(s.name ?? "") }));
      const usable = available.filter((s) => !settings.allowedServiceIds.length || settings.allowedServiceIds.includes(s.id));
      if (!usable.length) return [];
      const totalWeight = Math.round(input.parcels.reduce((sum, parcel) => sum + parcel.weightKg, 0) * 1000) / 1000;
      const names = new Map(usable.map((s) => [s.id, s.name]));
      // One call per service: Speedy rejects the whole batch when a single service cannot be priced (seen live with service 515).
      const results = await Promise.allSettled(usable.map((s) => client.call("calculate", {
        ...senderBody,
        recipient,
        service: {
          serviceIds: [s.id],
          ...(input.codAmountEur ? { additionalServices: { cod: { amount: input.codAmountEur, currencyCode: "EUR" } } } : {}),
        },
        content: { parcelsCount: input.parcels.length, totalWeight },
        payment: { courierServicePayer: input.payer === "sender" ? "SENDER" : "RECIPIENT" },
      }, { operation: "calculate", retries: 1 })));
      const quotes = results.flatMap((result) => (result.status === "fulfilled" ? mapQuotes(result.value, names) : []));
      const outage = results.find((result): result is PromiseRejectedResult => result.status === "rejected" && result.reason instanceof SpeedyApiError && result.reason.retryable);
      if (!quotes.length && outage) throw outage.reason;
      return quotes;
    },

    async validateAddress(address: ShippingAddress) {
      try {
        const response = await client.call("validation/address", { address: { countryId: SPEEDY_BULGARIA_ID, siteId: address.siteId, streetName: address.street, streetNo: address.streetNo } }, { operation: "validate.address" });
        return response.valid === false ? { ok: false, message: response.error?.message } : { ok: true };
      } catch (error) {
        if (error instanceof SpeedyApiError && !error.retryable) return { ok: false, message: error.message };
        throw error;
      }
    },

    /** Never retried here: after a timeout the caller must look the shipment up by reference before trying again. */
    async createShipment(input) {
      if (!input.reference || input.reference.length > MAX_REFERENCE_LENGTH) throw new Error("Невалиден референтен номер.");
      const recipient = shipmentRecipient(input);
      const totalWeight = Math.round(input.parcels.reduce((sum, parcel) => sum + parcel.weightKg, 0) * 1000) / 1000;
      const response = await client.call("shipment", {
        ...senderBody,
        recipient,
        service: { serviceId: input.serviceId, ...(input.codAmountEur ? { additionalServices: { cod: { amount: input.codAmountEur, currencyCode: "EUR" } } } : {}) },
        content: { parcelsCount: input.parcels.length, totalWeight, contents: "Строителни материали", package: "Кашон", parcels: input.parcels.map((parcel, index) => ({ seqNo: index + 1, weight: parcel.weightKg })) },
        payment: { courierServicePayer: input.payer === "sender" ? "SENDER" : "RECIPIENT" },
        ref1: input.reference,
        ...(input.note ? { shipmentNote: input.note.slice(0, 200) } : {}),
      }, { operation: "shipment.create" });
      return shipmentRef(response);
    },

    /** shipmentsOnly:false because Speedy indexes parcel references first; a shipments-only search missed a shipment created seconds earlier. */
    async findShipmentByRef(reference) {
      const response = await client.call("shipment/search", { ref: reference, searchInRef: 0, shipmentsOnly: false }, { operation: "shipment.search", retries: 1 });
      const barcodes: string[] = Array.isArray(response?.barcodes) ? response.barcodes.map(String) : [];
      return barcodes.length ? { shipmentNumber: barcodes[0], parcelNumbers: barcodes, priceEur: null, pickupDate: null, deliveryDeadline: null } : null;
    },

    printLabel(parcelNumbers) {
      return client.callBinary("print", { paperSize: "A6", format: "pdf", parcels: parcelNumbers.map((id) => ({ parcel: { id } })) }, { operation: "print" });
    },

    async track(parcelNumber): Promise<TrackingEvent[]> {
      const response = await client.call("track", { parcels: [{ id: parcelNumber }] }, { operation: "track", retries: 1 });
      const operations: any[] = response?.parcels?.[0]?.operations ?? [];
      return operations.map((op) => ({ code: String(op.operationCode), label: text(op.description), place: op.place ? text(op.place) : null, occurredAt: String(op.dateTime) }));
    },

    async cancelShipment(shipmentNumber, comment) {
      await client.call("shipment/cancel", { shipmentId: shipmentNumber, comment: comment.slice(0, 1024) }, { operation: "shipment.cancel" });
    },
  };
}
