import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

// The value this repo used to ship as a default. It is public, so it never authenticates.
const PUBLISHED_DEFAULT_KEY = "gw-admin-change-me";

export function isAdminKeyConfigured(adminKey: string | undefined): adminKey is string {
  return Boolean(adminKey) && adminKey !== PUBLISHED_DEFAULT_KEY;
}

export function isAdminKey(candidate: string | undefined, adminKey: string | undefined): boolean {
  if (!candidate || !isAdminKeyConfigured(adminKey)) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(candidate), digest(adminKey));
}

export function createAdminAuth(adminKey: string | undefined): MiddlewareHandler {
  return async (c, next) => {
    if (!isAdminKeyConfigured(adminKey)) {
      return c.json({ error: "Admin API disabled: set ADMIN_API_KEY to enable admin routes" }, 503);
    }
    const token = c.req.header("Authorization")?.replace("Bearer ", "");
    if (!isAdminKey(token, adminKey)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    await next();
  };
}

function maskSecret(value: unknown): string {
  return typeof value === "string" && value.length >= 12 ? `****${value.slice(-4)}` : "****";
}

/** Organization rows carry provider API keys, which must never leave the server in clear text. */
export function redactOrganization<T extends { providerKeys?: unknown }>(org: T) {
  const keys = (org.providerKeys ?? {}) as Record<string, unknown>;
  return {
    ...org,
    providerKeys: Object.fromEntries(Object.entries(keys).map(([name, value]) => [name, maskSecret(value)])),
  };
}
