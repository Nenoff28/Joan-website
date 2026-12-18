import "dotenv/config";
import express, { type Express } from "express";
import compression from "compression";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerGoogleCustomerAuthRoutes } from "../googleCustomerAuth";
import { applySecurityHeaders } from "./security";
import { registerJsonBodyParsers } from "./bodyLimits";
import { trustProxySetting } from "./clientAddress";
import { ENV } from "./env";
import { registerStorageProxy } from "./storageProxy";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import type { Server } from "http";

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => server.close(() => resolve(true)));
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) return port;
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

/** Builds all public, API, auth, storage and SSR routes without opening a port. */
export async function createApp(server?: Server): Promise<Express> {
  const app = express();
  app.disable("x-powered-by");
  // req.ip comes from X-Forwarded-For only when the connection is from a trusted proxy (TRUST_PROXY, default loopback).
  app.set("trust proxy", trustProxySetting(process.env.TRUST_PROXY));
  if (process.env.NODE_ENV === "production") app.use(applySecurityHeaders);
  app.use(compression({ threshold: 1024, level: 6 }));
  registerJsonBodyParsers(app);
  registerStorageProxy(app);
  registerGoogleCustomerAuthRoutes(app);
  app.use("/api/trpc", createExpressMiddleware({ router: appRouter, createContext }));
  if (process.env.NODE_ENV === "development") {
    if (!server) throw new Error("A development HTTP server is required for Vite middleware.");
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }
  return app;
}

/** Production listens on exactly PORT: the hosting proxy points there, so quietly moving to the next free port would serve nothing. */
export async function chooseListenPort(preferredPort: number, isProduction = ENV.isProduction) {
  return isProduction ? preferredPort : findAvailablePort(preferredPort);
}

export async function startServer() {
  if (!ENV.customerSessionSecret) {
    const message = "JOAN_CUSTOMER_SESSION_SECRET (or JWT_SECRET) is missing or weaker than 256 bits; generate one with `openssl rand -hex 32`.";
    if (ENV.isProduction) throw new Error(message);
    console.error(`[Security] ${message} Session and quote signing stay disabled until it is set.`);
  }
  const server = createServer();
  const app = await createApp(server);
  server.on("request", app);
  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await chooseListenPort(preferredPort);
  if (port !== preferredPort) console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  server.listen(port, () => console.log(`Server running on http://localhost:${port}/`));
}
