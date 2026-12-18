import express from "express";
import type { AddressInfo } from "node:net";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getStaffAccessMock = vi.hoisted(() => vi.fn());
vi.mock("./accessControl", () => ({ getStaffAccess: getStaffAccessMock }));

import { registerJsonBodyParsers } from "./_core/bodyLimits";

/** Real Express + real socket: answers 200 with the parsed body size, or Express's 413 when the parser refuses it. */
async function post(path: string, bytes: number, env = "test") {
  const app = express();
  app.set("env", env); // Express prints error stacks in every env except "test"
  registerJsonBodyParsers(app);
  app.post("/api/trpc/*", (req, res) => { res.json({ size: JSON.stringify(req.body).length }); });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/api/trpc/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ data: "x".repeat(bytes) }) });
    return response.status;
  } finally {
    server.close();
  }
}

const staff = (permissions: string[], slug = "custom") => ({ canAccess: true, permissions, role: { slug } });
const THREE_MB = 3 * 1024 * 1024;

describe("request body limits", () => {
  beforeEach(() => getStaffAccessMock.mockReset());

  it("keeps ordinary requests working", async () => {
    getStaffAccessMock.mockResolvedValue(null);
    expect(await post("catalogue.createOrderRequest", 10_000)).toBe(200);
  });

  it("refuses a large body from an anonymous visitor, on public and on upload procedures", async () => {
    getStaffAccessMock.mockResolvedValue(null);
    expect(await post("catalogue.createOrderRequest", THREE_MB)).toBe(413);
    expect(await post("admin.uploadProductImage", THREE_MB)).toBe(413);
  });

  it("accepts a large upload only from staff holding that upload's permission", async () => {
    getStaffAccessMock.mockResolvedValue(staff(["products.write"]));
    expect(await post("admin.uploadProductImage", THREE_MB)).toBe(200);
    expect(await post("admin.uploadProductImage,admin.summary", THREE_MB)).toBe(200); // batched with another call
    expect(await post("admin.updateProduct", THREE_MB)).toBe(413); // not an upload
    getStaffAccessMock.mockResolvedValue(staff(["orders.write"]));
    expect(await post("admin.uploadProductImage", THREE_MB)).toBe(413);
  });

  it("reserves database imports for the administrator role", async () => {
    getStaffAccessMock.mockResolvedValue(staff(["products.write", "database.import"]));
    expect(await post("admin.databaseImport", THREE_MB)).toBe(413);
    getStaffAccessMock.mockResolvedValue(staff([], "admin"));
    expect(await post("admin.databaseImport", THREE_MB)).toBe(200);
  });

  it("answers an oversized body with 413 without printing a stack trace (outside tests too)", async () => {
    getStaffAccessMock.mockResolvedValue(null);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await post("catalogue.createOrderRequest", THREE_MB, "production")).toBe(413);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });
});
