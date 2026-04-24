/**
 * src/db/migrate.ts
 *
 * Migration runner — reads and executes SQL migration files directly.
 *
 * Why not use Drizzle's migrate() helper?
 * ─────────────────────────────────────────
 * Drizzle's bun-sqlite migrator requires a specific _journal.json format
 * (version, dialect, idx fields) that differs from what drizzle-kit generates.
 * Rather than fight the format, we run migrations ourselves — it's just SQL.
 *
 * How it works:
 *   1. Ensure the data directory exists
 *   2. Open a raw SQLite connection
 *   3. Create a __drizzle_migrations tracking table
 *   4. For each .sql file not yet applied, execute it and record it
 */

import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir } from "node:fs/promises";
import path from "node:path";

export async function runMigrations(databaseUrl: string): Promise<void> {
  const migrationsFolder = path.resolve(process.cwd(), "src", "db", "migrations");

  if (!existsSync(migrationsFolder)) {
    console.warn(`[migrate] Migrations folder not found: ${migrationsFolder}`);
    return;
  }

  // Ensure the data directory exists before opening the DB file
  if (databaseUrl !== ":memory:") {
    const dir = path.dirname(path.resolve(process.cwd(), databaseUrl));
    if (!existsSync(dir)) {
      await mkdir(dir, { recursive: true });
    }
  }

  const sqlite = new Database(databaseUrl === ":memory:" ? ":memory:" : databaseUrl);
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA foreign_keys = ON;");

  // Migrations tracking table
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS __drizzle_migrations (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      hash       TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );
  `);

  // Get all .sql files sorted — 0001_ before 0002_ etc.
  const allFiles = await readdir(migrationsFolder);
  const sqlFiles = allFiles.filter((f) => f.endsWith(".sql")).sort();

  let applied = 0;

  for (const file of sqlFiles) {
    const hash = file.replace(".sql", "");

    // Already applied?
    const existing = sqlite.prepare("SELECT id FROM __drizzle_migrations WHERE hash = ?").get(hash);

    if (existing) continue;

    const sqlPath = path.join(migrationsFolder, file);
    const sql = await readFile(sqlPath, "utf-8");

    try {
      sqlite.exec(sql);
      sqlite
        .prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)")
        .run(hash, Date.now());
      applied++;
    } catch (err) {
      console.error(`[migrate] ✗ ${file}: ${String(err)}`);
      sqlite.close();
      throw err; // Abort startup — broken schema is unrecoverable
    }
  }

  if (applied === 0) {
  } else {
  }

  sqlite.close();
}

// Runnable directly: bun run src/db/migrate.ts
if (import.meta.main) {
  const databaseUrl = process.env.DATABASE_URL ?? "./data/gateway.db";
  await runMigrations(databaseUrl);
  process.exit(0);
}
