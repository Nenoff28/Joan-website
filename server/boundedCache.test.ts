import { describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";

const getDbMock = vi.hoisted(() => vi.fn());
vi.mock("./db", () => ({ getDb: getDbMock }));

import { setBounded } from "./_core/boundedCache";
import { getPublicProductBySlug, publicReadCacheSize } from "./catalogueService";
import { createShippingService } from "./couriers/shippingService";

describe("bounded caches", () => {
  it("drops expired entries first, then the oldest, and never exceeds the limit", () => {
    const map = new Map<string, { expiresAt: number }>();
    setBounded(map, "old-expired", { expiresAt: 5 }, 3, 10);
    setBounded(map, "a", { expiresAt: 100 }, 3, 10);
    setBounded(map, "b", { expiresAt: 100 }, 3, 10);
    setBounded(map, "c", { expiresAt: 100 }, 3, 10);
    expect([...map.keys()]).toEqual(["a", "b", "c"]);
    setBounded(map, "d", { expiresAt: 100 }, 3, 10);
    expect([...map.keys()]).toEqual(["b", "c", "d"]);
  });

  it("the public read cache stays bounded when a crawler requests thousands of different products", async () => {
    // Every lookup misses: the seed check sees a non-empty catalogue, the product query returns nothing.
    const select = () => {
      let table = "";
      const chain: Record<string, unknown> = { from: (t: Parameters<typeof getTableName>[0]) => { table = getTableName(t); return chain; } };
      for (const method of ["where", "innerJoin", "leftJoin", "limit", "orderBy"]) chain[method] = () => chain;
      chain.then = (resolve: (rows: unknown[]) => unknown) => Promise.resolve(table === "catalogue_categories" ? [{ total: 1 }] : []).then(resolve);
      return chain;
    };
    getDbMock.mockResolvedValue({ select });
    for (let index = 0; index < 1500; index += 1) await getPublicProductBySlug(`crawler-product-${index}`);
    expect(publicReadCacheSize()).toBeLessThanOrEqual(500);
  });

  it("the courier quote cache and the per-visitor quote limit stay bounded", async () => {
    const econt = { listOffices: vi.fn(async () => []), quote: vi.fn(async () => 5) };
    const service = createShippingService({ econt }, { weightKg: 2, now: () => 0 });
    for (let index = 0; index <= 2000; index += 1) await service.quote("econt", `office-${index}`, `198.51.${index >> 8}.${index & 255}`);
    await service.quote("econt", "office-0", "203.0.113.9");
    expect(econt.quote).toHaveBeenCalledTimes(2002); // office-0 was the oldest of 2001 and had to be fetched again

    // A visitor at the limit is forgotten once 10 000 newer visitors arrive, instead of the map growing forever.
    for (let count = 0; count < 30; count += 1) await service.quote("econt", "office-1", "203.0.113.1");
    await expect(service.quote("econt", "office-1", "203.0.113.1")).rejects.toThrow();
    for (let index = 0; index < 10_000; index += 1) await service.quote("econt", "office-1", `10.${index >> 16}.${(index >> 8) & 255}.${index & 255}`);
    await expect(service.quote("econt", "office-1", "203.0.113.1")).resolves.toEqual({ priceEur: 5 });
  });
});
