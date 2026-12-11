import { type Express } from "express";
import fs from "fs";
import { type Server } from "http";
import { nanoid } from "nanoid";
import path from "path";
import { createServer as createViteServer } from "vite";
import { buildSsrPrefetch } from "./ssrCaller";
import { canonicalProductRedirect, compose, serveProductionStatic } from "./production";

export async function setupVite(app: Express, server: Server) {
  const { default: viteConfig } = await import("../../vite.config");
  const vite = await createViteServer({ ...viteConfig, configFile: false, server: { middlewareMode: true, hmr: { server }, allowedHosts: true }, appType: "custom" });
  app.get("/cart", (_req, res) => res.redirect(301, "/checkout"));
  app.use(vite.middlewares);
  app.use("*", async (req, res, next) => {
    try {
      if (await canonicalProductRedirect(req, res)) return;
      let template = await fs.promises.readFile(path.resolve(import.meta.dirname, "../..", "client", "index.html"), "utf-8");
      template = template.replace(`src="/src/entry-client.tsx"`, `src="/src/entry-client.tsx?v=${nanoid()}"`);
      template = await vite.transformIndexHtml(req.originalUrl, template);
      template = template.replace("</head>", `<link rel="stylesheet" href="/src/index.css?direct" data-ssr-dev-css></head>`);
      const { render } = await vite.ssrLoadModule("/src/entry-server.tsx");
      const result = await render(req.originalUrl, await buildSsrPrefetch(req, res));
      res.status(result.head.notFound ? 404 : 200).set("Cache-Control", "no-cache").type("html").end(compose(template, result.html, result.head, result.dehydratedState, res.locals.cspNonce));
    } catch (error) { vite.ssrFixStacktrace(error as Error); next(error); }
  });
}

export function serveStatic(app: Express) {
  serveProductionStatic(app, process.env.NODE_ENV === "development" ? path.resolve(import.meta.dirname, "../..", "dist", "public") : undefined);
}
