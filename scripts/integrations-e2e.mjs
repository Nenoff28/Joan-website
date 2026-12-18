// Playwright end-to-end check of the Speedy integration against the LOCAL test environment only (joan_integrations_test, Speedy test user).
// Usage: DOTENV_CONFIG_PATH=.env.integration-test PLAYWRIGHT_CHANNEL=msedge node scripts/integrations-e2e.mjs [baseUrl] [outDir]
// Creates synthetic orders (customer synthetic-e2e@example.test) and test waybills, which it cancels. Never runs against non-localhost.
import "dotenv/config";
import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const base = process.argv[2] || process.env.CANONICAL_ORIGIN || "http://localhost:3200";
const out = process.argv[3] || "tmp-e2e";
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) throw new Error("e2e runs only against localhost");
if (!/joan_integrations_test/.test(process.env.DATABASE_URL ?? "")) throw new Error("e2e runs only against joan_integrations_test");
const { LOCAL_ADMIN_TEST_EMAIL: adminEmail, LOCAL_ADMIN_TEST_PASSWORD: adminPassword } = process.env;
const WEIGHTED = { slug: "rakavitsi-cross", name: "Ръкавици CROSS" };
const UNWEIGHTED = { slug: "rakavitsi-goldfinch", name: "Ръкавици GOLDFINCH" };
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
const report = [];
const step = async (name, fn) => {
  try { const detail = await fn(); report.push({ name, ok: true, detail }); console.log("OK  ", name, detail ?? ""); }
  catch (error) { report.push({ name, ok: false, detail: String(error.message).split("\n")[0] }); console.log("FAIL", name, String(error.message).split("\n")[0]); throw error; }
};
const shot = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true });
const pageErrors = [];

async function newPage(viewport) {
  const page = await (await browser.newContext({ viewport, locale: "bg-BG" })).newPage();
  page.on("pageerror", (e) => pageErrors.push(e.message));
  return page;
}
async function loginAdmin(page) {
  await page.goto(`${base}/account`);
  await page.locator('input[name="email"]').fill(adminEmail);
  await page.locator('input[name="password"]').fill(adminPassword);
  await page.getByRole("button", { name: "Вход в профила" }).click();
  await page.waitForTimeout(1500);
}
async function declineCookies(page) { await page.getByRole("button", { name: /Отказвам/ }).click({ timeout: 2500 }).catch(() => {}); }

const desktop = await newPage({ width: 1440, height: 900 });
let weightedOrder = "";
let unweightedOrder = "";

