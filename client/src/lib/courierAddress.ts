import type { CourierOffice } from "../../../server/couriers/types";

const courierNames = { econt: "Еконт", speedy: "Спиди" } as const;

// No delivery-method column: a courier-office request records the office in the address fields, like a store pickup.
export function courierOfficeAddress(office: CourierOffice, priceEur: number | null, confirmed = false) {
  const kind = `${office.isLocker ? "Автомат" : "Офис"} ${courierNames[office.courier]}`;
  const amount = priceEur === null ? "" : priceEur.toFixed(2).replace(".", ",");
  const price = priceEur === null ? "цена за доставка: потвърждава се от оператор" : confirmed ? `доставка ${amount} € (потвърдена цена)` : `ориентировъчна доставка ${amount} €`;
  return {
    address: `${kind}: ${office.name} (${office.code}) — ${office.address}; ${price}`,
    region: office.city,
    city: office.city,
    // The request needs a 4-digit postcode; the office code above is what the operator uses.
    postcode: /^\d{4}$/.test(office.postcode) ? office.postcode : "0000",
  };
}
