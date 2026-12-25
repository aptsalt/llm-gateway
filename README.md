# LLM Gateway

> Multi-provider LLM gateway with an OpenAI-style API, weighted provider routing, a Redis similarity cache, per-key budgets, a benchmark runner and a Next.js dashboard.

[![CI](https://github.com/aptsalt/llm-gateway/actions/workflows/ci.yml/badge.svg)](https://github.com/aptsalt/llm-gateway/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/License-MIT-yellow)](LICENSE)

```
                         ┌────────────────────────────┐
                         │     Client Applications     │
                         │   (OpenAI SDK / curl / any) │
                         └──────────┬─────────────────┘
                                    │
                          POST /v1/chat/completions
                                    │
┌───────────────────────────────────▼────────────────────────────────────┐
│                        LLM Gateway (Hono)                              │
│                                                                        │
│  ┌──────────┐  ┌───────────┐  ┌──────────┐  ┌──────────────────────┐  │
│  │  Auth &   │→│ Semantic   │→│  Router   │→│  Fallback Chain      │  │
│  │  Budget   │  │  Cache     │  │  Engine   │  │  + Circuit Breakers  │  │
│  └──────────┘  └───────────┘  └──────────┘  └──────────┬───────────┘  │
│                                                         │              │
│  ┌──────────────────────────────────────────────────────┘              │
│  │                                                                     │
│  ▼          ▼           ▼           ▼           ▼                      │
│ Ollama    OpenAI    Anthropic     Groq      Together                   │
│ (local)   (cloud)   (cloud)     (cloud)    (cloud)                    │
│                                                                        │
│  ┌──────────┐  ┌───────────┐  ┌──────────┐  ┌──────────────────────┐  │
│  │Prometheus│  │ PostgreSQL │  │  Redis    │  │  Benchmark Suite     │  │
│  │ Metrics  │  │   Logs     │  │  Cache    │  │  (14 tasks)          │  │
│  └──────────┘  └───────────┘  └──────────┘  └──────────────────────┘  │
└────────────────────────────────────────────────────────────────────────┘
```

---

## Dashboard Preview

The screenshots are from an earlier version of the dashboard. The pages under `/dashboard/*` (the SaaS shell) currently show hard-coded demo data; `/providers`, `/routing`, `/keys`, `/analytics`, `/playground` and `/benchmarks` call the gateway API.

<table>
  <tr>
    <td><img src="screenshots/01-dashboard-overview.png" alt="Dashboard Overview" width="400"/><br/><b>Overview</b> — Provider health, cache stats, latency, budget at a glance</td>
    <td><img src="screenshots/02-providers.png" alt="Providers" width="400"/><br/><b>Providers</b> — Real-time latency chart and provider health status</td>
  </tr>
  <tr>
    <td><img src="screenshots/03-routing.png" alt="Routing" width="400"/><br/><b>Routing</b> — Strategy selector, weight sliders, constraints, fallback chain</td>
    <td><img src="screenshots/04-api-keys.png" alt="API Keys" width="400"/><br/><b>API Keys</b> — Key management with per-key budget limits</td>
  </tr>
  <tr>
    <td><img src="screenshots/05-analytics.png" alt="Analytics" width="400"/><br/><b>Analytics</b> — Budget usage, provider costs, token consumption breakdown</td>
    <td><img src="screenshots/06-playground.png" alt="Playground" width="400"/><br/><b>Playground</b> — Test prompts with different models and routing strategies</td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="screenshots/07-benchmarks.png" alt="Benchmarks" width="400"/><br/><b>Benchmarks</b> — 14 tasks across 5 categories for data-driven model selection</td>
  </tr>
</table>

---

## The Problem

Most teams deploying LLMs either:
- **Pick one provider** and miss cost savings from cheaper models that can handle simple queries
- **Hardcode routing logic** that breaks when providers go down
- **Have no visibility** into per-request costs, latency, or cache hit rates
- **Can't compare models** objectively — decisions are based on vibes, not data

## The Solution

LLM Gateway sits between your app and LLM providers behind one API.

| Feature | What It Does |
|---------|-------------|
| **Routing** | A regex-based classifier rates prompt complexity (82% on a held-out hand-written set, see [Evaluation](#evaluation)); a weighted cost/quality/latency score picks the provider |
| **Similarity cache** | Redis-backed, cosine similarity (threshold 0.95) over `nomic-embed-text` embeddings from Ollama. Non-streaming requests only |
| **Circuit breakers and fallback** | When a provider call fails, the next provider in the chain is tried with exponential backoff; providers with an open breaker are skipped, including the primary |
| **Budgets and rate limits** | Per-key monthly token/USD limits (PostgreSQL) and per-key requests-per-minute (Redis) |
| **Benchmarking** | 14 tasks, 4 scoring strategies |
| **OpenAI-style API** | `/v1/chat/completions`, `/v1/embeddings`, `/v1/models`. Text messages only: no tool calls or multimodal content |

### Known limitations

- `x-routing-strategy` presets replace the weights saved through `PUT /api/admin/routing`.
- Streaming requests pick a healthy provider before the stream starts; they cannot fail over midway.
- Without Ollama, the cache matches exact text only (ignoring case and surrounding space).
- The complexity classifier matches English words and misses a third of the `complex` prompts in its held-out set; the similarity cache can return the answer to a different question. Both are measured in [Evaluation](#evaluation).
- `CACHE_*`, `DEFAULT_ROUTING_STRATEGY`, `ENABLE_METRICS` and `REDACT_PROMPTS` are parsed but not applied.
- Not production hardened: `/v1/*` requires an API key only when `NODE_ENV=production` or `REQUIRE_API_KEY=true` (a server started without `NODE_ENV` counts as development and is open), and the read-only status endpoints are always open.
- Stripe billing code exists in `src/billing/` but is not mounted on any route.

---

## Quick Start

Requires Node.js 22.12 or newer (`.nvmrc` pins 26) and at least one provider: a local [Ollama](https://ollama.com) with a model pulled, or a cloud API key.

### Minimal (no Docker)

```bash
git clone https://github.com/aptsalt/llm-gateway.git
cd llm-gateway
npm install
cp .env.example .env      # read by `npm run dev` and `npm start`
npm run dev               # http://localhost:4000
```

Without Redis there is no cache or rate limiting. Without PostgreSQL the gateway stores nothing, and in local development it ignores bearer tokens, so the OpenAI SDK works with any placeholder key. That fallback applies only when `DATABASE_URL` is unset: if it is set and the database does not answer, startup fails with an error.

### Full Stack (Docker Compose)

```bash
cp .env.example .env      # add provider keys, ADMIN_API_KEY and GATEWAY_API_KEYS
docker compose up -d
npm install && npm run db:push   # creates the PostgreSQL tables (first run)

# Gateway:    http://localhost:4000   (runs in production mode: /v1/* needs a key)
# Dashboard:  http://localhost:3000
# Prometheus: http://localhost:9090
# Grafana:    http://localhost:3001 (admin/admin)
```

### Dashboard only

```bash
cd dashboard
npm install
cp .env.local.example .env.local   # remove the Supabase lines to skip auth
npm run dev                        # http://localhost:3000
```

### Your First Request

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "What is 2+2?"}]
  }'
```

The gateway classifies the prompt, picks a healthy provider (local Ollama is preferred when competitive) and returns an OpenAI-style response with an `x-gateway` metadata block.

---

## Usage

### Virtual Model Names

Instead of hardcoding a specific model, use intent-based routing:

| Model | Behavior |
|-------|----------|
| `auto` | Router picks the provider and the model |
| `fast` | Router picks the provider; provider uses its fast model |
| `cheap` | Router picks the provider; provider uses its cheap model |
| `quality` | Router picks the provider; provider uses its quality model |

`routing_decision` names the model that was sent. For `auto`, fallback providers use their own default model.

```bash
# Let the router decide
curl -X POST localhost:4000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model": "auto", "messages": [{"role": "user", "content": "Hello"}]}'

# Use the chosen provider's cheap tier
curl -X POST localhost:4000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model": "cheap", "messages": [{"role": "user", "content": "Hello"}]}'
```

### Per-Request Routing Override

```bash
curl -X POST localhost:4000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "Write a Python web scraper"}],
    "x-routing-strategy": "quality",
    "x-prefer-provider": "anthropic"
  }'
