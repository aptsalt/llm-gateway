import { afterEach, describe, expect, it, vi } from "vitest";
import { chat, fakeOllama, loadApp } from "./helpers.js";
import { Router } from "../src/router/router.js";
import { ProviderRegistry } from "../src/providers/registry.js";
import { GroqProvider } from "../src/providers/groq.js";

interface Completion {
  model: string;
  "x-gateway": { routing_decision: string };
}

describe("routed model is what gets sent upstream", () => {
  let cleanup = () => {};
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function start(installed?: string[]) {
    const ollama = fakeOllama(installed);
    const gateway = await loadApp();
    cleanup = gateway.cleanup;
    return { app: gateway.app, ollama };
  }

  it("sends the model named in routing_decision", async () => {
    const { app, ollama } = await start();
    const res = await app.request("/v1/chat/completions", chat({ model: "auto" }));
    const body = (await res.json()) as Completion;
    expect(ollama.sentModels).toEqual(["qwen2.5-coder:7b"]);
    expect(body.model).toBe("qwen2.5-coder:7b");
    expect(body["x-gateway"].routing_decision).toContain("qwen2.5-coder:7b");
  });

  it("sends it for streaming requests too", async () => {
    const { app, ollama } = await start();
    const res = await app.request("/v1/chat/completions", chat({ model: "auto", stream: true }));
    expect(await res.text()).toContain('"model":"qwen2.5-coder:7b"');
    expect(ollama.sentModels).toEqual(["qwen2.5-coder:7b"]);
  });

  it("never picks an Ollama model that has not been pulled", async () => {
    const { app, ollama } = await start(["llama3.2:latest"]);
    await app.request("/v1/chat/completions", chat({ model: "auto" }));
    expect(ollama.sentModels).toEqual(["llama3.2"]);
  });

  it("keeps the provider's tier model for fast, and reports it", async () => {
    const { app, ollama } = await start();
    const res = await app.request("/v1/chat/completions", chat({ model: "fast" }));
    const body = (await res.json()) as Completion;
    expect(ollama.sentModels).toEqual(["llama3.2"]);
    expect(body["x-gateway"].routing_decision).toContain("llama3.2");
  });

  it("ignores bearer tokens when running without a database", async () => {
    const { app } = await start();
    const res = await app.request("/v1/chat/completions", chat({ model: "auto" }, { Authorization: "Bearer sk-anything" }));
    expect(res.status).toBe(200);
  });

  it("stops calling the primary provider once its breaker opens", async () => {
    const { app, ollama } = await start();
    ollama.down = true;
    for (let i = 0; i < 5; i++) await app.request("/v1/chat/completions", chat({ model: "auto" }));
    const calls = ollama.sentModels.length;
    const res = await app.request("/v1/chat/completions", chat({ model: "auto" }));
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("Circuit breaker open");
    const streamed = await app.request("/v1/chat/completions", chat({ model: "auto", stream: true }));
    expect(streamed.status).toBe(502);
    expect(ollama.sentModels.length).toBe(calls);
  });

  it("reports live provider and breaker gauges on /metrics", async () => {
    const { app, ollama } = await start();
    const before = await (await app.request("/metrics")).text();
    expect(before).toContain("gateway_active_providers 1");
    expect(before).toContain('gateway_circuit_breaker_state{provider="ollama"} 0');
    ollama.down = true;
    for (let i = 0; i < 5; i++) await app.request("/v1/chat/completions", chat({ model: "auto" }));
    const after = await (await app.request("/metrics")).text();
    expect(after).toContain('gateway_circuit_breaker_state{provider="ollama"} 2');
    expect(after).toContain('status="502"');
    expect(after).not.toContain("gateway_budget_remaining");
  });
});

describe("tier model names", () => {
  const registry = new ProviderRegistry();
  registry.register(new GroqProvider("test-key"));
  const router = new Router(registry);
  const route = (model: string) => router.route({ model, messages: [{ role: "user", content: "hello" }] } as never);

  it.each([
    ["fast", "openai/gpt-oss-20b"],
    ["cheap", "openai/gpt-oss-20b"],
    ["quality", "openai/gpt-oss-120b"],
  ])("%s sends the provider's tier model and says so", (model, expected) => {
    const decision = route(model);
    expect(decision.modelId).toBe(expected);
    expect(decision.reasoning).toContain(expected);
  });
});
