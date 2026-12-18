import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { getStaffAccess } from "../accessControl";
import type { Permission } from "../../shared/permissions";
import type { TrpcContext } from "./context";

/** Every request body is capped here; only the uploads/imports below may go up to LARGE_BODY_LIMIT. */
export const DEFAULT_BODY_LIMIT = "2mb";
export const LARGE_BODY_LIMIT = "50mb";

/** tRPC procedures that carry files or dumps, with the right needed to send one ("admin" = the administrator role). Keep in step with routers.ts. */
const LARGE_BODY_PROCEDURES: Record<string, Permission | "admin"> = {
  "admin.databaseImportPreview": "admin",
  "admin.databaseImport": "admin",
  "admin.uploadProductImage": "products.write",
  "admin.uploadCategoryImage": "categories.write",
  "admin.uploadBrochure": "brochures.write",
  "admin.uploadBrochurePage": "brochures.write",
  "admin.previewLegacyOrderImport": "legacy_orders.read",
  "admin.importLegacyOrders": "legacy_orders.import",
};

/** True when this tRPC POST calls an upload/import that the signed-in staff member may run. Decided from the session cookie before the body is read. */
async function mayPostLargeBody(req: Request) {
  if (req.method !== "POST") return false;
  const needed = decodeURIComponent(req.path.replace(/^\/+/, "")).split(",").flatMap((name) => LARGE_BODY_PROCEDURES[name] ?? []);
  if (!needed.length) return false;
  const staff = await getStaffAccess({ req, res: undefined, user: null } as unknown as TrpcContext);
  if (!staff?.canAccess) return false;
  return needed.every((right) => (right === "admin" ? staff.role.slug === "admin" : staff.permissions.includes(right)));
}

/** JSON parsing for the whole app: anonymous visitors can no longer make the server parse 50 MB bodies. */
export function registerJsonBodyParsers(app: Express) {
  const largeJson = express.json({ limit: LARGE_BODY_LIMIT });
  app.use("/api/trpc", (req: Request, res: Response, next: NextFunction) => {
    mayPostLargeBody(req).then((allowed) => (allowed ? largeJson(req, res, next) : next()), next);
  });
  // Skips bodies already parsed above; rejects anything else over the default with 413.
  app.use(express.json({ limit: DEFAULT_BODY_LIMIT }));
  app.use(express.urlencoded({ limit: "1mb", extended: true }));
  // An oversized body is an expected refusal, not a server fault: answer 413 without Express's default stack-trace log.
  app.use((error: { type?: string }, _req: Request, res: Response, next: NextFunction) => {
    if (error?.type !== "entity.too.large") return next(error);
    res.status(413).type("text/plain").send("Заявката е твърде голяма.");
  });
}
