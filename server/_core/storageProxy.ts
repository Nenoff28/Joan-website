import express, { type Express } from "express";
import fs from "node:fs";
import path from "node:path";
import { localUploadDir } from "../storage";

/** Serves stored media URLs (/manus-storage/{key}) from the local media folder. */
export function registerStorageProxy(app: Express) {
  // Admin uploads, mounted first so they are served the moment they are written (dev and production).
  const uploadRoot = localUploadDir();
  if (uploadRoot) {
    const uploads = express.static(path.join(uploadRoot, "uploads"), { fallthrough: true, immutable: true, maxAge: "7d" });
    app.use("/media/uploads", uploads);
    app.use("/manus-storage/uploads", uploads);
  } else {
    console.warn("[StorageProxy] LOCAL_UPLOAD_DIR is not set: admin uploads are disabled in production. Set it to a persistent folder outside dist/.");
  }
  const defaultMediaCandidates = process.env.NODE_ENV === "production"
    ? [path.resolve(process.cwd(), "dist/public/media"), path.resolve(process.cwd(), "public/media")]
    : [path.resolve(process.cwd(), "client/public/media")];
  const configuredMediaRoot = process.env.LOCAL_MEDIA_ROOT?.trim();
  const localMediaRoot = configuredMediaRoot || defaultMediaCandidates.find((candidate) => fs.existsSync(candidate)) || "";
  if (!localMediaRoot) {
    console.warn("[StorageProxy] No local media folder found; set LOCAL_MEDIA_ROOT. /manus-storage/ requests will return 404.");
    app.get("/manus-storage/*", (_req, res) => { res.status(404).send("Local media file not found"); });
    return;
  }
  const resolvedRoot = path.resolve(localMediaRoot);
  app.use("/manus-storage", express.static(resolvedRoot, {
    fallthrough: true,
    immutable: true,
    maxAge: "7d",
  }));
  app.get("/manus-storage/*", (req, res) => {
    const key = (req.params as Record<string, string>)[0];
    const webpKey = key?.replace(/\.(?:jpe?g|png|mpo)$/i, ".webp");
    if (!key || !webpKey || webpKey === key) {
      res.status(404).send("Local media file not found");
      return;
    }
    const candidate = path.resolve(resolvedRoot, webpKey);
    if (!candidate.startsWith(`${resolvedRoot}${path.sep}`) || !fs.existsSync(candidate)) {
      res.status(404).send("Local media file not found");
      return;
    }
    res.sendFile(candidate);
  });
  console.log(`[StorageProxy] Serving local media from ${resolvedRoot}`);
}
