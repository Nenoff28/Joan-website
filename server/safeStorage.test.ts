import { afterEach, describe, expect, it } from "vitest";
import { persistIfChanged, readStorage } from "../client/src/lib/safeStorage";

const setWindow = (localStorage: unknown) => { (globalThis as any).window = { localStorage }; };
afterEach(() => { delete (globalThis as any).window; });

function memoryStorage() {
  const data = new Map<string, string>();
  let writes = 0;
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { writes += 1; data.set(key, value); }, get writes() { return writes; } };
}

describe("safe storage", () => {
  it("reads nothing and writes nothing, without throwing, when the browser blocks storage", () => {
    setWindow({ getItem: () => { throw new DOMException("blocked", "SecurityError"); }, setItem: () => { throw new DOMException("blocked", "SecurityError"); } });
    expect(readStorage("joan-cart")).toBeNull();
    expect(persistIfChanged("joan-cart", "[]")).toBe(false);
  });

  it("also survives a browser where window.localStorage itself throws on access", () => {
    (globalThis as any).window = Object.defineProperty({}, "localStorage", { get() { throw new DOMException("blocked", "SecurityError"); } });
    expect(readStorage("joan-cart")).toBeNull();
    expect(persistIfChanged("joan-cart", "[]")).toBe(false);
  });

  it("skips a write that would store the same value, so a tab echoing another tab's change cannot loop", () => {
    const storage = memoryStorage();
    setWindow(storage);
    expect(persistIfChanged("joan-cart", '[{"slug":"a","quantity":1}]')).toBe(true);
    expect(persistIfChanged("joan-cart", '[{"slug":"a","quantity":1}]')).toBe(false);
    expect(storage.writes).toBe(1);
  });
});
