import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeOllama, loadApp } from "./helpers.js";

const ADMIN_KEY = "test-admin-key-0123456789";
const ORG = { id: 1, name: "Acme", slug: "acme", providerKeys: { openai: "sk-proj-SECRETVALUE1234", groq: "short" } };

vi.mock("../src/db/connect.js", () => ({
  DEFAULT_DATABASE_URL: "",
  connectDatabase: async () => ({
    db: {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [ORG] }) }) }),
      insert: () => ({ values: () => ({ returning: async () => [ORG] }) }),
    },
    pool: { end: async () => {} },
  }),
}));

const PROTECTED: Array<[string, string]> = [
  ["GET", "/api/org/1"],
  ["POST", "/api/org"],
  ["POST", "/api/cache/invalidate"],
  ["POST", "/api/benchmarks/run"],
  ["GET", "/api/admin/routing"],
  ["PUT", "/api/admin/routing"],
  ["GET", "/api/admin/keys"],
  ["POST", "/api/admin/keys"],
  ["DELETE", "/api/admin/keys/gw-x"],
];

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

describe("admin routes", () => {
  let cleanup = () => {};
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function start(env: Record<string, string>) {
    fakeOllama();
    const gateway = await loadApp(env);
    cleanup = gateway.cleanup;
    return gateway.app;
  }

  it.each(PROTECTED)("%s %s rejects a missing or wrong key", async (method, path) => {
    const app = await start({ ADMIN_API_KEY: ADMIN_KEY });
    expect((await app.request(path, { method })).status).toBe(401);
    expect((await app.request(path, { method, headers: bearer("wrong") })).status).toBe(401);
  });

  it.each(["", "gw-admin-change-me"])("refuses every admin route when ADMIN_API_KEY is %j", async (configured) => {
    const app = await start({ ADMIN_API_KEY: configured });
    for (const [method, path] of PROTECTED) {
      const res = await app.request(path, { method, headers: bearer("gw-admin-change-me") });
      expect(res.status, `${method} ${path}`).toBe(503);
    }
  });

  it("masks provider keys in organization responses", async () => {
    const app = await start({ ADMIN_API_KEY: ADMIN_KEY });
    const res = await app.request("/api/org/1", { headers: bearer(ADMIN_KEY) });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("SECRETVALUE");
    expect(text).not.toContain("short");
    expect(JSON.parse(text).providerKeys).toEqual({ openai: "****1234", groq: "****" });
  });

  it("masks provider keys when creating an organization", async () => {
    const app = await start({ ADMIN_API_KEY: ADMIN_KEY });
    const res = await app.request("/api/org", {
      method: "POST",
      headers: { ...bearer(ADMIN_KEY), "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Acme", slug: "acme", ownerId: "u1" }),
    });
    expect(res.status).toBe(201);
    expect(await res.text()).not.toContain("SECRETVALUE");
  });
});
