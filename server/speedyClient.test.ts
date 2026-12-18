// MOCK tests: fetch is replaced. They prove the client's own behaviour, not that the real Speedy API works (see speedy.live.test.ts).
import { describe, expect, it, vi } from "vitest";
import { SpeedyApiError, createSpeedyClient } from "./couriers/speedy/client";

const cfg = { baseUrl: "https://api.example.test/v1", username: "user-x", password: "secret-pw-123", mode: "test" as const };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function setup(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  const log = vi.fn(async () => {});
  const fetch = vi.fn(fetchImpl) as unknown as typeof globalThis.fetch;
  return { log, fetch, client: createSpeedyClient(cfg, { fetch, log, timeoutMs: 200 }) };
}

describe("Speedy client (mock)", () => {
  it("posts credentials and language, returns the parsed body and logs success without the body", async () => {
    const { client, fetch, log } = setup(async () => json({ services: [{ id: 505 }] }));
    const result = await client.call<{ services: { id: number }[] }>("services", { date: "2026-12-16" }, { operation: "services" });
    expect(result.services[0].id).toBe(505);
    const [url, init] = (fetch as any).mock.calls[0];
    expect(url).toBe("https://api.example.test/v1/services");
    expect(JSON.parse(init.body)).toMatchObject({ userName: "user-x", password: "secret-pw-123", language: "BG", date: "2026-12-16" });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ provider: "speedy", operation: "services", ok: true, isTest: true, httpStatus: 200 }));
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-pw-123");
  });

  it("treats an error object in a 200 response as a failure and does not retry it", async () => {
    const { client, fetch, log } = setup(async () => json({ error: { context: "authentication", code: 100, message: "Invalid credentials" } }));
    await expect(client.call("client", {}, { operation: "client", retries: 2 })).rejects.toMatchObject({ name: "SpeedyApiError", code: "100", retryable: false });
    expect((fetch as any).mock.calls).toHaveLength(1);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: "100" }));
  });

  it("does not retry by default, even on HTTP 503", async () => {
    const { client, fetch } = setup(async () => json({}, 503));
    await expect(client.call("calculate", {}, { operation: "calculate" })).rejects.toBeInstanceOf(SpeedyApiError);
    expect((fetch as any).mock.calls).toHaveLength(1);
  });

  it("retries read operations on HTTP 503 up to the requested count", async () => {
    let n = 0;
    const { client, fetch } = setup(async () => (++n < 3 ? json({}, 503) : json({ ok: true })));
    await expect(client.call("location/office", {}, { operation: "offices", retries: 2 })).resolves.toEqual({ ok: true });
    expect((fetch as any).mock.calls).toHaveLength(3);
  });

  it("reports a timeout as retryable and logs it", async () => {
    const { client, log } = setup((_url, init) => new Promise((_resolve, reject) => (init.signal as AbortSignal).addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError")))));
    await expect(client.call("calculate", {}, { operation: "calculate" })).rejects.toMatchObject({ retryable: true, code: "timeout" });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: "timeout" }));
  });

  it("rejects a non-JSON body", async () => {
    const { client } = setup(async () => new Response("<html>oops</html>", { status: 200, headers: { "Content-Type": "text/html" } }));
    await expect(client.call("client", {}, { operation: "client" })).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("returns PDF bytes from callBinary and turns a JSON error into SpeedyApiError", async () => {
    const pdf = new Response(Buffer.from("%PDF-1.4 test"), { status: 200, headers: { "Content-Type": "application/pdf" } });
    const ok = setup(async () => pdf);
    expect((await ok.client.callBinary("print", { paperSize: "A6", parcels: [] })).subarray(0, 4).toString()).toBe("%PDF");
    const bad = setup(async () => json({ error: { code: 5, message: "No access" } }));
    await expect(bad.client.callBinary("print", {})).rejects.toMatchObject({ code: "5" });
  });
});
