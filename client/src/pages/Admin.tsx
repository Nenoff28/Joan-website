/** Joan operations console: live store control without invented customer, sales, or stock data. */
import DashboardLayout from "@/components/DashboardLayout";
import AdminUsersRoles from "@/components/AdminUsersRoles";
import AdminCategoriesEditor from "@/components/AdminCategoriesEditor";
import AdminAIContent from "./AdminAIContent";
import AdminManualContent from "./AdminManualContent";
import AdminDatabaseTransfer from "./AdminDatabaseTransfer";
import { trpc } from "@/lib/trpc";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog";
import { latinPathToken, type CategoryNode } from "@/lib/categoryHierarchy";
import { ALL_PERMISSIONS, canVisitAdminSection, firstAdminPath, hasPermission, type Permission } from "@shared/permissions";
import { productPayloadSchema, productFieldErrors, readableProductError } from "@shared/productValidation";
import { productImageType, readProductImage, uploadProductImagesSequentially } from "@/lib/productImageUpload";
import {
  AlertTriangle,
  Archive,
  ArrowUpRight,
  BadgePercent,
  BookOpen,
  Boxes,
  CheckCircle2,
  ChevronsUpDown,
  ClipboardList,
  Download,
  FileCheck2,
  FileUp,
  Filter,
  History,
  ImagePlus,
  Loader2,
  MessageSquare,
  PackageCheck,
  PackageSearch,
  Plus,
  Save,
  Tags,
  Trash2,
  UsersRound,
  X,
} from "lucide-react";
import {
  GlobalWorkerOptions,
  getDocument,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorker from "pdfjs-dist/legacy/build/pdf.worker.mjs?url";
import { ChangeEvent, DragEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
	YAxis,
} from "recharts";
import { toast } from "sonner";
import { Link, useLocation } from "wouter";

type Availability = "in_stock" | "on_request" | "out_of_stock";
type AdminProductSort = "updated-desc" | "name-asc" | "name-desc" | "category-asc" | "category-desc" | "price-asc" | "price-desc" | "availability-asc" | "availability-desc" | "publication-asc" | "publication-desc" | "quality-asc" | "quality-desc" | "stock-desc" | "stock-asc";
type OrderStatus = "new" | "contacted" | "confirmed" | "closed" | "cancelled";
type ContactEnquiryStatus = "new" | "contacted" | "closed";
type TechnicalRow = { label: string; value: string };
type ProductCategoryOption = { id: number; label: string; slug?: string; children?: ProductCategoryOption[] };
type SavedProduct = { id: number; slug: string; name: string; sku: string | null | undefined; isActive: boolean };
type ProductForm = {
  id?: number;
  categoryId: number;
  subcategoryIds: number[];
  slug: string;
  slugMode: "automatic" | "custom";
  seoTitle: string;
  seoDescription: string;
  seoKeywords: string;
  seoRobots: "index,follow" | "noindex,follow";
  sku: string;
  brand: string;
  name: string;
  description: string;
  imageUrl: string;
  galleryText: string;
  imageAlt: string;
  priceEur: string;
  oldPriceEur: string;
  discountLabel: string;
  colorName: string;
  colorRgb: string;
  variantGroup: string;
  variantLabel: string;
  availability: Availability;
  stockQuantity: string;
  technicalRows: TechnicalRow[];
  isActive: boolean;
};

type AdminProduct = {
  id: number;
  categoryId: number;
  subcategoryIds?: number[];
  categoryName: string;
  slug: string;
  seoTitle: string;
  seoDescription: string;
  seoKeywords: string;
  seoRobots: "index,follow" | "noindex,follow";
  sku?: string;
  brand?: string;
  name: string;
  image: string;
  gallery: string[];
  imageAlt: string;
  price?: string;
  oldPrice?: string;
  discount?: string;
  colorName?: string;
  colorRgb?: string;
  variantGroup?: string;
  variantLabel?: string;
  availability: string;
  availabilityCode?: Availability;
  stockQuantity?: number;
  features: string[];
  description: string;
  isActive: boolean;
  isArchived?: boolean;
};
type AdminOrderItem = {
  id: number;
  productName: string;
  quantity: number;
  priceEur: string | null;
  totalEur: string | null;
};
type AdminOrder = {
  id: number;
  requestNumber: string;
  productName: string;
  productImageUrl: string;
  quantity: number;
  totalEur: string | null;
  fullName: string;
  email: string;
  phone: string;
  address: string;
  region?: string | null;
  city: string;
  postcode: string;
  status: OrderStatus;
  adminNote: string | null;
  createdAt: Date;
  items?: AdminOrderItem[];
};
type AdminContactEnquiry = {
  id: number;
  referenceNumber: string;
  fullName: string;
  email: string;
  phone: string | null;
  subject: string;
  message: string;
  status: ContactEnquiryStatus;
  adminNote: string | null;
  createdAt: Date;
};
type AdminBrochure = {
  id: number;
  title: string;
  pageUrls: string[];
  pageCount: number;
  sourcePdfUrl: string | null;
  isActive: boolean;
  isArchived: boolean;
  createdAt: Date | null;
  updatedAt: Date | null;
};

const statusLabels: Record<OrderStatus, string> = {
  new: "Нова",
  contacted: "Свързване",
  confirmed: "Потвърдена",
  closed: "Приключена",
  cancelled: "Отказана",
};
const contactEnquiryStatusLabels: Record<ContactEnquiryStatus, string> = {
  new: "Ново",
  contacted: "Свързване",
  closed: "Приключено",
};
const availabilityLabels: Record<Availability, string> = {
  in_stock: "На склад",
  on_request: "По запитване",
  out_of_stock: "Изчерпан",
};
const publicationStatus = (product: { isActive: boolean; isArchived?: boolean }) =>
  product.isArchived
    ? { label: "Премахнат", className: "admin-publication-archived" }
    : product.isActive
      ? { label: "Публикуван", className: "admin-publication-active" }
      : { label: "Скрит", className: "admin-publication-hidden" };
const numericOrNull = (value: string) =>
  value.trim() === "" ? null : Number(value);
const textLines = (value: string) =>
  value
    .split("\n")
    .map(item => item.trim())
    .filter(Boolean);
const parseTechnicalRows = (features: string[]): TechnicalRow[] => {
  const rows = features.map(feature => {
    const match = feature.match(/^\s*(.+?)\s*(?:[-–—:]\s+|\s{2,})(.+?)\s*$/);
    return match ? { label: match[1].trim(), value: match[2].trim() } : { label: feature.trim(), value: "" };
  });
  return rows.length ? rows : [{ label: "", value: "" }];
};
const categoryNodeCount = (nodes: CategoryNode[]): number =>
  nodes.reduce(
    (total, node) => total + 1 + categoryNodeCount(node.children ?? []),
    0
  );
const flattenProductCategories = (nodes: ProductCategoryOption[], depth = 0): Array<ProductCategoryOption & { depth: number }> =>
  nodes.flatMap(node => [{ ...node, depth }, ...flattenProductCategories(node.children ?? [], depth + 1)]);
const formatDate = (value: Date | string) =>
  new Date(value).toLocaleString("bg-BG", {
    dateStyle: "medium",
    timeStyle: "short",
  });
const money = (value?: string) => value?.replace("€", "") ?? "";
const euro = (value: number) =>
  new Intl.NumberFormat("bg-BG", { style: "currency", currency: "EUR" }).format(
    value
  );

type StaffPermissionState = {
  permissions: readonly string[];
  canAccess: boolean;
  role: { slug: string };
  source: "customer" | "manus";
};
type AdminPageProps = Pick<StaffPermissionState, "permissions">;

const can = (permissions: readonly string[], permission: Permission) =>
  hasPermission(permissions, permission);

function ReadOnlyBadge({ text = "Само преглед" }: { text?: string }) {
  return <span className="admin-count">{text}</span>;
}

function SortableHeader({
  label,
  active,
  onClick,
}: {
  label: string;
  active: "asc" | "desc" | null;
  onClick: () => void;
}) {
  return <button type="button" className={`admin-sort-header ${active ? "is-active" : ""}`} onClick={onClick} aria-label={`Сортирай по ${label}`}>
    <span>{label}</span>
    {active === "asc" ? <span aria-hidden="true">↑</span> : active === "desc" ? <span aria-hidden="true">↓</span> : <ChevronsUpDown size={13} aria-hidden="true" />}
  </button>;
}

function AccessDeniedState({ text = "Нямате права за тази административна секция." }: { text?: string }) {
  return (
    <section className="admin-workspace" role="alert">
      <div className="admin-error">
        <b>Достъпът е ограничен.</b> {text}
      </div>
    </section>
  );
}

GlobalWorkerOptions.workerSrc = pdfWorker;

function ShellHeading({
  section,
  title,
  text,
  action,
}: {
  section: string;
  title: string;
  text: string;
  action?: React.ReactNode;
}) {
  return (
    <header className="admin-heading" data-section={section}>
      <div>
        {/* The section name already shows as the active sidebar item; a kicker above the title repeated it. */}
        <h1>{title}</h1>
        <p>{text}</p>
      </div>
      {action}
    </header>
  );
}

function AdminOverview({ permissions }: AdminPageProps) {
  const canDashboard = can(permissions, "dashboard.read");
  const canCreateProducts = can(permissions, "products.write");
  const summary = trpc.admin.summary.useQuery(undefined, { enabled: canDashboard });
  const operations = trpc.admin.operations.useQuery(undefined, { enabled: canDashboard });
  if (summary.isLoading || operations.isLoading) return <LoadingState />;
  if (!summary.data || !operations.data) return <ErrorState />;
  const metrics = operations.data.metrics;
  const cards = [
    {
      label: "Публикувани артикули",
      value: metrics.activeProducts,
      detail: "каталог",
      icon: Boxes,
      href: "/admin/products",
    },
    {
      label: "Контрол на наличности",
      value: metrics.stockAttention,
      detail: "за проверка",
      icon: PackageSearch,
      href: "/admin/inventory",
    },
    {
      label: "Активни промоции",
      value: metrics.promotions,
      detail: "ценови записи",
      icon: BadgePercent,
      href: "/admin/promotions",
    },
    {
      label: "Отворени заявки",
      value: metrics.openRequests,
      detail: "работна опашка",
      icon: ClipboardList,
      href: "/admin/orders",
    },
  ];
  const reportPeriods = [
    { key: "today", label: "Днес" },
    { key: "week", label: "Тази седмица" },
    { key: "month", label: "Този месец" },
    { key: "year", label: "Тази година" },
  ] as const;
  return (
    <section className="admin-workspace">
      <ShellHeading
        section="ОБЗОР"
        title="Оперативен контролен център"
        text="Ежедневен преглед на каталога, наличностите, промоциите и заявките за потвърждение."
        action={
          canCreateProducts ? (
            <button
              className="admin-primary"
              type="button"
              onClick={() => {
                window.location.href = "/admin/products";
              }}
            >
              <Plus size={17} /> Нов артикул
            </button>
          ) : undefined
        }
      />
      <div className="admin-stat-grid">
        {cards.map(card => (
          <button
            key={card.label}
            type="button"
            className="admin-stat-card"
            onClick={() => {
              window.location.href = card.href;
            }}
          >
            <card.icon size={21} />
            <span>{card.label}</span>
            <b>{card.value}</b>
            <small>{card.detail}</small>
            <ArrowUpRight size={17} />
          </button>
        ))}
      </div>
      <AdminReportingCharts
        daily={operations.data.reporting.charts.daily}
        monthly={operations.data.reporting.charts.monthly}
      />
      <section className="admin-panel admin-reporting-panel">
        <div className="admin-panel-head">
          <div>
            <p className="admin-kicker">ЗАЯВКИ И СТОЙНОСТИ</p>
            <h2>Дневен, седмичен, месечен и годишен преглед</h2>
            <p className="admin-report-caption">
              Календарните периоди са по {operations.data.reporting.timeZone}.
              Стойностите са от подадени заявки и не представляват отчетена
              печалба или платен оборот.
            </p>
          </div>
          <button
            type="button"
            className="admin-text-action"
            onClick={() => {
              window.location.href = "/admin/orders";
            }}
          >
            Всички заявки <ArrowUpRight size={16} />
          </button>
        </div>
        <div className="admin-report-grid">
          {reportPeriods.map(({ key, label }) => (
            <AdminReportCard
              key={key}
              label={label}
              report={operations.data.reporting.periods[key]}
            />
          ))}
        </div>
        <p className="admin-report-disclosure">
          <b>Печалба: няма налични данни.</b> За изчисляване на печалба са нужни
          потвърдени плащания, разход за доставка и себестойност, които не се
          съхраняват в текущия поток на заявки.
        </p>
      </section>
      <section className="admin-command-strip">
        <div>
          <span>01</span>
          <p>
            <b>КАЧЕСТВО НА КАТАЛОГА</b>
            {metrics.catalogueIssues
              ? `${metrics.catalogueIssues} записа имат нужда от допълване.`
              : "Няма открити записи за допълване."}
          </p>
          <button
            type="button"
            onClick={() => {
              window.location.href = "/admin/products";
            }}
          >
            Преглед <ArrowUpRight size={14} />
          </button>
        </div>
        <div>
          <span>02</span>
          <p>
            <b>НАЛИЧНОСТИ</b>
            {metrics.stockAttention
              ? `${metrics.stockAttention} артикула са в контролна зона.`
              : "Няма артикули за незабавна проверка."}
          </p>
          <button
            type="button"
            onClick={() => {
              window.location.href = "/admin/inventory";
            }}
          >
            Отвори <ArrowUpRight size={14} />
          </button>
        </div>
        <div>
          <span>03</span>
          <p>
            <b>ЗАЯВКИ</b>
            {summary.data.newOrders
              ? `${summary.data.newOrders} нови заявки очакват обработка.`
              : "Няма нови заявки в момента."}
          </p>
          <button
            type="button"
            onClick={() => {
              window.location.href = "/admin/orders";
            }}
          >
            Опашка <ArrowUpRight size={14} />
          </button>
        </div>
      </section>
      <div className="admin-overview-grid">
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <p className="admin-kicker">ВНИМАНИЕ</p>
              <h2>Каталожна проверка</h2>
            </div>
            <button
              type="button"
              className="admin-text-action"
              onClick={() => {
                window.location.href = "/admin/products";
              }}
            >
              Към артикули <ArrowUpRight size={16} />
            </button>
          </div>
          {operations.data.qualityQueue.length ? (
            <div className="admin-alert-list">
              {operations.data.qualityQueue.slice(0, 5).map(product => (
                <div key={product.id}>
                  <AlertTriangle size={17} />
                  <span>
                    <b>{product.name}</b>
                    <small>{product.issues.join(" · ")}</small>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      window.location.href = "/admin/products";
                    }}
                  >
                    <ArrowUpRight size={15} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              icon={CheckCircle2}
              title="Каталогът е без видими пропуски."
              text="Контролът следи цена, код, галерия и характеристики на активните записи."
            />
          )}
        </section>
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <p className="admin-kicker">ПОСЛЕДНА АКТИВНОСТ</p>
              <h2>Одитна следа</h2>
            </div>
            <button
              type="button"
              className="admin-text-action"
              onClick={() => {
                window.location.href = "/admin/activity";
              }}
            >
              Всички действия <ArrowUpRight size={16} />
            </button>
          </div>
          {operations.data.activities.length ? (
            <div className="admin-activity-list">
              {operations.data.activities.slice(0, 5).map(activity => (
                <ActivityLine key={activity.id} activity={activity} />
              ))}
            </div>
          ) : (
            <EmptyState
              icon={History}
              title="Няма регистрирана активност."
              text="Съществените промени по магазинните записи ще се покажат тук."
            />
          )}
        </section>
      </div>
    </section>
  );
}

function AdminReportCard({
  label,
  report,
}: {
  label: string;
  report: {
    requestCount: number;
    activeRequestCount: number;
    requestedValueEur: number;
    confirmedRequestValueEur: number;
    statusCounts: Record<OrderStatus, number>;
  };
}) {
  return (
    <article className="admin-report-card">
      <span>{label}</span>
      <b>{report.requestCount}</b>
      <small>получени заявки · {report.activeRequestCount} активни</small>
      <dl>
        <div>
          <dt>Стойност на заявки</dt>
          <dd>{euro(report.requestedValueEur)}</dd>
        </div>
        <div>
          <dt>Потвърдени заявки</dt>
          <dd>{euro(report.confirmedRequestValueEur)}</dd>
        </div>
      </dl>
      <p>
        <em>Нови {report.statusCounts.new}</em>
        <em>Контакт {report.statusCounts.contacted}</em>
        <em>Потв. {report.statusCounts.confirmed}</em>
        <em>Прикл. {report.statusCounts.closed}</em>
      </p>
    </article>
  );
}

type AdminChartPoint = {
  key: string;
  label: string;
  requestCount: number;
  requestedValueEur: number;
  confirmedRequestValueEur: number;
};
function AdminReportingCharts({
  daily,
  monthly,
}: {
  daily: AdminChartPoint[];
  monthly: AdminChartPoint[];
}) {
  const tooltip = (value: number | string, name: string) => [
    name === "Заявки" ? value : euro(Number(value)),
    name,
  ];
  return (
    <section
      className="admin-chart-section"
      aria-labelledby="admin-chart-title"
    >
      <div className="admin-panel-head">
        <div>
          <p className="admin-kicker">ИНТЕРАКТИВЕН ПРЕГЛЕД</p>
          <h2 id="admin-chart-title">Динамика на заявките</h2>
          <p className="admin-report-caption">
            Посочете период от графиката за точна стойност. „Стойност на заявки“
            изключва отменените записи и не е отчетен приход.
          </p>
        </div>
      </div>
      <div className="admin-chart-grid">
        <article className="admin-chart-card">
          <div>
            <h3>Заявки по дни</h3>
            <p>Последни 14 календарни дни</p>
          </div>
          <div
            className="admin-chart-canvas"
            aria-label="Стълбовидна графика за броя заявки по дни"
          >
            <ResponsiveContainer width="100%" height={270}>
              <BarChart
                data={daily}
                margin={{ top: 14, right: 10, left: -18, bottom: 0 }}
              >
                <CartesianGrid vertical={false} stroke="#e2e6df" />
                <XAxis
                  dataKey="label"
                  tick={{ fill: "#677171", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  interval="preserveStartEnd"
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: "#677171", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                />
                <Tooltip
                  cursor={{ fill: "rgba(215,25,32,.06)" }}
                  formatter={tooltip}
                  labelFormatter={label => `Дата: ${label}`}
                />
                <Bar
                  dataKey="requestCount"
                  name="Заявки"
                  fill="#d71920"
                  radius={[2, 2, 0, 0]}
                  maxBarSize={28}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </article>
        <article className="admin-chart-card">
          <div>
            <h3>Стойност на заявки по месеци</h3>
            <p>Последни 12 календарни месеца</p>
          </div>
          <div
            className="admin-chart-canvas"
            aria-label="Линейна графика за стойността на заявки по месеци"
          >
            <ResponsiveContainer width="100%" height={270}>
              <LineChart
                data={monthly}
                margin={{ top: 14, right: 10, left: 8, bottom: 0 }}
              >
                <CartesianGrid vertical={false} stroke="#e2e6df" />
                <XAxis
                  dataKey="label"
                  tick={{ fill: "#677171", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  interval="preserveStartEnd"
                />
                <YAxis
                  tick={{ fill: "#677171", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={value => `${value}€`}
                  width={38}
                />
                <Tooltip
                  formatter={tooltip}
                  labelFormatter={label => `Период: ${label}`}
                />
                <Legend
                  wrapperStyle={{ fontFamily: "Manrope", fontSize: "11px" }}
                />
                <Line
                  type="monotone"
                  dataKey="requestedValueEur"
                  name="Стойност на заявки"
                  stroke="#d71920"
                  strokeWidth={2.5}
                  dot={{ r: 3, fill: "#d71920" }}
                  activeDot={{ r: 5 }}
                />
                <Line
                  type="monotone"
                  dataKey="confirmedRequestValueEur"
                  name="Потвърдени заявки"
                  stroke="#347b59"
                  strokeWidth={2.5}
                  dot={{ r: 3, fill: "#347b59" }}
                  activeDot={{ r: 5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </article>
      </div>
    </section>
  );
}

function AdminProducts({ permissions }: AdminPageProps) {
  const utils = trpc.useUtils();
  const canReadProducts = can(permissions, "products.read");
  const canWriteProducts = can(permissions, "products.write");
  const [showArchived, setShowArchived] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<{ id: number; name: string; sku?: string | null; archived: boolean } | null>(null);
  const [archiveError, setArchiveError] = useState("");
  const canReadCategories = can(permissions, "categories.read");
  // Fetch the small category list BEFORE batching the large catalogue queries.
  const categoriesQuery = trpc.admin.productCategories.useQuery(undefined, { enabled: canReadCategories || canWriteProducts, staleTime: 600_000, refetchOnWindowFocus: false });
  const catalogueReady = !canWriteProducts || Boolean(categoriesQuery.data);
  const productsQuery = trpc.admin.products.useQuery(showArchived ? { includeArchived: true } : undefined, { enabled: canReadProducts && catalogueReady });
  const operations = trpc.admin.operations.useQuery(undefined, { enabled: canReadProducts && catalogueReady });
  const uploadImage = trpc.admin.uploadProductImage.useMutation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [draggedGalleryIndex, setDraggedGalleryIndex] = useState<number | null>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const uploadingRef = useRef(false);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(null);
  const [uploadError, setUploadError] = useState("");
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [savedProduct, setSavedProduct] = useState<SavedProduct | null>(null);
  const [productEditorOpen, setProductEditorOpen] = useState(false);
  const [categorySelectionChanged, setCategorySelectionChanged] = useState(false);
  const onSaved = async (message: string) => {
    setSearch("");
    setQualityOnly(false);
    setPage(1);
    await Promise.all([
      utils.admin.products.invalidate(),
      utils.admin.operations.invalidate(),
      utils.catalogue.list.invalidate(),
      utils.catalogue.page.invalidate(),
      utils.catalogue.product.invalidate(),
      utils.catalogue.metadata.invalidate(),
    ]);
    toast(message);
  };
  const createProduct = trpc.admin.createProduct.useMutation({
    onSuccess: (id, input) => {
      setSavedProduct({ id, slug: input.slug, name: input.name, sku: input.sku, isActive: input.isActive });
      setForm(current => ({ ...current, id, slugMode: "custom" }));
      setCategorySelectionChanged(false);
      return onSaved(input.isActive ? "Артикулът е добавен и публикуван." : "Артикулът е записан като непубликуван.");
    },
    onError: error => { const message = readableProductError(error); setFormErrors({ form: message }); toast.error(message); },
  });
  const updateProduct = trpc.admin.updateProduct.useMutation({
    onSuccess: (_result, { id, product }) => {
      setSavedProduct({ id, slug: product.slug, name: product.name, sku: product.sku, isActive: product.isActive });
      setCategorySelectionChanged(false);
      return onSaved("Промените са записани.");
    },
    onError: error => { const message = readableProductError(error); setFormErrors({ form: message }); toast.error(message); },
  });
  const [form, setForm] = useState<ProductForm>(() => emptyProductForm(0));
  const archiveProduct = trpc.admin.setProductArchived.useMutation({
    onSuccess: async (_result, input) => {
      if (form.id === input.id) closeProductEditor();
      setArchiveTarget(null);
      setArchiveError("");
      await utils.admin.summary.invalidate();
      await onSaved(input.archived ? "Артикулът е премахнат от сайта. Данните и поръчките са запазени." : "Артикулът е възстановен като непубликуван. Можете да го редактирате и публикувате.");
    },
    onError: error => setArchiveError(readableProductError(error)),
  });
  const [selectedProductIds, setSelectedProductIds] = useState<Set<number>>(() => new Set());
  const [bulkVisibilityTarget, setBulkVisibilityTarget] = useState<boolean | null>(null);
  const setProductsActive = trpc.admin.setProductsActive.useMutation({
    onSuccess: async result => {
      setSelectedProductIds(new Set());
      setBulkVisibilityTarget(null);
      await onSaved(result.isActive ? `Публикувани са ${result.updated} артикула.` : `Скрити са ${result.updated} артикула. Страниците им са запазени.`);
    },
    onError: error => toast.error(error.message || "Промените по видимостта не бяха записани."),
  });
  function requestArchive(product: { id: number; name: string; sku?: string | null }, archived: boolean) {
    setArchiveError("");
    setArchiveTarget({ id: product.id, name: product.name, sku: product.sku, archived });
  }
  const [search, setSearch] = useState("");
  const [qualityOnly, setQualityOnly] = useState(false);
  const [brandFilter, setBrandFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [availabilityFilter, setAvailabilityFilter] = useState<"all" | Availability>("all");
  const [publicationFilter, setPublicationFilter] = useState<"all" | "published" | "hidden" | "archived">("all");
  const [productSort, setProductSort] = useState<AdminProductSort>("updated-desc");
  const [page, setPage] = useState(1);
  const categoryOptions = useMemo<ProductCategoryOption[]>(() => {
    if (canReadCategories || canWriteProducts) return (categoriesQuery.data ?? []) as ProductCategoryOption[];
    const derived = new Map<number, { id: number; label: string }>();
    (productsQuery.data ?? []).forEach(product => {
      if (!derived.has(product.categoryId)) derived.set(product.categoryId, { id: product.categoryId, label: product.categoryName });
    });
    return Array.from(derived.values());
  }, [canReadCategories, canWriteProducts, categoriesQuery.data, productsQuery.data]);
  const flatCategoryOptions = useMemo(() => flattenProductCategories(categoryOptions), [categoryOptions]);
  const brandOptions = useMemo(() => Array.from(new Set((productsQuery.data ?? []).map(product => product.brand?.trim()).filter((brand): brand is string => Boolean(brand)))).sort((a, b) => a.localeCompare(b, "bg")), [productsQuery.data]);
  const subcategoryLevels = useMemo(() => {
    const levels: ProductCategoryOption[][] = [];
    let options = categoryOptions.find(category => category.id === form.categoryId)?.children ?? [];
    for (let depth = 0; depth < 4 && options.length; depth += 1) {
      levels.push(options);
      options = options.find(option => option.id === form.subcategoryIds[depth])?.children ?? [];
    }
    return levels;
  }, [categoryOptions, form.categoryId, form.subcategoryIds]);
  const isPaintProduct = useMemo(() => {
    const root = categoryOptions.find(category => category.id === form.categoryId);
    const selectedLabels = form.subcategoryIds.map((id, depth) => subcategoryLevels[depth]?.find(option => option.id === id)?.label ?? "");
    return [root?.label ?? "", ...selectedLabels].some(label => /бои|лак|мазил/i.test(label));
  }, [categoryOptions, form.categoryId, form.subcategoryIds, subcategoryLevels]);
  const canEditProductForm = canWriteProducts && categoryOptions.length > 0;
  useEffect(() => {
    if (form.categoryId === 0 && categoryOptions[0])
      setForm(current => current.categoryId === 0 ? { ...current, categoryId: categoryOptions[0].id } : current);
  }, [categoryOptions, form.categoryId]);
  useEffect(() => {
    if (!form.id) return;
    const timer = window.setTimeout(() => descriptionRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [form.id]);
  const issueIds = useMemo(
    () =>
      new Set(operations.data?.qualityQueue.map(product => product.id) ?? []),
    [operations.data]
  );
  const priceValue = (product: AdminProduct) => Number.parseFloat(product.price?.replace(/[^0-9,.-]/g, "").replace(",", ".") ?? "") || 0;
  const availabilityRank: Record<Availability, number> = { in_stock: 0, on_request: 1, out_of_stock: 2 };
  const publicationRank = (product: AdminProduct) => product.isArchived ? 2 : product.isActive ? 0 : 1;
  const qualityRank = (product: AdminProduct) => issueIds.has(product.id) ? 0 : 1;
  const hiddenProductCount = (productsQuery.data ?? []).filter(product => !product.isActive && !product.isArchived).length;
  const sortDirection = (asc: AdminProductSort, desc: AdminProductSort): "asc" | "desc" | null => productSort === asc ? "asc" : productSort === desc ? "desc" : null;
  const toggleColumnSort = (asc: AdminProductSort, desc: AdminProductSort) => {
    setProductSort(current => current === asc ? desc : asc);
    setPage(1);
  };
  const visibleProducts = useMemo(() => {
    const normalizedSearch = search.trim().toLocaleLowerCase("bg");
    const filtered = (productsQuery.data ?? []).filter(product => {
      const searchable = `${product.name} ${product.brand ?? ""} ${product.sku ?? ""}`.toLocaleLowerCase("bg");
      const matchesBrand = !brandFilter || product.brand === brandFilter;
      const matchesCategory = !categoryFilter || product.categoryId === Number(categoryFilter) || product.subcategoryIds?.includes(Number(categoryFilter));
      const matchesAvailability = availabilityFilter === "all" || product.availabilityCode === availabilityFilter;
      const matchesPublication = publicationFilter === "all"
        || (publicationFilter === "published" && product.isActive && !product.isArchived)
        || (publicationFilter === "hidden" && !product.isActive && !product.isArchived)
        || (publicationFilter === "archived" && product.isArchived);
      return searchable.includes(normalizedSearch) && matchesBrand && matchesCategory && matchesAvailability && matchesPublication && (!qualityOnly || issueIds.has(product.id));
    });
    return filtered.sort((a, b) => {
      if (productSort === "category-asc") return a.categoryName.localeCompare(b.categoryName, "bg") || a.name.localeCompare(b.name, "bg");
      if (productSort === "category-desc") return b.categoryName.localeCompare(a.categoryName, "bg") || a.name.localeCompare(b.name, "bg");
      if (productSort === "price-asc") return priceValue(a) - priceValue(b) || a.name.localeCompare(b.name, "bg");
      if (productSort === "price-desc") return priceValue(b) - priceValue(a) || a.name.localeCompare(b.name, "bg");
      if (productSort === "availability-asc") return availabilityRank[a.availabilityCode ?? "on_request"] - availabilityRank[b.availabilityCode ?? "on_request"] || a.name.localeCompare(b.name, "bg");
      if (productSort === "availability-desc") return availabilityRank[b.availabilityCode ?? "on_request"] - availabilityRank[a.availabilityCode ?? "on_request"] || a.name.localeCompare(b.name, "bg");
      if (productSort === "publication-asc") return publicationRank(a) - publicationRank(b) || a.name.localeCompare(b.name, "bg");
      if (productSort === "publication-desc") return publicationRank(b) - publicationRank(a) || a.name.localeCompare(b.name, "bg");
      if (productSort === "quality-asc") return qualityRank(a) - qualityRank(b) || a.name.localeCompare(b.name, "bg");
      if (productSort === "quality-desc") return qualityRank(b) - qualityRank(a) || a.name.localeCompare(b.name, "bg");
      if (productSort === "name-asc") return a.name.localeCompare(b.name, "bg");
      if (productSort === "name-desc") return b.name.localeCompare(a.name, "bg");
      if (productSort === "stock-desc") return (b.stockQuantity ?? 0) - (a.stockQuantity ?? 0) || a.name.localeCompare(b.name, "bg");
      if (productSort === "stock-asc") return (a.stockQuantity ?? 0) - (b.stockQuantity ?? 0) || a.name.localeCompare(b.name, "bg");
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
  }, [productsQuery.data, search, brandFilter, categoryFilter, availabilityFilter, publicationFilter, productSort, qualityOnly, issueIds]);
  const pageSize = 50;
  const totalPages = Math.max(1, Math.ceil(visibleProducts.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageProducts = visibleProducts.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  );
  const selectedVisibleCount = visibleProducts.reduce((count, product) => count + (selectedProductIds.has(product.id) ? 1 : 0), 0);
  const allVisibleSelected = visibleProducts.length > 0 && selectedVisibleCount === visibleProducts.length;
  function toggleProductSelection(id: number, checked: boolean) {
    setSelectedProductIds(current => {
      const next = new Set(current);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  }
  function toggleAllVisibleProducts(checked: boolean) {
    setSelectedProductIds(current => {
      const next = new Set(current);
      visibleProducts.forEach(product => checked ? next.add(product.id) : next.delete(product.id));
      return next;
    });
  }
  const saving = createProduct.isPending || updateProduct.isPending || archiveProduct.isPending || setProductsActive.isPending;
  const editingProduct = form.id ? (productsQuery.data ?? []).find(product => product.id === form.id) ?? savedProduct : null;
  const suggestedSlug = form.name.trim() ? latinPathToken(form.name) : "";
  const galleryUrls = textLines(form.galleryText).slice(0, 10);
  const incompleteTechnicalRows = form.technicalRows.some(
    row => Boolean(row.label.trim()) !== Boolean(row.value.trim())
  );
  function update<K extends keyof ProductForm>(key: K, value: ProductForm[K]) {
    setForm(current => ({ ...current, [key]: value }));
    setFormErrors(current => { const next = { ...current }; delete next[key]; delete next.form; return next; });
  }
  function updateTechnicalRow(index: number, key: keyof TechnicalRow, value: string) {
    update("technicalRows", form.technicalRows.map((row, rowIndex) => rowIndex === index ? { ...row, [key]: value } : row));
  }
  function removeGalleryImage(url: string) {
    const nextGallery = galleryUrls.filter(item => item !== url);
    update("galleryText", nextGallery.join("\n"));
    update("imageUrl", nextGallery[0] ?? "");
  }
  function reorderGalleryImage(index: number, targetIndex: number) {
    if (targetIndex < 0 || targetIndex >= galleryUrls.length || index === targetIndex) return;
    const nextGallery = [...galleryUrls];
    const [moved] = nextGallery.splice(index, 1);
    nextGallery.splice(targetIndex, 0, moved);
    setForm(current => ({ ...current, galleryText: nextGallery.join("\n"), imageUrl: nextGallery[0] ?? "" }));
  }
  function handleGalleryDragStart(event: DragEvent<HTMLElement>, index: number) {
    setDraggedGalleryIndex(index);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(index));
  }
  function handleGalleryDrop(event: DragEvent<HTMLElement>, targetIndex: number) {
    event.preventDefault();
    if (event.dataTransfer.files.length) {
      setDraggedGalleryIndex(null);
      return;
    }
    const sourceIndex = draggedGalleryIndex ?? Number(event.dataTransfer.getData("text/plain"));
    if (Number.isInteger(sourceIndex)) reorderGalleryImage(sourceIndex, targetIndex);
    setDraggedGalleryIndex(null);
  }
  async function replaceGalleryImage(event: ChangeEvent<HTMLInputElement>, index: number) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !canWriteProducts || uploadingRef.current) return;
    uploadingRef.current = true;
    setUploadError("");
    setUploadProgress({ current: 1, total: 1 });
    try {
      productImageType(file);
      const image = await uploadImage.mutateAsync({ dataUrl: await readProductImage(file), fileName: file.name.slice(0, 160) });
      if (!image.url) throw new Error("Липсва адрес на качената снимка.");
      setForm(current => {
        const nextGallery = textLines(current.galleryText).slice(0, 10);
        if (index >= nextGallery.length) return current;
        nextGallery[index] = image.url;
        return { ...current, imageUrl: nextGallery[0] ?? "", galleryText: nextGallery.join("\n") };
      });
      toast.success(`Снимка ${index + 1} е заменена. Натиснете „Запази артикула“, за да запишете промяната.`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "неизвестна грешка";
      setUploadError(reason);
      toast.error(reason);
    } finally {
      uploadingRef.current = false;
      setUploadProgress(null);
    }
  }
  function selectCategory(categoryId: number) {
    setCategorySelectionChanged(true);
    setForm(current => ({ ...current, categoryId, subcategoryIds: [] }));
    setFormErrors(current => { const next = { ...current }; delete next.categoryId; delete next.subcategoryIds; return next; });
  }
  function selectSubcategory(depth: number, id: number) {
    setCategorySelectionChanged(true);
    setForm(current => ({ ...current, subcategoryIds: [...current.subcategoryIds.slice(0, depth), ...(id ? [id] : [])] }));
    setFormErrors(current => { const next = { ...current }; delete next.subcategoryIds; return next; });
  }
  function startNewProduct() {
    setProductEditorOpen(true);
    setForm(emptyProductForm(categoryOptions[0]?.id ?? 0));
    setCategorySelectionChanged(false);
    setSavedProduct(null);
    setFormErrors({});
    setUploadError("");
  }
  function closeProductEditor() {
    setProductEditorOpen(false);
    setSavedProduct(null);
    setFormErrors({});
    setUploadError("");
    setUploadProgress(null);
  }
  function edit(product: AdminProduct) {
    setProductEditorOpen(true);
    setCategorySelectionChanged(false);
    setSavedProduct(null);
    setFormErrors({});
    setForm({
      id: product.id,
      categoryId: product.categoryId,
      subcategoryIds: product.subcategoryIds ?? [],
      slug: product.slug,
      slugMode: "custom",
      seoTitle: product.seoTitle,
      seoDescription: product.seoDescription,
      seoKeywords: product.seoKeywords,
      seoRobots: product.seoRobots,
      sku: product.sku ?? "",
      brand: product.brand ?? "",
      name: product.name,
      description: product.description,
      imageUrl: product.image,
      galleryText: product.gallery.join("\n"),
      imageAlt: product.imageAlt,
      priceEur: money(product.price),
      oldPriceEur: money(product.oldPrice),
      discountLabel: product.discount ?? "",
      colorName: product.colorName ?? "",
      colorRgb: product.colorRgb ?? "#d71920",
      variantGroup: product.variantGroup ?? "",
      variantLabel: product.variantLabel ?? "",
      availability: product.availabilityCode ?? "on_request",
      stockQuantity: String(product.stockQuantity ?? 0),
      technicalRows: parseTechnicalRows(product.features),
      isActive: product.isActive,
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canEditProductForm) return;
    if (uploadingRef.current || saving) return;
    setFormErrors({});
    if (!galleryUrls.length) {
      setFormErrors({ gallery: "Добавете поне една снимка на артикула." });
      toast.error("Добавете поне една снимка на артикула.");
      return;
    }
    if (incompleteTechnicalRows) {
      setFormErrors({ features: "Попълнете и параметър, и стойност за всеки технически ред." });
      toast.error("Попълнете и параметър, и стойност за всеки технически ред.");
      return;
    }
    const payload = {
      categoryId: form.categoryId,
      ...(!form.id || categorySelectionChanged ? { subcategoryIds: form.subcategoryIds } : {}),
      slug: form.slug.trim(),
      seoTitle: form.seoTitle.trim() || null,
      seoDescription: form.seoDescription.trim() || null,
      seoKeywords: form.seoKeywords.trim() || null,
      seoRobots: form.seoRobots,
      sku: form.sku.trim() || null,
      brand: form.brand.trim() || null,
      name: form.name.trim(),
      description: form.description.trim(),
      imageUrl: galleryUrls[0] ?? form.imageUrl.trim(),
      gallery: galleryUrls,
      imageAlt: form.imageAlt.trim(),
      priceEur: numericOrNull(form.priceEur),
      oldPriceEur: numericOrNull(form.oldPriceEur),
      discountLabel: form.discountLabel.trim() || null,
      colorName: form.colorName.trim() || null,
      colorRgb: form.colorName.trim() ? form.colorRgb : null,
      variantGroup: form.variantGroup.trim() || null,
      variantLabel: form.variantLabel.trim() || null,
      availability: form.availability,
      stockQuantity: Math.max(0, Number(form.stockQuantity) || 0),
      features: form.technicalRows.filter(row => row.label.trim() && row.value.trim()).map(row => `${row.label.trim()} — ${row.value.trim()}`),
      isActive: form.isActive,
    };
    const parsed = productPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      const errors = productFieldErrors(parsed.error.issues);
      setFormErrors(errors);
      toast.error(Object.values(errors)[0]);
      return;
    }
    if (!categoryOptions.some(category => category.id === parsed.data.categoryId)) {
      setFormErrors({ categoryId: "Изберете валидна категория на артикула." });
      return;
    }
    if (form.id) updateProduct.mutate({ id: form.id, product: parsed.data });
    else createProduct.mutate(parsed.data);
  }
  async function uploadImageFiles(files: File[]) {
    if (!files.length || !canWriteProducts || uploadingRef.current) return;
    if (files.length > 10) {
      toast.error("Можете да качите най-много 10 снимки наведнъж.");
      return;
    }
    uploadingRef.current = true;
    setUploadError("");
    setUploadProgress({ current: 0, total: files.length });
    try {
      const count = await uploadProductImagesSequentially(files, galleryUrls.length,
        input => uploadImage.mutateAsync(input),
        (image, file) => setForm(current => {
          const gallery = Array.from(new Set([...textLines(current.galleryText), image.url])).slice(0, 10);
          return { ...current, imageUrl: gallery[0], galleryText: gallery.join("\n"), imageAlt: current.imageAlt.trim() || current.name.trim() || file.name.replace(/\.[^.]+$/, "") || "Продукт ЖОАН" };
        }),
        (current, total) => setUploadProgress({ current, total }),
      );
      setFormErrors(current => { const next = { ...current }; delete next.gallery; return next; });
      toast.success(`${count} ${count === 1 ? "снимка е качена" : "снимки са качени"}.`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "неизвестна грешка";
      setUploadError(reason);
      toast.error(reason);
    } finally {
      uploadingRef.current = false;
      setUploadProgress(null);
    }
  }
  async function handleImageUpload(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    await uploadImageFiles(files);
  }
  async function handleImageDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    event.currentTarget.classList.remove("is-drag-over");
    await uploadImageFiles(Array.from(event.dataTransfer.files ?? []));
  }
  return (
    <section className="admin-workspace">
      <ShellHeading
        section="АРТИКУЛИ"
        title="Каталог и качество"
        text="Поддържайте продуктова информация, визуални материали, цени, SEO и публикуване с контроли за качеството на записа."
        action={
          canWriteProducts ? (
            <button
              type="button"
              className="admin-primary"
              disabled={Boolean(uploadProgress) || saving}
              onClick={startNewProduct}
            >
              <Plus size={17} /> Нов артикул
            </button>
          ) : (
            <ReadOnlyBadge />
          )
        }
      />
      {productEditorOpen && <section className="admin-edit-panel admin-product-editor-panel">
        <div className="admin-panel-head">
          <div>
            <p className="admin-kicker">
              {form.id ? "РЕДАКЦИЯ НА ЗАПИС" : "НОВ ЗАПИС"}
            </p>
            <h2>{form.id ? form.name || "Артикул" : "Нов артикул"}</h2>
          </div>
          <div className="admin-product-editor-head-actions">
          {form.id && (
            <div className="admin-product-actions">
            {canWriteProducts && <button type="button" className="admin-product-remove" disabled={Boolean(uploadProgress) || saving} onClick={() => requestArchive({ id: form.id!, name: editingProduct?.name ?? form.name, sku: editingProduct?.sku ?? form.sku }, true)}><Trash2 size={15} /> Премахни артикула</button>}
            <button
              type="button"
              className="admin-text-action"
              disabled={Boolean(uploadProgress) || saving}
              onClick={closeProductEditor}
            >
              <X size={15} /> Откажи редакцията
            </button>
            </div>
          )}
          <button type="button" className="admin-product-editor-close" onClick={closeProductEditor} disabled={Boolean(uploadProgress) || saving} aria-label="Затвори прозореца за продукт" title="Затвори"><X size={21} /></button>
          </div>
        </div>
        <form className="admin-form" onSubmit={submit} noValidate>
          {savedProduct && <div className="admin-product-saved" role="status">
            <CheckCircle2 size={21} aria-hidden="true" />
            <div><b>{savedProduct.isActive ? "Артикулът е публикуван" : "Артикулът е записан като непубликуван"}</b><p>{savedProduct.name}{savedProduct.sku ? ` · Код: ${savedProduct.sku}` : ""} · № {savedProduct.id}</p>{!savedProduct.isActive && <small>За да се показва на клиентите, включете „Публикуван в публичния каталог“ и запазете.</small>}</div>
            {savedProduct.isActive && <Link href={`/product/${savedProduct.slug}`} className="admin-secondary" target="_blank" rel="noreferrer">Отвори в сайта <ArrowUpRight size={16} /></Link>}
          </div>}
          <fieldset disabled={!canWriteProducts}>
          <div className="admin-form-grid">
            <label>
              Име
              <input
                required
                value={form.name}
                onChange={event => {
                  update("name", event.target.value);
                  if (!form.id && form.slugMode === "automatic")
                    update(
                      "slug",
                      event.target.value.trim()
                        ? latinPathToken(event.target.value)
                        : ""
                    );
                }}
              />
            </label>
            <label>
              Категория
              <select
                required
                aria-label="Категория"
                value={form.categoryId}
                disabled={!categoryOptions.length}
                onChange={event => selectCategory(Number(event.target.value))}
              >
                {!categoryOptions.length && <option value={0}>{categoriesQuery.isError ? "Категориите не се заредиха" : "Зареждане на категориите…"}</option>}
                {categoryOptions.map(category => (
                  <option key={category.id} value={category.id}>
                    {category.label}
                  </option>
                ))}
              </select>
            </label>
            {subcategoryLevels.map((options, depth) => <label key={`product-subcategory-${depth}`}>
              {depth === 0 ? "Подкатегория" : `Подкатегория ${depth + 1}`}
              <select aria-label={depth === 0 ? "Подкатегория" : `Подкатегория ${depth + 1}`} value={form.subcategoryIds[depth] ?? 0} onChange={event => selectSubcategory(depth, Number(event.target.value))}>
                <option value={0}>{depth === 0 ? "Без подкатегория — само главната категория" : "Без по-тясна подкатегория"}</option>
                {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>)}
            {categoriesQuery.isError && <div className="admin-form-error" role="alert">Не успяхме да заредим категориите. Въведените данни са запазени. <button type="button" className="admin-secondary" onClick={() => categoriesQuery.refetch()}>Опитай отново</button></div>}
            <label>
              Марка
              <input
                value={form.brand}
                onChange={event => update("brand", event.target.value)}
              />
            </label>
            <label>
              Вътрешен код
              <input
                value={form.sku}
                onChange={event => update("sku", event.target.value)}
              />
            </label>
            <label>
              Наличност <small>ERP готово поле</small>
              <select
                value={form.availability}
                onChange={event =>
                  update("availability", event.target.value as Availability)
                }
              >
                {(Object.keys(availabilityLabels) as Availability[]).map(
                  availability => (
                    <option key={availability} value={availability}>
                      {availabilityLabels[availability]}
                    </option>
                  )
                )}
              </select>
            </label>
            <label>
              Количество <small>временно до ERP връзката</small>
              <input
                type="number"
                min="0"
                value={form.stockQuantity}
                onChange={event => update("stockQuantity", event.target.value)}
              />
            </label>
            <label>
              Цена EUR
              <input
                type="number"
                min="0"
                step="0.01"
                value={form.priceEur}
                onChange={event => update("priceEur", event.target.value)}
              />
            </label>
            <label>
              Стара цена EUR
              <input
                type="number"
                min="0"
                step="0.01"
                value={form.oldPriceEur}
                onChange={event => update("oldPriceEur", event.target.value)}
              />
            </label>
            <label>
              Промо етикет
              <input
                placeholder="напр. -12%"
                value={form.discountLabel}
                onChange={event => update("discountLabel", event.target.value)}
              />
            </label>
            {isPaintProduct && <div className="admin-color-editor" role="group" aria-label="Цвят на боята">
              <label>
                Име на цвета <small>напр. Бяла, Дъб, Мед</small>
                <input
                  value={form.colorName}
                  placeholder="Въведете име на цвета"
                  maxLength={120}
                  onChange={event => update("colorName", event.target.value)}
                />
              </label>
              <label>
                Точен цвят
                <span className="admin-color-input-row">
                  <input
                    type="color"
                    aria-label="Изберете RGB цвят"
                    value={form.colorRgb}
                    onChange={event => update("colorRgb", event.target.value)}
                  />
                  <input
                    value={form.colorRgb}
                    pattern="#[0-9A-Fa-f]{6}"
                    maxLength={7}
                    aria-label="HEX код на цвета"
                    onChange={event => update("colorRgb", event.target.value.toUpperCase())}
                  />
                </span>
              </label>
              <p className="admin-form-hint">Тези данни се използват за групиране на цветовите варианти и за кръгчето в публичния каталог.</p>
            </div>}
            <div className="admin-color-editor" role="group" aria-label="Размер на артикула">
              <label>
                Група размери <small>еднаква за всички размери на модела</small>
                <input
                  value={form.variantGroup}
                  placeholder="напр. stenso-obuvka-strong-winters3-6039"
                  maxLength={160}
                  aria-invalid={Boolean(formErrors.variantGroup)}
                  onChange={event => update("variantGroup", event.target.value.toLowerCase())}
                />
              </label>
              <label>
                Размер <small>напр. 42, M, 2XL</small>
                <input
                  value={form.variantLabel}
                  placeholder="напр. 42"
                  maxLength={48}
                  aria-invalid={Boolean(formErrors.variantLabel)}
                  onChange={event => update("variantLabel", event.target.value)}
                />
              </label>
              <p className="admin-form-hint">Продуктите с една и съща група се показват като една карта в каталога, с избор на размер на страницата на продукта.</p>
            </div>
          </div>
          <section
            className="admin-seo-panel"
            aria-labelledby="admin-product-seo-title"
          >
            <div>
              <p className="admin-kicker">SEO КОНТРОЛ</p>
              <h3 id="admin-product-seo-title">Публичен адрес и търсачки</h3>
              <p>
                Canonical адресът се създава при нов продукт и остава постоянен
                след публикуване.
              </p>
            </div>
            {form.id ? (
              <p className="admin-seo-note">
                Адресът е заключен за запазване на външни връзки и натрупан SEO
                сигнал.
              </p>
            ) : (
              <div
                className="admin-seo-choices"
                role="radiogroup"
                aria-label="Начин за създаване на product slug"
              >
                <label>
                  <input
                    type="radio"
                    name="slug-mode"
                    checked={form.slugMode === "automatic"}
                    onChange={() => {
                      update("slugMode", "automatic");
                      if (suggestedSlug) update("slug", suggestedSlug);
                    }}
                  />{" "}
                  Автоматично от името
                </label>
                <label>
                  <input
                    type="radio"
                    name="slug-mode"
                    checked={form.slugMode === "custom"}
                    onChange={() => update("slugMode", "custom")}
                  />{" "}
                  Избирам собствен slug
                </label>
              </div>
            )}
            <div className="admin-seo-slug-row">
              <label>
                Canonical product slug
                <input
                  required
                  pattern="[a-z0-9-]+"
                  value={form.slug}
                  readOnly={Boolean(form.id) || form.slugMode === "automatic"}
                  onChange={event =>
                    update("slug", event.target.value.toLowerCase())
                  }
                  aria-describedby="product-slug-help"
                />
              </label>
              {!form.id && (
                <button
                  type="button"
                  className="admin-secondary"
                  disabled={!suggestedSlug}
                  onClick={() => {
                    update("slugMode", "automatic");
                    update("slug", suggestedSlug);
                  }}
                >
                  Използвай предложение
                </button>
              )}
            </div>
            <small id="product-slug-help">
              Публичен адрес: <b>/product/{form.slug || "example-product"}</b>.
              Допускат се само малки латински букви, цифри и тирета.
            </small>
            <div className="admin-form-grid">
              <label>
                SEO заглавие <small>{form.seoTitle.length}/70</small>
                <input
                  maxLength={70}
                  placeholder={`${form.name || "Име на продукта"} | ЖОАН`}
                  value={form.seoTitle}
                  onChange={event => update("seoTitle", event.target.value)}
                />
              </label>
              <label>
                SEO описание <small>{form.seoDescription.length}/200</small>
                <textarea
                  maxLength={200}
                  placeholder="Кратко полезно описание за резултатите в търсачките."
                  value={form.seoDescription}
                  onChange={event =>
                    update("seoDescription", event.target.value)
                  }
                />
              </label>
              <label>
                Ключови думи <small>по избор · до 255 знака</small>
                <input
                  maxLength={255}
                  placeholder="напр. категория, марка, материал"
                  value={form.seoKeywords}
                  onChange={event => update("seoKeywords", event.target.value)}
                />
              </label>
              <label>
                Индексиране
                <select
                  value={form.seoRobots}
                  onChange={event =>
                    update(
                      "seoRobots",
                      event.target.value as ProductForm["seoRobots"]
                    )
                  }
                >
                  <option value="index,follow">Индексируем продукт</option>
                  <option value="noindex,follow">Скрит от търсачки</option>
                </select>
              </label>
            </div>
          </section>
          <section className="admin-product-section" aria-labelledby="product-content-title">
            <div className="admin-product-section-heading">
              <div><p className="admin-kicker">СЪДЪРЖАНИЕ</p><h3 id="product-content-title">Описание и технически данни</h3></div>
              <small>Видими за клиентите в продуктовата страница.</small>
            </div>
            <label>
              Описание
              <textarea ref={descriptionRef} required minLength={10} rows={7} aria-label="Описание" aria-invalid={Boolean(formErrors.description)} aria-describedby="product-description-help product-description-error" value={form.description} onChange={event => update("description", event.target.value)} placeholder="Опишете продукта с кратки, ясни изречения (поне 10 знака)." />
              <small id="product-description-help">Минимум 10 знака · въведени {form.description.trim().length}</small>
              {formErrors.description && <span id="product-description-error" className="admin-form-error" role="alert">{formErrors.description}</span>}
            </label>
            <div className="admin-technical-editor">
              <div className="admin-technical-heading">
                <div><b>Технически данни</b><small>Например: Височина · 190 см</small></div>
                <button type="button" className="admin-secondary" onClick={() => update("technicalRows", [...form.technicalRows, { label: "", value: "" }])}><Plus size={15} /> Добави ред</button>
              </div>
              <div className="admin-technical-table" role="table" aria-label="Технически данни">
                <div className="admin-technical-table-head" role="row"><span>Параметър</span><span>Стойност</span><span aria-hidden="true" /></div>
                {form.technicalRows.map((row, index) => (
                  <div className="admin-technical-row" role="row" key={`technical-row-${index}`}>
                    <input aria-label={`Параметър ${index + 1}`} placeholder="Височина" value={row.label} onChange={event => updateTechnicalRow(index, "label", event.target.value)} />
                    <input aria-label={`Стойност ${index + 1}`} placeholder="190 см" value={row.value} onChange={event => updateTechnicalRow(index, "value", event.target.value)} />
                    <button type="button" className="admin-icon-action" aria-label={`Премахни ред ${index + 1}`} disabled={form.technicalRows.length === 1} onClick={() => update("technicalRows", form.technicalRows.filter((_, rowIndex) => rowIndex !== index))}><Trash2 size={15} /></button>
                  </div>
                ))}
              </div>
            </div>
          </section>
          <section className="admin-product-section" aria-labelledby="product-images-title">
            <div className="admin-product-section-heading">
              <div><p className="admin-kicker">МЕДИЯ</p><h3 id="product-images-title">Снимки на артикула</h3></div>
              <small>{galleryUrls.length}/10 снимки · първата е основна</small>
            </div>
            <div
              className="admin-upload-row admin-upload-row-large"
              onDragOver={event => { event.preventDefault(); event.currentTarget.classList.add("is-drag-over"); }}
              onDragLeave={event => event.currentTarget.classList.remove("is-drag-over")}
              onDrop={handleImageDrop}
            >
              <input ref={fileInputRef} type="file" className="admin-product-file-input" multiple accept="image/jpeg,image/png,image/webp" onChange={handleImageUpload} disabled={!canWriteProducts || Boolean(uploadProgress) || saving || galleryUrls.length >= 10} aria-label="Избор на продуктови снимки" />
              <button type="button" className="admin-upload admin-upload-large admin-product-upload-button" onClick={() => fileInputRef.current?.click()} disabled={!canWriteProducts || Boolean(uploadProgress) || saving || galleryUrls.length >= 10}>
                <ImagePlus size={20} />
                <span>{uploadProgress ? `Качване ${uploadProgress.current}/${uploadProgress.total}…` : "Избери до 10 снимки"}<small>JPG, PNG или WEBP · до 10 MB всяка</small></span>
              </button>
              <p>Качете до 10 снимки или ги провлачете тук. Провлачете картите, за да промените реда; първата е основна.</p>
            </div>
            {uploadProgress && <p className="admin-upload-progress" role="status">Качване на снимка {uploadProgress.current} от {uploadProgress.total}. Изчакайте преди запазване.</p>}
            {uploadError && <p className="admin-form-error" role="alert">{uploadError}</p>}
            {galleryUrls.length ? (
              <div className="admin-gallery-preview">
                {galleryUrls.map((url, index) => (
                  <figure
                    key={`${url}-${index}`}
                    className={`${index === 0 ? "is-primary" : ""}${draggedGalleryIndex === index ? " is-dragging" : ""}`}
                    draggable={!Boolean(uploadProgress) && !saving}
                    onDragStart={event => handleGalleryDragStart(event, index)}
                    onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; }}
                    onDrop={event => handleGalleryDrop(event, index)}
                    onDragEnd={() => setDraggedGalleryIndex(null)}
                  >
                    <img src={url} alt={form.imageAlt || `Снимка ${index + 1}`} />
                    <input
                      ref={element => { replaceInputRefs.current[index] = element; }}
                      type="file"
                      className="admin-product-file-input"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={event => replaceGalleryImage(event, index)}
                      disabled={!canWriteProducts || Boolean(uploadProgress) || saving}
                      aria-label={`Смени снимка ${index + 1}`}
                    />
                    <figcaption>
                      <strong>{index === 0 ? "Основна снимка" : `Снимка ${index + 1}`}</strong>
                      <div className="admin-gallery-actions">
                        {index !== 0 && <button type="button" disabled={Boolean(uploadProgress) || saving} onClick={() => reorderGalleryImage(index, 0)}>Основна</button>}
                        {index > 0 && <button type="button" disabled={Boolean(uploadProgress) || saving} onClick={() => reorderGalleryImage(index, index - 1)} aria-label={`Премести снимка ${index + 1} нагоре`}>←</button>}
                        {index < galleryUrls.length - 1 && <button type="button" disabled={Boolean(uploadProgress) || saving} onClick={() => reorderGalleryImage(index, index + 1)} aria-label={`Премести снимка ${index + 1} надолу`}>→</button>}
                        <button type="button" disabled={Boolean(uploadProgress) || saving} onClick={() => replaceInputRefs.current[index]?.click()}>Смени</button>
                        <button type="button" disabled={Boolean(uploadProgress) || saving} onClick={() => removeGalleryImage(url)}>Премахни</button>
                      </div>
                    </figcaption>
                  </figure>
                ))}
              </div>
            ) : <button type="button" className="admin-gallery-empty admin-gallery-empty-button" onClick={() => fileInputRef.current?.click()} disabled={!canWriteProducts || Boolean(uploadProgress) || saving}><ImagePlus size={24} /><span>Още няма добавени снимки. Натиснете тук, за да изберете снимки.</span></button>}
            <div className="admin-form-grid admin-media-meta">
              <label>
                Alt текст на снимките
                <input required value={form.imageAlt} onChange={event => update("imageAlt", event.target.value)} placeholder="Например: Косачка TIMMER 450 мм" />
              </label>
              <label>
                Ръчно добавяне на URL <small>по избор</small>
                <textarea rows={3} disabled={Boolean(uploadProgress) || saving} value={form.galleryText} onChange={event => { const urls = textLines(event.target.value).slice(0, 10); update("galleryText", urls.join("\n")); update("imageUrl", urls[0] ?? ""); }} placeholder="Използвайте само ако вече имате managed URL-и, по един на ред." />
              </label>
            </div>
          </section>
          <label className="admin-checkbox">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={event => update("isActive", event.target.checked)}
            />{" "}
            Публикуван в публичния каталог
          </label>
          <div className="admin-form-actions">
            {canWriteProducts && <button type="submit" className="admin-primary" disabled={saving || Boolean(uploadProgress) || !canEditProductForm}>
              {saving ? (
                <Loader2 size={17} className="animate-spin" />
              ) : (
                <Save size={17} />
              )}{" "}
              {saving ? "Записване..." : "Запази артикула"}
            </button>}
            {!canWriteProducts && <ReadOnlyBadge text="Само преглед · редакцията е недостъпна" />}
            {Object.keys(formErrors).length > 0 && (
              <div className="admin-form-error admin-product-validation" role="alert">
                <b>Проверете данните преди запис:</b>
                {Object.values(formErrors).map(message => <p key={message}>{message}</p>)}
              </div>
            )}
          </div>
          </fieldset>
        </form>
      </section>}
      <section className="admin-panel">
        <div className="admin-panel-head admin-panel-head-controls">
          {/* Visually repeated the page title and took a whole column from the filters; kept for screen readers. */}
          <h2 className="sr-only">Артикули и контрол на качеството</h2>
          <div className="admin-table-controls">
            <label className="admin-search">
              Търсене
              <input
                value={search}
                onChange={event => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
                placeholder="име, марка, код"
              />
            </label>
            <label>
              Доставчик / марка
              <select value={brandFilter} onChange={event => { setBrandFilter(event.target.value); setPage(1); }}>
                <option value="">Всички доставчици и марки</option>
                {brandOptions.map(brand => <option key={brand} value={brand}>{brand}</option>)}
              </select>
            </label>
            <label>
              Категория
              <select value={categoryFilter} onChange={event => { setCategoryFilter(event.target.value); setPage(1); }}>
                <option value="">Всички категории</option>
                {flatCategoryOptions.map(category => <option key={category.id} value={category.id}>{`${"— ".repeat(category.depth)}${category.label}`}</option>)}
              </select>
            </label>
            <label>
              Наличност
              <select value={availabilityFilter} onChange={event => { setAvailabilityFilter(event.target.value as "all" | Availability); setPage(1); }}>
                <option value="all">Всички статуси</option>
                <option value="in_stock">Само на склад</option>
                <option value="on_request">Само по запитване</option>
                <option value="out_of_stock">Само изчерпани</option>
              </select>
            </label>
            <label>
              В сайта
              <select value={publicationFilter} onChange={event => {
                const next = event.target.value as "all" | "published" | "hidden" | "archived";
                setPublicationFilter(next);
                if (next === "archived" && !showArchived) setShowArchived(true);
                setPage(1);
              }}>
                <option value="all">Всички статуси</option>
                <option value="published">Само публикувани</option>
                <option value="hidden">Само скрити ({hiddenProductCount.toLocaleString("bg-BG")})</option>
                <option value="archived">Само премахнати</option>
              </select>
            </label>
            <label>
              Сортиране
              <select value={productSort} onChange={event => { setProductSort(event.target.value as AdminProductSort); setPage(1); }}>
                <option value="updated-desc">Последно променени</option>
                <option value="name-asc">Име: А–Я</option>
                <option value="name-desc">Име: Я–А</option>
                <option value="stock-desc">Наличност: първо най-много</option>
                <option value="stock-asc">Наличност: първо най-малко</option>
              </select>
            </label>
            <button
              type="button"
              className={`admin-filter-button ${qualityOnly ? "is-active" : ""}`}
              onClick={() => {
                setQualityOnly(value => !value);
                setPage(1);
              }}
            >
              <Filter size={15} /> Нужда от проверка (
              {operations.data?.qualityQueue.length ?? 0})
            </button>
            <label className="admin-checkbox"><input type="checkbox" checked={showArchived} disabled={saving} onChange={event => { setShowArchived(event.target.checked); setPage(1); }} /> Покажи премахнатите</label>
            {canWriteProducts && <div className="admin-bulk-actions" aria-label="Масови действия за видимост">
              <span className="admin-count">Избрани: {selectedVisibleCount}</span>
              <button type="button" className="admin-secondary" disabled={!selectedVisibleCount || saving} onClick={() => setBulkVisibilityTarget(true)}>Покажи в сайта</button>
              <button type="button" className="admin-secondary" disabled={!selectedVisibleCount || saving} onClick={() => setBulkVisibilityTarget(false)}>Скрий от сайта</button>
            </div>}
          </div>
        </div>
        {productsQuery.isLoading ? (
          <LoadingState />
        ) : (
          <>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th><input type="checkbox" checked={allVisibleSelected} disabled={!canWriteProducts} onChange={event => toggleAllVisibleProducts(event.target.checked)} aria-label="Маркирай всички филтрирани артикули" /></th>
                    <th>Артикул</th>
                    <th><SortableHeader label="Категория" active={sortDirection("category-asc", "category-desc")} onClick={() => toggleColumnSort("category-asc", "category-desc")} /></th>
                    <th><SortableHeader label="Цена" active={sortDirection("price-asc", "price-desc")} onClick={() => toggleColumnSort("price-asc", "price-desc")} /></th>
                    <th><SortableHeader label="Наличност" active={sortDirection("availability-asc", "availability-desc")} onClick={() => toggleColumnSort("availability-asc", "availability-desc")} /></th>
                    <th><SortableHeader label="В сайта" active={sortDirection("publication-asc", "publication-desc")} onClick={() => toggleColumnSort("publication-asc", "publication-desc")} /></th>
                    <th><SortableHeader label="Качество" active={sortDirection("quality-asc", "quality-desc")} onClick={() => toggleColumnSort("quality-asc", "quality-desc")} /></th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {pageProducts.map(product => (
                    <tr key={product.id}>
                      <td><input type="checkbox" checked={selectedProductIds.has(product.id)} disabled={!canWriteProducts} onChange={event => toggleProductSelection(product.id, event.target.checked)} aria-label={`Маркирай ${product.name}`} /></td>
                      <td>
                        <div className="admin-product-cell">
                          <img src={product.image} alt="" />
                          <span>
                            <b>{product.name}</b>
                            {product.isArchived && <small className="admin-product-archived-label">Премахнат от сайта</small>}
                            <small>
                              {product.brand ?? "Без марка"}
                              {product.sku ? ` · ${product.sku}` : ""}
                            </small>
                          </span>
                        </div>
                      </td>
                      <td>{product.categoryName}</td>
                      <td>{product.price ?? "Запитване"}</td>
                      <td className="admin-product-availability">
                        <span
                          className={`admin-status availability-${product.availabilityCode}`}
                        >
                          {product.availability} · {product.stockQuantity ?? 0}
                        </span>
                      </td>
                      <td className="admin-product-publication">
                        {(() => {
                          const publication = publicationStatus(product);
                          return <span className={`admin-publication-status ${publication.className}`} title={publication.label}>
                            <span className="admin-publication-dot" aria-hidden="true" />
                            {publication.label}
                          </span>;
                        })()}
                      </td>
                      <td className="admin-product-quality">
                        {issueIds.has(product.id) ? (
                          <span className="admin-quality-flag">
                            <AlertTriangle size={13} /> Проверка
                          </span>
                        ) : (
                          <span className="admin-quality-good">
                            <CheckCircle2 size={13} /> Готов
                          </span>
                        )}
                      </td>
                      <td>
                        {canWriteProducts ? (
                          <div className="admin-product-actions">
                          {product.isArchived ? <button type="button" className="admin-text-action" disabled={saving || Boolean(uploadProgress)} onClick={() => requestArchive(product, false)}><History size={15} /> Възстанови</button> : <>
                          <button
                            type="button"
                            className="admin-text-action"
                            disabled={saving || Boolean(uploadProgress)}
                            onClick={() => edit(product)}
                          >
                            Редакция <ArrowUpRight size={15} />
                          </button>
                          <button type="button" className="admin-product-remove" disabled={saving || Boolean(uploadProgress)} onClick={() => requestArchive(product, true)} aria-label={`Премахни ${product.name}`}><Trash2 size={15} /> Премахни</button>
                          </>}
                          </div>
                        ) : (
                          <ReadOnlyBadge />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!visibleProducts.length && (
                <EmptyState
                  icon={Boxes}
                  title="Няма намерени артикули."
                  text="Променете търсенето или филтрите за контрол."
                />
              )}
            </div>
            {visibleProducts.length > pageSize && (
              <nav
                className="catalogue-pagination"
                aria-label="Страници с администраторски артикули"
              >
                <button
                  type="button"
                  disabled={currentPage === 1}
                  onClick={() => setPage(value => Math.max(1, value - 1))}
                >
                  Предишна
                </button>
                <span>
                  Страница <b>{currentPage}</b> от {totalPages} ·{" "}
                  {visibleProducts.length} записа
                </span>
                <button
                  type="button"
                  disabled={currentPage === totalPages}
                  onClick={() =>
                    setPage(value => Math.min(totalPages, value + 1))
                  }
                >
                  Следваща
                </button>
              </nav>
            )}
          </>
        )}
      </section>
      <AlertDialog open={bulkVisibilityTarget !== null} onOpenChange={open => { if (!open && !setProductsActive.isPending) setBulkVisibilityTarget(null); }}>
        <AlertDialogContent className="admin-product-confirmation">
          <AlertDialogHeader>
            <AlertDialogTitle>{bulkVisibilityTarget ? "Показване на избраните артикули" : "Скриване на избраните артикули"}</AlertDialogTitle>
            <AlertDialogDescription>
              {bulkVisibilityTarget ? `Ще бъдат показани ${selectedVisibleCount} избрани артикула в сайта.` : `Ще бъдат скрити ${selectedVisibleCount} избрани артикула от сайта.`} Страниците, снимките, SKU, цените и наличностите ще бъдат запазени. Действието може да бъде отменено по-късно.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={setProductsActive.isPending}>Отказ</AlertDialogCancel>
            <AlertDialogAction disabled={setProductsActive.isPending} onClick={() => setProductsActive.mutate({ ids: Array.from(selectedProductIds), isActive: bulkVisibilityTarget ?? false })}>
              {setProductsActive.isPending ? "Записване…" : bulkVisibilityTarget ? "Покажи в сайта" : "Скрий от сайта"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={Boolean(archiveTarget)} onOpenChange={open => { if (!open && !archiveProduct.isPending) setArchiveTarget(null); }}>
        <AlertDialogContent className="admin-product-confirmation">
          <AlertDialogHeader>
            <AlertDialogTitle>{archiveTarget?.archived ? "Премахване на артикул" : "Възстановяване на артикул"}</AlertDialogTitle>
            <AlertDialogDescription asChild><div>
              <p><strong>{archiveTarget?.name}</strong>{archiveTarget?.sku ? ` · Код: ${archiveTarget.sku}` : ""} · № {archiveTarget?.id}</p>
              <p>{archiveTarget?.archived ? "Артикулът ще бъде скрит от сайта и преместен при премахнатите. Снимките, данните и историята на поръчките се запазват. Можете да го възстановите по-късно." : "Артикулът ще бъде върнат в списъка като непубликуван. След това можете да го редактирате и публикувате отново."}</p>
            </div></AlertDialogDescription>
          </AlertDialogHeader>
          {archiveError && <p role="alert" className="admin-form-error">{archiveError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={archiveProduct.isPending}>Отказ</AlertDialogCancel>
            <AlertDialogAction disabled={archiveProduct.isPending || !canWriteProducts} onClick={event => { event.preventDefault(); if (archiveTarget && !archiveProduct.isPending) archiveProduct.mutate({ id: archiveTarget.id, archived: archiveTarget.archived }); }}>
              {archiveProduct.isPending ? "Обработване…" : archiveTarget?.archived ? "Да, премахни" : "Да, възстанови"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function AdminInventory({ permissions }: AdminPageProps) {
  const utils = trpc.useUtils();
  const canReadInventory = can(permissions, "inventory.read");
  const canEditInventoryPermission = can(permissions, "inventory.write");
  const [emergencyMode, setEmergencyMode] = useState(false);
  const canWriteInventory = canEditInventoryPermission && emergencyMode;
  const operations = trpc.admin.operations.useQuery(undefined, { enabled: canReadInventory });
  const [inventorySearchInput, setInventorySearchInput] = useState("");
  const [inventorySearch, setInventorySearch] = useState("");
  const [inventoryCategory, setInventoryCategory] = useState("");
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const inventory = trpc.admin.inventory.useQuery({ query: inventorySearch || undefined, categoryId: inventoryCategory ? Number(inventoryCategory) : undefined }, { enabled: canReadInventory });
  const [stockDrafts, setStockDrafts] = useState<Record<number, string>>({});
  const [stockConfirmOpen, setStockConfirmOpen] = useState(false);
  const [stockSaveError, setStockSaveError] = useState("");
  const saveStock = trpc.admin.saveStockChanges.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.admin.operations.invalidate(),
        utils.admin.inventory.invalidate(),
        utils.admin.products.invalidate(),
        utils.admin.summary.invalidate(),
        utils.catalogue.list.invalidate(),
      ]);
      setStockConfirmOpen(false);
      setStockSaveError("");
      toast("Промените в наличностите са записани.");
    },
    onError: error => setStockSaveError(error.message || "Промените не бяха записани."),
  });
  useEffect(() => {
    if (!inventory.data) return;
    setStockDrafts(Object.fromEntries(inventory.data.products.map(product => [product.id, String(product.stockQuantity ?? 0)])));
  }, [inventory.data]);
  useEffect(() => {
    const timer = window.setTimeout(() => setInventorySearch(inventorySearchInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [inventorySearchInput]);
  const stockChanges = inventory.data?.products.flatMap(product => {
    const value = stockDrafts[product.id] ?? String(product.stockQuantity ?? 0);
    const next = Number(value);
    return /^\d+$/.test(value) && Number.isSafeInteger(next) && next >= 0 && next <= 999999 && next !== (product.stockQuantity ?? 0)
      ? [{ id: product.id, name: product.name, oldQuantity: product.stockQuantity ?? 0, newQuantity: next }]
      : [];
  }) ?? [];
  const hasInvalidStockDraft = inventory.data?.products.some(product => {
    const value = stockDrafts[product.id] ?? String(product.stockQuantity ?? 0);
    return !/^\d+$/.test(value) || Number(value) > 999999;
  }) ?? false;
  if (operations.isLoading || inventory.isLoading) return <LoadingState />;
  if (!operations.data || !inventory.data) return <ErrorState />;
  return (
    <section className="admin-workspace">
      <ShellHeading
        section="НАЛИЧНОСТИ"
        title="Контрол на складови записи"
        text="Работна зона за бърза корекция на количества и преглед на артикули, които изискват внимание."
        action={!canEditInventoryPermission ? <ReadOnlyBadge /> : undefined}
      />
      {canEditInventoryPermission && (
        <section className={`admin-emergency${emergencyMode ? " is-on" : ""}`} role="note">
          <div>
            <b>{emergencyMode ? "Авариен режим: ръчното редактиране е включено" : "Наличностите се обновяват от Zeron"}</b>
            <p>{emergencyMode ? "Ръчните промени ще бъдат презаписани при следващата синхронизация със Zeron. Използвайте само при спешност и отразете същата промяна в Zeron." : "Ръчното редактиране е заключено, за да не се разминават количествата със Zeron."}</p>
          </div>
          <button type="button" className="admin-secondary" onClick={() => { if (emergencyMode) { if (stockChanges.length && !window.confirm("Имате незаписани промени. Да ги отхвърля ли?")) return; setEmergencyMode(false); } else if (window.confirm("Да включа ли авариен режим за ръчно редактиране на наличности? Количествата са по Zeron.")) setEmergencyMode(true); }}>{emergencyMode ? "Изключи авариен режим" : "Авариен режим"}</button>
        </section>
      )}
      <section className="admin-inventory-summary">
        <div>
          <span>КОНТРОЛНА ЗОНА</span>
          <b>{operations.data.metrics.stockAttention}</b>
          <p>активни артикула с количество до 2</p>
        </div>
        <div>
          <span>НАЛИЧНИ НА СКЛАД</span>
          <b>
            {operations.data.metrics.activeProducts -
              operations.data.metrics.stockAttention}
          </b>
          <p>извън текущата контролна зона</p>
        </div>
        <div>
          <span>РАБОТНО ПРАВИЛО</span>
          <p>Всяка промяна се записва с администратор и час на операцията.</p>
        </div>
      </section>
      <section className="admin-panel">
        <div className="admin-panel-head">
          <div>
            <p className="admin-kicker">ИНВЕНТАРНА ОПАШКА</p>
            <h2>Артикули за преглед и редакция</h2>
            <p className="admin-panel-caption">Въведете крайната наличност директно. Можете да промените няколко артикула и да ги запишете наведнъж.</p>
            <div className="admin-inventory-filters">
              <label>Търсене по име или код<input type="search" value={inventorySearchInput} onChange={event => { if (stockChanges.length && !window.confirm("Имате незаписани промени в наличностите. Ако смените търсенето, те ще бъдат загубени. Да продължа ли?")) return; setInventorySearchInput(event.target.value); }} placeholder="Например: бормашина или SKU-123" /></label>
              <label>Категория<select value={inventoryCategory} onChange={event => { if (stockChanges.length && !window.confirm("Имате незаписани промени в наличностите. Ако смените категорията, те ще бъдат загубени. Да продължа ли?")) return; setInventoryCategory(event.target.value); }}><option value="">Всички категории</option>{inventory.data.categories.map(category => <option key={category.id} value={category.id}>{category.label}</option>)}</select></label>
              <label className="admin-inline-check"><input type="checkbox" checked={lowStockOnly} onChange={event => setLowStockOnly(event.target.checked)} /> Само с наличност до 2</label>
            </div>
          </div>
          <div className="admin-inventory-actions">
            <span className="admin-count">{inventory.data.products.length}{inventory.data.hasMore ? "+" : ""} записа</span>
            {inventory.data.hasMore && <small className="admin-panel-caption">Показани са първите 250 — стеснете търсенето.</small>}
            {canWriteInventory && <button type="button" className="admin-primary" disabled={!stockChanges.length || hasInvalidStockDraft || saveStock.isPending} onClick={() => { setStockSaveError(""); setStockConfirmOpen(true); }}>{saveStock.isPending ? "Записване…" : `Запиши промените${stockChanges.length ? ` (${stockChanges.length})` : ""}`}</button>}
          </div>
        </div>
        {inventory.data.products.length ? (
          <div className="admin-inventory-list">
            {inventory.data.products.filter(product => !lowStockOnly || (product.stockQuantity ?? 0) <= 2).map(product => (
              <article key={product.id}>
                <img src={product.image} alt="" />
                <div>
                  <span
                    className={`admin-status availability-${product.availabilityCode}`}
                  >
                    {product.availability}
                  </span>
                  <h3>{product.name}</h3>
                  <p>
                    {product.category} · текущо количество:{" "}
                    <b>{product.stockQuantity ?? 0}</b>
                  </p>
                </div>
                <div className="admin-stock-editor">
                  <label htmlFor={`stock-${product.id}`}>Крайна наличност</label>
                  <input id={`stock-${product.id}`} type="number" min="0" max="999999" step="1" inputMode="numeric" value={stockDrafts[product.id] ?? String(product.stockQuantity ?? 0)} disabled={!canWriteInventory || saveStock.isPending} onChange={event => setStockDrafts(current => ({ ...current, [product.id]: event.target.value.replace(/[^0-9]/g, "").slice(0, 6) }))} aria-label={`Наличност за ${product.name}`} />
                </div>
              </article>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={PackageCheck}
            title="Няма намерени артикули."
            text="Променете търсенето или изберете друга категория."
          />
        )}
      </section>
      <AlertDialog open={stockConfirmOpen} onOpenChange={open => { if (!open && !saveStock.isPending) setStockConfirmOpen(false); }}>
        <AlertDialogContent className="admin-stock-confirmation">
          <AlertDialogHeader>
            <AlertDialogTitle>Потвърждавате ли промените?</AlertDialogTitle>
            <AlertDialogDescription asChild><div><p>Ще бъдат записани следните промени:</p><ul>{stockChanges.map(change => <li key={change.id}><strong>{change.name}</strong> {change.oldQuantity} → {change.newQuantity}</li>)}</ul></div></AlertDialogDescription>
          </AlertDialogHeader>
          {stockSaveError && <p role="alert" className="admin-form-error">{stockSaveError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saveStock.isPending}>Отказ</AlertDialogCancel>
            <AlertDialogAction disabled={saveStock.isPending || !stockChanges.length} onClick={event => { event.preventDefault(); if (!saveStock.isPending && stockChanges.length) saveStock.mutate({ changes: stockChanges.map(change => ({ id: change.id, stockQuantity: change.newQuantity })) }); }}>{saveStock.isPending ? "Записване…" : "Да, запиши промените"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function AdminPromotions({ permissions }: AdminPageProps) {
  const canReadPromotions = can(permissions, "promotions.read");
  const canWritePromotions = can(permissions, "promotions.write");
  const operations = trpc.admin.operations.useQuery(undefined, { enabled: canReadPromotions });
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const productsQuery = trpc.admin.promotionProducts.useQuery(categoryId ? { categoryId } : undefined, { enabled: canReadPromotions });
  const categoriesQuery = trpc.admin.promotionCategories.useQuery(undefined, { enabled: canReadPromotions });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const availableProducts = (productsQuery.data ?? []).filter(
    product => product.isActive && product.price
  );
  useEffect(() => {
    if (selectedId === null && availableProducts[0])
      setSelectedId(availableProducts[0].id);
  }, [availableProducts, selectedId]);
  const selected =
    availableProducts.find(product => product.id === selectedId) ?? null;
  // A <select> with ~11 000 options was unusable; filter by name/code and cap the options, always keeping the selected item.
  const [priceSearch, setPriceSearch] = useState("");
  const priceNeedle = priceSearch.trim().toLocaleLowerCase("bg-BG");
  const priceMatches = priceNeedle ? availableProducts.filter(product => `${product.name} ${product.sku ?? ""}`.toLocaleLowerCase("bg-BG").includes(priceNeedle)) : availableProducts;
  const priceOptions = priceMatches.slice(0, PRICE_PICKER_LIMIT);
  if (selected && !priceOptions.some(product => product.id === selected.id)) priceOptions.unshift(selected);
  if (operations.isLoading || productsQuery.isLoading || categoriesQuery.isLoading) return <LoadingState />;
  if (!operations.data) return <ErrorState />;
  return (
    <section className="admin-workspace">
      <ShellHeading
        section="ПРОМОЦИИ"
        title="Цени и предложения"
        text="Поддържайте реални продуктови промоции с контрол над продажната и предишната цена."
      />
      <section className="admin-promotion-overview">
        <div>
          <BadgePercent size={23} />
          <span>АКТИВНИ ПРОМОЦИИ</span>
          <b>{operations.data.metrics.promotions}</b>
          <p>Показват се само записи с налична промоционална информация.</p>
        </div>
        <div>
          <AlertTriangle size={23} />
          <span>КАЧЕСТВО НА ЦЕНИТЕ</span>
          <b>
            {
              operations.data.qualityQueue.filter(product =>
                product.issues.includes("Липсва цена")
              ).length
            }
          </b>
          <p>Артикула са без цена и изискват допълване преди предложение.</p>
        </div>
      </section>
      <PromotionCampaignPanel products={availableProducts} canWrite={canWritePromotions} categoryId={categoryId} categoryTree={categoriesQuery.data ?? []} onCategoryChange={nextId => { setCategoryId(nextId); setSelectedId(null); }} />
      {selected ? (
        <PromotionEditor product={selected} canWrite={canWritePromotions} />
      ) : (
        <EmptyState
          icon={BadgePercent}
          title="Няма артикули с въведена EUR цена."
          text="Добавете базова цена към артикул, преди да създадете промоция."
        />
      )}
      <section className="admin-panel">
        <div className="admin-panel-head">
          <div>
            <p className="admin-kicker">ИЗБЕРЕТЕ АРТИКУЛ</p>
            <h2>Ценов контрол</h2>
          </div>
          <label className="admin-search">
            Търсене по име или код
            <input
              type="search"
              value={priceSearch}
              placeholder="напр. смесител или 137920"
              onChange={event => {
                setPriceSearch(event.target.value);
                const needle = event.target.value.trim().toLocaleLowerCase("bg-BG");
                const first = needle ? availableProducts.find(product => `${product.name} ${product.sku ?? ""}`.toLocaleLowerCase("bg-BG").includes(needle)) : undefined;
                if (first) setSelectedId(first.id);
              }}
            />
          </label>
          <label className="admin-search">
            Артикул ({priceMatches.length > PRICE_PICKER_LIMIT ? `първите ${PRICE_PICKER_LIMIT} от ${priceMatches.length}` : priceMatches.length})
            <select
              value={selectedId ?? ""}
              onChange={event => setSelectedId(Number(event.target.value))}
            >
              {priceOptions.map(product => (
                <option key={product.id} value={product.id}>
                  {product.sku ? `${product.sku} · ` : ""}{product.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="admin-promo-grid">
          {operations.data.promotions.length ? (
            operations.data.promotions.map(product => (
              <button
                type="button"
                key={product.id}
                className={`admin-promo-card ${selectedId === product.id ? "is-selected" : ""}`}
                onClick={() => {
                  setSelectedId(product.id);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                <img src={product.image} alt="" />
                <span>{product.discount ?? "Промо"}</span>
                <b>{product.name}</b>
                <small>
                  {product.price}{" "}
                  {product.oldPrice && `· преди ${product.oldPrice}`}
                </small>
              </button>
            ))
          ) : (
            <EmptyState
              icon={BadgePercent}
              title="Няма активни промоции."
              text="Изберете артикул по-горе и въведете продажна, предишна цена и промо етикет."
            />
          )}
        </div>
      </section>
    </section>
  );
}

type PromotionCategoryOption = { id: number; label: string; children?: PromotionCategoryOption[] };
type PromotionSubcategoryOption = { id: number; label: string; depth: number };

function flattenPromotionDescendants(options: PromotionCategoryOption[], depth = 0): PromotionSubcategoryOption[] {
  return options.flatMap(option => [{ id: option.id, label: option.label, depth }, ...flattenPromotionDescendants(option.children ?? [], depth + 1)]);
}

function findPromotionCategory(options: PromotionCategoryOption[], id: number | null): PromotionCategoryOption | null {
  if (id === null) return null;
  for (const option of options) {
    if (option.id === id) return option;
    const nested = findPromotionCategory(option.children ?? [], id);
    if (nested) return nested;
  }
  return null;
}

type PromotionRowDraft = { discountPercent: string; fixedPriceEur: string; startsAt: string; endsAt: string };

function localDateTime(value: string | Date | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (number: number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isoDateTime(value: string) {
  return value ? new Date(value).toISOString() : null;
}

function numericProductPrice(value?: string) {
  if (!value) return null;
  const normalized = value.replace(/[^0-9,.-]/g, "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function promotionPreviewPrice(product: AdminProduct, mode: "specific" | "campaign", form: { discountPercent: string; fixedPriceEur: string }, rowDrafts: Record<number, PromotionRowDraft>) {
  const base = numericProductPrice(product.price);
  if (base === null) return null;
  const row = mode === "specific" ? rowDrafts[product.id] : undefined;
  const fixedValue = row?.fixedPriceEur || form.fixedPriceEur;
  if (fixedValue) {
    const fixed = Number(fixedValue);
    return Number.isFinite(fixed) ? fixed : null;
  }
  const percentValue = row?.discountPercent || form.discountPercent;
  if (!percentValue) return null;
  const percent = Number(percentValue);
  return Number.isFinite(percent) ? Math.round(base * (1 - percent / 100) * 100) / 100 : null;
}

const CAMPAIGN_LIST_LIMIT = 100;
const PRICE_PICKER_LIMIT = 200;

function PromotionCampaignPanel({ products, canWrite, categoryId, categoryTree, onCategoryChange }: { products: AdminProduct[]; canWrite: boolean; categoryId: number | null; categoryTree: PromotionCategoryOption[]; onCategoryChange: (categoryId: number | null) => void }) {
  const utils = trpc.useUtils();
  const campaigns = trpc.admin.promotionCampaigns.useQuery(undefined, { enabled: true });
  const [mode, setMode] = useState<"specific" | "campaign">("specific");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState({ name: "", discountPercent: "", fixedPriceEur: "", startsAt: "", endsAt: "" });
  const [search, setSearch] = useState("");
  const [codes, setCodes] = useState("");
  const [codeMessage, setCodeMessage] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [rowDrafts, setRowDrafts] = useState<Record<number, PromotionRowDraft>>({});
  const selectedRoot = useMemo(() => categoryTree.find(option => option.id === categoryId) ?? categoryTree.find(option => option.children?.some(child => child.id === categoryId || findPromotionCategory(child.children ?? [], categoryId) !== null)) ?? null, [categoryTree, categoryId]);
  const selectedRootId = selectedRoot?.id ?? null;
  const selectedSubcategoryId = selectedRootId !== null && selectedRootId !== categoryId ? categoryId : null;
  const subcategoryOptions = useMemo(() => flattenPromotionDescendants(selectedRoot?.children ?? []), [selectedRoot]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const filteredProducts = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase("bg-BG");
    if (!needle) return products;
    return products.filter(product => `${product.name} ${product.sku ?? ""}`.toLocaleLowerCase("bg-BG").includes(needle));
  }, [products, search]);
  const selectedProducts = useMemo(() => products.filter(product => selectedSet.has(product.id)), [products, selectedSet]);
  // Rendering all ~11 000 catalogue rows produced ~58 000 DOM nodes; show the first matches plus everything already selected.
  const visibleCampaignProducts = useMemo(() => {
    const head = filteredProducts.slice(0, CAMPAIGN_LIST_LIMIT);
    const shown = new Set(head.map(product => product.id));
    return [...head, ...selectedProducts.filter(product => !shown.has(product.id))];
  }, [filteredProducts, selectedProducts]);
  useEffect(() => {
    setSelectedIds([]);
    setRowDrafts({});
  }, [categoryId]);
  const refresh = async () => Promise.all([utils.admin.promotionCampaigns.invalidate(), utils.admin.operations.invalidate(), utils.catalogue.page.invalidate(), utils.catalogue.list.invalidate()]);
  const resetEditor = () => {
    setEditingId(null);
    setForm({ name: "", discountPercent: "", fixedPriceEur: "", startsAt: "", endsAt: "" });
    setSelectedIds([]);
    setRowDrafts({});
    setCodes("");
    setCodeMessage("");
  };
  const create = trpc.admin.createPromotionCampaign.useMutation({ onSuccess: async () => { await refresh(); resetEditor(); toast("Промоцията е създадена."); } });
  const update = trpc.admin.updatePromotionCampaign.useMutation({ onSuccess: async () => { await refresh(); resetEditor(); toast("Промоцията е обновена."); } });
  const remove = trpc.admin.deletePromotionCampaign.useMutation({ onSuccess: async () => { await refresh(); if (editingId) resetEditor(); toast("Промоцията е изтрита."); } });
  const toggle = trpc.admin.setPromotionCampaignActive.useMutation({ onSuccess: refresh });
  const pending = create.isPending || update.isPending;
  const setSelected = (ids: number[]) => {
    const unique = Array.from(new Set(ids));
    setSelectedIds(unique);
    setRowDrafts(current => Object.fromEntries(unique.map(id => [id, current[id] ?? { discountPercent: "", fixedPriceEur: "", startsAt: "", endsAt: "" }])));
  };
  const toggleProduct = (id: number) => setSelected(selectedIds.includes(id) ? selectedIds.filter(item => item !== id) : [...selectedIds, id]);
  const addCodes = () => {
    const wanted = codes.split(/[\s,;]+/).map(code => code.trim().toLocaleLowerCase("bg-BG")).filter(Boolean);
    const matches = products.filter(product => product.sku && wanted.includes(product.sku.toLocaleLowerCase("bg-BG")));
    const found = new Set(matches.map(product => product.sku?.toLocaleLowerCase("bg-BG")));
    const missing = wanted.filter(code => !found.has(code));
    setSelected([...selectedIds, ...matches.map(product => product.id)]);
    setCodeMessage(missing.length ? `Не са намерени: ${missing.join(", ")}` : `${matches.length} артикула са добавени по код.`);
  };
  const allFilteredSelected = filteredProducts.length > 0 && filteredProducts.every(product => selectedSet.has(product.id));
  const toggleAllFiltered = () => {
    if (allFilteredSelected) {
      const filteredIds = new Set(filteredProducts.map(product => product.id));
      setSelected(selectedIds.filter(id => !filteredIds.has(id)));
      return;
    }
    setSelected([...selectedIds, ...filteredProducts.map(product => product.id)]);
  };
  const editCampaign = (campaign: NonNullable<typeof campaigns.data>[number]) => {
    const hasSpecificRows = campaign.products.some(product => product.discountPercent !== null || product.fixedPriceEur !== null || product.startsAt || product.endsAt) || (campaign.discountPercent === null && campaign.fixedPriceEur === null);
    setMode(hasSpecificRows ? "specific" : "campaign");
    setEditingId(campaign.id);
    setForm({ name: campaign.name, discountPercent: campaign.discountPercent === null ? "" : String(campaign.discountPercent), fixedPriceEur: campaign.fixedPriceEur === null ? "" : String(campaign.fixedPriceEur), startsAt: localDateTime(campaign.startsAt), endsAt: localDateTime(campaign.endsAt) });
    setSelected(campaign.products.map(product => product.id));
    setRowDrafts(Object.fromEntries(campaign.products.map(product => [product.id, { discountPercent: product.discountPercent === null ? "" : String(product.discountPercent), fixedPriceEur: product.fixedPriceEur === null ? "" : String(product.fixedPriceEur), startsAt: localDateTime(product.startsAt), endsAt: localDateTime(product.endsAt) }])));
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canWrite || !form.startsAt || !selectedIds.length) return;
    const commonDiscount = form.discountPercent ? Number(form.discountPercent) : null;
    const commonFixed = form.fixedPriceEur ? Number(form.fixedPriceEur) : null;
    const payload = { name: form.name.trim(), discountPercent: mode === "campaign" ? commonDiscount : commonDiscount, fixedPriceEur: commonFixed, startsAt: isoDateTime(form.startsAt)!, endsAt: isoDateTime(form.endsAt), productIds: selectedIds, productOverrides: mode === "specific" ? selectedIds.map(productId => { const row = rowDrafts[productId] ?? { discountPercent: "", fixedPriceEur: "", startsAt: "", endsAt: "" }; return { productId, discountPercent: row.discountPercent ? Number(row.discountPercent) : undefined, fixedPriceEur: row.fixedPriceEur ? Number(row.fixedPriceEur) : undefined, startsAt: isoDateTime(row.startsAt), endsAt: isoDateTime(row.endsAt) }; }) : undefined };
    if (editingId) update.mutate({ id: editingId, ...payload }); else create.mutate(payload);
  };
  const statusLabel: Record<string, string> = { planned: "Предстояща", active: "Активна", ended: "Приключила", paused: "Спряна" };
  return (
    <section className="admin-edit-panel admin-campaign-panel">
      <div className="admin-panel-head"><div><p className="admin-kicker">КАМПАНИИ</p><h2>{editingId ? "Редактирайте промоцията" : "Създайте промоция"}</h2><p>Базовите цени не се променят. Публичната цена се изчислява само в зададения период.</p></div><BadgePercent size={26} /></div>
      <div className="admin-campaign-tabs" role="tablist" aria-label="Тип промоция">
        <button type="button" role="tab" aria-selected={mode === "specific"} className={mode === "specific" ? "is-active" : ""} onClick={() => { setMode("specific"); if (!editingId) setForm(current => ({ ...current, name: current.name || "Промоции на избрани продукти" })); }}>Промоции на определени продукти</button>
        <button type="button" role="tab" aria-selected={mode === "campaign"} className={mode === "campaign" ? "is-active" : ""} onClick={() => { setMode("campaign"); if (!editingId) setForm(current => ({ ...current, name: current.name || "Нова обща промоция" })); }}>Цяла промоция / кампания</button>
      </div>
      <form className="admin-form" onSubmit={submit}>
        <fieldset disabled={!canWrite || pending}>
          <div className="admin-form-grid admin-campaign-fields">
            <label>Име на промоцията *<input required value={form.name} placeholder={mode === "campaign" ? "напр. Черен петък" : "напр. Избрани продукти"} onChange={event => setForm({ ...form, name: event.target.value })} /></label>
            <label>Общ процент {mode === "campaign" ? "*" : "по избор"}<input type="number" min="0.01" max="100" step="0.01" value={form.discountPercent} placeholder="5" onChange={event => setForm({ ...form, discountPercent: event.target.value, fixedPriceEur: event.target.value ? "" : form.fixedPriceEur })} /><small>Оставете празно при фиксирана цена или настройки по ред.</small></label>
            <label>Обща цена EUR {mode === "campaign" ? "*" : "по избор"}<input type="number" min="0" step="0.01" value={form.fixedPriceEur} placeholder="19.99" onChange={event => setForm({ ...form, fixedPriceEur: event.target.value, discountPercent: event.target.value ? "" : form.discountPercent })} /><small>Използва се вместо процент, ако е зададена.</small></label>
            <label>Общо начало *<input required type="datetime-local" value={form.startsAt} onChange={event => setForm({ ...form, startsAt: event.target.value })} /></label>
            <label>Общ край <input type="datetime-local" value={form.endsAt} onChange={event => setForm({ ...form, endsAt: event.target.value })} /><small>Празно означава без краен срок.</small></label>
          </div>
          {mode === "specific" && <div className="admin-campaign-specific-note"><strong>Индивидуални настройки</strong><span>Изберете процент или цена и период за всеки артикул по-долу. Ако редът е празен, се използва общата стойност и период.</span></div>}
          <div className="admin-campaign-picker">
            <div className="admin-panel-head">
              <div>
                <p className="admin-kicker">АРТИКУЛИ ({selectedIds.length} избрани)</p>
                <h3>Добавете продукти</h3>
                <small>Изберете категория и по желание подкатегория, после търсете и маркирайте нужните артикули.</small>
              </div>
              <div className="admin-campaign-filters">
                <label className="admin-search">Категория
                  <select value={selectedRootId ?? ""} onChange={event => onCategoryChange(event.target.value ? Number(event.target.value) : null)}>
                    <option value="">Всички категории</option>
                    {categoryTree.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </select>
                </label>
                <label className="admin-search">Подкатегория
                  <select value={selectedSubcategoryId ?? ""} onChange={event => onCategoryChange(event.target.value ? Number(event.target.value) : selectedRootId)} disabled={!selectedRoot}>
                    <option value="">Всички подкатегории</option>
                    {subcategoryOptions.map(option => <option key={option.id} value={option.id}>{"— ".repeat(option.depth)}{option.label}</option>)}
                  </select>
                </label>
                <label className="admin-search admin-campaign-name-search">Търсене по име или вътрешен код
                  <input value={search} placeholder="напр. 137920 или бормашина" onChange={event => setSearch(event.target.value)} />
                </label>
                <button type="button" className="admin-secondary admin-campaign-select-all" onClick={toggleAllFiltered} disabled={!filteredProducts.length}>
                  {allFilteredSelected ? "Размаркирай всички показани" : "Маркирай всички показани"}
                </button>
              </div>
            </div>
            <div className="admin-campaign-code-entry"><label>Добавяне на много вътрешни кодове<textarea value={codes} placeholder="137920, 137921 или по един код на ред" onChange={event => setCodes(event.target.value)} /></label><button type="button" className="admin-secondary" onClick={addCodes}>Добави кодовете</button>{codeMessage && <small>{codeMessage}</small>}</div>
            {filteredProducts.length > CAMPAIGN_LIST_LIMIT && <p className="admin-campaign-limit">Показани са първите {CAMPAIGN_LIST_LIMIT} от {filteredProducts.length} артикула (и всички избрани). Стеснете списъка с търсене или категория — „избор на всички“ важи за всички {filteredProducts.length}.</p>}<div className="admin-campaign-products">{visibleCampaignProducts.map(product => { const preview = promotionPreviewPrice(product, mode, form, rowDrafts); return <label className="admin-campaign-product" key={product.id}><input type="checkbox" checked={selectedSet.has(product.id)} onChange={() => toggleProduct(product.id)} /><img src={product.image} alt="" /><span><b>{product.name}</b><small>{product.sku ? `Код: ${product.sku}` : "Без вътрешен код"}</small><small className="admin-campaign-price-preview"><span>Текуща: {product.price ?? "Без цена"}</span><span>{preview === null ? "Промо: —" : `Промо: ${preview.toFixed(2)}€`}</span></small></span></label>; })}{!filteredProducts.length && <p className="admin-empty-note">Няма намерени активни артикули с базова цена.</p>}</div>
          </div>
          {mode === "specific" && selectedProducts.length > 0 && <div className="admin-campaign-rows"><h3>Настройки по продукт</h3>{selectedProducts.map(product => { const row = rowDrafts[product.id] ?? { discountPercent: "", fixedPriceEur: "", startsAt: "", endsAt: "" }; const updateRow = (changes: Partial<PromotionRowDraft>) => setRowDrafts(current => ({ ...current, [product.id]: { ...row, ...changes } })); return <div className="admin-campaign-row" key={product.id}><div><b>{product.name}</b><small>{product.sku ? `Код: ${product.sku}` : "Без код"} · базова цена {product.price}</small></div><label>%<input type="number" min="0.01" max="100" step="0.01" value={row.discountPercent} onChange={event => updateRow({ discountPercent: event.target.value, fixedPriceEur: event.target.value ? "" : row.fixedPriceEur })} /></label><label>Цена EUR<input type="number" min="0" step="0.01" value={row.fixedPriceEur} onChange={event => updateRow({ fixedPriceEur: event.target.value, discountPercent: event.target.value ? "" : row.discountPercent })} /></label><label>Начало<input type="datetime-local" value={row.startsAt} onChange={event => updateRow({ startsAt: event.target.value })} /></label><label>Край<input type="datetime-local" value={row.endsAt} onChange={event => updateRow({ endsAt: event.target.value })} /></label><button type="button" className="admin-icon-button" aria-label={`Премахни ${product.name}`} onClick={() => setSelected(selectedIds.filter(id => id !== product.id))}><Trash2 size={16} /></button></div>; })}</div>}
          <div className="admin-form-actions"><button className="admin-primary" type="submit" disabled={selectedIds.length === 0 || !form.startsAt || pending}>{editingId ? <Save size={17} /> : <Plus size={17} />}{editingId ? "Запази промените" : "Създай промоция"}</button>{editingId && <button type="button" className="admin-secondary" onClick={resetEditor}>Откажи редакцията</button>}</div>
        </fieldset>
        {(create.error || update.error || campaigns.error) && <p className="admin-error">{create.error?.message ?? update.error?.message ?? campaigns.error?.message}</p>}
      </form>
      {campaigns.data?.length ? <div className="admin-campaign-list">{campaigns.data.map(campaign => <article className="admin-campaign-card" key={campaign.id}><div><span className={`admin-campaign-status is-${campaign.status}`}>{statusLabel[campaign.status] ?? campaign.status}</span><h3>{campaign.name}</h3><p><b>{campaign.discountPercent !== null ? `${campaign.discountPercent}%` : campaign.fixedPriceEur !== null ? `${campaign.fixedPriceEur.toFixed(2)}€` : "Индивидуални стойности"}</b> · {new Date(campaign.startsAt).toLocaleString("bg-BG")} {campaign.endsAt ? `— ${new Date(campaign.endsAt).toLocaleString("bg-BG")}` : "— без краен срок"}</p><small>{campaign.products.length} артикула{campaign.products.some(product => product.discountPercent !== null || product.fixedPriceEur !== null || product.startsAt || product.endsAt) ? " · има индивидуални настройки" : ""}</small></div><div className="admin-campaign-actions"><strong>{campaign.products.length} артикула</strong><button type="button" className="admin-secondary" onClick={() => editCampaign(campaign)}>Редактирай</button><button type="button" className="admin-secondary" onClick={() => toggle.mutate({ id: campaign.id, isActive: !campaign.isActive })}>{campaign.isActive ? "Спри промоцията" : "Активирай"}</button><button type="button" className="admin-danger-button" onClick={() => { if (window.confirm(`Изтриване на „${campaign.name}“?`)) remove.mutate({ id: campaign.id }); }}>Изтрий</button></div></article>)}</div> : null}
    </section>
  );
}

function PromotionEditor({ product, canWrite }: { product: AdminProduct; canWrite: boolean }) {
  const utils = trpc.useUtils();
  const save = trpc.admin.savePromotion.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.admin.operations.invalidate(),
        utils.admin.products.invalidate(),
        utils.catalogue.list.invalidate(),
      ]);
      toast("Промоцията е записана.");
    },
  });
  const [form, setForm] = useState({
    priceEur: money(product.price),
    oldPriceEur: money(product.oldPrice),
    discountLabel: product.discount ?? "",
  });
  useEffect(
    () =>
      setForm({
        priceEur: money(product.price),
        oldPriceEur: money(product.oldPrice),
        discountLabel: product.discount ?? "",
      }),
    [product]
  );
  return (
    <section className="admin-edit-panel admin-promotion-editor">
      <div className="admin-panel-head">
        <div>
          <p className="admin-kicker">РЕДАКТОР НА ПРЕДЛОЖЕНИЕ</p>
          <h2>{product.name}</h2>
        </div>
        <span
          className={`admin-status availability-${product.availabilityCode}`}
        >
          {product.availability}
        </span>
      </div>
      <form
        className="admin-form"
        onSubmit={event => {
          event.preventDefault();
          if (!canWrite) return;
          save.mutate({
            id: product.id,
            priceEur: numericOrNull(form.priceEur),
            oldPriceEur: numericOrNull(form.oldPriceEur),
            discountLabel: form.discountLabel.trim() || null,
          });
        }}
      >
        <fieldset disabled={!canWrite}>
        <div className="admin-form-grid">
          <label>
            Продажна цена EUR
            <input
              type="number"
              required
              min="0"
              step="0.01"
              value={form.priceEur}
              onChange={event =>
                setForm({ ...form, priceEur: event.target.value })
              }
            />
          </label>
          <label>
            Предишна цена EUR
            <input
              type="number"
              min="0"
              step="0.01"
              value={form.oldPriceEur}
              onChange={event =>
                setForm({ ...form, oldPriceEur: event.target.value })
              }
            />
          </label>
          <label>
            Промо етикет
            <input
              placeholder="напр. -15%"
              value={form.discountLabel}
              onChange={event =>
                setForm({ ...form, discountLabel: event.target.value })
              }
            />
          </label>
        </div>
        <div className="admin-form-actions">
          {canWrite && <button
            type="submit"
            className="admin-primary"
            disabled={save.isPending}
          >
            {save.isPending ? (
              <Loader2 size={17} className="animate-spin" />
            ) : (
              <Save size={17} />
            )}{" "}
            Запази предложение
          </button>}
          {!canWrite && <ReadOnlyBadge text="Само преглед · промяната на цени е недостъпна" />}
        </div>
        </fieldset>
      </form>
    </section>
  );
}

function AdminCategories({ permissions }: AdminPageProps) {
  return <AdminCategoriesEditor permissions={permissions} />;
}

function AdminOrders({ permissions }: AdminPageProps) {
  const canReadOrders = can(permissions, "orders.read");
  const orders = trpc.admin.orders.useQuery(undefined, { enabled: canReadOrders });
  const [filter, setFilter] = useState<"all" | OrderStatus>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<number[]>([]);
  const [bulkStatus, setBulkStatus] = useState<OrderStatus>("contacted");
  const utils = trpc.useUtils();
  const bulk = trpc.admin.bulkUpdateOrders.useMutation({
    onSuccess: async result => {
      await utils.admin.orders.invalidate();
      await utils.admin.summary.invalidate();
      setSelected([]);
      toast(`Обновени: ${result.updated}${result.skipped.length ? `, пропуснати (непозволен преход): ${result.skipped.length}` : ""}`);
    },
    onError: error => toast(error.message || "Статусите не бяха променени."),
  });
  const canWriteOrders = can(permissions, "orders.write");
  const pageSize = 20;
  const needle = search.trim().toLowerCase();
  const allFiltered = (orders.data ?? []).filter(
    order =>
      (filter === "all" || order.status === filter) &&
      (!needle ||
        [order.requestNumber, order.fullName, order.email, order.phone, order.city, order.productName, ...(order.items ?? []).map(item => item.productName)]
          .some(value => String(value ?? "").toLowerCase().includes(needle)))
  );
  const pageCount = Math.max(1, Math.ceil(allFiltered.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const filtered = allFiltered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const exportCsv = () => {
    const cell = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const rows = [["Номер", "Дата", "Статус", "Клиент", "Email", "Телефон", "Адрес", "Град", "Артикули", "Сума EUR"], ...allFiltered.map(order => [order.requestNumber, formatDate(order.createdAt), statusLabels[order.status], order.fullName, order.email, order.phone, order.address, order.city, (order.items?.length ? order.items.map(item => `${item.productName} x${item.quantity}`).join("; ") : `${order.productName} x${order.quantity}`), order.totalEur ?? ""])];
    const blob = new Blob(["﻿" + rows.map(row => row.map(cell).join(",")).join(String.fromCharCode(13, 10))], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `zayavki-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const orderCounts = (orders.data ?? []).reduce<Record<OrderStatus, number>>((counts, order) => {
    counts[order.status] += 1;
    return counts;
  }, { new: 0, contacted: 0, confirmed: 0, closed: 0, cancelled: 0 });
  return (
    <section className="admin-workspace">
      <ShellHeading
        section="ЗАЯВКИ"
        title="Заявки за доставка"
        text="Отворете заявка, за да видите всички артикули и постоянната история на статусите и коментарите. Не се съхраняват платежни данни."
      />
      <section className="admin-order-status-strip">
        {(
          [
            "all",
            "new",
            "contacted",
            "confirmed",
            "closed",
            "cancelled",
          ] as const
        ).map(status => (
          <button
            key={status}
            type="button"
            className={filter === status ? "is-active" : ""}
            onClick={() => { setFilter(status); setPage(1); }}
          >
            <span>{status === "all" ? "Всички" : statusLabels[status]}</span>
            <b>
              {status === "all"
                ? (orders.data?.length ?? 0)
                : orderCounts[status]}
            </b>
          </button>
        ))}
      </section>
      <section className="admin-panel">
        <div className="admin-panel-head">
          <div>
            <p className="admin-kicker">ВХОДЯЩИ</p>
            <h2>Работна опашка</h2>
          </div>
          <div className="admin-list-tools">
            <input type="search" value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder="Търсене по номер, име, имейл, телефон, артикул" aria-label="Търсене в заявките" />
            <button type="button" className="admin-secondary" onClick={exportCsv} disabled={!allFiltered.length}><Download size={16} /> Експорт CSV</button>
            <span className="admin-count">{allFiltered.length} записа</span>
          </div>
        </div>
        {canWriteOrders && selected.length > 0 && (
          <div className="admin-bulk-bar" role="region" aria-label="Масови действия">
            <b>Избрани: {selected.length}</b>
            <select value={bulkStatus} onChange={event => setBulkStatus(event.target.value as OrderStatus)} aria-label="Нов статус">{(Object.keys(statusLabels) as OrderStatus[]).map(item => <option key={item} value={item}>{statusLabels[item]}</option>)}</select>
            <button type="button" className="admin-primary" disabled={bulk.isPending} onClick={() => { if (window.confirm(`Да сменя статуса на „${statusLabels[bulkStatus]}“ за ${selected.length} заявки? Непозволените преходи ще бъдат пропуснати.`)) bulk.mutate({ ids: selected, status: bulkStatus }); }}>{bulk.isPending ? "Записване…" : "Приложи"}</button>
            <button type="button" className="admin-secondary" onClick={() => setSelected([])}>Откажи избора</button>
          </div>
        )}
        {orders.isLoading ? (
          <LoadingState />
        ) : filtered.length ? (
          <><div className="admin-order-list">
            {filtered.map(order => (
              <div key={order.id} className="admin-order-row">
                {canWriteOrders && <input type="checkbox" className="admin-order-check" checked={selected.includes(order.id)} onChange={event => setSelected(current => event.target.checked ? [...current, order.id] : current.filter(id => id !== order.id))} aria-label={`Избери ${order.requestNumber}`} />}
                <OrderCard order={order} />
              </div>
            ))}
          </div>
          {pageCount > 1 && (
            <nav className="admin-pager" aria-label="Страници">
              <button type="button" className="admin-secondary" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>← Назад</button>
              <span>Страница {currentPage} от {pageCount}</span>
              <button type="button" className="admin-secondary" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>Напред →</button>
            </nav>
          )}</>
        ) : (
          <EmptyState
            icon={ClipboardList}
            title="Няма заявки за избрания статус."
            text="Новите заявки от публичната форма ще се показват тук с контактни данни, избран артикул и статус."
          />
        )}
      </section>
    </section>
  );
}

function AdminContactEnquiries({ permissions }: AdminPageProps) {
  const canReadEnquiries = can(permissions, "enquiries.read");
  const canWriteEnquiries = can(permissions, "enquiries.write");
  const enquiries = trpc.admin.contactEnquiries.useQuery(undefined, { enabled: canReadEnquiries });
  const [filter, setFilter] = useState<"all" | ContactEnquiryStatus>("all");
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const filtered = (enquiries.data ?? []).filter(
    enquiry =>
      (filter === "all" || enquiry.status === filter) &&
      (!needle || [enquiry.referenceNumber, enquiry.fullName, enquiry.email, enquiry.phone, enquiry.subject, enquiry.message].some(value => String(value ?? "").toLowerCase().includes(needle)))
  );
  return (
    <section className="admin-workspace">
      <ShellHeading
        section="ЗАПИТВАНИЯ"
        title="Контактна опашка"
        text="Съобщенията от страницата „Контакти“ се записват тук с номер, данни за връзка и вътрешна бележка."
        action={!canWriteEnquiries ? <ReadOnlyBadge /> : undefined}
      />
      <section className="admin-order-status-strip">
        {(["all", "new", "contacted", "closed"] as const).map(status => (
          <button
            key={status}
            type="button"
            className={filter === status ? "is-active" : ""}
            onClick={() => setFilter(status)}
          >
            <span>
              {status === "all" ? "Всички" : contactEnquiryStatusLabels[status]}
            </span>
            <b>
              {status === "all"
                ? (enquiries.data?.length ?? 0)
                : (enquiries.data ?? []).filter(
                    enquiry => enquiry.status === status
                  ).length}
            </b>
          </button>
        ))}
      </section>
      <section className="admin-panel">
        <div className="admin-panel-head">
          <div>
            <p className="admin-kicker">ВХОДЯЩИ ОТ КОНТАКТИ</p>
            <h2>Запитвания от сайта</h2>
          </div>
          <div className="admin-list-tools">
            <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Търсене по номер, име, имейл, тема" aria-label="Търсене в запитванията" />
            <span className="admin-count">{filtered.length} записа</span>
          </div>
        </div>
        {enquiries.isLoading ? (
          <LoadingState />
        ) : filtered.length ? (
          <div className="admin-order-list">
            {filtered.map(enquiry => (
              <ContactEnquiryCard
                key={enquiry.id}
                enquiry={enquiry}
              />
            ))}
          </div>
        ) : (
          <EmptyState
            icon={MessageSquare}
            title="Няма запитвания за избрания статус."
            text="Нови съобщения от публичната форма „Контакти“ ще се показват тук."
          />
        )}
      </section>
    </section>
  );
}

function AdminCustomers({ permissions }: AdminPageProps) {
  const [workbookData, setWorkbookData] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const canReadCustomers = can(permissions, "customers.read");
  const canImportCustomers = can(permissions, "customers.import");
  const preview = trpc.admin.previewLegacyCustomerImport.useMutation({
    onError: error =>
      toast.error(error.message || "Файлът не може да бъде проверен."),
  });
  const importer = trpc.admin.importLegacyCustomers.useMutation({
    onSuccess: result => {
      setWorkbookData(null);
      setFileName("");
      toast.success(
        `Импортирани са ${result.importedProfiles} клиентски профила и ${result.importedAddresses} адреса.`
      );
    },
    onError: error => toast.error(error.message || "Импортът беше прекратен."),
  });
  function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (
      (!/\.xlsx$/i.test(file.name) &&
        file.type !==
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") ||
      file.size > 8 * 1024 * 1024
    ) {
      toast.error("Изберете Excel файл .xlsx до 8 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result);
      setWorkbookData(value);
      setFileName(file.name);
      if (canReadCustomers) preview.mutate({ workbookData: value });
    };
    reader.readAsDataURL(file);
  }
  const isReady = Boolean(
    workbookData &&
      preview.data &&
      preview.data.duplicateEmailCount === 0 &&
      preview.data.missingRequiredFieldCount === 0
  );
  return (
    <section className="admin-workspace">
      <ShellHeading
        section="КЛИЕНТИ"
        title="Прехвърляне на клиентски профили"
        text="Проверете и импортирайте профили и адреси от OpenCart. Стари пароли, salt стойности и други password-related полета не се записват."
        action={!canImportCustomers ? <ReadOnlyBadge text="Само преглед · импортът е недостъпен" /> : undefined}
      />
      <section className="admin-edit-panel admin-customer-import">
        <div className="admin-panel-head">
          <div>
            <p className="admin-kicker">ЗАЩИТЕН ИМПОРТ</p>
            <h2>Customers + Addresses</h2>
          </div>
          <span className="admin-count">само администратор</span>
        </div>
        <p>
          Качете единствено файла <b>customers-YYYY-MM-DD.xlsx</b>. Системата
          анализира само профили и адреси, създава отделни клиентски записи и
          изисква нова парола при първо влизане.
        </p>
        <div className="admin-brochure-upload-zone">
          <UsersRound size={30} />
          <div>
            <b>{fileName || "Изберете OpenCart customer export"}</b>
            <p>
              Файлът не се публикува в сайта. Преди реалния импорт се показват
              единствено агрегирани проверки.
            </p>
          </div>
          <label className="admin-primary">
            <FileUp size={17} /> Избери Excel
            <input
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={selectFile}
              disabled={!canReadCustomers || preview.isPending || importer.isPending}
            />
          </label>
        </div>
        {preview.isPending && (
          <p className="admin-loading">
            <Loader2 size={18} className="animate-spin" /> Проверка на
            структурата…
          </p>
        )}
        {preview.data && (
          <div className="admin-customer-import-summary">
            <div>
              <span>Валидни профили</span>
              <b>{preview.data.customerCount}</b>
            </div>
            <div>
              <span>Адреси</span>
              <b>{preview.data.addressCount}</b>
            </div>
            <div>
              <span>За активиране</span>
              <b>{preview.data.activeAndApprovedCount}</b>
            </div>
            <div>
              <span>Деактивирани</span>
              <b>{preview.data.disabledCount}</b>
            </div>
            <div>
              <span>Дублирани имейли</span>
              <b>{preview.data.duplicateEmailCount}</b>
            </div>
            <div>
              <span>Непълни записи</span>
              <b>{preview.data.missingRequiredFieldCount}</b>
            </div>
          </div>
        )}
        {preview.data && !isReady && (
          <p className="admin-form-error">
            Импортът е блокиран: коригирайте дублираните или непълните записи в
            изходния Excel файл.
          </p>
        )}
        <div className="admin-form-actions">
          {canImportCustomers && <button
            type="button"
            className="admin-primary"
            disabled={!isReady || importer.isPending}
            onClick={() => {
              if (workbookData && canImportCustomers) importer.mutate({ workbookData });
            }}
          >
            {importer.isPending ? (
              <>
                <Loader2 size={17} className="animate-spin" /> Импортиране…
              </>
            ) : (
              <>
                <CheckCircle2 size={17} /> Импортирай проверените профили
              </>
            )}
          </button>}
          {!canImportCustomers && <ReadOnlyBadge text="Само преглед · импортът е недостъпен" />}
        </div>
      </section>
    </section>
  );
}

function AdminLegacyOrders({ permissions }: AdminPageProps) {
  const [csvData, setCsvData] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const canReadLegacyOrders = can(permissions, "legacy_orders.read");
  const canImportLegacyOrders = can(permissions, "legacy_orders.import");
  const preview = trpc.admin.previewLegacyOrderImport.useMutation({
    onError: error =>
      toast.error(
        error.message || "Файлът с поръчки не може да бъде проверен."
      ),
  });
  const importer = trpc.admin.importLegacyOrders.useMutation({
    onSuccess: result => {
      setCsvData(null);
      setFileName("");
      toast.success(
        `Импортирани са ${result.importedOrders} исторически поръчки и ${result.importedOrderLines} продуктови реда.`
      );
    },
    onError: error =>
      toast.error(
        error.message || "Импортът на исторически поръчки беше прекратен."
      ),
  });
  function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (
      (!/\.csv$/i.test(file.name) && file.type !== "text/csv") ||
      file.size > 8 * 1024 * 1024
    ) {
      toast.error("Изберете CSV файл с поръчки до 8 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result);
      setCsvData(value);
      setFileName(file.name);
      if (canReadLegacyOrders) preview.mutate({ csvData: value });
    };
    reader.readAsDataURL(file);
  }
  const isReady = Boolean(
    csvData && preview.data && preview.data.malformedRows === 0
  );
  return (
    <section className="admin-workspace">
      <ShellHeading
        section="ИСТОРИЧЕСКИ ПОРЪЧКИ"
        title="Прехвърляне на legacy поръчки"
        text="Мигрирайте одобрената история от OpenCart, без платежни данни, IP адреси, браузърна информация или коментари към плащането."
        action={!canImportLegacyOrders ? <ReadOnlyBadge text="Само преглед · импортът е недостъпен" /> : undefined}
      />
      <section className="admin-edit-panel admin-customer-import">
        <div className="admin-panel-head">
          <div>
            <p className="admin-kicker">ЗАЩИТЕН ИМПОРТ</p>
            <h2>OpenCart Orders CSV</h2>
          </div>
          <span className="admin-count">само администратор</span>
        </div>
        <p>
          Първо импортирайте клиентските профили. Поръчките се свързват по
          legacy customer ID, а при липса — само при еднозначно съвпадение на
          имейл. Останалите поръчки се пазят като несвързана историческа
          информация и не са видими в клиентски профил.
        </p>
        <div className="admin-brochure-upload-zone">
          <Archive size={30} />
          <div>
            <b>{fileName || "Изберете OpenCart order export"}</b>
            <p>
              Преди реалния импорт виждате само сборни проверки. Не се
              съхраняват адреси, телефони, payment details, IP или user-agent
              данни.
            </p>
          </div>
          <label className="admin-primary">
            <FileUp size={17} /> Избери CSV
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={selectFile}
              disabled={!canReadLegacyOrders || preview.isPending || importer.isPending}
            />
          </label>
        </div>
        {preview.isPending && (
          <p className="admin-loading">
            <Loader2 size={18} className="animate-spin" /> Проверка на
            историческите записи…
          </p>
        )}
        {preview.data && (
          <div className="admin-customer-import-summary">
            <div>
              <span>Поръчки</span>
              <b>{preview.data.uniqueOrders}</b>
            </div>
            <div>
              <span>Продуктови редове</span>
              <b>{preview.data.orderLineCount}</b>
            </div>
            <div>
              <span>Клиентски ID</span>
              <b>{preview.data.uniqueSourceCustomerIds}</b>
            </div>
            <div>
              <span>Без клиентски ID</span>
              <b>{preview.data.rowsWithoutSourceCustomerId}</b>
            </div>
            <div>
              <span>Липсващ продукт</span>
              <b>{preview.data.rowsWithoutProductId}</b>
            </div>
            <div>
              <span>Невалидни редове</span>
              <b>{preview.data.malformedRows}</b>
            </div>
          </div>
        )}
        {preview.data && !isReady && (
          <p className="admin-form-error">
            Импортът е блокиран: CSV файлът има невалидни редове.
          </p>
        )}
        <div className="admin-form-actions">
          {canImportLegacyOrders && <button
            type="button"
            className="admin-primary"
            disabled={!isReady || importer.isPending}
            onClick={() => {
              if (csvData && canImportLegacyOrders) importer.mutate({ csvData });
            }}
          >
            {importer.isPending ? (
              <>
                <Loader2 size={17} className="animate-spin" /> Импортиране…
              </>
            ) : (
              <>
                <CheckCircle2 size={17} /> Импортирай проверената история
              </>
            )}
          </button>}
          {!canImportLegacyOrders && <ReadOnlyBadge text="Само преглед · импортът е недостъпен" />}
        </div>
      </section>
    </section>
  );
}

function AdminActivity({ permissions }: AdminPageProps) {
  const canReadActivity = can(permissions, "activity.read");
  const operations = trpc.admin.operations.useQuery(undefined, { enabled: canReadActivity });
  if (operations.isLoading) return <LoadingState />;
  if (!operations.data) return <ErrorState />;
  return (
    <section className="admin-workspace">
      <ShellHeading
        section="АКТИВНОСТ"
        title="Одитна история"
        text="Проверете материалните промени по каталог, наличности, промоции и заявки за потвърждение."
      />
      <section className="admin-panel">
        <div className="admin-panel-head">
          <div>
            <p className="admin-kicker">ПОСЛЕДНИ ДЕЙСТВИЯ</p>
            <h2>Кой и какво е променил</h2>
          </div>
          <span className="admin-count">
            {operations.data.activities.length} записа
          </span>
        </div>
        {operations.data.activities.length ? (
          <div className="admin-activity-timeline">
            {operations.data.activities.map(activity => (
              <ActivityLine key={activity.id} activity={activity} detailed />
            ))}
          </div>
        ) : (
          <EmptyState
            icon={History}
            title="Няма записани действия."
            text="След промяна на оперативен запис тук ще има одитна следа."
          />
        )}
      </section>
    </section>
  );
}

async function brochurePagesFromPdf(file: File) {
  const pdf = await getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
  }).promise;
  if (pdf.numPages < 1 || pdf.numPages > 16)
    throw new Error("Брошурата трябва да съдържа между 1 и 16 страници.");
  const pages: Array<{ dataUrl: string; fileName: string }> = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({
      scale: Math.min(1.65, 1180 / baseViewport.width),
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Не може да се подготви страница от PDF.");
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
    if (dataUrl.length > 4_500_000)
      throw new Error(
        `Страница ${pageNumber} е прекалено голяма след обработка.`
      );
    pages.push({
      dataUrl,
      fileName: `page-${String(pageNumber).padStart(2, "0")}.jpg`,
    });
  }
  return pages;
}

function AdminBrochures({ permissions }: AdminPageProps) {
  const utils = trpc.useUtils();
  const canReadBrochures = can(permissions, "brochures.read");
  const canWriteBrochures = can(permissions, "brochures.write");
  const brochures = trpc.admin.brochures.useQuery(undefined, { enabled: canReadBrochures });
  const [title, setTitle] = useState("Промо брошура");
  const [activateNow, setActivateNow] = useState(true);
  const [processing, setProcessing] = useState(false);
  const activate = trpc.admin.activateBrochure.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.admin.brochures.invalidate(),
        utils.catalogue.brochure.invalidate(),
        utils.admin.operations.invalidate(),
      ]);
      toast("Брошурата е активна на началната страница.");
    },
  });
  const archive = trpc.admin.archiveBrochure.useMutation({
    onSuccess: async () => {
      await utils.admin.brochures.invalidate();
      toast("Брошурата е архивирана.");
    },
  });
  const upload = trpc.admin.uploadBrochure.useMutation({
    onSuccess: async () => {
      await utils.admin.brochures.invalidate();
      toast("Брошурата е качена като неактивна версия.");
    },
    onError: error =>
      toast(error.message || "Брошурата не можа да бъде качена."),
  });
  const uploadPage = trpc.admin.uploadBrochurePage.useMutation();
  const replace = trpc.admin.replaceBrochure.useMutation({
    onSuccess: async (_result, variables) => {
      await Promise.all([
        utils.admin.brochures.invalidate(),
        utils.catalogue.brochure.invalidate(),
        utils.admin.operations.invalidate(),
      ]);
      toast(
        variables.activate === false
          ? "Брошурата е качена като неактивна версия."
          : "Новата брошура е активна на началната страница."
      );
    },
    onError: error =>
      toast(error.message || "Брошурата не можа да бъде заменена."),
  });
  async function handlePdfUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file || !canWriteBrochures) return;
    event.target.value = "";
    if (!file) return;
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    if (!isPdf || file.size > 20 * 1024 * 1024) {
      toast("Изберете PDF файл до 20 MB.");
      return;
    }
    try {
      setProcessing(true);
      const pages = await brochurePagesFromPdf(file);
      const pageUrls: string[] = [];
      for (const page of pages) {
        const stored = await uploadPage.mutateAsync(page);
        pageUrls.push(stored.url);
      }
      replace.mutate({ title: title.trim() || "Промо брошура", pageUrls, activate: activateNow });
    } catch (error) {
      toast(
        error instanceof Error
          ? error.message
          : "PDF файлът не може да бъде обработен."
      );
    } finally {
      setProcessing(false);
    }
  }
  const active = (brochures.data ?? []).find(brochure => brochure.isActive);
  return (
    <section className="admin-workspace">
      <ShellHeading
        section="БРОШУРИ"
        title="Промоционални брошури"
        text="Качете PDF файл, страниците му се подготвят като slideshow и избраната версия се показва на началната страница."
        action={!canWriteBrochures ? <ReadOnlyBadge /> : undefined}
      />
      <section className="admin-brochure-command">
        <div>
          <p className="admin-kicker">АКТИВНА ВЕРСИЯ</p>
          <h2>{active?.title ?? "Няма активна брошура"}</h2>
          <p>
            {active
              ? `${active.pageCount} страници · последна промяна ${active.updatedAt ? formatDate(active.updatedAt) : "—"}`
              : "Качете и активирайте първата брошура."}
          </p>
        </div>
        {active?.pageUrls[0] && <img src={active.pageUrls[0]} alt="" />}
      </section>
      <section className="admin-edit-panel admin-brochure-upload">
        <div className="admin-panel-head">
          <div>
            <p className="admin-kicker">НОВА ВЕРСИЯ</p>
            <h2>Качване на PDF брошура</h2>
          </div>
          <span className="admin-count">до 16 страници · до 20 MB</span>
        </div>
        <div className="admin-form-grid">
          <label>
            Заглавие на брошурата
            <input
              value={title}
              onChange={event => setTitle(event.target.value)}
              disabled={!canWriteBrochures}
              placeholder="напр. Промо брошура · септември 2026"
            />
          </label>
          <label className="admin-checkbox">
            <input
              type="checkbox"
              checked={activateNow}
              disabled={!canWriteBrochures}
              onChange={event => setActivateNow(event.target.checked)}
            />{" "}
            Активирай автоматично след качване
          </label>
        </div>
        <div className="admin-brochure-upload-zone">
          <FileUp size={30} />
          <div>
            <b>
              {processing ||
              uploadPage.isPending ||
              upload.isPending ||
              replace.isPending
                ? "Подготовка и качване..."
                : "Изберете PDF брошура"}
            </b>
            <p>
              PDF страниците се превръщат в оптимизирани JPEG изображения и се
              качват една по една за надеждно homepage slideshow обновяване.
            </p>
          </div>
          <label className="admin-primary">
            <FileUp size={17} /> Избери PDF
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={handlePdfUpload}
              disabled={
                !canWriteBrochures ||
                processing ||
                uploadPage.isPending ||
                upload.isPending ||
                replace.isPending ||
                activate.isPending
              }
            />
          </label>
        </div>
        {(upload.error || replace.error || uploadPage.error) && (
          <p className="admin-form-error">
            {upload.error?.message ??
              replace.error?.message ??
              uploadPage.error?.message}
          </p>
        )}
      </section>
      <section className="admin-panel">
        <div className="admin-panel-head">
          <div>
            <p className="admin-kicker">ВЕРСИИ</p>
            <h2>История на брошурите</h2>
          </div>
          <span className="admin-count">
            {brochures.data?.length ?? 0} версии
          </span>
        </div>
        {brochures.isLoading ? (
          <LoadingState />
        ) : (
          <div className="admin-brochure-list">
            {(brochures.data ?? []).map((brochure: AdminBrochure) => (
              <article
                key={brochure.id}
                className={brochure.isActive ? "is-active" : ""}
              >
                <img src={brochure.pageUrls[0]} alt="" />
                <div>
                  <div className="admin-brochure-record-head">
                    <span
                      className={`admin-status ${brochure.isActive ? "availability-in_stock" : brochure.isArchived ? "availability-out_of_stock" : "availability-on_request"}`}
                    >
                      {brochure.isActive
                        ? "Активна"
                        : brochure.isArchived
                          ? "Архив"
                          : "Неактивна"}
                    </span>
                    <small>{brochure.pageCount} страници</small>
                  </div>
                  <h3>{brochure.title}</h3>
                  <p>
                    {brochure.updatedAt
                      ? `Променена ${formatDate(brochure.updatedAt)}`
                      : "Нова версия"}
                  </p>
                  <div className="admin-brochure-actions">
                    {brochure.sourcePdfUrl && (
                      <a
                        href={brochure.sourcePdfUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Download size={15} /> PDF
                      </a>
                    )}
                    {canWriteBrochures && !brochure.isActive && !brochure.isArchived && (
                      <button
                        type="button"
                        className="admin-primary"
                        disabled={activate.isPending}
                        onClick={() => {
                          if (canWriteBrochures) activate.mutate({ id: brochure.id });
                        }}
                      >
                        <FileCheck2 size={15} /> Активирай
                      </button>
                    )}
                    {canWriteBrochures && !brochure.isActive && !brochure.isArchived && (
                      <button
                        type="button"
                        className="admin-text-action"
                        disabled={archive.isPending}
                        onClick={() => {
                          if (canWriteBrochures) archive.mutate({ id: brochure.id });
                        }}
                      >
                        <Archive size={15} /> Архивирай
                      </button>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </section>
  );
}

function ActivityLine({
  activity,
  detailed = false,
}: {
  activity: {
    id: number;
    action: string;
    entityType: string;
    metadata: Record<string, unknown>;
    createdAt: Date;
    adminName: string;
  };
  detailed?: boolean;
}) {
  const label: Record<string, string> = {
    "product.created": "добави артикул",
    "product.updated": "обнови артикул",
    "product.archived": "премахна артикул от сайта",
    "product.restored": "възстанови артикул",
    "category.created": "добави категория",
    "category.updated": "обнови категория",
    "inventory.adjusted": "коригира наличност",
    "promotion.updated": "обнови промоция",
    "order.updated": "обнови заявка",
    "product_image.uploaded": "качи изображение",
    "brochure.uploaded": "качи брошура",
    "brochure.activated": "активира брошура",
    "brochure.archived": "архивира брошура",
    "customer_profiles.imported": "импортира клиентски профили",
    "customer_orders.imported": "импортира исторически поръчки",
    "role.created": "създаде роля",
    "role.updated": "обнови роля",
    "role.deleted": "изтри роля",
    "customer.role_assigned": "назначи роля на клиент",
  };
  return (
    <div className="admin-activity-row">
      <span className="admin-activity-dot" />
      <div>
        <b>
          {activity.adminName} {label[activity.action] ?? activity.action}
        </b>
        <p>
          {String(
            activity.metadata.name ??
              activity.metadata.title ??
              activity.metadata.slug ??
              activity.entityType
          )}
          {activity.metadata.delta
            ? ` · промяна: ${String(activity.metadata.delta)}`
            : ""}
        </p>
      </div>
      {detailed && <small>{formatDate(activity.createdAt)}</small>}
    </div>
  );
}
function OrderCard({
  order,
}: {
  order: AdminOrder;
}) {
  return (
    <Link href={`/admin/requests/${order.id}`} className="admin-order-card admin-order-card-link">
      <div className="admin-order-product">
        <img src={order.productImageUrl} alt="" />
        <div>
          <p className="admin-kicker">{order.requestNumber}</p>
          <h3>{order.productName}</h3>
          <span>
            Количество: {order.quantity}
            {order.totalEur
              ? ` · ${Number(order.totalEur).toFixed(2)}€`
              : " · По запитване"}
          </span>
          {order.items && order.items.length > 1 && (
            <ul className="admin-order-items">
              {order.items.map(item => (
                <li key={item.id}>
                  {item.productName} × {item.quantity}
                  {item.totalEur
                    ? ` · ${Number(item.totalEur).toFixed(2)}€`
                    : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className="admin-order-contact">
        <b>{order.fullName}</b>
        <span>{order.email}</span>
        <span>{order.phone}</span>
        <span>
          {order.address}, {order.region ? `${order.region}, ` : ""}
          {order.postcode} {order.city}
        </span>
        <small>{formatDate(order.createdAt)}</small>
      </div>
      <div className="admin-order-actions">
        <span className={`admin-order-status admin-order-status-${order.status}`}>{statusLabels[order.status]}</span>
        <b>Отвори заявката →</b>
      </div>
    </Link>
  );
}
function ContactEnquiryCard({
  enquiry,
}: {
  enquiry: AdminContactEnquiry;
}) {
  return (
    <Link href={`/admin/enquiries/${enquiry.id}`} className="admin-order-card admin-order-card-link">
      <div className="admin-order-product">
        <div>
          <p className="admin-kicker">{enquiry.referenceNumber}</p>
          <h3>{enquiry.subject}</h3>
          <span>{enquiry.message}</span>
        </div>
      </div>
      <div className="admin-order-contact">
        <b>{enquiry.fullName}</b>
        <a href={`mailto:${enquiry.email}`}>{enquiry.email}</a>
        {enquiry.phone && (
          <a href={`tel:${enquiry.phone.replace(/[^0-9+]/g, "")}`}>
            {enquiry.phone}
          </a>
        )}
        <small>{formatDate(enquiry.createdAt)}</small>
      </div>
      <div className="admin-order-actions">
        <span className={`admin-order-status admin-order-status-${enquiry.status}`}>{contactEnquiryStatusLabels[enquiry.status]}</span>
        <b>Отвори запитването →</b>
      </div>
    </Link>
  );
}
function LoadingState() {
  return (
    <div className="admin-loading">
      <Loader2 size={22} className="animate-spin" /> Зареждане на данни…
    </div>
  );
}
function ErrorState() {
  return (
    <div className="admin-error">
      Данните не могат да бъдат заредени в момента. Обновете страницата или
      проверете достъпа си.
    </div>
  );
}
function EmptyState({
  icon: Icon,
  title,
  text,
}: {
  icon: typeof Archive;
  title: string;
  text: string;
}) {
  return (
    <div className="admin-empty">
      <Icon size={25} />
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}
function emptyProductForm(categoryId: number): ProductForm {
  return {
    categoryId,
    subcategoryIds: [],
    slug: "",
    slugMode: "automatic",
    seoTitle: "",
    seoDescription: "",
    seoKeywords: "",
    seoRobots: "index,follow",
    sku: "",
    brand: "",
    name: "",
    description: "",
    imageUrl: "",
    galleryText: "",
    imageAlt: "",
    priceEur: "",
    oldPriceEur: "",
    discountLabel: "",
    colorName: "",
    colorRgb: "#d71920",
    variantGroup: "",
    variantLabel: "",
    availability: "on_request",
    stockQuantity: "0",
    technicalRows: [{ label: "", value: "" }],
    isActive: true,
  };
}

function AdminWorkspace({
  staff,
  isLoading,
  error,
}: {
  staff: StaffPermissionState | null | undefined;
  isLoading: boolean;
  error: boolean;
}) {
  const [location, setLocation] = useLocation();
  const permissions = staff?.role.slug === "admin" ? ALL_PERMISSIONS : (staff?.permissions ?? []);
  const redirectPath =
    location === "/admin" && !can(permissions, "dashboard.read")
      ? firstAdminPath(permissions)
      : null;

  useEffect(() => {
    if (redirectPath && redirectPath !== location) setLocation(redirectPath);
  }, [location, redirectPath, setLocation]);

  if (isLoading) return <LoadingState />;
  if (error || !staff || !staff.canAccess) return <AccessDeniedState />;
  if (redirectPath) {
    return <AccessDeniedState text="Пренасочване към първата разрешена секция…" />;
  }
  if ((location === "/admin/ai-content" || location === "/admin/manual-content" || location === "/admin/database") && staff?.role.slug !== "admin" && staff?.source !== "manus") {
    return <AccessDeniedState text="Тази секция е достъпна само за администратор." />;
  }
  if (!canVisitAdminSection(permissions, location)) {
    return <AccessDeniedState />;
  }

  if (location === "/admin") return <AdminOverview permissions={permissions} />;
  if (location === "/admin/products") return <AdminProducts permissions={permissions} />;
  if (location === "/admin/inventory") return <AdminInventory permissions={permissions} />;
  if (location === "/admin/promotions") return <AdminPromotions permissions={permissions} />;
  if (location === "/admin/brochures") return <AdminBrochures permissions={permissions} />;
  if (location === "/admin/categories") return <AdminCategories permissions={permissions} />;
  if (location === "/admin/orders") return <AdminOrders permissions={permissions} />;
  if (location === "/admin/enquiries") return <AdminContactEnquiries permissions={permissions} />;
  if (location === "/admin/customers") return <AdminCustomers permissions={permissions} />;
  if (location === "/admin/legacy-orders") return <AdminLegacyOrders permissions={permissions} />;
  if (location === "/admin/activity") return <AdminActivity permissions={permissions} />;
  if (location === "/admin/users-roles") return <AdminUsersRoles />;
  if (location === "/admin/ai-content") return <AdminAIContent />;
  if (location === "/admin/manual-content") return <AdminManualContent />;
  if (location === "/admin/database") return <AdminDatabaseTransfer />;
  return <AccessDeniedState text="Непознат административен маршрут." />;
}
export default function Admin() {
  const staffQuery = trpc.staff.me.useQuery();
  return (
    <DashboardLayout>
      <AdminWorkspace
        staff={staffQuery.data}
        isLoading={staffQuery.isLoading}
        error={Boolean(staffQuery.error)}
      />
    </DashboardLayout>
  );
}
