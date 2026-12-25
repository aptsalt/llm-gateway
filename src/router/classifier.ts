import type { ModelCapability } from "../providers/interface.js";
import { boundText, extractFeatures, FEATURE_NAMES } from "./features.js";
import { WEIGHTS } from "./weights.js";

export type ComplexityLevel = "simple" | "moderate" | "complex";

export interface ClassificationResult {
  complexity: ComplexityLevel;
  requiredCapabilities: ModelCapability[];
  estimatedTokens: number;
  reasoning: string;
}

const CODE_PATTERNS = [
  /\b(function|class|interface|import|export|const|let|var|return|async|await)\b/,
  /\b(def |for .* in |lambda |print\()/,
  /[{}\[\]();]/,
  /\b(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i,
  /```[\s\S]*```/,
  /\b(write|code|implement|debug|fix|refactor|program|script)\b/i,
];

const MATH_PATTERNS = [
  /\b(calculate|compute|solve|equation|formula|integral|derivative|matrix|vector)\b/i,
  /\b(sum|product|average|mean|median|probability|statistics)\b/i,
  // One operator, then a digit later on the same line. Written without nested repeats: the
  // earlier `[...]+.*\d+` took cubic time on a run of operators (4,000 "=" held the event loop for 40 s or more).
  /[+\-*/^=<>].*\d/,
  /\b\d+\s*[+\-*/^]\s*\d+\b/,
];

const CREATIVE_PATTERNS = [
  /\b(write|compose|create|generate|draft|story|poem|essay|article|blog)\b/i,
  /\b(creative|imaginative|fiction|narrative|character|plot)\b/i,
];

const LEVELS = ["simple", "moderate", "complex"] as const satisfies readonly ComplexityLevel[];

/** Softmax regression over the cues in features.ts, fitted offline by evals/fit-classifier.ts. */
function predictLevel(message: string): { level: number; reasons: string[] } {
  const features = extractFeatures(message);
  const scores = LEVELS.map((label) => {
    const [bias, ...weights] = WEIGHTS[label];
    return weights.reduce((sum, weight, i) => sum + weight * (features[i] ?? 0), bias);
  });
  const level = scores.indexOf(Math.max(...scores));
  const weights = WEIGHTS[LEVELS[level]!].slice(1);
  const reasons = FEATURE_NAMES.map((name, i) => ({ name, push: (weights[i] ?? 0) * (features[i] ?? 0) }))
    .filter(({ push }) => push > 0)
    .sort((a, b) => b.push - a.push)
    .slice(0, 3)
    .map(({ name }) => name);
  return { level, reasons };
}

export function classifyRequest(
  messages: Array<{ role: string; content: string }>
): ClassificationResult {
  const lastUserMessage = messages.filter((m) => m.role === "user").pop()?.content ?? "";
  const fullText = messages.map((m) => m.content).join("\n");
  // Capability patterns scan a bounded slice, so request size cannot stall the event loop.
  const scanText = boundText(fullText);
  const lastScanText = boundText(lastUserMessage);

  const capabilities: ModelCapability[] = ["general"];

  const codeMatches = CODE_PATTERNS.filter((p) => p.test(scanText)).length;
  if (codeMatches >= 1) capabilities.push("code");
  if (MATH_PATTERNS.some((p) => p.test(scanText))) capabilities.push("math");
  if (CREATIVE_PATTERNS.some((p) => p.test(lastScanText))) capabilities.push("creative");
  capabilities.push("instruction-following");

  const prediction = predictLevel(lastUserMessage);
  const { reasons } = prediction;
  let { level } = prediction;

  // The two rules below look past the last message. The routing eval is single-turn and does not measure them.
  if (messages.length > 3 && level === 0) {
    level = 1;
    reasons.push("deep conversation");
  }
  const estimatedTokens = Math.ceil(fullText.length / 4);
  if (estimatedTokens > 2000 && level < 2) {
    level += 1;
    reasons.push("long context");
  }

  const complexity = LEVELS[level]!;

  return {
    complexity,
    requiredCapabilities: [...new Set(capabilities)],
    estimatedTokens,
    reasoning: reasons.length > 0 ? reasons.join(", ") : "default classification",
  };
}
