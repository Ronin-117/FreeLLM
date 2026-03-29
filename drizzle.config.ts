import type { Config } from "drizzle-kit";

/**
 * drizzle.config.ts
 *
 * Drizzle Kit configuration — used by CLI commands:
 *   bun run db:generate  → reads schema.ts, generates SQL migration files
 *   bun run db:migrate   → applies pending migrations
 *   bun run db:studio    → opens Drizzle Studio (visual DB browser)
 */
export default {
  schema: "./src/db/schema.ts",
  out: "./src/db/migrations",
  dialect: "sqlite",
  dbCredentials: {
    url: process.env["DATABASE_URL"] ?? "./data/gateway.db",
  },
} satisfies Config;
