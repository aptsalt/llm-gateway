import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyRequest } from "../src/router/classifier.js";
import { BudgetEnforcer } from "../src/budget/budget.js";
import { ProviderRegistry } from "../src/providers/registry.js";
import { capabilityMap } from "../src/router/capabilities.js";
import { Router } from "../src/router/router.js";
import { chat, fakeOllama, loadApp } from "./helpers.js";

const user = (content: string) => [{ role: "user", content }];

describe("classifier on hostile input", () => {
  // Before the fix 4,000 "=" took 40 s or more in the math pattern, with the event loop blocked.
  it.each([
    ["a run of operators", "=".repeat(200_000)],
    ["repeated loop keywords", "for ".repeat(50_000)],
    ["unclosed code fences", "``` ".repeat(50_000)],
  ])("classifies %s in well under a second", (_name, content) => {
    const start = performance.now();
    const result = classifyRequest(user(content));
    expect(performance.now() - start).toBeLessThan(1000);
    expect(result.estimatedTokens).toBe(Math.ceil(content.length / 4));
  });

  it("still detects math and code capabilities", () => {
    expect(classifyRequest(user("what is x if x = 12")).requiredCapabilities).toContain("math");
    expect(classifyRequest(user("3 + 4")).requiredCapabilities).toContain("math");
    expect(classifyRequest(user("hello there")).requiredCapabilities).not.toContain("math");
    expect(classifyRequest(user("for x in items")).requiredCapabilities).toContain("code");
  });

  it("finds a request at the end of a long paste", () => {
    const paste = `${"lorem ipsum ".repeat(2000)}\nsolve 12 * 7`;
    expect(classifyRequest(user(paste)).requiredCapabilities).toContain("math");
  });
});

describe("usage accounting for streamed completions", () => {
  let cleanup = () => {};
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("counts a streamed completion against the global budget", async () => {
    fakeOllama();
    const gateway = await loadApp();
    cleanup = gateway.cleanup;
    const usage = async () =>
      ((await (await gateway.app.request("/api/budget")).json()) as { tokensUsed: number }).tokensUsed;

    expect(await usage()).toBe(0);
    const response = await gateway.app.request("/v1/chat/completions", chat({ model: "auto", stream: true }));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("[DONE]");
    await vi.waitFor(async () => expect(await usage()).toBeGreaterThan(0));
  });
});

describe("global budget", () => {
  let cleanup = () => {};
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Before the fix only keys stored in the database were checked, so these callers were never stopped.
  it.each([
    ["a GATEWAY_API_KEYS caller", { REQUIRE_API_KEY: "true", GATEWAY_API_KEYS: "gw-static" }, { Authorization: "Bearer gw-static" }],
    ["a caller without a key", {}, {}],
  ])("stops %s once it is spent", async (_name, env, headers) => {
    fakeOllama();
    const gateway = await loadApp({ ...env, GLOBAL_MONTHLY_TOKEN_BUDGET: "1" });
    cleanup = gateway.cleanup;
    const send = async () =>
      (await gateway.app.request("/v1/chat/completions", chat({ model: "auto", stream: true }, headers as Record<string, string>)));

    const first = await send();
    expect(first.status).toBe(200);
    await first.text();
    expect((await send()).status).toBe(429);
  });

  it("starts again in a new month", () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 25) });
    const budget = new BudgetEnforcer({ monthlyTokens: 10 });
    budget.recordGlobalUsage(10, 0);
    expect(budget.getGlobalUsage().tokensUsed).toBe(10);
    expect(budget.checkGlobalBudget()).toBeDefined();
    vi.setSystemTime(new Date(2027, 0, 1));
    expect(budget.checkGlobalBudget()).toBeUndefined();
    expect(budget.getGlobalUsage().tokensUsed).toBe(0);
  });
});

describe("a client that disconnects mid-stream", () => {
  let cleanup = () => {};
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Before the fix every disconnect counted as a provider failure: five of them opened the breaker for everyone.
  it("does not open the provider's circuit breaker, and is still charged", async () => {
    fakeOllama();
    const plainFetch = globalThis.fetch;
    const line = (done: boolean) =>
      new TextEncoder().encode(`${JSON.stringify({ model: "m", message: { role: "assistant", content: "word " }, done })}\n`);
    let upstreamCancelled = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!url.endsWith("/api/chat")) return plainFetch(url, init);
      let sent = 0;
      return new Response(
        new ReadableStream({
          async pull(controller) {
            await new Promise((resolve) => setTimeout(resolve, 5));
            controller.enqueue(line(++sent > 20));
            if (sent > 20) controller.close();
          },
          cancel() {
            upstreamCancelled++;
          },
        })
      );
    });
    const gateway = await loadApp();
    cleanup = gateway.cleanup;

    for (let i = 0; i < 6; i++) {
      const response = await gateway.app.request("/v1/chat/completions", chat({ model: "auto", stream: true }));
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      await reader.read();
      await reader.cancel();
      await new Promise((resolve) => setTimeout(resolve, 40));
    }

    const breakers = (await (await gateway.app.request("/api/circuit-breakers")).json()) as Record<string, { state: string; failureCount: number }>;
    expect(breakers.ollama).toMatchObject({ state: "closed", failureCount: 0 });
    const { tokensUsed } = (await (await gateway.app.request("/api/budget")).json()) as { tokensUsed: number };
    expect(tokensUsed).toBeGreaterThan(0);
    expect(upstreamCancelled).toBe(6);
  });
});

describe("routing a complex prompt", () => {
  // Before the fix the "boost" flattened the quality score, so complex prompts got the weaker model.
  it("never picks a lower-quality model than an easy prompt gets", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test");
    const { OpenAIProvider } = await import("../src/providers/openai.js");
    const registry = new ProviderRegistry();
    registry.register(new OpenAIProvider("test"));
    const router = new Router(registry);
    const pick = (content: string, strategy: "cost" | "quality" | "latency" | "balanced") => {
      const { modelId } = router.route({
        model: "auto", stream: false, n: 1, "x-cache": true, "x-routing-strategy": strategy, messages: [{ role: "user", content }],
      });
      return capabilityMap.getProfile("openai", modelId)!.qualityScore;
    };
    const hard = "Design a distributed database that must never lose writes, prove the algorithm is correct, and analyze the trade-offs versus sharding under load.";
    expect(classifyRequest(user(hard)).complexity).toBe("complex");
    expect(classifyRequest(user("hello")).complexity).toBe("simple");
    for (const strategy of ["cost", "quality", "latency", "balanced"] as const) {
      expect(pick(hard, strategy)).toBeGreaterThanOrEqual(pick("hello", strategy));
    }
    vi.unstubAllEnvs();
  });
});
