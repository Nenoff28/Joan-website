import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { trpc } from "@/lib/trpc";
import { Download, FileDown, Loader2, PackageCheck, RefreshCw, Route, Truck, XCircle } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import "./adminOrderShipping.css";

const DELIVERY_LABEL: Record<string, string> = { address: "До адрес", office: "До офис", locker: "До автомат", pickup: "От магазина", quote_pending: "Индивидуална оферта" };
const STATE_LABEL: Record<string, string> = { creating: "Създава се…", unknown: "Неясен резултат", created: "Създадена", cancelled: "Отказана", failed: "Неуспешна" };
const money = (value: number | null | undefined) => (value === null || value === undefined ? "—" : `${value.toFixed(2).replace(".", ",")} €`);
const when = (value: Date | string | null | undefined) => (value ? new Date(value).toLocaleString("bg-BG", { dateStyle: "short", timeStyle: "short" }) : "—");

/** Delivery and waybill management inside the order. Creating a waybill needs an explicit confirmation; the server also refuses duplicates. */
export function AdminOrderShipping({ orderRequestId, canAct }: { orderRequestId: number; canAct: boolean }) {
  const utils = trpc.useUtils();
  const view = trpc.integrations.order.get.useQuery({ orderRequestId });
  const refresh = () => utils.integrations.order.get.invalidate({ orderRequestId });
  const [confirmCreate, setConfirmCreate] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelComment, setCancelComment] = useState("");
  const [cod, setCod] = useState("");
  // The mutation's pending flag lags a render behind a fast second click; the ref closes that gap.
  const creating = useRef(false);

  const recalc = trpc.integrations.order.recalculate.useMutation({ onSuccess: (r) => { toast.success(`Доставката е преизчислена: ${money(r.priceEur)}`); refresh(); }, onError: (e) => toast.error(e.message) });
  const create = trpc.integrations.order.createShipment.useMutation({
    onSuccess: () => { toast.success("Товарителницата е създадена."); refresh(); },
    onError: (e) => { toast.error(e.message); refresh(); },
    onSettled: () => { creating.current = false; setConfirmCreate(false); },
  });
  const track = trpc.integrations.order.track.useMutation({ onSuccess: () => { toast.success("Проследяването е обновено."); refresh(); }, onError: (e) => toast.error(e.message) });
  // The tab opens inside the click: a window.open after the request returns is blocked as a popup.
  const labelTab = useRef<Window | null>(null);
  const label = trpc.integrations.order.label.useMutation({
    onSuccess: (file) => {
      const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const tab = labelTab.current;
      labelTab.current = null;
      if (tab && !tab.closed) tab.location.href = url;
      else Object.assign(document.createElement("a"), { href: url, download: `etiket-${orderRequestId}.pdf` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    onError: (e) => { labelTab.current?.close(); labelTab.current = null; toast.error(e.message); },
  });
  const openLabel = () => {
    if (labelTab.current || label.isPending) return; // a fast double click would open two tabs
    labelTab.current = window.open("", "_blank");
    if (labelTab.current) labelTab.current.opener = null;
    label.mutate({ orderRequestId });
  };
  const cancel = trpc.integrations.order.cancelShipment.useMutation({
    onSuccess: () => { toast.success("Товарителницата е отказана."); setCancelOpen(false); setCancelComment(""); refresh(); },
    onError: (e) => toast.error(e.message),
  });

  if (view.isLoading) return <section className="ord-detail-card ord-ship-card"><p className="ord-ship-muted"><Loader2 size={15} className="animate-spin" /> Зареждане на доставката…</p></section>;
  const data = view.data;
  if (!data?.shipping) return null;
  const { shipping, shipment, courier } = data;
  const parcels: { weightKg: number }[] = Array.isArray(shipping.parcels) ? shipping.parcels : [];
  const active = shipment?.state === "created";
  const codValue = cod.trim() ? Number(cod.replace(",", ".")) : undefined;

  const startCreate = () => {
    if (codValue !== undefined && !(codValue > 0)) return toast.error("Невалидна сума за наложен платеж.");
    setConfirmCreate(true);
  };
  const doCreate = () => {
    if (creating.current) return;
    creating.current = true;
    create.mutate({ orderRequestId, ...(codValue ? { codAmountEur: codValue } : {}) });
  };

  return (
    <section className="ord-detail-card ord-ship-card" aria-labelledby="ord-ship-title">
      <div className="ord-detail-card-head">
        <div>
          <p>ДОСТАВКА</p>
          <h2 id="ord-ship-title">{shipping.provider ? "Куриер Speedy" : DELIVERY_LABEL[shipping.deliveryType]}</h2>
        </div>
        <span className="ord-ship-badges">
          {shipping.isTest && <b className="ord-ship-test">ТЕСТОВ РЕЖИМ</b>}
          <b className={`ord-ship-status ord-ship-status-${shipping.status}`}>{shipping.status === "needs_review" ? "Нужна е индивидуална оферта" : shipping.status === "quoted" ? "Цената е потвърдена от куриера" : "Потвърдена"}</b>
        </span>
      </div>
      <dl className="ord-ship-grid">
        <div><dt>Начин</dt><dd>{DELIVERY_LABEL[shipping.deliveryType]}</dd></div>
        <div><dt>{shipping.deliveryType === "address" ? "Адрес" : "Офис / автомат (код)"}</dt><dd>{shipping.address ? [shipping.address.street, shipping.address.streetNo, shipping.address.city, shipping.address.postcode].filter(Boolean).join(" ") : shipping.officeCode ?? "—"}</dd></div>
        <div><dt>Цена на доставката</dt><dd>{money(shipping.quoteAmountEur)}</dd></div>
        <div><dt>Платец</dt><dd>{shipping.payer === "sender" ? "Магазинът" : shipping.payer === "recipient" ? "Получателят" : "—"}</dd></div>
        <div><dt>Колети</dt><dd>{parcels.length ? `${parcels.length} бр. · ${parcels.map((p) => `${p.weightKg} кг`).join(", ")}` : "няма данни за тегло"}</dd></div>
        <div><dt>Услуга (код)</dt><dd>{shipping.serviceId ?? "—"}</dd></div>
      </dl>

      {shipment && (
        <div className="ord-ship-shipment">
          <h3>Товарителница</h3>
          <dl className="ord-ship-grid">
            <div><dt>Състояние</dt><dd>{STATE_LABEL[shipment.state] ?? shipment.state}</dd></div>
            <div><dt>Номер</dt><dd>{shipment.shipmentNumber ?? "—"}</dd></div>
            <div><dt>Цена от куриера</dt><dd>{money(shipment.priceEur)}</dd></div>
            <div><dt>Вземане</dt><dd>{shipment.pickupDate ?? "—"}</dd></div>
            <div><dt>Срок за доставка</dt><dd>{when(shipment.deliveryDeadline)}</dd></div>
            <div><dt>Референция</dt><dd>{shipment.reference}</dd></div>
          </dl>
          {shipment.state === "unknown" && <p className="ord-ship-warn">Резултатът от последния опит е неясен. Натиснете „Създай товарителница“: системата първо проверява при куриера и не създава дубликат.</p>}
          {shipment.isTest && active && <p className="ord-ship-muted">Тестовите товарителници не пътуват и не могат да бъдат проследени като реални.</p>}
          {shipment.events.length > 0 && (
            <ol className="ord-ship-events" aria-label="История на проследяването">
              {shipment.events.map((event) => <li key={`${event.code}-${String(event.occurredAt)}`}><time>{when(event.occurredAt)}</time><span>{event.label}{event.place ? ` · ${event.place}` : ""}</span></li>)}
            </ol>
          )}
        </div>
      )}

      {data.blockedReason && !active && <p className="ord-ship-warn">{data.blockedReason}</p>}

      {canAct && (
        <div className="ord-ship-actions">
          {shipping.status === "needs_review" && shipping.provider && (
            <button type="button" className="ord-ship-btn" disabled={recalc.isPending} onClick={() => recalc.mutate({ orderRequestId })}>
              {recalc.isPending ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />} Преизчисли доставката
            </button>
          )}
          {data.canCreate && (
            <>
              {courier?.codEnabled && (
                <label className="ord-ship-cod">Наложен платеж, €{courier.codMaxEur ? ` (макс. ${courier.codMaxEur})` : ""}
                  <input inputMode="decimal" value={cod} onChange={(e) => setCod(e.target.value)} placeholder="без наложен платеж" />
                </label>
              )}
              <button type="button" className="ord-ship-btn ord-ship-primary" disabled={create.isPending} onClick={startCreate}>
                {create.isPending ? <Loader2 size={15} className="animate-spin" /> : <PackageCheck size={15} />} Създай товарителница
              </button>
            </>
          )}
          {active && (
            <>
              <button type="button" className="ord-ship-btn" disabled={label.isPending} onClick={openLabel}>{label.isPending ? <Loader2 size={15} className="animate-spin" /> : <FileDown size={15} />} Етикет (PDF)</button>
              <button type="button" className="ord-ship-btn" disabled={track.isPending} onClick={() => track.mutate({ orderRequestId })}>{track.isPending ? <Loader2 size={15} className="animate-spin" /> : <Route size={15} />} Провери проследяването</button>
              <button type="button" className="ord-ship-btn ord-ship-danger" onClick={() => setCancelOpen(true)}><XCircle size={15} /> Откажи товарителницата</button>
            </>
          )}
        </div>
      )}

      <AlertDialog open={confirmCreate} onOpenChange={(open) => { if (!create.isPending) setConfirmCreate(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Създаване на товарителница</AlertDialogTitle>
            <AlertDialogDescription>
              {shipping.isTest ? "Тестов режим: товарителницата е тестова и няма да пътува. " : "Ще бъде създадена реална товарителница при куриера. "}
              {DELIVERY_LABEL[shipping.deliveryType]}, цена {money(shipping.quoteAmountEur)}, {parcels.length} колет(а){codValue ? `, наложен платеж ${money(codValue)}` : ""}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={create.isPending}>Отказ</AlertDialogCancel>
            <button type="button" className="ord-ship-btn ord-ship-primary" disabled={create.isPending} onClick={doCreate}>{create.isPending ? <Loader2 size={15} className="animate-spin" /> : <Truck size={15} />} Да, създай</button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={cancelOpen} onOpenChange={(open) => { if (!cancel.isPending) setCancelOpen(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Отказване на товарителницата</AlertDialogTitle>
            <AlertDialogDescription>Куриерът може да откаже само пратка, която още не е предадена. Посочете причина.</AlertDialogDescription>
          </AlertDialogHeader>
          <label className="ord-ship-cod">Причина<input value={cancelComment} onChange={(e) => setCancelComment(e.target.value)} maxLength={500} /></label>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancel.isPending}>Назад</AlertDialogCancel>
            <button type="button" className="ord-ship-btn ord-ship-danger" disabled={cancel.isPending || cancelComment.trim().length < 3} onClick={() => cancel.mutate({ orderRequestId, comment: cancelComment.trim() })}>{cancel.isPending ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Откажи</button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
