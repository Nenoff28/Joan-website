import { finiteNumber, text, type CourierOffice, type ShippingQuote, type Site } from "../types";

/** Mappers tolerate unknown fields: Speedy may add fields to responses at any time. */
export function mapSite(raw: any): Site {
  return { id: Number(raw?.id), name: `${text(raw?.type)} ${text(raw?.name)}`.trim(), postcode: text(raw?.postCode), region: text(raw?.region) };
}

export function mapOffice(raw: any): CourierOffice {
  const address = raw?.address ?? {};
  const from = text(raw?.workingTimeFrom);
  const to = text(raw?.workingTimeTo);
  return {
    courier: "speedy",
    code: String(raw?.id),
    name: text(raw?.name),
    city: text(address.siteName),
    postcode: text(address.postCode),
    address: text(address.fullAddressString),
    lat: finiteNumber(address.y),
    lng: finiteNumber(address.x),
    hours: from && to ? `${from}–${to}` : "",
    isLocker: raw?.type === "APT",
  };
}

/** Uses the VAT-inclusive total. Results with an error, a missing price or a currency other than EUR are dropped. */
export function mapQuotes(response: any, serviceNames: Map<number, string>): ShippingQuote[] {
  const calculations: any[] = Array.isArray(response?.calculations) ? response.calculations : [];
  return calculations.flatMap((item): ShippingQuote[] => {
    const serviceId = finiteNumber(item?.serviceId);
    const total = finiteNumber(item?.price?.total);
    if (serviceId === null || total === null || item?.error || item.price.currency !== "EUR") return [];
    return [{ provider: "speedy", serviceId, serviceName: serviceNames.get(serviceId) ?? `Услуга ${serviceId}`, priceEur: total, deliveryDeadline: typeof item.deliveryDeadline === "string" ? item.deliveryDeadline : null }];
  });
}
