import { hasPermission, type Permission } from "@shared/permissions";
import { Archive, Loader2 } from "lucide-react";

type StaffPermissionState = { permissions: readonly string[] };
export type AdminPageProps = Pick<StaffPermissionState, "permissions">;

export const can = (permissions: readonly string[], permission: Permission) =>
  hasPermission(permissions, permission);

export function ReadOnlyBadge({ text = "Само преглед" }: { text?: string }) {
  return <span className="admin-count">{text}</span>;
}

export function AccessDeniedState({ text = "Нямате права за тази административна секция." }: { text?: string }) {
  return (
    <section className="admin-workspace" role="alert">
      <div className="admin-error">
        <b>Достъпът е ограничен.</b> {text}
      </div>
    </section>
  );
}

export function ShellHeading({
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

export function LoadingState() {
  return (
    <div className="admin-loading">
      <Loader2 size={22} className="animate-spin" /> Зареждане на данни…
    </div>
  );
}
export function ErrorState() {
  return (
    <div className="admin-error">
      Данните не могат да бъдат заредени в момента. Обновете страницата или
      проверете достъпа си.
    </div>
  );
}
export function EmptyState({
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
export const formatDate = (value: Date | string) =>
  new Date(value).toLocaleString("bg-BG", {
    dateStyle: "medium",
    timeStyle: "short",
  });
/** For queries that rebuild the whole catalogue on the server (seconds): our own saves invalidate them, so tab focus does not need to. */
export const heavyAdminQuery = { staleTime: 5 * 60_000, refetchOnWindowFocus: false } as const;

export const euro = (value: number) =>
  new Intl.NumberFormat("bg-BG", { style: "currency", currency: "EUR" }).format(value);
