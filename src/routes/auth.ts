import {
  clearSessionCookie,
  createSessionToken,
  hashPassword,
  readSessionFromRequest,
  setSessionCookie,
  verifyPassword,
} from "@/auth/service";
import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireUserSession } from "./middleware";

const CredentialsSchema = z.object({
  username: z.string().trim().min(2, "Username must be at least 2 characters").max(64),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
});

export function createAuthRoutes() {
  const router = new Hono<AppEnv>();

  router.get("/session", (c) => {
    const db = c.get("db");
    const needsSetup = db.countUsers() === 0;
    const session = readSessionFromRequest(c, c.get("sessionSecret"));

    if (!session) {
      return c.json({ authenticated: false, needsSetup, user: null });
    }

    const user = db.findUserById(session.uid);
    if (!user) {
      clearSessionCookie(c);
      return c.json({ authenticated: false, needsSetup, user: null });
    }

    return c.json({
      authenticated: true,
      needsSetup: false,
      user: { id: user.id, username: user.username },
    });
  });

  router.post("/setup", async (c) => {
    const db = c.get("db");
    if (db.countUsers() > 0) {
      return c.json({ error: { message: "Initial account already configured" } }, 409);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { message: "Invalid JSON body" } }, 400);
    }

    const parsed = CredentialsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { message: parsed.error.issues[0]?.message ?? "Invalid input" } },
        400,
      );
    }

    try {
      const passwordHash = hashPassword(parsed.data.password);
      const user = db.createInitialUser(parsed.data.username, passwordHash);
      const token = createSessionToken(user, c.get("sessionSecret"));
      setSessionCookie(c, token);
      return c.json({ user: { id: user.id, username: user.username } }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create account";
      return c.json({ error: { message: msg } }, 409);
    }
  });

  router.post("/login", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { message: "Invalid JSON body" } }, 400);
    }

    const parsed = CredentialsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { message: parsed.error.issues[0]?.message ?? "Invalid credentials" } },
        400,
      );
    }

    const db = c.get("db");
    const user = db.findUserByUsername(parsed.data.username);
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return c.json({ error: { message: "Invalid username or password" } }, 401);
    }

    const token = createSessionToken(user, c.get("sessionSecret"));
    setSessionCookie(c, token);
    return c.json({ user: { id: user.id, username: user.username } });
  });

  router.post("/logout", (c) => {
    clearSessionCookie(c);
    return c.json({ ok: true });
  });

  router.post("/password", requireUserSession, async (c) => {
    const user = c.get("user");
    if (!user) return c.json({ error: { message: "Unauthorized" } }, 401);

    const Schema = z.object({
      currentPassword: z.string().min(1),
      newPassword: z.string().min(8, "New password must be at least 8 characters").max(128),
    });

    const body = await c.req.json().catch(() => null);
    const parsed = Schema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { message: parsed.error.issues[0]?.message ?? "Invalid input" } },
        400,
      );
    }

    if (!verifyPassword(parsed.data.currentPassword, user.passwordHash)) {
      return c.json({ error: { message: "Current password is incorrect" } }, 400);
    }

    c.get("db").updateUserPassword(user.id, hashPassword(parsed.data.newPassword));
    return c.json({ ok: true });
  });

  return router;
}
