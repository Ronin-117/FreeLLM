/**
 * src/db/client.ts
 *
 * Database client — creates and exports the Drizzle ORM instance.
 *
 * This is the only place in the codebase that touches better-sqlite3 directly.
 * Everything else uses the typed Drizzle `db` object.
 *
 * MNC practice: Single database client, injected where needed.
 * ──────────────────────────────────────────────────────────────
 * We export a factory function (createDb) rather than a module-level
 * singleton. This means:
 *   - Tests can create an in-memory DB (:memory:) without affecting dev DB
 *   - The path comes from config, not a hardcoded string
 *   - No module-level side effects on import
 *
 * SQLite performance settings:
 * ──────────────────────────────────────────────────────────────
 * We apply three PRAGMA settings that dramatically improve performance
 * for our write-heavy workload (usage events on every request):
 *
 *   WAL mode (Write-Ahead Logging):
 *     Default SQLite mode locks the entire DB for writes.
 *     WAL allows concurrent reads during writes — critical for a server
 *     handling many requests while the dashboard reads usage data.
 *
 *   synchronous = NORMAL:
 *     Default is FULL (fsync after every write — very slow).
 *     NORMAL syncs less frequently — safe for our use case since
 *     losing a few usage events in a crash is acceptable.
 *     Never use OFF (risk of DB corruption on crash).
 *
 *   foreign_keys = ON:
 *     SQLite does NOT enforce foreign keys by default (!).
 *     We enable it so credentials.provider_id actually references providers.id.
 *     Without this, you could insert credentials for non-existent providers.
 */

import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema";
import path from "path";
import fs from "fs";

export type DbClient = ReturnType<typeof createDb>;

export function createDb(databaseUrl: string) {
  // For in-memory databases (:memory:), skip directory creation
  if (databaseUrl !== ":memory:") {
    // Ensure the data directory exists
    const dir = path.dirname(databaseUrl);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const sqlite = new Database(databaseUrl);

  // Performance and correctness pragmas
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("foreign_keys = ON");

  // Return a fully typed Drizzle instance
  // The schema parameter gives Drizzle knowledge of all tables
  return drizzle(sqlite, { schema });
}
