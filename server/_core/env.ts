export const ENV = {
  get customerSessionSecret() {
    return process.env.JOAN_CUSTOMER_SESSION_SECRET ?? process.env.JWT_SECRET ?? "";
  },
  databaseUrl: process.env.DATABASE_URL ?? "",
  isProduction: process.env.NODE_ENV === "production",
};
