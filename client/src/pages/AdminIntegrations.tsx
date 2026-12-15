import { trpc } from "@/lib/trpc";
import { Boxes, CheckCircle2, CircleAlert, Loader2, Plug, PlugZap, Save, Truck } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import "./adminIntegrations.css";

type Tab = "overview" | "speedy" | "econt" | "zeron" | "logistics" | "journal";
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Общ преглед" },
  { id: "speedy", label: "Speedy" },
  { id: "econt", label: "Еконт" },
  { id: "zeron", label: "Zeron ERP" },
  { id: "logistics", label: "Логистични данни" },
  { id: "journal", label: "Журнал" },
];

const STATE_LABEL: Record<string, { text: string; tone: "ok" | "warn" | "off" }> = {
  ready: { text: "Активна", tone: "ok" },
  disabled: { text: "Изключена", tone: "off" },
  no_credentials: { text: "Липсват данни за достъп", tone: "warn" },
  live_forbidden: { text: "Реалният режим е забранен тук", tone: "warn" },
  not_started: { text: "Не е започната", tone: "off" },
};

const when = (value: Date | string | null | undefined) => (value ? new Date(value).toLocaleString("bg-BG", { dateStyle: "short", timeStyle: "medium" }) : "—");

export default function AdminIntegrations({ canWrite }: { canWrite: boolean }) {
  const [tab, setTab] = useState<Tab>("overview");
  return (
    <section className="admin-workspace int-workspace">
      <div className="admin-page-heading">
        <div>
          <p className="admin-eyebrow"><Plug size={14} /> ИНТЕГРАЦИИ</p>
          <h1>Интеграции</h1>
          <p>Куриери и ERP на едно място. Паролите и ключовете остават в сървърната конфигурация и никога не се показват тук.</p>
        </div>
      </div>
      <div className="int-tabs" role="tablist" aria-label="Раздели на интеграциите">
        {TABS.map((item) => (
          <button key={item.id} type="button" role="tab" id={`int-tab-${item.id}`} aria-selected={tab === item.id} aria-controls="int-panel" className={tab === item.id ? "is-active" : ""} onClick={() => setTab(item.id)}>{item.label}</button>
        ))}
      </div>
      <div id="int-panel" role="tabpanel" aria-labelledby={`int-tab-${tab}`}>
        {tab === "overview" && <Overview onOpen={setTab} />}
        {tab === "speedy" && <SpeedySettings canWrite={canWrite} />}
        {tab === "econt" && <NotStarted name="Еконт" text="Интеграцията с Еконт е следващият етап. Досегашният показ на офиси и ориентировъчна цена в количката продължава да работи." />}
        {tab === "zeron" && <NotStarted name="Zeron ERP" text="Интеграцията със Zeron ERP е планирана след Speedy и Еконт. До получаване на документация и разрешение няма записи към ERP." />}
        {tab === "logistics" && <Logistics canWrite={canWrite} />}
        {tab === "journal" && <Journal />}
      </div>
    </section>
  );
}

function StatePill({ state }: { state: string }) {
  const info = STATE_LABEL[state] ?? { text: state, tone: "off" as const };
  return <span className={`int-pill int-pill-${info.tone}`}>{info.tone === "ok" ? <CheckCircle2 size={13} aria-hidden="true" /> : info.tone === "warn" ? <CircleAlert size={13} aria-hidden="true" /> : null}{info.text}</span>;
}

function Overview({ onOpen }: { onOpen: (tab: Tab) => void }) {
  const overview = trpc.integrations.overview.useQuery();
  if (overview.isLoading) return <p className="int-loading"><Loader2 size={16} className="animate-spin" /> Зареждане…</p>;
  if (overview.error) return <p className="admin-empty">Грешка при зареждане: {overview.error.message}</p>;
  const env = overview.data?.[0]?.environment;
  return (
    <>
      <p className={`int-env ${env === "production" ? "int-env-live" : ""}`}>Среда: <b>{env === "production" ? "продукция" : "локална тестова"}</b>{env !== "production" && " — реален режим и реални товарителници са забранени."}</p>
      <div className="int-cards">
        {overview.data?.map((item) => (
          <article key={item.provider} className="int-card">
            <header>
              <h2>{item.name}</h2>
              <StatePill state={item.state} />
            </header>
            {item.implemented ? (
              <dl>
                <div><dt>Режим</dt><dd>{item.mode === "test" ? "Тестов" : "Реален"}</dd></div>
                <div><dt>Данни за достъп</dt><dd>{item.credentialsConfigured ? "Зададени" : "Липсват"}</dd></div>
                <div><dt>Последен успех</dt><dd>{when(item.lastSuccessAt)}</dd></div>
                <div><dt>Заявки (24 ч.)</dt><dd>{item.okLast24h} успешни · {item.failedLast24h} с грешка</dd></div>
                {item.lastErrorMessage && <div><dt>Последна грешка</dt><dd className="int-error">{item.lastErrorMessage}</dd></div>}
              </dl>
            ) : (
              <p className="int-muted">Тази интеграция още не е започната.</p>
            )}
            <button type="button" className="admin-secondary" onClick={() => onOpen(item.provider as Tab)}>{item.implemented ? "Настройки" : "Подробности"}</button>
          </article>
        ))}
      </div>
    </>
  );
}

