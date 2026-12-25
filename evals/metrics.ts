export interface ClassScore {
  precision: number;
  recall: number;
  f1: number;
  support: number;
}

const round = (value: number): number => Math.round(value * 10_000) / 10_000;
const ratio = (a: number, b: number): number => (b === 0 ? 0 : a / b);

export function classificationReport<L extends string>(gold: L[], predicted: L[], labels: readonly L[]) {
  if (gold.length !== predicted.length) throw new Error("gold and predicted differ in length");

  const confusion = labels.map((g) =>
    labels.map((p) => gold.filter((value, i) => value === g && predicted[i] === p).length)
  );
  const perClass = {} as Record<L, ClassScore>;

  labels.forEach((label, i) => {
    const truePositive = confusion[i]![i]!;
    const support = gold.filter((g) => g === label).length;
    const precision = ratio(truePositive, predicted.filter((p) => p === label).length);
    const recall = ratio(truePositive, support);
    perClass[label] = {
      precision: round(precision),
      recall: round(recall),
      f1: round(ratio(2 * precision * recall, precision + recall)),
      support,
    };
  });

  const correct = gold.filter((g, i) => g === predicted[i]).length;
  return {
    accuracy: round(ratio(correct, gold.length)),
    /** Mean of the per-class recalls, so a frequent class cannot carry the score. */
    balancedAccuracy: round(labels.reduce((sum, l) => sum + perClass[l].recall, 0) / labels.length),
    macroF1: round(labels.reduce((sum, l) => sum + perClass[l].f1, 0) / labels.length),
    perClass,
    /** Rows are gold labels, columns are predictions, both in `labels` order. */
    confusion,
  };
}

/** Cache decisions at one threshold: a "hit" means the stored answer would be returned. */
export function cacheReport(scored: Array<{ similarity: number; sameAnswer: boolean }>, threshold: number) {
  const same = scored.filter((s) => s.sameAnswer);
  const different = scored.filter((s) => !s.sameAnswer);
  const hits = (rows: typeof scored) => rows.filter((s) => s.similarity >= threshold).length;
  return {
    threshold,
    paraphraseHitRate: round(ratio(hits(same), same.length)),
    wrongAnswerRate: round(ratio(hits(different), different.length)),
  };
}

/** Probability that a random paraphrase pair scores above a random different-answer pair. */
export function rocAuc(scored: Array<{ similarity: number; sameAnswer: boolean }>): number {
  const same = scored.filter((s) => s.sameAnswer);
  const different = scored.filter((s) => !s.sameAnswer);
  let wins = 0;
  for (const p of same) {
    for (const n of different) {
      wins += p.similarity > n.similarity ? 1 : p.similarity === n.similarity ? 0.5 : 0;
    }
  }
  return round(ratio(wins, same.length * different.length));
}