```

### OpenAI Python SDK

```python
from openai import OpenAI

# When a key is required: one from GATEWAY_API_KEYS, or one created through
# POST /api/admin/keys. Without a database in local development, any value works.
client = OpenAI(
    base_url="http://localhost:4000/v1",
    api_key="gw-prod-your-key"
)

response = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "Explain quantum computing"}]
)

print(response.choices[0].message.content)

# Routing metadata
gateway = response.model_extra.get("x-gateway")
print(f"Provider: {gateway['provider']}, Cost: ${gateway['cost_usd']:.6f}")
```

### Streaming

```bash
curl -sN localhost:4000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model": "auto", "messages": [{"role": "user", "content": "Write a haiku"}], "stream": true}'
```

### Embeddings

```bash
curl -X POST localhost:4000/v1/embeddings \
  -H "Content-Type: application/json" \
  -d '{"model": "nomic-embed-text", "input": "Hello world"}'
```

---

## Supported Providers

| Provider | Type | Enabled when | Default models (`auto` / `fast` / `quality`) |
|----------|------|--------------|----------------------------------------------|
| **Ollama** | Local | Always | llama3.2 |
| **Groq** | Cloud | `GROQ_API_KEY` set | openai/gpt-oss-120b / openai/gpt-oss-20b / openai/gpt-oss-120b |
| **Together AI** | Cloud | `TOGETHER_API_KEY` set | zai-org/GLM-5.3-Flash / Qwen/Qwen3.5-9B / zai-org/GLM-5.3 |
| **OpenAI** | Cloud | `OPENAI_API_KEY` set | gpt-6-luna / gpt-6-luna / gpt-6.2-sol |
| **Anthropic** | Cloud | `ANTHROPIC_API_KEY` set | claude-sonnet-5-6 / claude-haiku-5-5 / claude-opus-5-6 |

Model IDs are hard-coded in `src/providers/` and were checked against each vendor's published pages in December 2026; they have not been called with real API keys. OpenAI shuts down `gpt-4o` and `gpt-4o-mini` on January 14, 2027 and names `gpt-6-luna` as the replacement ([deprecations](https://developers.openai.com/api/docs/deprecations)). Requests that name the old models are still forwarded until then. For `gpt-6` models the gateway sends `max_completion_tokens` and drops `temperature`, `top_p`, `stop` and the penalty settings.

---

## Routing Strategies

| Strategy | Weights | Use Case |
|----------|---------|----------|
| **balanced** | Cost 40%, Quality 35%, Latency 25% | General purpose |
| **cost** | Cost 80%, Quality 10%, Latency 10% | Budget-sensitive workloads |
| **quality** | Cost 5%, Quality 85%, Latency 10% | Complex reasoning, code generation |
| **latency** | Cost 10%, Quality 10%, Latency 80% | Real-time / interactive apps |

### How Routing Works

1. **Classify** — Regex patterns pick required capabilities (code, math, creative writing). Complexity comes from the last user message: multi-step verbs, reasoning cues, constraint and question counts, task requests and lookup phrasing, plus conversation depth and very long context
2. **Score** — Each healthy model profile (static table in `src/router/capabilities.ts`) is scored: `cost × weight + quality × weight + latency × weight`
3. **Prefer Local** — If an Ollama model scores within 70% of the best, it wins (configurable)
4. **Fallback** — If primary fails, the fallback chain tries alternatives with exponential backoff

---

## Benchmarking

14 standardized tasks across 5 categories:

| Category | Tasks | Scoring |
|----------|-------|---------|
| **Knowledge (MMLU)** | Physics, Biology, CS, Calculus, History | Keyword matching |
| **Code Generation** | FizzBuzz, Linked List, Binary Search | Contains + structure |
| **Summarization** | Article summary, Bullet extraction | Length + composite |
| **Reasoning** | Logic puzzle, Word problem | Contains (exact match) |
| **Instruction Following** | JSON output, Numbered list | Format validation |

```bash
# Run benchmarks (needs the admin key)
curl -X POST localhost:4000/api/benchmarks/run -H "Authorization: Bearer $ADMIN_API_KEY"

