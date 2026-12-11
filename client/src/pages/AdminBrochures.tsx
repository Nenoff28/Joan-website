import { trpc } from "@/lib/trpc";
import { formatDate, LoadingState, ReadOnlyBadge, ShellHeading, can, type AdminPageProps } from "./AdminShared";
import { GlobalWorkerOptions, getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorker from "pdfjs-dist/legacy/build/pdf.worker.mjs?url";
import { ChangeEvent, useState } from "react";
import { toast } from "sonner";
import { FileUp, FileCheck2, Download, Archive } from "lucide-react";

GlobalWorkerOptions.workerSrc = pdfWorker;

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

export default function AdminBrochures({ permissions }: AdminPageProps) {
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
          <p className="admin-brochure-state">Активна версия</p>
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
