import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

function cleanConfigValue(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const stripped = value.replace(/\s+#.*$/, "").trim();
  return stripped.length > 0 ? stripped : undefined;
}

const ConfigSchema = z.object({
  port: z.coerce.number().int().min(1).max(65535).default(3000),
  host: z.string().default("0.0.0.0"),
  nodeEnv: z.enum(["development", "production", "test"]).default("development"),
  dataDir: z.string().min(1),
  corsOrigins: z.string().default("*"),
  logLevel: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
  requestTimeoutMs: z.coerce.number().int().min(1000).max(180_000).default(45_000),
  circuitBreakerThreshold: z.coerce.number().int().min(1).max(20).default(2),
  circuitBreakerResetSeconds: z.coerce.number().int().min(5).max(600).default(45),
  sessionSecret: z.string().optional(),
  appName: z.string().default("FreeLLM"),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

export function loadConfig(): AppConfig {
  const defaultDataDir = fs.existsSync("/app/data") ? "/app/data" : path.resolve(process.cwd(), "data");

  const parsed = ConfigSchema.safeParse({
    port: cleanConfigValue(process.env.PORT),
    host: cleanConfigValue(process.env.HOST),
    nodeEnv: cleanConfigValue(process.env.NODE_ENV),
    dataDir: cleanConfigValue(process.env.DATA_DIR) || defaultDataDir,
    corsOrigins: cleanConfigValue(process.env.CORS_ORIGINS),
    logLevel: cleanConfigValue(process.env.LOG_LEVEL)?.toLowerCase(),
    requestTimeoutMs: cleanConfigValue(process.env.REQUEST_TIMEOUT_MS),
    circuitBreakerThreshold: cleanConfigValue(process.env.CIRCUIT_BREAKER_THRESHOLD),
    circuitBreakerResetSeconds: cleanConfigValue(process.env.CIRCUIT_BREAKER_RESET_SECONDS),
    sessionSecret: process.env.SESSION_SECRET?.trim() || undefined,
    appName: cleanConfigValue(process.env.APP_NAME),
  });

  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${details}`);
  }

  return parsed.data;
}
