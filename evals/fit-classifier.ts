/**
 * Fits the complexity classifier (softmax regression) on data/routing_dev.jsonl. It never opens the test file.
 *
 *   npm run eval:fit             cross-validate the settings on dev and fit
 *   npm run eval:fit -- --write  also update src/router/weights.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { ComplexityLevel } from "../src/router/classifier.js";
import { extractFeatures, FEATURE_NAMES } from "../src/router/features.js";
import { classificationReport } from "./metrics.js";

const LABELS = ["simple", "moderate", "complex"] as const satisfies readonly ComplexityLevel[];
type Example = { prompt: string; label: ComplexityLevel; source: string; triple?: number };
type Settings = { l2: number; balance: number };

const rows = readFileSync(new URL("./data/routing_dev.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as Example)
  .map((row) => ({ ...row, x: [1, ...extractFeatures(row.prompt)], y: LABELS.indexOf(row.label) }));
type Row = (typeof rows)[number];

const scores = (w: number[][], x: number[]) => w.map((row) => row.reduce((sum, v, i) => sum + v * x[i]!, 0));
const predict = (w: number[][], x: number[]) => {
  const s = scores(w, x);
  return LABELS[s.indexOf(Math.max(...s))]!;
};

/** Full-batch gradient descent with momentum: deterministic, and quick at this size. */
function fit(train: Row[], { l2, balance }: Settings): number[][] {
  const classWeight = LABELS.map((_, k) => (train.length / (3 * train.filter((r) => r.y === k).length)) ** balance);
  const w = LABELS.map(() => new Array<number>(FEATURE_NAMES.length + 1).fill(0));
  const velocity = w.map((row) => row.map(() => 0));
  for (let step = 0; step < 1500; step++) {
    const gradient = w.map((row) => row.map((v, i) => (i === 0 ? 0 : (l2 * v) / train.length)));
    for (const { x, y } of train) {
      const s = scores(w, x);
      const top = Math.max(...s);
      const exp = s.map((v) => Math.exp(v - top));
      const total = exp.reduce((a, b) => a + b, 0);
      exp.forEach((e, k) => {
        const error = ((e / total - (k === y ? 1 : 0)) * classWeight[y]!) / train.length;
        for (let i = 0; i < x.length; i++) gradient[k]![i]! += error * x[i]!;
      });
    }
    w.forEach((row, k) =>
      row.forEach((_, i) => {
        velocity[k]![i] = 0.9 * velocity[k]![i]! - 0.3 * gradient[k]![i]!;
        row[i]! += velocity[k]![i]!;
      })
    );
  }
  return w;
}

/** 10-fold predictions. Rows are in hash order, so taking every tenth row is a random fold. */
function crossValidate(settings: Settings) {
  const predicted = rows.map(() => "moderate" as ComplexityLevel);
  for (let fold = 0; fold < 10; fold++) {
    const w = fit(rows.filter((_, i) => i % 10 !== fold), settings);
    rows.forEach((row, i) => {
      if (i % 10 === fold) predicted[i] = predict(w, row.x);
    });
  }
  const view = (keep: (r: Row) => boolean) => {
    const kept = rows.map((row, i) => ({ row, p: predicted[i]! })).filter(({ row }) => keep(row));
    const report = classificationReport(kept.map((k) => k.row.label), kept.map((k) => k.p), LABELS);
    return { accuracy: report.accuracy, balanced: report.balancedAccuracy, recall: LABELS.map((l) => report.perClass[l].recall) };
  };
  return { matched: view((r) => r.triple !== undefined), human: view((r) => r.source === "oasst1") };
}

const grid = [0.3, 1, 3].flatMap((l2) => [0, 0.5, 0.75, 1].map((balance) => ({ l2, balance })));
const results = grid.map((settings) => ({ settings, ...crossValidate(settings) }));
for (const r of results) console.log(JSON.stringify(r));

/** Accuracy on both views counts equally; neither the mix of classes nor length should decide alone. */
const best = results.reduce((a, b) => (b.matched.accuracy + b.human.accuracy > a.matched.accuracy + a.human.accuracy ? b : a));
console.log("chosen", best.settings);

const weights = fit(rows, best.settings).map((row) => row.map((v) => Math.round(v * 1000) / 1000));
["bias", ...FEATURE_NAMES].forEach((name, i) => console.log(name.padEnd(16), weights.map((row) => row[i]).join("\t")));

if (process.argv.includes("--write")) {
  const body = LABELS.map((label, k) => `  ${label}: [${weights[k]!.join(", ")}],`).join("\n");
  writeFileSync(
    new URL("../src/router/weights.ts", import.meta.url),
    `// Written by evals/fit-classifier.ts from evals/data/routing_dev.jsonl. Bias first, then FEATURE_NAMES order.\nexport const WEIGHTS: Record<"simple" | "moderate" | "complex", [bias: number, ...weights: number[]]> = {\n${body}\n};\n`
  );
}
