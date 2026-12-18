// Local smoke check for the integrations test environment (.env.integration-test): storefront + admin login with the local test admin from .env.
// Usage: node scripts/integrations-smoke.mjs [baseUrl] [outDir]
import "dotenv/config";
import { chromium } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const base = process.argv[2] || process.env.CANONICAL_ORIGIN || "http://localhost:3200";
const outDir = process.argv[3] || "tmp-smoke";
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) throw new Error("smoke check runs only against localhost");
const email = process.env.LOCAL_ADMIN_TEST_EMAIL;
const password = process.env.LOCAL_ADMIN_TEST_PASSWORD;
if (!email || !password) throw new Error("LOCAL_ADMIN_TEST_EMAIL / LOCAL_ADMIN_TEST_PASSWORD are not set");
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
const results = [];
for (const [name, viewport] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 375, height: 812 }]]) {
  const page = await (await browser.newContext({ viewport })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/`);
  await page.getByRole("button", { name: /Отказвам/ }).click({ timeout: 3000 }).catch(() => {});
  await page.screenshot({ path: path.join(outDir, `home-${name}.png`) });
  await page.goto(`${base}/account`);
  await page.getByPlaceholder("email@example.com").fill(email);
  await page.getByPlaceholder("Вашата парола").fill(password);
  await page.getByRole("button", { name: "Вход в профила" }).click();
  await page.waitForTimeout(1500);
  await page.goto(`${base}/admin`);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(outDir, `admin-${name}.png`) });
  results.push({ viewport: name, adminUrl: page.url(), adminTitle: await page.title(), pageErrors: errors.length });
}
await browser.close();
console.log(JSON.stringify(results, null, 2));
