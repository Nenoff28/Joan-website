import { displayPrice } from "@/lib/price";
import { QUOTE_FRESH_MS } from "@/lib/submitGuard";
import { trpc } from "@/lib/trpc";
import { Clock, Info, Loader2, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

type Item = { productSlug: string; quantity: number };
type Address = { siteId: number; city: string; postcode: string; street: string; streetNo: string };
export type QuoteRequest = { deliveryType: "office" | "locker"; officeCode: string } | { deliveryType: "address"; address: Address };

/** What the checkout needs to send with the order. `token` is the server-signed quote; without it the order goes to an operator quote. */
export type ShippingSelection = {
  deliveryType: "office" | "locker" | "address";
  officeCode?: string;
  address?: Address;
  token?: string;
  priceEur?: number;
  /** When the server signed this quote (ms); checkout refreshes it before it expires. */
  quotedAt?: number;
  shippingInTotal: boolean;
  pending: boolean;
};

const text = (language: string, bg: string, en: string) => (language === "bg" ? bg : en);
const dateFormat = new Intl.DateTimeFormat("bg-BG", { day: "numeric", month: "long" });

/** Asks the server for the delivery price of the current cart. Changing the cart or the choice refetches, so the price on screen is always the one the order will carry. */
export function ShippingQuote({ items, request, language, onChange }: { items: Item[]; request: QuoteRequest | null; language: string; onChange: (selection: ShippingSelection | null) => void }) {
  const quote = trpc.shipping.quote.useQuery(
    request ? { items, deliveryType: request.deliveryType, ...(request.deliveryType === "address" ? { address: request.address } : { officeCode: request.officeCode }) } : (undefined as never),
    // Stale only shortly before the signed quote expires, so tab focus does not call the courier again before that.
    { enabled: Boolean(request) && items.length > 0, retry: false, staleTime: QUOTE_FRESH_MS },
  );
  const [serviceId, setServiceId] = useState<number | null>(null);
  const result = quote.data;
  const options = result?.status === "ok" ? result.quotes : [];
  const chosen = options.find((option) => option.serviceId === serviceId) ?? options[0] ?? null;

  useEffect(() => setServiceId(null), [request && JSON.stringify(request), JSON.stringify(items)]);
  useEffect(() => {
    if (!request) return onChange(null);
    const base = { deliveryType: request.deliveryType, ...(request.deliveryType === "address" ? { address: request.address } : { officeCode: request.officeCode }) };
    if (quote.isFetching || quote.isLoading) return onChange({ ...base, shippingInTotal: false, pending: true });
    if (result?.status === "ok" && chosen) return onChange({ ...base, token: chosen.token, priceEur: chosen.priceEur, quotedAt: quote.dataUpdatedAt, shippingInTotal: result.shippingInTotal, pending: false });
    onChange({ ...base, shippingInTotal: false, pending: false });
    // onChange is a parent setter; its identity must not retrigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request && JSON.stringify(request), chosen?.token, result?.status, quote.isFetching]);
  useEffect(() => () => onChange(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  const payerNote = useMemo(() => {
    if (result?.status !== "ok") return "";
    if (result.shippingInTotal) return text(language, "Цената на доставката е включена в общата сума.", "The delivery price is included in the total.");
    return result.payer === "sender"
      ? text(language, "Доставката е за сметка на магазина.", "Delivery is paid by the store.")
      : text(language, "Доставката се заплаща на куриера при получаване.", "Delivery is paid to the courier on receipt.");
  }, [result, language]);

  if (!request) return null;
  return (
    <div className="shipping-quote" aria-live="polite">
      {(quote.isLoading || quote.isFetching) && <p className="shipping-quote-status"><Loader2 size={16} className="shipping-quote-spin" aria-hidden="true" />{text(language, "Изчисляваме доставката по Вашата количка…", "Calculating delivery for your cart…")}</p>}
      {quote.isError && <p className="shipping-quote-status shipping-quote-warn"><TriangleAlert size={16} aria-hidden="true" />{text(language, "Цената на доставката ще бъде уточнена от оператор.", "An operator will confirm the delivery price.")}</p>}
      {!quote.isFetching && result?.status === "ok" && (
        <>
          <ul className="shipping-quote-options" aria-label={text(language, "Услуги за доставка", "Delivery services")}>
            {options.map((option) => (
              <li key={option.serviceId}>
                <label>
                  <input type="radio" name="shippingService" checked={chosen?.serviceId === option.serviceId} onChange={() => setServiceId(option.serviceId)} />
                  <span><b>{option.serviceName}</b>{option.deliveryDeadline && <small><Clock size={13} aria-hidden="true" />{text(language, "до ", "by ")}{dateFormat.format(new Date(option.deliveryDeadline))}</small>}</span>
                  <strong>{displayPrice(`${option.priceEur.toFixed(2)}€`)}</strong>
                </label>
              </li>
            ))}
          </ul>
          <p className="shipping-quote-note"><Info size={14} aria-hidden="true" />{payerNote}</p>
        </>
      )}
      {!quote.isFetching && result && result.status !== "ok" && (
        <p className={`shipping-quote-status ${result.status === "invalid_address" ? "shipping-quote-warn" : ""}`}>
          {result.status === "invalid_address" ? <TriangleAlert size={16} aria-hidden="true" /> : <Info size={16} aria-hidden="true" />}
          {result.message}
          {result.status !== "invalid_address" && <> {text(language, "Можете да изпратите заявката: цената на доставката ще Ви бъде съобщена преди потвърждение.", "You can still send the request: we will tell you the delivery price before confirming.")}</>}
        </p>
      )}
    </div>
  );
}

/** Finds the courier's own record of the visitor's town (by name and postcode) and asks for the street and number it needs for an address delivery. */
export function SpeedyAddressQuote({ items, city, postcode, language, onChange }: { items: Item[]; city: string; postcode: string; language: string; onChange: (selection: ShippingSelection | null) => void }) {
  const [street, setStreet] = useState("");
  const [streetNo, setStreetNo] = useState("");
  const [debounced, setDebounced] = useState({ street: "", streetNo: "" });
  useEffect(() => {
    const handle = setTimeout(() => setDebounced({ street: street.trim(), streetNo: streetNo.trim() }), 600);
    return () => clearTimeout(handle);
  }, [street, streetNo]);
  const sites = trpc.shipping.sites.useQuery({ query: city.trim() }, { enabled: city.trim().length >= 2, staleTime: 3600_000, retry: false });
  const site = sites.data?.find((candidate) => candidate.postcode === postcode.trim());
  const request: QuoteRequest | null = site && debounced.street && debounced.streetNo && /^\d{4}$/.test(postcode) ? { deliveryType: "address", address: { siteId: site.id, city: city.trim(), postcode: postcode.trim(), street: debounced.street, streetNo: debounced.streetNo } } : null;
  const unresolved = !sites.isFetching && city.trim().length >= 2 && /^\d{4}$/.test(postcode) && !site;

  useEffect(() => {
    if (!request) onChange(unresolved ? { deliveryType: "address", shippingInTotal: false, pending: false } : null);
    // Only the quote component reports once a full request exists.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(request), unresolved]);

  return (
    <fieldset className="shipping-address">
      <legend>{text(language, "Доставка със Speedy", "Delivery with Speedy")}</legend>
      <div className="checkout-two-col">
        <label>{text(language, "Улица", "Street")}<input value={street} onChange={(event) => setStreet(event.target.value)} autoComplete="address-line1" maxLength={160} /></label>
        <label>{text(language, "Номер", "Number")}<input value={streetNo} onChange={(event) => setStreetNo(event.target.value)} maxLength={32} /></label>
      </div>
      {unresolved && <p className="shipping-quote-status"><Info size={16} aria-hidden="true" />{text(language, "Не намерихме това населено място при куриера. Цената на доставката ще бъде уточнена от оператор.", "The courier did not recognise this town. An operator will confirm the delivery price.")}</p>}
      {!unresolved && !request && <p className="shipping-quote-note"><Info size={14} aria-hidden="true" />{text(language, "Попълнете град, пощенски код, улица и номер, за да изчислим доставката.", "Fill in the city, postcode, street and number to calculate delivery.")}</p>}
      {request && <ShippingQuote items={items} request={request} language={language} onChange={onChange} />}
    </fieldset>
  );
}
