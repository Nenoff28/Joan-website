import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";

const getDbMock = vi.hoisted(() => vi.fn());
vi.mock("./db", () => ({ getDb: getDbMock }));

import { createContactEnquiry, createOrderRequest, getAdminOrders } from "./catalogueService";

const past = new Date(Date.now() - 86_400_000);
const products = [
  { id: 1, slug: "boia-bial-1", name: "Боя бяла", sku: "B1", imageUrl: "/media/b1.webp", priceEur: "12.99", availability: "in_stock", isActive: true },
  { id: 2, slug: "chetka-2", name: "Четка", sku: "C2", imageUrl: "/media/c2.webp", priceEur: "3.50", availability: "in_stock", isActive: true },
];
/** 15% campaign on product 1 only. */
const promotionRows = [{ productId: 1, campaignId: 9, name: "Зимна", campaignDiscountPercent: "15", campaignFixedPriceEur: null, campaignStartsAt: past, campaignEndsAt: null, linkDiscountPercent: null, fixedPriceEur: null, linkStartsAt: null, linkEndsAt: null }];
const duplicate = () => Object.assign(new Error("Failed query"), { cause: { code: "ER_DUP_ENTRY", errno: 1062 } });

/** Fake drizzle: select chains resolve rows by table; inserts are recorded per table and can be made to fail with a duplicate key. */
function fakeDb(options: { duplicateInserts?: number; rows?: Record<string, unknown[]> } = {}) {
  let failuresLeft = options.duplicateInserts ?? 0;
  const inserted: Array<{ table: string; values: Record<string, unknown> | Array<Record<string, unknown>> }> = [];
  const attemptedNumbers: string[] = [];
  const rowsFor = (table: string): unknown[] =>
    options.rows?.[table] ?? (table === "catalogue_categories" ? [{ total: 1 }] : table === "catalogue_products" ? products : table === "promotion_campaign_products" ? promotionRows : []);
  const select = () => {
    let table = "";
    const chain: Record<string, unknown> = {
      from: (t: Parameters<typeof getTableName>[0]) => { table = getTableName(t); return chain; },
      where: () => chain, innerJoin: () => chain, leftJoin: () => chain, limit: () => chain, orderBy: () => chain, for: () => chain,
      then: (resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(rowsFor(table)).then(resolve, reject),
    };
    return chain;
  };
  const tx = {
    select,
    insert: (t: Parameters<typeof getTableName>[0]) => ({
      values: async (values: Record<string, unknown>) => {
        const table = getTableName(t);
        if (table === "order_requests" || table === "contact_enquiries") {
          attemptedNumbers.push(String(values.requestNumber ?? values.referenceNumber));
          if (failuresLeft > 0) { failuresLeft -= 1; throw duplicate(); }
        }
        inserted.push({ table, values });
        return [{ insertId: 77 }];
      },
    }),
  };
  getDbMock.mockResolvedValue({ ...tx, transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) });
  return { inserted, attemptedNumbers };
}

const customer = { fullName: "Тест Клиент", email: "client@example.test", phone: "0888000000", address: "ул. Тестова 1", city: "София", postcode: "1000" };
const NUMBER = /^J-\d{8}-[0-9A-HJKMNP-TV-Z]{6}$/;

describe("order request", () => {
  beforeEach(() => getDbMock.mockReset());

  it("charges the campaign price rounded to cents, per line and in the total", async () => {
    const { inserted } = fakeDb();
    await createOrderRequest({ ...customer, items: [{ productSlug: "boia-bial-1", quantity: 5 }, { productSlug: "chetka-2", quantity: 2 }] });
    const header = inserted.find((row) => row.table === "order_requests")!.values as Record<string, unknown>;
    const lines = inserted.find((row) => row.table === "order_request_items")!.values as Array<Record<string, unknown>>;
    expect(lines.map((line) => [line.priceEur, line.quantity, line.totalEur])).toEqual([["11.04", 5, "55.20"], ["3.50", 2, "7.00"]]);
    expect(header).toMatchObject({ totalEur: "62.20", quantity: 7, priceEur: null, status: "new" });
  });

  it("uses a number that leaves room for the Speedy reference suffix (ref1 is at most 20 characters)", async () => {
    fakeDb();
    const { requestNumber } = await createOrderRequest({ ...customer, items: [{ productSlug: "chetka-2", quantity: 1 }] });
    expect(requestNumber).toMatch(NUMBER);
    expect(`${requestNumber}-9`.length).toBeLessThanOrEqual(20);
  });

  it("retries with a fresh number when the number is already taken", async () => {
    const { attemptedNumbers, inserted } = fakeDb({ duplicateInserts: 2 });
    const { requestNumber } = await createOrderRequest({ ...customer, items: [{ productSlug: "chetka-2", quantity: 1 }] });
    expect(attemptedNumbers).toHaveLength(3);
    expect(new Set(attemptedNumbers).size).toBe(3);
    expect(requestNumber).toBe(attemptedNumbers[2]);
    expect(inserted.filter((row) => row.table === "order_requests")).toHaveLength(1);
  });

  it("gives up after 3 taken numbers instead of looping", async () => {
    const { attemptedNumbers } = fakeDb({ duplicateInserts: 10 });
    await expect(createOrderRequest({ ...customer, items: [{ productSlug: "chetka-2", quantity: 1 }] })).rejects.toThrow();
    expect(attemptedNumbers).toHaveLength(3);
  });

  it("contact enquiries get the same collision-safe numbers", async () => {
    const { attemptedNumbers } = fakeDb({ duplicateInserts: 1 });
    const { referenceNumber } = await createContactEnquiry({ fullName: "Тест", email: "a@example.test", subject: "Въпрос", message: "Здравейте, имам въпрос." });
    expect(referenceNumber).toMatch(/^C-\d{8}-[0-9A-HJKMNP-TV-Z]{6}$/);
    expect(attemptedNumbers).toHaveLength(2);
  });

  it("admin order list attaches each order's own lines (and none to an order without lines)", async () => {
    fakeDb({ rows: {
      order_requests: [{ id: 1, requestNumber: "J-1" }, { id: 2, requestNumber: "J-2" }, { id: 3, requestNumber: "J-3" }],
      order_request_items: [{ id: 10, orderRequestId: 2 }, { id: 11, orderRequestId: 1 }, { id: 12, orderRequestId: 2 }],
    } });
    const orders = await getAdminOrders();
    expect(orders.map((order) => [order.id, order.items.map((item) => item.id)])).toEqual([[1, [11]], [2, [10, 12]], [3, []]]);
  });
});
