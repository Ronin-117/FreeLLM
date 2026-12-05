import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

function cleanConfigValue(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const stripped = value.replace(/#.*$/, "").trim();
  return stripped.length > 0 ? stripped : undefined;
}

function parseIntEnv(
  value: string | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  const cleaned = cleanConfigValue(value);
  if (!cleaned) return fallback;
  const normalized = cleaned.replace(/_/g, "");
  const num = Number.parseInt(normalized, 10);
  if (!Number.isFinite(num) || num < min || num > max) {
    return fallback;
  }
  return num;
}

function parseEnumEnv<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  fallback: T,
): T {
  const cleaned = cleanConfigValue(value)?.toLowerCase();
  if (!cleaned) return fallback;
  return (allowed as readonly string[]).includes(cleaned) ? (cleaned as T) : fallback;
}

const ConfigSchema = z.object({
  port: z.number().int().min(1).max(65535),
  host: z.string().min(1),
  nodeEnv: z.enum(["development", "production", "test"]),
  dataDir: z.string().min(1),
  corsOrigins: z.string().min(1),
  logLevel: z.enum(["trace", "debug", "info", "warn", "error"]),
  requestTimeoutMs: z.number().int().min(1000).max(180_000),
  circuitBreakerThreshold: z.number().int().min(1).max(20),
  circuitBreakerResetSeconds: z.number().int().min(5).max(600),
  sessionSecret: z.string().optional(),
  appName: z.string().min(1),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

export function loadConfig(): AppConfig {
  const defaultDataDir = fs.existsSync("/app/data") ? "/app/data" : path.resolve(process.cwd(), "data");

  return ConfigSchema.parse({
    port: parseIntEnv(process.env.PORT, 1, 65535, 3000),
    host: cleanConfigValue(process.env.HOST) ?? "0.0.0.0",
    nodeEnv: parseEnumEnv(process.env.NODE_ENV, ["development", "production", "test"], "development"),
    dataDir: cleanConfigValue(process.env.DATA_DIR) ?? defaultDataDir,
    corsOrigins: cleanConfigValue(process.env.CORS_ORIGINS) ?? "*",
    logLevel: parseEnumEnv(process.env.LOG_LEVEL, ["trace", "debug", "info", "warn", "error"], "info"),
    requestTimeoutMs: parseIntEnv(process.env.REQUEST_TIMEOUT_MS, 1000, 180_000, 45_000),
    circuitBreakerThreshold: parseIntEnv(process.env.CIRCUIT_BREAKER_THRESHOLD, 1, 20, 2),
    circuitBreakerResetSeconds: parseIntEnv(process.env.CIRCUIT_BREAKER_RESET_SECONDS, 5, 600, 45),
    sessionSecret: process.env.SESSION_SECRET?.trim() || undefined,
    appName: cleanConfigValue(process.env.APP_NAME) ?? "FreeLLM",
  });
}
