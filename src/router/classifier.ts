import type { ModelCapability } from "../providers/interface.js";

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
  /[+\-*/^=<>]+.*\d+/,
  /\b\d+\s*[+\-*/^]\s*\d+\b/,
];

const CREATIVE_PATTERNS = [
  /\b(write|compose|create|generate|draft|story|poem|essay|article|blog)\b/i,
  /\b(creative|imaginative|fiction|narrative|character|plot)\b/i,
];

// Difficulty cues for the last user message. Weights and word lists were tuned by hand on
// evals/data/routing_dev.jsonl only; see evals/README.md before changing them.

/** Work that usually needs several dependent steps. */
const HARD_TASK =
  /\b(prove|proof|derive|deriving|design|architect(?:ure)?|diagnose|debug|threat model|optimi[sz]e|migrat(?:e|ion)|investigate|formulate|reconcil\w*|redesign)\b/gi;

/** Signs that the answer has to weigh causes, risks or alternatives. */
const REASONING_CUES = [
  /\bwhy\b/i,
  /\btrade[- ]?(?:off|away)?s?\b|\bboth sides\b|\bpros and cons\b|\bjustify\b|\bweigh(?:ing)?\b|\brigorous/i,
  /\b(analy[sz]e|analysis|root cause|hypothes[ie]s|counterexample|induction|complexity|recurrence|error bounds)\b/i,
  /\b(race condition|deadlock|leak\w*|concurren\w+|under load|latency|throughput|distributed|thread[- ]safe|exactly[- ]once|zero[- ]downtime)\b/i,
  /\b(scale|scaling|shard\w*|\d+ ?[BM] users|across \d+ regions|a million)\b/i,
  /\b(plan|phased|strategy|roll ?out|recovery)\b/i,
  /\bhow (?:do|can|should) we\b|\bwalk me through\b|\bargue\b|\bisolate\b/i,
  /\b(risks?|go(?:es)? wrong|fail(?:s|ure)\w*|unsafe|secure|security)\b/i,
  /\bwhat (?:to|you|we|i) (?:would |should )?(?:build|check|work out|trade|do|try) (?:first|next)\b|\bwhat would (?:make|change)\b|\bhow (?:would|we would|you would|to) (?:test|prove|check|measure|know|fix|prevent)\b/i,
];

/** Limits the answer has to satisfy. */
const CONSTRAINT = /\b(must(?: not)?|never|without|cannot|can't|within|at most|at least|no more than|under|only|survives?)\b/gi;

/** A request to produce or work through something. */
const TASK =
  /\b(write|draft|compose|explain|summari[sz]e|translate|solve|suggest|refactor|rewrite|implement|create|make|show|fix|outline|compare|turn|continue|calculate|compute|plan|recommend|propose|find|give|set out|work out|sql|regex)\b/gi;
const HOW_OR_WHY = /\b(how (?:do|does|can|to)|why (?:is|does|do|are)|what (?:are|is) the (?:difference|likely)|could you explain)\b/i;

/** Lookups and small talk. */
const LOOKUP =
  /\b(what(?:'s| is| was| does| day| time| year| number)|who|which|when|how many|in what year|spell|synonym|opposite|plural|abbreviation|convert)\b/i;
const SMALL_TALK = /^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|sure|good (?:morning|afternoon|evening))\b/i;

const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

/** Scores one message. 0 or less reads as a lookup, 1 to 3 as one task, 4 or more as multi-step. */
function difficulty(message: string): { score: number; reasons: string[] } {
  // Quoted and pasted text is material to work on, not the request.
  const ask = message.replace(/"[^"]*"|\{[^{}]*\}/g, " ");
  const reasons: string[] = [];

  const hard = new Set((ask.match(HARD_TASK) ?? []).map((w) => w.toLowerCase())).size;
  const cues = REASONING_CUES.filter((p) => p.test(ask)).length;
  const constraints = count(ask, CONSTRAINT);
  const tasks = count(ask, TASK);
  const questions = count(ask, /\?/g);
  const listedItems = count(message, /^\s*(?:\d+[.)]|[-*])\s/gm);

  let score = hard * 3 + cues * 2;
  if (hard > 0) reasons.push("multi-step task");
  if (cues > 0) reasons.push("reasoning cues");

  const structure = Math.min(constraints, 2) + (questions > 1 ? 1 : 0) + (listedItems > 2 ? 1 : 0);
  // Constraints and structure make a task harder; on their own they do not create one.
  if (hard + cues > 0) score += structure;

  if (tasks > 0 || HOW_OR_WHY.test(ask) || /```/.test(message)) {
    score += 1;
    reasons.push("bounded task");
  } else if (score <= 2 && (LOOKUP.test(ask) || SMALL_TALK.test(ask.trim()))) {
    score = 0;
    reasons.push("lookup or small talk");
  }

  return { score, reasons };
}

export function classifyRequest(
  messages: Array<{ role: string; content: string }>
): ClassificationResult {
  const lastUserMessage = messages.filter((m) => m.role === "user").pop()?.content ?? "";
  const fullText = messages.map((m) => m.content).join("\n");

  const capabilities: ModelCapability[] = ["general"];

  const codeMatches = CODE_PATTERNS.filter((p) => p.test(fullText)).length;
  if (codeMatches >= 1) capabilities.push("code");
  if (MATH_PATTERNS.some((p) => p.test(fullText))) capabilities.push("math");
  if (CREATIVE_PATTERNS.some((p) => p.test(lastUserMessage))) capabilities.push("creative");
  capabilities.push("instruction-following");

  const { score, reasons } = difficulty(lastUserMessage);
  let complexityScore = score;

  // A follow-up in a long conversation depends on what came before.
  if (messages.length > 3) {
    complexityScore += 1;
    reasons.push("deep conversation");
  }

  // A very large context is harder to work with whatever the question is.
  const estimatedTokens = Math.ceil(fullText.length / 4);
  if (estimatedTokens > 2000) {
    complexityScore += 2;
    reasons.push("long context");
  }

  const complexity: ComplexityLevel = complexityScore <= 0 ? "simple" : complexityScore <= 3 ? "moderate" : "complex";

  return {
    complexity,
    requiredCapabilities: [...new Set(capabilities)],
    estimatedTokens,
    reasoning: reasons.length > 0 ? reasons.join(", ") : "default classification",
  };
}
