import { afterEach, describe, expect, it, vi } from "vitest";
import { chat, fakeOllama, loadApp } from "./helpers.js";

const KEY = "gw-static-0123456789";
const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

describe("API-key gate on /v1/*", () => {
  let cleanup = () => {};
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function start(env: Record<string, string | undefined>) {
    fakeOllama();
    const gateway = await loadApp(env);
    cleanup = gateway.cleanup;
    return gateway.app;
  }

  it.each(["development", "test"])("is off by default when NODE_ENV is %s", async (NODE_ENV) => {
    const app = await start({ NODE_ENV });
    expect((await app.request("/v1/models")).status).toBe(200);
  });

  it("is on by default in production and leaves /health open", async () => {
    const app = await start({ NODE_ENV: "production", GATEWAY_API_KEYS: `other-key-000000, ${KEY}` });
    expect((await app.request("/v1/models")).status).toBe(401);
    expect((await app.request("/v1/models", { headers: bearer("wrong") })).status).toBe(401);
    expect((await app.request("/v1/embeddings", { method: "POST" })).status).toBe(401);
    expect((await app.request("/v1/chat/completions", chat({ model: "auto" }))).status).toBe(401);
    expect((await app.request("/v1/chat/completions", chat({ model: "auto" }, bearer(KEY)))).status).toBe(200);
    expect((await app.request("/health")).status).toBe(200);
  });

  it("is on when NODE_ENV is not set at all", async () => {
    const app = await start({ NODE_ENV: undefined, GATEWAY_API_KEYS: KEY });
    expect((await app.request("/v1/models")).status).toBe(401);
    expect((await app.request("/v1/models", { headers: bearer(KEY) })).status).toBe(200);
  });

  it("fails closed when no key is configured", async () => {
    const app = await start({ NODE_ENV: "production", GATEWAY_API_KEYS: "" });
    expect((await app.request("/v1/models", { headers: bearer("anything") })).status).toBe(401);
  });

  it("can be switched on in development and off in production", async () => {
    const on = await start({ REQUIRE_API_KEY: "true", GATEWAY_API_KEYS: KEY });
    expect((await on.request("/v1/models")).status).toBe(401);
    cleanup();
    const off = await start({ NODE_ENV: "production", REQUIRE_API_KEY: "false" });
    expect((await off.request("/v1/models")).status).toBe(200);
  });
});
