import type { MiddlewareHandler } from "hono";
import { isAdminKey } from "./admin.js";

export interface ApiKeyGateOptions {
  /** REQUIRE_API_KEY. When unset, the gate is off only if NODE_ENV says development or test. */
  required: boolean | undefined;
  nodeEnv: "development" | "production" | "test";
  /** Comma-separated GATEWAY_API_KEYS. */
  staticKeys: string | undefined;
  adminKey: string | undefined;
  /** With a database, keys that are not static are checked by the tenant middleware. */
  hasDatabase: boolean;
}

export function isApiKeyRequired({ required, nodeEnv }: Pick<ApiKeyGateOptions, "required" | "nodeEnv">): boolean {
  return required ?? nodeEnv === "production";
}

export function parseKeys(value: string | undefined): string[] {
  return (value ?? "").split(",").map((key) => key.trim()).filter(Boolean);
}

const unauthorized = (message: string) => ({ error: { message, type: "authentication_error" } });

export function createApiKeyGate(options: ApiKeyGateOptions): MiddlewareHandler {
  const staticKeys = parseKeys(options.staticKeys);
  const required = isApiKeyRequired(options);

  return async (c, next) => {
    const token = c.req.header("Authorization")?.replace("Bearer ", "");
    // isAdminKey is a constant-time comparison that also rejects the published placeholder.
    if (token && [...staticKeys, options.adminKey].some((key) => isAdminKey(token, key))) {
      c.set("staticKey", true);
    } else if (required && !token) {
      return c.json(unauthorized("Missing API key: send Authorization: Bearer <key>"), 401);
    } else if (required && !options.hasDatabase) {
      return c.json(unauthorized("Invalid API key"), 401);
    }
    await next();
  };
}
