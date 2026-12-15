export type CourierId = "econt" | "speedy";

/** One courier office or locker, in the shape the checkout map and list use. */
export type CourierOffice = {
  courier: CourierId;
  code: string;
  name: string;
  city: string;
  postcode: string;
  address: string;
  lat: number | null;
  lng: number | null;
  hours: string;
  isLocker: boolean;
};

export type DeliveryType = "address" | "office" | "locker";

export type ShippingAddress = { siteId?: number; city: string; postcode: string; street?: string; streetNo?: string; details?: string };
export type Site = { id: number; name: string; postcode: string; region: string };
export type Parcel = { weightKg: number; lengthCm?: number; widthCm?: number; heightCm?: number };

export type ShippingQuote = { provider: CourierId; serviceId: number; serviceName: string; priceEur: number; deliveryDeadline: string | null };
export type ShipmentRef = { shipmentNumber: string; parcelNumbers: string[]; priceEur: number | null; pickupDate: string | null; deliveryDeadline: string | null };
export type TrackingEvent = { code: string; label: string; place: string | null; occurredAt: string };

export const COURIER_TIMEOUT_MS = 8_000;

export function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
