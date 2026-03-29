/**
 * src/config/loader.ts
 *
 * Loads and validates all environment variables at startup.
 * The entire app receives a typed Config object — no raw
 * process.env access anywhere else in the codebase.
 *
 * MNC practice: Fail fast on bad config.
 * A misconfigured service that starts up and silently breaks at
 * runtime is far harder to debug than one that refuses to start
 * with a clear, actionable error message.
 */

import { z } from "zod";

// ── Schema ────────────────────────────────────────────────────────────────────
const ConfigSchema = z.object({
  // Server
  port: z.coerce.number().int().min(1).max(65535).default(8080),
  host: z.string().default("0.0.0.0"),
  nodeEnv: z.enum(["development", "production", "test"]).default("development"),

  // Auth
  gatewayApiKey: z.string().min(16, "GATEWAY_API_KEY must be at least 16 chars"),

  // Database
  databaseUrl: z.string().default("./data/gateway.db"),

  // Logging
  logLevel: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),

  // Admin
  adminEnabled: z.coerce.boolean().default(true),
  adminUsername: z.string().default("admin"),
  adminPassword: z.string().min(8, "ADMIN_PASSWORD must be at least 8 chars"),

  // Routing
  defaultRoutingStrategy: z
    .enum(["round-robin", "least-load", "cost-aware"])
    .default("round-robin"),

  // Circuit breaker
  circuitBreakerThreshold: z.coerce.number().int().min(1).default(5),
  circuitBreakerResetSeconds: z.coerce.number().int().min(5).default(30),
});

export type Config = z.infer<typeof ConfigSchema>;

// ── Loader ────────────────────────────────────────────────────────────────────
export function loadConfig(): Config {
  const raw = {
    port: process.env["PORT"],
    host: process.env["HOST"],
    nodeEnv: process.env["NODE_ENV"],
    gatewayApiKey: process.env["GATEWAY_API_KEY"],
    databaseUrl: process.env["DATABASE_URL"],
    logLevel: process.env["LOG_LEVEL"],
    adminEnabled: process.env["ADMIN_ENABLED"],
    adminUsername: process.env["ADMIN_USERNAME"],
    adminPassword: process.env["ADMIN_PASSWORD"] ?? "changeme123",
    defaultRoutingStrategy: process.env["DEFAULT_ROUTING_STRATEGY"],
    circuitBreakerThreshold: process.env["CIRCUIT_BREAKER_THRESHOLD"],
    circuitBreakerResetSeconds: process.env["CIRCUIT_BREAKER_RESET_SECONDS"],
  };

  const result = ConfigSchema.safeParse(raw);

  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");

    console.error(`\nInvalid configuration:\n\n${issues}\n`);
    console.error("Copy .env.example to .env and fill in the required values.\n");
    process.exit(1);
  }

  return result.data;
}