function NotStarted({ name, text }: { name: string; text: string }) {
  return (
    <section className="admin-panel">
      <div className="admin-panel-head"><div><h2>{name}</h2><p>{text}</p></div><PlugZap size={22} /></div>
      <div className="admin-panel-body"><StatePill state="not_started" /></div>
    </section>
  );
}

function SpeedySettings({ canWrite }: { canWrite: boolean }) {
  const utils = trpc.useUtils();
  const settings = trpc.integrations.getSettings.useQuery({ provider: "speedy" });
  const [form, setForm] = useState({ enabled: false, mode: "test" as "test" | "live", payer: "recipient" as "recipient" | "sender", shippingInTotal: false, codEnabled: false, codMaxEur: "", services: "", dropoff: "" });
  useEffect(() => {
    const data = settings.data;
    if (!data) return;
    setForm({ enabled: data.enabled, mode: data.mode, payer: data.config.payer, shippingInTotal: data.config.shippingInTotal, codEnabled: data.config.codEnabled, codMaxEur: data.config.codMaxEur?.toString() ?? "", services: data.config.allowedServiceIds.join(", "), dropoff: data.config.sender?.dropoffOfficeId?.toString() ?? "" });
  }, [settings.data]);
  const save = trpc.integrations.saveSettings.useMutation({
    onSuccess: () => { toast.success("Настройките са запазени."); utils.integrations.invalidate(); },
    onError: (error) => toast.error(error.message),
  });
  const test = trpc.integrations.testConnection.useMutation({ onError: (error) => toast.error(error.message) });

  if (settings.isLoading) return <p className="int-loading"><Loader2 size={16} className="animate-spin" /> Зареждане…</p>;
  if (!settings.data) return <p className="admin-empty">Настройките не могат да бъдат заредени.</p>;
  const { credentialsConfigured, liveAllowed } = settings.data;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const services = form.services.split(/[\s,;]+/).filter(Boolean).map(Number);
    if (services.some((n) => !Number.isInteger(n) || n <= 0)) return toast.error("Услугите се въвеждат като числови кодове, разделени със запетая.");
    const codMax = form.codMaxEur.trim() ? Number(form.codMaxEur.replace(",", ".")) : null;
    if (codMax !== null && !(codMax > 0)) return toast.error("Лимитът за наложен платеж трябва да е положително число.");
    const dropoff = form.dropoff.trim() ? Number(form.dropoff) : null;
    if (dropoff !== null && (!Number.isInteger(dropoff) || dropoff <= 0)) return toast.error("Невалиден код на офис за предаване.");
    save.mutate({ provider: "speedy", enabled: form.enabled, mode: form.mode, config: { allowedServiceIds: services, payer: form.payer, shippingInTotal: form.shippingInTotal, codEnabled: form.codEnabled, codMaxEur: codMax, sender: dropoff ? { dropoffOfficeId: dropoff } : null } });
  };
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((current) => ({ ...current, [key]: value }));

  return (
    <div className="int-two">
      <form className="admin-panel" onSubmit={submit}>
        <div className="admin-panel-head"><div><h2>Настройки на Speedy</h2><p>Бизнес правилата са конфигурируеми и нямат окончателни ограничения, докато не бъдат уточнени със Speedy.</p></div><Truck size={22} /></div>
        <fieldset className="int-fields" disabled={!canWrite}>
          <label className="int-check"><input type="checkbox" checked={form.enabled} onChange={(e) => set("enabled", e.target.checked)} /> Включена (клиентите виждат Speedy в количката)</label>
          <label>Режим
            <select value={form.mode} onChange={(e) => set("mode", e.target.value as "test" | "live")}>
              <option value="test">Тестов</option>
              <option value="live" disabled={!liveAllowed}>Реален{liveAllowed ? "" : " (забранен в тази среда)"}</option>
            </select>
          </label>
          <label>Платец на доставката
            <select value={form.payer} onChange={(e) => set("payer", e.target.value as "recipient" | "sender")}>
              <option value="recipient">Получателят (плаща на куриера)</option>
              <option value="sender">Магазинът (подател)</option>
            </select>
          </label>
          <label className="int-check"><input type="checkbox" checked={form.shippingInTotal} onChange={(e) => set("shippingInTotal", e.target.checked)} /> Цената на доставката се добавя към общата сума на поръчката</label>
          <label className="int-check"><input type="checkbox" checked={form.codEnabled} onChange={(e) => set("codEnabled", e.target.checked)} /> Наложен платеж е разрешен (според договора)</label>
          <label>Максимален наложен платеж, €
            <input inputMode="decimal" value={form.codMaxEur} onChange={(e) => set("codMaxEur", e.target.value)} placeholder="без лимит от нас" />
          </label>
          <label>Разрешени услуги (кодове)
            <input value={form.services} onChange={(e) => set("services", e.target.value)} placeholder="празно = всички пакетни услуги за маршрута" />
          </label>
          <label>Офис за предаване на пратки (код)
            <input inputMode="numeric" value={form.dropoff} onChange={(e) => set("dropoff", e.target.value)} placeholder="по избор" />
          </label>
        </fieldset>
        <div className="int-actions">
          {canWrite && <button type="submit" className="admin-primary" disabled={save.isPending}>{save.isPending ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} Запази</button>}
        </div>
      </form>

      <section className="admin-panel">
        <div className="admin-panel-head"><div><h2>Връзка</h2><p>Достъпът се задава в сървърната конфигурация (променливи SPEEDY_API_*).</p></div><PlugZap size={22} /></div>
        <div className="admin-panel-body">
          <p>Данни за достъп: <b>{credentialsConfigured ? "зададени" : "липсват"}</b>. Паролата не се показва и не се записва в базата.</p>
          <p>Реален режим: <b>{liveAllowed ? "разрешен в тази среда" : "забранен в тази среда"}</b>.</p>
          {canWrite && (
            <button type="button" className="admin-secondary" disabled={test.isPending} onClick={() => test.mutate({ provider: "speedy" })}>
              {test.isPending ? <Loader2 size={16} className="animate-spin" /> : <PlugZap size={16} />} Тествай връзката
            </button>
          )}
          {test.data && <p className={`int-test ${test.data.ok ? "int-test-ok" : "int-test-fail"}`} role="status">{test.data.ok ? <CheckCircle2 size={15} /> : <CircleAlert size={15} />}{test.data.message}{test.data.durationMs ? ` (${test.data.durationMs} ms)` : ""}</p>}
        </div>
      </section>
    </div>
  );
}

