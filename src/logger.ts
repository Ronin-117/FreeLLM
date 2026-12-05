import pino from "pino";

export type Logger = pino.Logger;

export function createLogger(level: string, nodeEnv: string): Logger {
  const isDev = nodeEnv === "development";

  return pino({
    level,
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
    base: {
      service: "llm-router",
    },
    redact: {
      paths: [
        "*.apiKey",
        "*.api_key",
        "*.password",
        "*.authorization",
        "req.headers.authorization",
        "req.headers.cookie",
      ],
      censor: "[Redacted]",
    },
  });
}