# Check progress
curl localhost:4000/api/benchmarks/status

# Get results
curl localhost:4000/api/benchmarks/results
```

---

## API Reference

### OpenAI-Compatible Endpoints

When `NODE_ENV=production` or `REQUIRE_API_KEY=true`, these need `Authorization: Bearer <key>`, where the key is listed in `GATEWAY_API_KEYS`, is the admin key, or was created in the database. With neither a database nor `GATEWAY_API_KEYS` (and no admin key), every request is refused.

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/v1/chat/completions` | Chat completion (streaming supported) |
| `POST` | `/v1/embeddings` | Generate embeddings |
| `GET` | `/v1/models` | List available models |

### Gateway Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Health status with provider details |
| `GET` | `/metrics` | Prometheus metrics |
| `GET` | `/api/providers` | Provider status and latency |
| `GET` | `/api/analytics` | In-memory request analytics (resets on restart) |
| `GET` | `/api/cache/stats` | Cache hit/miss statistics |
| `GET` | `/api/circuit-breakers` | Circuit breaker states |
| `GET` | `/api/budget` | Global budget usage |
| `GET` | `/api/benchmarks` | Available benchmark tasks |
| `GET` | `/api/benchmarks/status` | Benchmark progress |
| `GET` | `/api/benchmarks/results` | Latest benchmark results |

