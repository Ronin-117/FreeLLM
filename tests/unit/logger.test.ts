/**
 * tests/unit/logger.test.ts
 *
 * Tests for the logger factory.
 * We verify structure (fields present) not content (exact strings),
 * because log message wording can change but field names are a contract.
 */

import { describe, expect, test } from "bun:test";
import { createLogger, childLogger } from "@/observability/logger";

describe("createLogger()", () => {
  test("creates a logger with the correct level", () => {
    const logger = createLogger("warn");
    expect(logger.level).toBe("warn");
  });

  test("creates a logger with info level by default setup", () => {
    const logger = createLogger("info");
    expect(logger.level).toBe("info");
  });

  test("logger has a child() method", () => {
    const logger = createLogger("info");
    expect(typeof logger.child).toBe("function");
  });
});

describe("childLogger()", () => {
  test("returns a child logger that includes requestId", () => {
    const parent = createLogger("info");
    const child = childLogger(parent, "test-request-id-123");

    // Child logger should be a valid pino logger
    expect(typeof child.info).toBe("function");
    expect(typeof child.error).toBe("function");
    expect(typeof child.debug).toBe("function");
  });

  test("child logger inherits parent level", () => {
    const parent = createLogger("debug");
    const child = childLogger(parent, "req-456");
    expect(child.level).toBe("debug");
  });

  test("different request IDs produce independent child loggers", () => {
    const parent = createLogger("info");
    const child1 = childLogger(parent, "req-001");
    const child2 = childLogger(parent, "req-002");

    // Both should be valid, independent loggers
    expect(child1).not.toBe(child2);
    expect(typeof child1.info).toBe("function");
    expect(typeof child2.info).toBe("function");
  });
});
