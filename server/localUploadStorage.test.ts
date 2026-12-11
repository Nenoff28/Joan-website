import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { publicMediaUrl } from "../client/src/lib/media";

// Admin uploads (product/category images, brochures) are written to the local media folder
// and served unchanged from /media/ (the stored URL keeps the historical /manus-storage/ prefix).
describe("storagePut on the app server disk", () => {
  const saved = { url: process.env.BUILT_IN_FORGE_API_URL, key: process.env.BUILT_IN_FORGE_API_KEY, dir: process.env.LOCAL_UPLOAD_DIR, env: process.env.NODE_ENV };
  let dir = "";
  afterEach(() => {
    if (saved.url === undefined) delete process.env.BUILT_IN_FORGE_API_URL; else process.env.BUILT_IN_FORGE_API_URL = saved.url;
    if (saved.key === undefined) delete process.env.BUILT_IN_FORGE_API_KEY; else process.env.BUILT_IN_FORGE_API_KEY = saved.key;
    if (saved.dir === undefined) delete process.env.LOCAL_UPLOAD_DIR; else process.env.LOCAL_UPLOAD_DIR = saved.dir;
    if (saved.env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved.env;
    if (dir) rmSync(dir, { recursive: true, force: true });
    vi.resetModules();
  });

  it("writes the file under uploads/ and returns a /manus-storage URL that maps to the same file", async () => {
    dir = mkdtempSync(join(tmpdir(), "joan-upload-"));
    process.env.LOCAL_UPLOAD_DIR = dir;
    const { storagePut } = await import("./storage");
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const stored = await storagePut("catalogue/admin/test-image.png", bytes, "image/png");
    expect(stored.url).toMatch(/^\/manus-storage\/uploads\/catalogue\/admin\/test-image_[0-9a-f]{8}\.png$/);
    expect(publicMediaUrl(stored.url)).toBe(stored.url.replace("/manus-storage/", "/media/"));
    const file = join(dir, stored.key);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file)).toEqual(bytes);
  });

  it("stays on local disk even when old Manus Forge variables are still set", async () => {
    dir = mkdtempSync(join(tmpdir(), "joan-upload-"));
    process.env.LOCAL_UPLOAD_DIR = dir;
    process.env.BUILT_IN_FORGE_API_URL = "https://forge.invalid";
    process.env.BUILT_IN_FORGE_API_KEY = "leftover-key";
    vi.resetModules();
    const { storagePut } = await import("./storage");
    const stored = await storagePut("catalogue/admin/leftover.png", Buffer.from("x"), "image/png");
    expect(existsSync(join(dir, stored.key))).toBe(true);
  });

  it("refuses production uploads without LOCAL_UPLOAD_DIR, since each build wipes dist/", async () => {
    delete process.env.LOCAL_UPLOAD_DIR;
    process.env.NODE_ENV = "production";
    vi.resetModules();
    const { storagePut } = await import("./storage");
    await expect(storagePut("catalogue/admin/x.png", Buffer.from("x"), "image/png")).rejects.toThrow(/LOCAL_UPLOAD_DIR/);
  });

  it("refuses keys that escape the upload folder", async () => {
    dir = mkdtempSync(join(tmpdir(), "joan-upload-"));
    process.env.LOCAL_UPLOAD_DIR = dir;
    const { storagePut } = await import("./storage");
    await expect(storagePut("../../evil.png", Buffer.from("x"), "image/png")).rejects.toThrow();
  });
});