### Admin Endpoints (require `Authorization: Bearer <ADMIN_API_KEY>`)

These return `503` until `ADMIN_API_KEY` is set. Provider keys in organization responses are masked.

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/admin/keys` | Create API key with budget |
| `GET` | `/api/admin/keys` | List all API keys |
| `DELETE` | `/api/admin/keys/:key` | Revoke API key |
| `GET` | `/api/admin/routing` | Get routing configuration |
| `PUT` | `/api/admin/routing` | Update routing strategy/weights |
| `POST` | `/api/org` | Create an organization and its first key |
| `GET` | `/api/org/:id` | Get an organization |
| `POST` | `/api/cache/invalidate` | Clear the similarity cache |
| `POST` | `/api/benchmarks/run` | Start a benchmark run |

### Response Headers

Non-streaming responses include:

| Header | Description |
|--------|-------------|
| `X-Request-ID` | Unique request identifier for tracing |
| `X-Response-Time` | Total response time in ms |
| `X-Powered-By` | `RouterAI Gateway` |

### Response Body Metadata

```json
{
  "x-gateway": {
    "provider": "ollama",
    "routing_decision": "balanced: llama3.2 (score: 0.87, complexity: simple)",
    "latency_ms": 342,
    "cost_usd": 0,
    "cache_hit": false,
    "fallback_used": false
  }
}
```

### Request Extensions

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `x-routing-strategy` | `cost \| quality \| latency \| balanced` | `balanced` | Override routing |
| `x-prefer-provider` | `string` | — | Prefer a specific provider |
| `x-cache` | `boolean` | `true` | Enable/disable semantic cache |
| `x-budget-key` | `string` | — | API key for budget tracking |

---

## Project Structure

```
llm-gateway/
├── src/
│   ├── index.ts                 # Entry point, startup banner, graceful shutdown
│   ├── server.ts                # Hono app, routes, middleware, DI
│   ├── env.ts                   # Zod-validated environment config
│   ├── gateway/
│   │   ├── handler.ts           # Request pipeline: auth → cache → route → execute → log
│   │   ├── validator.ts         # OpenAI-compatible Zod schemas
│   │   └── errors.ts            # Structured error codes and types
│   ├── providers/
│   │   ├── interface.ts         # LLMProvider contract
│   │   ├── registry.ts          # Provider discovery + health monitoring
│   │   ├── ollama.ts            # Local GPU inference
│   │   ├── openai.ts            # OpenAI API
│   │   ├── anthropic.ts         # Anthropic Claude
│   │   ├── groq.ts              # Groq (ultra-fast)
│   │   ├── together.ts          # Together AI
│   │   └── tenant-registry.ts   # Per-tenant provider keys (not wired in)
│   ├── router/
│   │   ├── router.ts            # Scoring engine with provider preference
│   │   ├── classifier.ts        # Prompt complexity classifier
│   │   ├── capabilities.ts      # Model profiles, aliases, latency percentiles
│   │   └── config.ts            # Strategy weight presets
│   ├── cache/
│   │   ├── semantic-cache.ts    # Redis cosine similarity cache (linear scan)
│   │   ├── embedding.ts         # Embedding service + fallback
│   │   └── cache-stats.ts       # Hit/miss tracking
│   ├── budget/
│   │   ├── budget.ts            # Token + cost enforcement with alerts
│   │   ├── api-keys.ts          # Per-key CRUD + budget management
│   │   └── rate-limiter.ts      # Redis sliding window limiter
│   ├── reliability/
│   │   ├── fallback.ts          # Provider failover with exponential backoff
│   │   ├── circuit-breaker.ts   # Per-provider state machine
│   │   └── timeout.ts           # Configurable per-provider timeouts
│   ├── observability/
│   │   ├── metrics.ts           # Prometheus counters + histograms
│   │   ├── logger.ts            # Structured logging + PostgreSQL sink
│   │   └── request-tracker.ts   # In-memory analytics + percentiles
│   ├── benchmark/
│   │   ├── tasks.ts             # 14 benchmark task definitions
│   │   ├── scorer.ts            # 4 scoring strategies
│   │   └── runner.ts            # Async executor with progress tracking
│   ├── middleware/              # Admin auth, organization lookup for API keys
│   ├── billing/                 # Plans + Stripe helpers (not mounted)
│   └── db/
│       ├── schema.ts            # Drizzle schema
│       ├── connect.ts           # Startup connection check
│       └── migrate.ts           # Migration runner
├── tests/                       # 149 tests across 18 files
├── dashboard/                   # Next.js dashboard
├── grafana/, prometheus/        # Provisioned monitoring config
├── scripts/
│   └── demo.sh                  # Interactive feature demo
├── docker-compose.yml           # Full stack (gateway + Redis + Postgres + Prometheus + Grafana)
├── Dockerfile                   # Multi-stage production build
└── package.json
```

---

## Evaluation

`npm run eval` scores the two decisions the gateway makes on its own, offline and without API keys. The numbers below are in [`evals/results.json`](evals/results.json); `npm test` fails if the code no longer reproduces that file.

### Complexity classifier

Held-out test split: 90 prompts, 30 per class, built so that length says little about difficulty ([how it was built](evals/README.md)).

| Decision rule | Accuracy | `simple` recall | `moderate` recall | `complex` recall |
|---|---|---|---|---|
| Classifier (`classifier.ts`) | 0.822 | 0.833 | 0.967 | 0.667 |
| Previous classifier | 0.422 | 0.967 | 0.300 | 0.000 |
| Prompt length only | 0.511 | 0.567 | 0.667 | 0.300 |

The length rule's two cut-offs are fitted on the dev split, where the classifier was also tuned (dev accuracy 0.889).

On the earlier 90-prompt set, which was not used for tuning, the classifier scores 0.744 (the previous one 0.478). Prompt length predicts the label in that set, and a length rule with cut-offs fitted to it scores 0.956, well above the classifier. So the classifier is not better than length everywhere. It is the default because difficulty and length need not move together, and the dev-fitted length rule drops to 0.333 on that earlier set.

### Similarity cache

40 query pairs ([`cache_pairs.jsonl`](evals/data/cache_pairs.jsonl)): 20 paraphrases that should share an answer and 20 near-identical questions that must not ("100 USD to CAD" against "100 CAD to USD"). Vectors are `nomic-embed-text-v1.5`, recorded once with sentence-transformers on CPU ([`embed_fixtures.py`](evals/embed_fixtures.py)), not through Ollama. ROC AUC is 0.815.

| Threshold | Paraphrases served from cache | Different questions served a wrong answer |
|---|---|---|
| 0.85 | 90% | 45% |
| 0.90 | 70% | 20% |
| 0.95 (default) | 35% | 10% |
| 0.98 | 0% | 0% |

No threshold here gets useful hits without wrong answers, so treat the cache as unsafe for queries where a swapped word changes the answer.

This eval also found that the old offline fallback (a character-hash vector, used silently when Ollama was unreachable) served 0% of paraphrases and a wrong answer for 10% of different questions at 0.95. It now matches exact text only.

### Labels and limits

The prompts, pairs and labels were written by hand for this eval, not sampled from traffic, and were labelled by one annotator. For the routing sets one AI assistant also wrote the classifier, so treat the numbers as an upper bound for real traffic. The benchmark runner that scores provider models is separate and needs live providers.

---

## Testing

```bash
npm test

