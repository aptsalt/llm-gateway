# Architecture

A two-minute read. Every statement here was checked against the code on `main` on 2026-12-25; numbers come from [`evals/results.json`](../evals/results.json).

## What it does

LLM Gateway is one Hono server that accepts OpenAI-style chat requests and forwards each to one of five providers (Ollama, OpenAI, Anthropic, Groq, Together). It enforces an optional global budget on every caller and per-key budgets and rate limits on keys stored in PostgreSQL, answers non-streamed requests from a Redis similarity cache when it can, and otherwise picks a model by a weighted cost, quality and latency score, unless the caller named one. If the chosen provider fails, it tries the next provider in a fixed chain, skipping any whose circuit breaker is open.

## Request path

`POST /v1/chat/completions`, as wired in `src/server.ts` and `src/gateway/handler.ts`:

```mermaid
flowchart TD
    C["Client: POST /v1/chat/completions"] --> G["API-key gate<br/>middleware/api-key.ts"]
    G -->|"key required and missing"| E401["401"]
    G --> T["Tenant lookup: key to organization<br/>middleware/tenant.ts (needs PostgreSQL)"]
    T --> V["Zod validation<br/>gateway/validator.ts"]
    V -->|"bad body"| E400["400"]
    V --> B["Database keys: monthly budget,<br/>then requests per minute in Redis.<br/>Every caller: global budget"]
    B -->|"over limit"| E429["429"]
    B --> S{"stream?"}
    S -->|"no, x-cache on"| L["Similarity cache lookup<br/>cache/semantic-cache.ts"]
    L -->|"cosine >= 0.95"| HIT["Return cached response, cost 0"]
    L -->|"miss"| R
    S -->|"yes"| R["Router: classify complexity, filter models,<br/>score cost / quality / latency<br/>router/router.ts"]
    R -->|"non-streaming"| F["Fallback chain: primary, then next providers<br/>with backoff, open breakers skipped<br/>reliability/fallback.ts"]
    R -->|"streaming"| P1["Pick one available provider<br/>before the first byte, no failover after"]
    F --> P["Provider adapter<br/>providers/*.ts"]
    P1 --> P
    F -->|"every attempt failed"| E502["502"]
    P -->|"non-streaming"| O["Compute cost, store in cache,<br/>record key usage, metrics, request log"]
    O --> RESP["Response with x-gateway metadata"]
    P -->|"streaming"| SSE["SSE chunks, then estimated tokens<br/>to key usage, metrics, request log"]
```

## Files that matter

- [`src/gateway/handler.ts`](../src/gateway/handler.ts): the request pipeline. Owns the order of validation, budget and rate checks, cache lookup, routing, execution, cost calculation and logging, for both JSON and streamed responses.
- [`src/router/router.ts`](../src/router/router.ts): model selection. Filters model profiles by provider health, required capabilities and constraints, then ranks them with a weighted cost, quality and latency score.
- [`src/router/classifier.ts`](../src/router/classifier.ts): the complexity rating. A softmax regression over text cues (weights in `src/router/weights.ts`, fitted offline by `evals/fit-classifier.ts`) plus regex checks for code, math and creative capabilities.
- [`src/reliability/fallback.ts`](../src/reliability/fallback.ts): failover. Owns the attempt order, per-provider timeouts, backoff between fallbacks, and reporting each outcome to the breakers in `circuit-breaker.ts`.
- [`src/cache/semantic-cache.ts`](../src/cache/semantic-cache.ts): the similarity cache. Stores responses with their embedding in Redis, namespaced by organization, and returns the best match at or above the threshold.
- [`src/server.ts`](../src/server.ts): composition root. Connects Redis and PostgreSQL, registers Ollama always and each cloud provider whose API key is set, mounts middleware and every route.

## Design decisions and their trade-offs

- **Rate complexity with a fitted linear model, not an LLM call.** It adds no network hop and no cost. The price is accuracy: 0.624 on the 93-prompt length-matched test set and 0.685 on 238 human-written prompts, where always answering `moderate` scores 0.681. Its effect on routing is narrow: a `complex` rating doubles the weight on quality, while `simple` and `moderate` score the same.
- **Static model profiles drive routing.** Cost, quality score and starting latency for each model are constants in `src/router/capabilities.ts`, so routing is deterministic and testable without providers. Only latency is updated from live traffic (a moving average, non-streaming requests only); quality scores are not fed back from the benchmark runner.
- **Cache by embedding similarity at a 0.95 threshold.** This can serve paraphrases, which an exact-match cache cannot. On the 40-pair eval with `nomic-embed-text` it serves 35% of paraphrases and gives a wrong answer for 10% of near-identical but different questions. If the embedding model is unreachable, it matches identical text only (ignoring case). Lookup reads every entry in the organization's index and compares in process, so cost grows linearly with cache size.
- **Redis and PostgreSQL are optional.** The server starts without either, which makes a local run a single command. Without Redis there is no cache and no rate limiting; without PostgreSQL there are no stored keys, per-key budgets or request logs; only the in-memory global budget is checked.
- **Breaker state, global budget counters and routing config live in process memory.** No coordination is needed and reads are free. They reset on restart and are not shared between instances, so the design is single-instance as written.
- **Streaming commits to one provider.** The provider is chosen before the first byte, so the client never sees a stream restart. A failure mid-stream ends the stream with an error chunk and no failover; streamed token counts are estimated from character length, and streamed requests skip the cache.
- **Fallbacks keep the caller's model name.** The primary provider receives the model the router chose; fallback providers receive the name the client sent and resolve it themselves. Names like `auto` or `fast` map to a model on every provider. A specific model name is passed through unchanged, so failing over to a different vendor sends it a model name it may not serve.

## Not built or not measured

- No load test, latency overhead or throughput figure exists in this repository. Cache hit rate and cost savings on real traffic are not measured; the evals are offline and use labels from one AI annotator.
- Tests stub provider HTTP; the hard-coded model IDs have not been called with real API keys (stated in the README).
- Tool calls and multimodal content are not supported: message content is a plain string.
- Per-organization routing settings and provider keys are loaded by the tenant middleware but not applied to the request; `src/providers/tenant-registry.ts` is not called from the request path.
- Stripe billing code in `src/billing/` is not mounted on any route. The organization's monthly token counter is only incremented inside that code, so the organization-level budget check reads a counter the request path never advances.
- A stream that fails partway is counted by the circuit breaker but not written to metrics or the request log.
- Requests authenticated by a key from `GATEWAY_API_KEYS`, or sent without a key, are held to the global budget only; per-key budgets and the requests-per-minute limit apply only to keys stored in PostgreSQL.
- A tokens-per-minute limiter exists in `src/budget/rate-limiter.ts` but is not called; only requests per minute is enforced.
- Routing weights saved through `PUT /api/admin/routing` are not used for scoring: the router always scores with the built-in preset for the active strategy. The saved strategy name and fallback chain do take effect. The request body of that endpoint is not validated.
- The pages under `/dashboard/*` in the Next.js app show hard-coded demo data (stated in the README).