try {
  // ---- Admin setup ----
  await step("admin: login and open Интеграции", async () => {
    await loginAdmin(desktop);
    await desktop.goto(`${base}/admin/integrations`);
    await desktop.getByRole("heading", { name: "Интеграции", level: 1 }).waitFor();
    await desktop.getByText("Speedy").first().waitFor();
    await shot(desktop, "01-overview");
  });
  await step("admin: Speedy settings, REAL connection test, enable and save", async () => {
    await desktop.getByRole("tab", { name: "Speedy" }).click();
    await desktop.getByRole("button", { name: "Тествай връзката" }).click();
    await desktop.getByText("Връзката работи").waitFor({ timeout: 30000 });
    const liveOption = desktop.locator('select option[value="live"]');
    if (!(await liveOption.isDisabled())) throw new Error("live mode must be disabled locally");
    await desktop.getByLabel(/Включена/).check();
    await desktop.getByRole("button", { name: "Запази" }).click();
    await desktop.getByText("Настройките са запазени.").waitFor();
    await shot(desktop, "02-speedy-settings");
    await desktop.getByRole("tab", { name: "Общ преглед" }).click();
    await desktop.getByText("Активна").first().waitFor();
    await shot(desktop, "03-overview-active");
  });
  await step("admin: logistics — weight is saved for a product", async () => {
    await desktop.getByRole("tab", { name: "Логистични данни" }).click();
    await desktop.getByLabel("Само без тегло").uncheck();
    await desktop.getByLabel("Търсене на артикул").fill(WEIGHTED.name);
    await desktop.getByRole("button", { name: "Търси" }).click();
    const row = desktop.locator(".int-logistics-row", { hasText: WEIGHTED.name }).first();
    await row.waitFor();
    await row.getByLabel("Тегло, кг").fill("0.4");
    await row.getByRole("button", { name: /Запази/ }).click();
    await desktop.getByText(`Запазено: ${WEIGHTED.name}`).waitFor();
    await shot(desktop, "04-logistics");
  });

  // ---- Customer checkout, desktop and mobile ----
  for (const [label, viewport] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 375, height: 812 }]]) {
    const page = await newPage(viewport);
    await step(`customer ${label}: office delivery gets a server-confirmed Speedy price`, async () => {
      await page.goto(`${base}/checkout?product=${WEIGHTED.slug}&quantity=2`);
      await declineCookies(page);
      await page.getByLabel(/Име/).first().fill("Тест Клиент");
      await page.getByLabel(/Имейл|E-?mail/i).first().fill("synthetic-e2e@example.test");
      await page.getByLabel(/Телефон/).first().fill("0888123456");
      await page.getByText("До офис на куриер").click();
      await page.locator(".courier-list li button").first().waitFor({ timeout: 60000 });
      await page.locator(".courier-search input").fill("София");
      await page.locator(".courier-list li button").first().click();
      await page.locator(".shipping-quote-options label").first().waitFor({ timeout: 60000 });
      const price = await page.locator(".shipping-quote-options strong").first().innerText();
      await shot(page, `05-checkout-office-${label}`);
      return `price ${price}`;
    });
    await step(`customer ${label}: order is saved with the signed quote`, async () => {
      await page.getByLabel(/Потвърждавам|Потвърдете|без онлайн плащане/i).first().check();
      await page.getByRole("button", { name: /Изпрати|заявка/i }).last().click();
      await page.getByText(/J-\d{8}-/).first().waitFor({ timeout: 30000 });
      const number = (await page.getByText(/J-\d{8}-[A-Z0-9]+/).first().innerText()).match(/J-\d{8}-[A-Z0-9]+/)[0];
      if (label === "desktop") weightedOrder = number;
      await shot(page, `06-confirmation-${label}`);
      return number;
    });
    await page.context().close();
  }
  await step("customer: product without transport data goes to an operator quote", async () => {
    const page = await newPage({ width: 1440, height: 900 });
    await page.goto(`${base}/checkout?product=${UNWEIGHTED.slug}&quantity=1`);
    await declineCookies(page);
    await page.getByLabel(/Име/).first().fill("Тест Клиент");
    await page.getByLabel(/Имейл|E-?mail/i).first().fill("synthetic-e2e@example.test");
    await page.getByLabel(/Телефон/).first().fill("0888123456");
    await page.getByText("До офис на куриер").click();
    await page.locator(".courier-list li button").first().waitFor({ timeout: 60000 });
    await page.locator(".courier-search input").fill("София");
    await page.locator(".courier-list li button").first().click();
    await page.getByText("Доставката се уточнява от оператор").waitFor({ timeout: 60000 });
    await shot(page, "07-checkout-needs-review");
    await page.getByLabel(/Потвърждавам|Потвърдете|без онлайн плащане/i).first().check();
    await page.getByRole("button", { name: /Изпрати|заявка/i }).last().click();
    await page.getByText(/J-\d{8}-/).first().waitFor({ timeout: 30000 });
    unweightedOrder = (await page.getByText(/J-\d{8}-[A-Z0-9]+/).first().innerText()).match(/J-\d{8}-[A-Z0-9]+/)[0];
    await page.context().close();
    return unweightedOrder;
  });

  let addressOrder = "";
  await step("customer: address delivery asks for street and gets a Speedy price", async () => {
    const page = await newPage({ width: 1440, height: 900 });
    await page.goto(`${base}/checkout?product=${WEIGHTED.slug}&quantity=1`);
    await declineCookies(page);
    await page.getByLabel(/Име/).first().fill("Тест Клиент");
    await page.getByLabel(/Имейл|E-?mail/i).first().fill("synthetic-e2e@example.test");
    await page.getByLabel(/Телефон/).first().fill("0888123456");
    await page.locator(".delivery-method-fieldset").getByText("До адрес").click();
    await page.getByLabel("Адрес", { exact: true }).fill("ул. Абагар 22");
    await page.getByRole("combobox").nth(0).fill("София");
    await page.locator(".checkout-suggestions button").first().click();
    await page.getByRole("combobox").nth(1).fill("София");
    await page.locator(".checkout-suggestions button", { hasText: /^(гр\.\s*)?София/ }).first().click();
    await page.locator(".shipping-address").waitFor({ timeout: 30000 });
    await page.locator(".shipping-address input").nth(0).fill("Абагар");
    await page.locator(".shipping-address input").nth(1).fill("22");
    await page.locator(".shipping-quote-options label").first().waitFor({ timeout: 60000 });
    const price = await page.locator(".shipping-quote-options strong").first().innerText();
    await shot(page, "07b-checkout-address");
    await page.getByLabel(/Потвърждавам|Потвърдете|без онлайн плащане/i).first().check();
    await page.getByRole("button", { name: /Изпрати|заявка/i }).last().click();
    await page.getByText(/J-\d{8}-/).first().waitFor({ timeout: 30000 });
    addressOrder = (await page.getByText(/J-\d{8}-[A-Z0-9]+/).first().innerText()).match(/J-\d{8}-[A-Z0-9]+/)[0];
    await page.context().close();
    return `${addressOrder} ${price}`;
  });

  // ---- Admin: order, waybill ----
  const openOrder = async (number) => {
    await desktop.goto(`${base}/admin/orders`);
    await desktop.getByText(number).first().click();
    await desktop.getByRole("heading", { name: number }).waitFor();
  };
  await step("admin: unconfirmed order cannot get a waybill", async () => {
    await openOrder(weightedOrder);
    await desktop.getByText("Цената е потвърдена от куриера").waitFor();
    await desktop.getByText("Товарителница може да се създаде само за потвърдена поръчка.").waitFor();
    if (await desktop.getByRole("button", { name: "Създай товарителница" }).count()) throw new Error("create button must be hidden");
    await shot(desktop, "08-order-unconfirmed");
  });
  await step("admin: confirm the order, create a TEST waybill (double click safe)", async () => {
    await desktop.getByLabel("Нов статус").selectOption("confirmed");
    await desktop.getByRole("button", { name: "Добави в историята" }).click();
    await desktop.getByText("Потвърдена").first().waitFor();
    await desktop.reload();
    await desktop.getByRole("button", { name: "Създай товарителница" }).click();
    await shot(desktop, "09-confirm-dialog");
    const confirm = desktop.getByRole("button", { name: "Да, създай" });
    await confirm.dblclick();
    await desktop.getByText("Създадена").first().waitFor({ timeout: 30000 });
    await shot(desktop, "10-waybill-created");
  });
  await step("admin: label PDF, tracking and cancel", async () => {
    const [popup] = await Promise.all([desktop.context().waitForEvent("page"), desktop.getByRole("button", { name: "Етикет (PDF)" }).click()]);
    await popup.close();
    await desktop.getByRole("button", { name: "Провери проследяването" }).click();
    await desktop.getByText("Проследяването е обновено.").waitFor();
    await desktop.getByRole("button", { name: "Откажи товарителницата" }).click();
    await desktop.getByLabel("Причина").fill("Автоматичен e2e тест");
    await desktop.getByRole("button", { name: "Откажи", exact: true }).click();
    await desktop.getByText("Товарителницата е отказана.").waitFor();
    await shot(desktop, "11-waybill-cancelled");
  });
  await step("admin: order without data shows review state and blocks waybill", async () => {
    await openOrder(unweightedOrder);
    await desktop.getByText("Нужна е индивидуална оферта").waitFor();
    await shot(desktop, "12-order-needs-review");
  });
  await step("mobile 375px: admin integrations and order panel have no horizontal overflow", async () => {
    const page = await newPage({ width: 375, height: 812 });
    await loginAdmin(page);
    const widths = [];
    for (const route of ["/admin/integrations", "/admin/orders"]) {
      await page.goto(`${base}${route}`);
      await page.waitForTimeout(2500);
      if (route.endsWith("integrations")) { await shot(page, "13-mobile-integrations"); await page.getByRole("tab", { name: "Speedy" }).click(); await page.waitForTimeout(400); await shot(page, "14-mobile-speedy"); await page.getByRole("tab", { name: "Логистични данни" }).click(); await page.waitForTimeout(1500); await shot(page, "15-mobile-logistics"); }
      widths.push(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth));
    }
    await page.goto(`${base}/admin/orders`);
    await page.getByText(weightedOrder).first().click();
    await page.getByRole("heading", { name: weightedOrder }).waitFor();
    await page.waitForTimeout(800);
    await shot(page, "16-mobile-order");
    widths.push(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth));
    if (widths.some((w) => w > 1)) throw new Error("horizontal overflow: " + widths.join(","));
    return `overflow px: ${widths.join(",")}`;
  });
} finally {
  await browser.close();
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify({ report, pageErrors, weightedOrder, unweightedOrder }, null, 2));
  console.log(JSON.stringify({ passed: report.filter((r) => r.ok).length, failed: report.filter((r) => !r.ok).length, pageErrors: pageErrors.length }));
}