# Watch mode
npm run test:watch

# Coverage report
npm run test:coverage

# Type checking
npm run typecheck
```

The tests are unit tests with mocked providers; they do not exercise Redis, PostgreSQL or real provider APIs. The dashboard has no tests; CI lints, type-checks and builds it.

---

## Configuration

### Environment Variables

```bash
# Server
PORT=4000
NODE_ENV=development

# Provider API Keys (at least one recommended)
OLLAMA_URL=http://localhost:11434       # Always enabled
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
GROQ_API_KEY=gsk_...
TOGETHER_API_KEY=...

# Infrastructure (optional — runs without)
REDIS_URL=redis://localhost:6379
# DATABASE_URL=postgresql://user:pass@localhost:5432/gateway   # if set, must be reachable

# Routing
DEFAULT_ROUTING_STRATEGY=balanced       # cost | quality | latency | balanced

# Cache
CACHE_TTL_SECONDS=3600
CACHE_SIMILARITY_THRESHOLD=0.95
CACHE_MAX_ENTRIES=10000

# Budget
GLOBAL_MONTHLY_USD_BUDGET=100           # Optional global limit
GLOBAL_MONTHLY_TOKEN_BUDGET=10000000    # Optional global limit

# Admin
ADMIN_API_KEY=                          # admin routes are disabled until set
REQUIRE_API_KEY=                        # true | false; unset = required only in production
GATEWAY_API_KEYS=                       # comma-separated keys for /v1/*
LOG_LEVEL=info
REDACT_PROMPTS=true
```

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| **Runtime** | Node.js 26 (>= 22.12), TypeScript 7.1 strict |
| **Framework** | Hono 5.0 with `@hono/node-server` 2 |
| **Cache / rate limiting** | Redis (Compose: 7) via ioredis 6 |
| **Database** | PostgreSQL (Compose: 16) via Drizzle ORM 0.45 |
| **Metrics** | `@prometheus-io/client`, Prometheus, Grafana |
| **Validation** | Zod 4 |
| **Testing** | Vitest 5 |
| **Dashboard** | Next.js 16, React 19, Tailwind CSS 4, Recharts 3, TypeScript 6.0 |
| **Deployment** | Docker Compose |

---

## Design Decisions

**Why Hono?** — Small, built on Web Standard `Request`/`Response`, typed middleware.

**Why a similarity cache?** — Exact-match caching misses rephrased queries; comparing embeddings can catch them.

**Why a complexity classifier?** — A simple "Hello" does not need the most expensive model.

**Why circuit breakers per provider?** — After repeated failures the breaker opens so the fallback chain stops trying that provider, then lets trial requests through after a reset timeout.

**Why benchmarks in the gateway?** — The runner reuses the same provider clients, so results include real model loading and network time.

**Why exponential backoff on fallback?** — Hammering a recovering provider makes things worse. Progressive delays give providers time to recover while still being responsive.

---

## License

MIT
