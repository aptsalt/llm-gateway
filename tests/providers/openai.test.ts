import { describe, it, expect, vi } from "vitest";
import { OpenAIProvider } from "../../src/providers/openai.js";

describe("OpenAIProvider", () => {
  const provider = new OpenAIProvider("test-key");

  it("has correct id and name", () => {
    expect(provider.id).toBe("openai");
    expect(provider.name).toBe("OpenAI");
  });

  it("lists known models", async () => {
    const models = await provider.listModels();
    expect(models.length).toBeGreaterThan(0);

    const gpt4o = models.find((m) => m.id === "gpt-4o");
    expect(gpt4o).toBeDefined();
    expect(gpt4o!.costPer1kInput).toBeGreaterThan(0);
    expect(gpt4o!.costPer1kOutput).toBeGreaterThan(0);
    expect(gpt4o!.capabilities).toContain("general");
    expect(gpt4o!.capabilities).toContain("code");
  });

  it("estimates cost for a request", () => {
    const cost = provider.estimateCost({
      model: "gpt-4o",
      messages: [{ role: "user", content: "Hello, how are you?" }],
      stream: false,
      "x-cache": true,
      n: 1,
    });
    expect(cost.estimatedCostUsd).toBeGreaterThan(0);
    expect(cost.estimatedInputTokens).toBeGreaterThan(0);
    expect(cost.estimatedOutputTokens).toBeGreaterThan(0);
  });

  it("reports unhealthy without valid API key", async () => {
    const badProvider = new OpenAIProvider("");
    const health = await badProvider.healthCheck();
    expect(health.healthy).toBe(false);
  });

  it("maps every tier to a model that is not scheduled to shut down", async () => {
    const listed = (await provider.listModels()).map((m) => m.id);
    for (const tier of ["auto", "fast", "cheap", "quality"]) {
      const model = provider.resolveModel(tier);
      expect(model).not.toMatch(/gpt-4o/);
      expect(listed).toContain(model);
    }
    expect(provider.resolveModel("auto")).toBe("gpt-6-luna");
  });

  it("sends GPT-6 models max_completion_tokens and no sampling settings", async () => {
    let sent: Record<string, unknown> = {};
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      sent = JSON.parse(init.body) as Record<string, unknown>;
      return Response.json({
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    });
    await provider.chat({
      model: "auto",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 50,
      temperature: 0.2,
      stream: false,
      "x-cache": true,
      n: 1,
    });
    vi.unstubAllGlobals();
    expect(sent).toMatchObject({ model: "gpt-6-luna", max_completion_tokens: 50 });
    expect(sent).not.toHaveProperty("max_tokens");
    expect(sent).not.toHaveProperty("temperature");
  });
});