function Journal() {
  const [onlyFailed, setOnlyFailed] = useState(false);
  const operations = trpc.integrations.operations.useQuery({ onlyFailed, limit: 100 }, { refetchInterval: 15_000 });
  return (
    <section className="admin-panel">
      <div className="admin-panel-head">
        <div><h2>Журнал на заявките</h2><p>Показват се време, операция, резултат и грешка. Пароли и тела на заявките не се записват.</p></div>
        <label className="int-check"><input type="checkbox" checked={onlyFailed} onChange={(e) => setOnlyFailed(e.target.checked)} /> Само грешки</label>
      </div>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead><tr><th>Време</th><th>Куриер</th><th>Операция</th><th>Среда</th><th>Резултат</th><th>Време, ms</th><th>Грешка</th></tr></thead>
          <tbody>
            {operations.data?.map((row) => (
              <tr key={row.id}>
                <td>{when(row.createdAt)}</td><td>{row.provider}</td><td>{row.operation}</td><td>{row.isTest ? "тест" : "реална"}</td>
                <td><span className={`int-pill int-pill-${row.ok ? "ok" : "warn"}`}>{row.ok ? "OK" : "Грешка"}</span></td>
                <td>{row.durationMs}</td><td className="int-error">{row.errorMessage ?? ""}</td>
              </tr>
            ))}
            {operations.data && operations.data.length === 0 && <tr><td colSpan={7} className="admin-empty">Още няма записи.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type LogisticsRow = { productId: number; name: string; sku: string | null; weightKg: number | null; lengthCm: number | null; widthCm: number | null; heightCm: number | null; unit: string | null; packQuantity: number | null; palletQuantity: number | null; fragile: boolean; oversized: boolean; restricted: boolean };

function Logistics({ canWrite }: { canWrite: boolean }) {
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [page, setPage] = useState(0);
  const list = trpc.integrations.logistics.list.useQuery({ query: applied || undefined, onlyMissing, limit: 20, offset: page * 20 });
  return (
    <section className="admin-panel">
      <div className="admin-panel-head">
        <div><h2>Логистични данни на артикулите</h2><p>Тегло и размери за изчисляване на доставката. Празно значи „неизвестно“: поръчката отива за индивидуална оферта, а стойности не се измислят.</p></div>
        <Boxes size={22} />
      </div>
      <form className="int-search" onSubmit={(e) => { e.preventDefault(); setApplied(query.trim()); setPage(0); }}>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Търсене по име или SKU" aria-label="Търсене на артикул" />
        <button type="submit" className="admin-secondary">Търси</button>
        <label className="int-check"><input type="checkbox" checked={onlyMissing} onChange={(e) => { setOnlyMissing(e.target.checked); setPage(0); }} /> Само без тегло</label>
      </form>
      <div className="int-logistics">
        {list.isLoading && <p className="int-loading"><Loader2 size={16} className="animate-spin" /> Зареждане…</p>}
        {list.data?.items.map((row) => <LogisticsEditor key={`${row.productId}-${row.weightKg}`} row={row} canWrite={canWrite} />)}
        {list.data && list.data.items.length === 0 && <p className="admin-empty">Няма артикули по това търсене.</p>}
      </div>
      <div className="int-pager">
        <button type="button" className="admin-secondary" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Предишни</button>
        <span>Страница {page + 1}</span>
        <button type="button" className="admin-secondary" disabled={!list.data?.hasMore} onClick={() => setPage((p) => p + 1)}>Следващи</button>
      </div>
    </section>
  );
}

function LogisticsEditor({ row, canWrite }: { row: LogisticsRow; canWrite: boolean }) {
  const utils = trpc.useUtils();
  const [draft, setDraft] = useState({ weightKg: row.weightKg?.toString() ?? "", lengthCm: row.lengthCm?.toString() ?? "", widthCm: row.widthCm?.toString() ?? "", heightCm: row.heightCm?.toString() ?? "", fragile: row.fragile, oversized: row.oversized, restricted: row.restricted });
  const save = trpc.integrations.logistics.save.useMutation({
    onSuccess: () => { toast.success(`Запазено: ${row.name}`); utils.integrations.logistics.list.invalidate(); },
    onError: (error) => toast.error(error.message),
  });
  const num = (value: string) => (value.trim() === "" ? null : Number(value.replace(",", ".")));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const values = [draft.weightKg, draft.lengthCm, draft.widthCm, draft.heightCm].map(num);
    if (values.some((v) => v !== null && (!Number.isFinite(v) || v < 0))) return toast.error("Стойностите трябва да са неотрицателни числа.");
    const [weightKg, lengthCm, widthCm, heightCm] = values;
    save.mutate({ productId: row.productId, weightKg, lengthCm, widthCm, heightCm, unit: row.unit, packQuantity: row.packQuantity, palletQuantity: row.palletQuantity, fragile: draft.fragile, oversized: draft.oversized, restricted: draft.restricted });
  };
  const field = (key: "weightKg" | "lengthCm" | "widthCm" | "heightCm", label: string) => (
    <label>{label}<input inputMode="decimal" value={draft[key]} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))} disabled={!canWrite} /></label>
  );
  return (
    <form className="int-logistics-row" onSubmit={submit}>
      <div className="int-logistics-name"><b>{row.name}</b><small>{row.sku ?? "без SKU"}{row.weightKg === null ? " · липсва тегло" : ""}</small></div>
      {field("weightKg", "Тегло, кг")}
      {field("lengthCm", "Дължина, см")}
      {field("widthCm", "Ширина, см")}
      {field("heightCm", "Височина, см")}
      <div className="int-flags">
        <label className="int-check"><input type="checkbox" checked={draft.fragile} disabled={!canWrite} onChange={(e) => setDraft((d) => ({ ...d, fragile: e.target.checked }))} /> Чупливо</label>
        <label className="int-check"><input type="checkbox" checked={draft.oversized} disabled={!canWrite} onChange={(e) => setDraft((d) => ({ ...d, oversized: e.target.checked }))} /> Извънгабаритно</label>
        <label className="int-check"><input type="checkbox" checked={draft.restricted} disabled={!canWrite} onChange={(e) => setDraft((d) => ({ ...d, restricted: e.target.checked }))} /> Ограничено</label>
      </div>
      {canWrite && <button type="submit" className="admin-primary" disabled={save.isPending} aria-label={`Запази ${row.name}`}>{save.isPending ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}</button>}
    </form>
  );
}

