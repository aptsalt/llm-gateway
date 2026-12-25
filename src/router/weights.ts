// Written by evals/fit-classifier.ts from evals/data/routing_dev.jsonl. Bias first, then FEATURE_NAMES order.
export const WEIGHTS: Record<"simple" | "moderate" | "complex", [bias: number, ...weights: number[]]> = {
  simple: [1.335, -1.991, -0.564, -1.713, -2.252, -0.592, -2.283, -2.103, 0.982, 0.973, -0.352, -0.091, 0.81, -0.106, -0.637, 0.002],
  moderate: [-0.421, -1.524, -0.965, -1.587, -0.701, -0.232, 1.901, 2.052, -1.132, -0.148, 0.476, -0.247, 0.337, -0.087, 0.671, -1.429],
  complex: [-0.914, 3.515, 1.529, 3.3, 2.953, 0.824, 0.383, 0.051, 0.15, -0.825, -0.124, 0.337, -1.146, 0.193, -0.034, 1.428],
};
