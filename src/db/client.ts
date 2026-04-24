/**
 * src/db/client.ts
 *
 * Database client — Bun-native SQLite via drizzle-orm/bun-sqlite.
 *
 * Why the switch from better-sqlite3:
 * ─────────────────────────────────────
 * better-sqlite3 is a native Node.js addon (compiled C++ binary).
 * Bun cannot load native Node addons — it crashes with ERR_DLOPEN_FAILED.
 *
 * bun:sqlite is Bun's built-in SQLite implementation — written in Zig,
 * compiled directly into the Bun binary. It is:
 *   - Zero dependencies (no node_modules entry needed)
 *   - Faster than better-sqlite3 in benchmarks
 *   - API-compatible enough that Drizzle supports it natively
 *
 * Drizzle provides drizzle-orm/bun-sqlite which wraps bun:sqlite
 * exactly the same way drizzle-orm/better-sqlite3 wrapped that library.
 * Our schema.ts and all queries are completely unchanged.
 *
 * The same three PRAGMAs still apply:
 *   WAL mode     — concurrent reads during writes
 *   synchronous  — NORMAL balances speed vs durability
 *   foreign_keys — enforce referential integrity
 */

import { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import * as schema from "./schema";

export type DbClient = ReturnType<typeof createDb>;

export function createDb(databaseUrl: string) {
  // For in-memory databases (:memory:), skip directory creation
  if (databaseUrl !== ":memory:") {
    const dir = path.dirname(databaseUrl);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const sqlite = new Database(databaseUrl);

  // Performance and correctness pragmas — same as before, different API
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA synchronous = NORMAL;");
  sqlite.exec("PRAGMA foreign_keys = ON;");

  return drizzle(sqlite, { schema });
}
