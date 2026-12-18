import type { CourierOffice, DeliveryType, Parcel, ShipmentRef, ShippingAddress, ShippingQuote, Site, TrackingEvent } from "./types";

export type Payer = "recipient" | "sender";

export type QuoteInput = {
  deliveryType: DeliveryType;
  officeCode?: string;
  address?: ShippingAddress;
  parcels: Parcel[];
  payer: Payer;
  /** Cash on delivery amount in EUR; omitted when the order is not paid on delivery. */
  codAmountEur?: number;
};

export type CreateShipmentInput = QuoteInput & {
  serviceId: number;
  /** The order request number; also the idempotency reference stored at the courier. */
  reference: string;
  recipient: { name: string; phone: string; email?: string };
  note?: string;
};

/** Everything the store needs from a courier; Speedy is the first implementation, Econt the next. */
export type ShippingProvider = {
  searchSites(query: string): Promise<Site[]>;
  listOffices(siteId?: number): Promise<CourierOffice[]>;
  quote(input: QuoteInput): Promise<ShippingQuote[]>;
  validateAddress(address: ShippingAddress): Promise<{ ok: boolean; message?: string }>;
  createShipment(input: CreateShipmentInput): Promise<ShipmentRef>;
  findShipmentByRef(reference: string): Promise<ShipmentRef | null>;
  printLabel(parcelNumbers: string[]): Promise<Buffer>;
  track(parcelNumber: string): Promise<TrackingEvent[]>;
  cancelShipment(shipmentNumber: string, comment: string): Promise<void>;
};
