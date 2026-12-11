// Uploaded files live on the app server's disk, under the static media folder served at /media/.
// Stored URLs keep the historical /manus-storage/{key} prefix: thousands of catalogue rows use it,
// and registerStorageProxy() + publicMediaUrl() map it to the same local files.

import fs from "node:fs";
import path from "node:path";

function normalizeKey(relKey: string): string {
  return relKey.replace(/^\/+/, "");
}

function appendHashSuffix(relKey: string): string {
  const hash = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const lastDot = relKey.lastIndexOf(".");
  if (lastDot === -1) return `${relKey}_${hash}`;
  return `${relKey.slice(0, lastDot)}_${hash}${relKey.slice(lastDot)}`;
}

/**
 * Keys get an `uploads/` prefix because publicMediaUrl() rewrites catalogue/ and brochures/
 * keys to pre-converted .webp files, which a raw upload does not have.
 * shortcut: files live on the app server's disk; move to object storage before running several instances.
 */
export function localUploadDir(): string | null {
  if (process.env.LOCAL_UPLOAD_DIR?.trim()) return path.resolve(process.env.LOCAL_UPLOAD_DIR.trim());
  // Production has no default: every build empties dist/, so uploads need a folder outside it.
  return process.env.NODE_ENV === "production" ? null : path.resolve(process.cwd(), "client/public/media");
}

export async function storagePut(
  relKey: string,
  data: Buffer | Uint8Array | string,
  _contentType = "application/octet-stream",
): Promise<{ key: string; url: string }> {
  const root = localUploadDir();
  if (!root) throw new Error("Uploads are not configured: set LOCAL_UPLOAD_DIR to a persistent folder outside dist/.");
  const key = appendHashSuffix(`uploads/${normalizeKey(relKey)}`);
  const file = path.resolve(root, key);
  if (!file.startsWith(root + path.sep)) throw new Error("Invalid storage key.");
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, typeof data === "string" ? Buffer.from(data) : data);
  return { key, url: `/manus-storage/${key}` };
}
