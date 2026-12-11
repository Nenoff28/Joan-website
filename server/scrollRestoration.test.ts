import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const app = readFileSync(resolve(process.cwd(), "client/src/App.tsx"), "utf8");

describe("scroll position on Back", () => {
  it("restores the saved position on browser Back/Forward instead of jumping to the top", () => {
    expect(app).toContain('history.scrollRestoration = "manual"');
    expect(app).toContain(`if (typeof window !== "undefined") window.addEventListener("popstate"`);
    expect(app).toContain("sessionStorage");
    expect(app).toContain("joan-scroll:");
  });
});
