import { createApp } from "@/app";
import { loadConfig } from "@/config";
import { AppDatabase } from "@/db/database";
import { createLogger } from "@/logger";
import { ProviderCircuitBreaker } from "@/router/circuit-breaker";
import { getVersionInfo } from "@/version";
import { serve } from "@hono/node-server";

const config = loadConfig();
const logger = createLogger(config.logLevel, config.nodeEnv);
const versionInfo = getVersionInfo();

logger.info(
  {
    version: versionInfo.displayVersion,
    port: config.port,
    host: config.host,
    dataDir: config.dataDir,
    env: config.nodeEnv,
  },
  "Starting FreeLLM",
);

const db = new AppDatabase(config.dataDir);
const sessionSecret = db.getOrCreateSessionSecret(config.sessionSecret);
const breaker = new ProviderCircuitBreaker(
  config.circuitBreakerThreshold,
  config.circuitBreakerResetSeconds * 1000,
);
breaker.hydrateFromLogs(db.getRecentLogs(200));

const app = createApp({ config, logger, db, breaker, sessionSecret });

const server = serve({
  fetch: app.fetch,
  port: config.port,
  hostname: config.host,
});

logger.info({ url: `http://${config.host}:${config.port}` }, "LLM Router listening");

const shutdown = (signal: string) => {
  logger.info({ signal }, "Shutting down gracefully");
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => {
    db.close();
    process.exit(0);
  }, 3000).unref();
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
