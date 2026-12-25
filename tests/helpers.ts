import { vi } from "vitest";

const BASE_ENV = {
  NODE_ENV: "test",
  REDIS_URL: "redis://127.0.0.1:1",
  OLLAMA_URL: "http://ollama.test",
  DATABASE_URL: "",
  ADMIN_API_KEY: "",
  OPENAI_API_KEY: "",
  ANTHROPIC_API_KEY: "",
  GROQ_API_KEY: "",
  TOGETHER_API_KEY: "",
};

export interface FakeOllama {
  sentModels: string[];
  down: boolean;
}

/** Stubs fetch with an Ollama that has the given models pulled and records what it is asked for. */
export function fakeOllama(installed = ["llama3.2:latest", "qwen2.5-coder:7b"]): FakeOllama {
  const state: FakeOllama = { sentModels: [], down: false };
  vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
    if (url.endsWith("/api/tags")) {
      return Response.json({ models: installed.map((name) => ({ name, size: 1 })) });
    }
    if (url.endsWith("/api/chat")) {
      const body = JSON.parse(init?.body ?? "{}") as { model: string; stream: boolean };
      state.sentModels.push(body.model);
      if (state.down) return new Response("boom", { status: 500 });
      const reply = { model: body.model, message: { role: "assistant", content: "ok" }, done: true };
      return body.stream ? new Response(`${JSON.stringify(reply)}\n`) : Response.json(reply);
    }
    return new Response("not found", { status: 404 });
  });
  return state;
}

export async function loadApp(env: Record<string, string | undefined> = {}) {
  vi.resetModules();
  for (const [name, value] of Object.entries({ ...BASE_ENV, ...env })) vi.stubEnv(name, value);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { createApp } = await import("../src/server.js");
  const gateway = await createApp();
  await vi.waitFor(async () => {
    const providers = (await (await gateway.app.request("/api/providers")).json()) as Array<{ modelCount: number }>;
    if (!providers.some((p) => p.modelCount > 0)) throw new Error("models not loaded yet");
  });
  return gateway;
}

export function chat(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ messages: [{ role: "user", content: "Fix this Python function" }], ...body }),
  };
}
