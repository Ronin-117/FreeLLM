/**
 * packages/ui/src/lib/auth.ts
 *
 * API key management for the admin UI.
 *
 * The admin UI uses the same GATEWAY_API_KEY as the /v1/* API.
 * The user enters it once in the login form; we store it in
 * localStorage and include it as "Authorization: Bearer <key>"
 * on every request.
 *
 * Why not Basic auth / sessions / cookies?
 * ─────────────────────────────────────────
 * Browsers do NOT show a native login dialog for fetch() calls.
 * Sessions require server-side state. Cookies have CSRF concerns.
 * Bearer token is the standard for SPA → API authentication,
 * used by Vercel dashboard, Railway dashboard, Grafana, etc.
 */

const STORAGE_KEY = "llm-gateway-api-key";

export const auth = {
  getKey(): string | null {
    return localStorage.getItem(STORAGE_KEY);
  },

  setKey(key: string): void {
    localStorage.setItem(STORAGE_KEY, key.trim());
  },

  clearKey(): void {
    localStorage.removeItem(STORAGE_KEY);
  },

  isLoggedIn(): boolean {
    const key = localStorage.getItem(STORAGE_KEY);
    return typeof key === "string" && key.trim().length > 0;
  },
};
