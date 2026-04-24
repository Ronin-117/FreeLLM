import type { Config } from "drizzle-kit";

/**
 * drizzle.config.ts
 *
 * Drizzle Kit configuration.
 * Uses bun:sqlite dialect — matches the runtime adapter in src/db/client.ts.
 */
export default {
  schema: "./src/db/schema.ts",
  out: "./src/db/migrations",
  dialect: "sqlite",
  dbCredentials: {
    url: process.env["DATABASE_URL"] ?? "./data/gateway.db",
  },
} satisfies Config;
