/**
 * src/observability/logger.ts
 *
 * Structured logger wrapping pino.
 *
 * MNC practice: Structured logging (JSON) vs plain console.log
 * ──────────────────────────────────────────────────────────────
 * In production, logs are ingested by Datadog, Grafana Loki,
 * AWS CloudWatch, etc. These tools search/filter JSON fields —
 * they cannot parse free-form strings reliably.
 *
 * BAD:  console.log(`Request from ${name} took ${ms}ms`)
 * GOOD: logger.info({ provider: name, latencyMs: ms }, "Request completed")
 *
 * The second form lets you query: latencyMs > 2000 AND provider = "gemini"
 *
 * Request correlation ID
 * ──────────────────────────────────────────────────────────────
 * Every request gets a unique ID. Every log line emitted during
 * that request includes this ID via a child logger. This lets you
 * trace one request across all log lines in a high-concurrency system.
 */

import pino from "pino";

export type Logger = pino.Logger;

export function createLogger(level: string): Logger {
  const isDev = process.env["NODE_ENV"] !== "production";

  return pino({
    level,
    // Development: pretty-print for humans
    // Production: raw JSON for log aggregators
    transport: isDev
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "HH:MM:ss",
            ignore: "pid,hostname",
          },
        }
      : undefined,
    // Base fields included on every single log line
    base: {
      service: "llm-gateway",
      version: process.env["npm_package_version"] ?? "unknown",
    },
    // Redact sensitive fields — logged as "[Redacted]" so you know
    // the field existed without the value being exposed in logs
    redact: {
      paths: [
        "*.apiKey",
        "*.password",
        "*.authorization",
        "req.headers.authorization",
      ],
      censor: "[Redacted]",
    },
  });
}

/**
 * Creates a child logger with a fixed requestId field.
 * Every log line from this child automatically includes the request ID.
 *
 * Usage:
 *   const reqLogger = childLogger(logger, requestId);
 *   reqLogger.info({ provider: "gemini" }, "Dispatching request");
 *   // output: { requestId: "abc-123", provider: "gemini", msg: "Dispatching request" }
 */
export function childLogger(parent: Logger, requestId: string): Logger {
  return parent.child({ requestId });
}
