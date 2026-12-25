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
import { classifyRequest as legacyClassify } from "./legacy-classifier.js";
import { cacheReport, classificationReport, rocAuc } from "./metrics.js";

const LABELS = ["simple", "moderate", "complex"] as const satisfies readonly ComplexityLevel[];
const THRESHOLDS = [0.8, 0.85, 0.9, 0.95, 0.98];

const read = (name: string): string => readFileSync(new URL(`./data/${name}`, import.meta.url), "utf8");
const jsonl = <T>(name: string): T[] => read(name).trim().split("\n").map((line) => JSON.parse(line) as T);

type Example = { prompt: string; label: ComplexityLevel };
type Rule = (prompt: string) => ComplexityLevel;

const single = (classify: typeof classifyRequest): Rule => (prompt) =>
  classify([{ role: "user", content: prompt }]).complexity;

const lengthRule = (low: number, high: number): Rule => (prompt) =>
  prompt.length < low ? "simple" : prompt.length < high ? "moderate" : "complex";

/** Picks the two length cut-offs that score best on the dev split, so the baseline is tuned like the classifier. */
function fitLengthRule(dev: Example[]) {
  const cuts = [...new Set(dev.map((r) => r.prompt.length))].sort((a, b) => a - b);
  let best = { low: 0, high: 0, correct: -1 };
  for (const low of cuts) {
    for (const high of cuts.filter((c) => c >= low)) {
      const rule = lengthRule(low, high);
      const correct = dev.filter((r) => rule(r.prompt) === r.label).length;
      if (correct > best.correct) best = { low, high, correct };
    }
  }
  return { low: best.low, high: best.high };
}

export async function runEval() {
  const dev = jsonl<Example>("routing_dev.jsonl");
  const cutoffs = fitLengthRule(dev);
  const rules: Record<string, Rule> = {
    classifier: single(classifyRequest),
    previousClassifier: single(legacyClassify),
    lengthBaseline: lengthRule(cutoffs.low, cutoffs.high),
  };
  const score = (file: string) => {
    const rows = jsonl<Example>(file);
    const gold = rows.map((r) => r.label);
    const reports = Object.entries(rules).map(
      ([name, rule]) => [name, classificationReport(gold, rows.map((r) => rule(r.prompt)), LABELS)] as const
    );
    return { prompts: rows.length, ...Object.fromEntries(reports) };
  };

  const pairs = jsonl<{ a: string; b: string; same_answer: boolean }>("cache_pairs.jsonl");
  const vectors = (JSON.parse(read("nomic_vectors.json")) as { vectors: Record<string, number[]> }).vectors;
  // Port 1 refuses connections, so this exercises the fallback used when Ollama is down.
  const offline = new EmbeddingService("http://127.0.0.1:1");
  const embedders = {
    "nomic-embed-text-v1.5": async (text: string) => {
      const vector = vectors[text];
      if (!vector) throw new Error(`No recorded vector for: ${text}. Run evals/embed_fixtures.py`);
      return vector;
    },
    "offline fallback": (text: string) => offline.embed(text),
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

  const fittedAccuracy = (file: string) => {
    const rows = jsonl<Example>(file);
    const { low, high } = fitLengthRule(rows);
    const rule = lengthRule(low, high);
    return classificationReport(rows.map((r) => r.label), rows.map((r) => rule(r.prompt)), LABELS).accuracy;
  };

  return {
    routing: {
      labels: LABELS,
      lengthCutoffs: cutoffs,
      test: score("routing_test.jsonl"),
      dev: score("routing_dev.jsonl"),
      /** The earlier 90-prompt set: not used for tuning, and written separately from dev and test. */
      earlierSet: score("routing_golden.jsonl"),
      /** Length cut-offs fitted on that set itself, which favours the length rule. */
      earlierSetLengthFittedThere: fittedAccuracy("routing_golden.jsonl"),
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
