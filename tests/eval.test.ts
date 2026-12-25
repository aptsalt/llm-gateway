import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cacheReport, classificationReport, rocAuc } from "../evals/metrics.js";
import { cosineSimilarity, EmbeddingService } from "../src/cache/embedding.js";
import { runEval } from "../evals/run.js";

describe("eval metrics", () => {
  it("computes accuracy, per-class scores and the confusion matrix", () => {
    const report = classificationReport(["a", "a", "b", "b"], ["a", "b", "b", "b"], ["a", "b"] as const);
    expect(report.accuracy).toBe(0.75);
    expect(report.perClass.a).toMatchObject({ precision: 1, recall: 0.5, f1: 0.6667, support: 2 });
    expect(report.confusion).toEqual([[1, 1], [0, 2]]);
  });

  it("scores cache decisions and ranking quality", () => {
    const scored = [
      { similarity: 0.99, sameAnswer: true },
      { similarity: 0.9, sameAnswer: false },
      { similarity: 0.8, sameAnswer: true },
      { similarity: 0.5, sameAnswer: false },
    ];
    expect(cacheReport(scored, 0.85)).toEqual({ threshold: 0.85, paraphraseHitRate: 0.5, wrongAnswerRate: 0.5 });
    expect(rocAuc(scored)).toBe(0.75);
  });
});

describe("fallback embedding", () => {
  const embedder = new EmbeddingService("http://127.0.0.1:1");
  const similarity = async (a: string, b: string) => cosineSimilarity(await embedder.embed(a), await embedder.embed(b));

  it("matches repeats of the same text", async () => {
    expect(await similarity("Reset my password", "  reset my password ")).toBeCloseTo(1, 10);
  });

  it("never treats a different question as similar", async () => {
    expect(await similarity("Convert 100 USD to CAD", "Convert 100 CAD to USD")).toBeLessThan(0.5);
  });
});

describe("routing data", () => {
  type Row = { prompt: string; label: string; triple?: number };
  const load = (split: string) =>
    readFileSync(new URL(`../evals/data/routing_${split}.jsonl`, import.meta.url), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Row);

  it.each(["dev", "test"])("matches every %s triple on length, one prompt per label", (split) => {
    const triples = new Map<number, Row[]>();
    for (const row of load(split)) {
      if (row.triple !== undefined) triples.set(row.triple, [...(triples.get(row.triple) ?? []), row]);
    }
    expect(triples.size).toBe(31);
    for (const rows of triples.values()) {
      expect(rows.map((r) => r.label).sort()).toEqual(["complex", "moderate", "simple"]);
      const complex = rows.find((r) => r.label === "complex")!.prompt.length;
      for (const r of rows) expect(Math.abs(r.prompt.length - complex)).toBeLessThanOrEqual(Math.max(3, complex * 0.08));
    }
  });

  it("shares no prompt between dev and test", () => {
    const dev = new Set(load("dev").map((r) => r.prompt));
    expect(load("test").filter((r) => dev.has(r.prompt))).toEqual([]);
  });
});

// Regression gate: any change to the classifier, the fallback embedding or the data must be
// re-measured with `npm run eval -- --write`, so the difference shows up in review.
describe("offline eval", () => {
  it("matches the committed results", async () => {
    const committed: unknown = JSON.parse(readFileSync(new URL("../evals/results.json", import.meta.url), "utf8"));
    expect(await runEval()).toEqual(committed);
  });
});
