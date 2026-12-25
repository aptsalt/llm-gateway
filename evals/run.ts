/**
 * Offline eval of the two learned-or-heuristic decisions the gateway makes: the complexity
 * classifier and the similarity cache. No network, no API keys.
 *
 *   npm run eval            print the report
 *   npm run eval -- --write also update evals/results.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cosineSimilarity, EmbeddingService } from "../src/cache/embedding.js";
import { classifyRequest, type ComplexityLevel } from "../src/router/classifier.js";
import { cacheReport, classificationReport, rocAuc } from "./metrics.js";

const LABELS = ["simple", "moderate", "complex"] as const satisfies readonly ComplexityLevel[];
const THRESHOLDS = [0.8, 0.85, 0.9, 0.95, 0.98];

const read = (name: string): string => readFileSync(new URL(`./data/${name}`, import.meta.url), "utf8");
const jsonl = <T>(name: string): T[] => read(name).trim().split("\n").map((line) => JSON.parse(line) as T);

export async function runEval() {
  const routing = jsonl<{ prompt: string; label: ComplexityLevel }>("routing_golden.jsonl");
  const gold = routing.map((r) => r.label);
  const predicted = routing.map((r) => classifyRequest([{ role: "user", content: r.prompt }]).complexity);

  // Baseline: decide from prompt length alone, cut-offs at the tertiles of this set.
  const lengths = routing.map((r) => r.prompt.length).sort((a, b) => a - b);
  const [low, high] = [lengths[Math.floor(lengths.length / 3)]!, lengths[Math.floor((2 * lengths.length) / 3)]!];
  const byLength = routing.map((r): ComplexityLevel =>
    r.prompt.length < low ? "simple" : r.prompt.length < high ? "moderate" : "complex"
  );
  const majority = gold.map((): ComplexityLevel => "simple");

  const pairs = jsonl<{ a: string; b: string; same_answer: boolean }>("cache_pairs.jsonl");
  const vectors = (JSON.parse(read("nomic_vectors.json")) as { vectors: Record<string, number[]> }).vectors;
  // Port 1 refuses connections, so this exercises the hash fallback used when Ollama is down.
  const offline = new EmbeddingService("http://127.0.0.1:1");
  const embedders = {
    "nomic-embed-text-v1.5": async (text: string) => {
      const vector = vectors[text];
      if (!vector) throw new Error(`No recorded vector for: ${text}. Run evals/embed_fixtures.py`);
      return vector;
    },
    "character-hash fallback": (text: string) => offline.embed(text),
  };

  const cache: Record<string, unknown> = {};
  for (const [name, embed] of Object.entries(embedders)) {
    const scored = await Promise.all(
      pairs.map(async (p) => ({
        similarity: cosineSimilarity(await embed(p.a), await embed(p.b)),
        sameAnswer: p.same_answer,
      }))
    );
    cache[name] = { rocAuc: rocAuc(scored), thresholds: THRESHOLDS.map((t) => cacheReport(scored, t)) };
  }

  return {
    routing: {
      prompts: routing.length,
      labels: LABELS,
      classifier: classificationReport(gold, predicted, LABELS),
      lengthBaseline: classificationReport(gold, byLength, LABELS),
      majorityBaseline: classificationReport(gold, majority, LABELS),
    },
    cache: { pairs: pairs.length, embedders: cache },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = await runEval();
  console.log(JSON.stringify(report, null, 2));
  if (process.argv.includes("--write")) {
    writeFileSync(new URL("./results.json", import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
  }
}
