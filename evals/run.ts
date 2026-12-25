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

type Example = { prompt: string; label: ComplexityLevel; source?: "oasst1" | "written"; triple?: number };
type Rule = (prompt: string) => ComplexityLevel;

const single = (classify: typeof classifyRequest): Rule => (prompt) =>
  classify([{ role: "user", content: prompt }]).complexity;

const reportFor = (rows: Example[], rule: Rule) =>
  classificationReport(rows.map((r) => r.label), rows.map((r) => rule(r.prompt)), LABELS);

/** Two length cut-offs, chosen to maximise one metric on the rows they are fitted to. */
function fitCutoffs(rows: Example[], metric: "accuracy" | "balancedAccuracy"): Rule {
  const cuts = [0, ...new Set(rows.map((r) => r.prompt.length)), Infinity].sort((a, b) => a - b);
  const weight = (label: ComplexityLevel) =>
    metric === "accuracy" ? 1 : 1 / rows.filter((r) => r.label === label).length;
  // below[label][i]: weighted number of rows with that label shorter than cuts[i]
  const below = Object.fromEntries(
    LABELS.map((l) => [
      l,
      cuts.map((cut) => weight(l) * rows.filter((r) => r.label === l && r.prompt.length < cut).length),
    ])
  ) as Record<ComplexityLevel, number[]>;
  let best = { low: 0, high: 0, score: -1 };
  for (let i = 0; i < cuts.length; i++) {
    for (let j = i; j < cuts.length; j++) {
      const score = below.simple[i] + below.moderate[j] - below.moderate[i] - below.complex[j];
      if (score > best.score) best = { low: cuts[i], high: cuts[j], score };
    }
  }
  return (prompt) => (prompt.length < best.low ? "simple" : prompt.length < best.high ? "moderate" : "complex");
}

/** Majority label of the 9 fitted rows closest in length: catches length patterns two cut-offs miss. */
const nearestLength = (rows: Example[]): Rule => (prompt) => {
  const distance = (r: Example) => Math.abs(r.prompt.length - prompt.length);
  const nearest = [...rows].sort((a, b) => distance(a) - distance(b)).slice(0, 9);
  const votes = (label: ComplexityLevel) => nearest.filter((r) => r.label === label).length;
  return LABELS.reduce((best, label) => (votes(label) > votes(best) ? label : best));
};

export function routingReport() {
  const splits = { test: jsonl<Example>("routing_test.jsonl"), dev: jsonl<Example>("routing_dev.jsonl") };
  const views = {
    /** One simple, one moderate and one complex prompt of about the same length per triple. */
    lengthMatched: (r: Example) => r.triple !== undefined,
    /** Prompts typed by people, in the mix they came in. */
    human: (r: Example) => r.source === "oasst1",
  };
  const compare = (rows: Example[], dev: Example[]) => {
    const rules: Record<string, Rule> = {
      classifier: single(classifyRequest),
      previousClassifier: single(legacyClassify),
      lengthCutoffs: fitCutoffs(dev, "accuracy"),
      lengthCutoffsBalanced: fitCutoffs(dev, "balancedAccuracy"),
      lengthNearest: nearestLength(dev),
      alwaysModerate: () => "moderate",
    };
    return {
      prompts: rows.length,
      ...Object.fromEntries(Object.entries(rules).map(([name, rule]) => [name, reportFor(rows, rule)])),
    };
  };
  return Object.fromEntries(
    Object.entries(views).map(([name, keep]) => {
      const dev = splits.dev.filter(keep);
      return [name, { test: compare(splits.test.filter(keep), dev), devClassifier: reportFor(dev, single(classifyRequest)) }];
    })
  );
}

export async function runEval() {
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

  const earlier = jsonl<Example>("routing_golden.jsonl");
  return {
    routing: {
      labels: LABELS,
      ...routingReport(),
      /** The first 90-prompt set, where length tracks the label. Not used for tuning. */
      earlierSet: {
        classifier: reportFor(earlier, single(classifyRequest)),
        previousClassifier: reportFor(earlier, single(legacyClassify)),
        lengthCutoffsFittedHere: reportFor(earlier, fitCutoffs(earlier, "accuracy")),
      },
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
