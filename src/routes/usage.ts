import { Hono } from "hono";
import { type AppEnv, requireUserSession } from "./middleware";

export function createUsageRoutes() {
  const router = new Hono<AppEnv>();
  router.use("*", requireUserSession);

  router.get("/summary", (c) => {
    const summary = c.get("db").getUsageSummary();
    return c.json({ summary });
  });

  router.get("/logs", (c) => {
    const limit = Number(c.req.query("limit") ?? "100");
    const projectId = c.req.query("projectId") || null;
    const logs = c.get("db").getRecentLogs(Number.isFinite(limit) ? limit : 100, projectId);
    return c.json({ logs });
  });

  return router;
}
