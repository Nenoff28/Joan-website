import express from "express";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { clientAddress, trustProxySetting } from "./_core/clientAddress";

/** Real Express + real socket: the address comes from Express's own `trust proxy` handling, not from parsing headers by hand. */
async function addressSeen(trustProxy: string | undefined, forwardedFor?: string) {
  const app = express();
  app.set("trust proxy", trustProxySetting(trustProxy));
  app.get("/", (req, res) => { res.send(clientAddress(req)); });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/`, { headers: forwardedFor ? { "x-forwarded-for": forwardedFor } : {} });
    return await response.text();
  } finally {
    server.close();
  }
}

describe("client address behind a trusted proxy", () => {
  it("by default trusts only a proxy on the same machine and takes the hop it added", async () => {
    expect(await addressSeen(undefined, "6.6.6.6, 203.0.113.9")).toBe("203.0.113.9");
  });

  it("ignores X-Forwarded-For entirely when no proxy is trusted (a direct visitor cannot spoof it)", async () => {
    expect(await addressSeen("false", "6.6.6.6")).toBe("127.0.0.1");
  });

  it("a visitor-supplied first hop never changes the rate-limit key", async () => {
    const a = await addressSeen(undefined, "1.1.1.1, 203.0.113.9");
    const b = await addressSeen(undefined, "2.2.2.2, 203.0.113.9");
    expect(a).toBe(b);
  });

  it("parses the TRUST_PROXY setting", () => {
    expect(trustProxySetting(undefined)).toBe("loopback");
    expect(trustProxySetting(" 2 ")).toBe(2);
    expect(trustProxySetting("false")).toBe(false);
    expect(trustProxySetting("loopback, 10.0.0.0/8")).toBe("loopback, 10.0.0.0/8");
    expect(() => trustProxySetting("true")).toThrow();
  });
});
