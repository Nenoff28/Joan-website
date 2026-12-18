import net from "node:net";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { chooseListenPort } from "./_core/index";

describe("listen port", () => {
  it("never moves to another port in production, even when PORT is busy", async () => {
    const blocker = net.createServer().listen(0);
    await new Promise((resolve) => blocker.once("listening", resolve));
    const busy = (blocker.address() as AddressInfo).port;
    try {
      expect(await chooseListenPort(busy, true)).toBe(busy);
      expect(await chooseListenPort(busy, false)).not.toBe(busy);
    } finally {
      blocker.close();
    }
  });
});
