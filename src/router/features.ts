/**
 * Cheap text features for the complexity classifier. Plain counts of cues, no model call.
 * Changing anything here means refitting the weights: `npm run eval:fit`.
 */

/** Pattern and the count at which the feature saturates at 1. */
const CUES: Record<string, [pattern: RegExp, cap: number]> = {
  /** Work that usually needs several dependent steps. */
  hardTask: [
    /\b(prove|proof|derive|design|architect(?:ure)?|diagnose|debug|threat model|optimi[sz]e|migrat(?:e|ion)|investigate|formulate|develop|build|implement|solution)\b/gi,
    2,
  ],
  weighing: [
    /\b(trade-?offs?|pros|cons|drawbacks|both (?:sides|views)|versus|vs|compar(?:e|ative|ison)|justify|worth it|better|lesser|argue|threat)\b/gi,
    2,
  ],
  analysis: [
    /\b(analy[sz]e|analysis|root cause|evidence|research|assum\w+|models?|theor(?:y|ies)|complexity|contradict\w*|metrics|evaluate|impact|failure|calculate|strategy)\b/gi,
    3,
  ],
  systems: [
    /\b(race condition|deadlock|leak\w*|concurren\w+|under load|latency|throughput|distributed|scal(?:e|es|ing)|shard\w*|servers?|database|algorithm|users|pipeline|deploy\w*)\b/gi,
    2,
  ],
  constraints: [
    /\b(must|never|without|cannot|can't|within|at most|at least|no more than|only|make sure|but not|each)\b/gi,
    3,
  ],
  task: [
    /\b(write|draft|compose|explain|summari[sz]e|translate|suggest|refactor|rewrite|create|make|outline|describe|provide|give|list|recommend|generate|help me|tell me about|ideas|tips|steps?|story|poem|essay|code|plan)\b/gi,
    2,
  ],
  openQuestion: [
    /\b(how (?:do|does|did|can|could|to|would|should|is|are)|why|differences? between|what (?:are|causes|would|should|could|kind|type|do)|which)\b/gi,
    2,
  ],
  closedQuestion: [
    /\b(how many|how much|how tall|what year|which year|capital|spell(?:ed|ing)?|synonym|opposite|plural|called|name of|mean(?:ing)?|formula|in (?:english|french|spanish)|who (?:is|was|wrote|are)|when (?:was|did|is)|stand for|colou?r|number)\b/gi,
    2,
  ],
  smallTalk: [
    /\b(hi|hello|hey|thanks|thank you|good (?:morning|afternoon|evening)|how are you|joke|roleplay|pretend|are you|do you|your)\b/gi,
    2,
  ],
  parts: [/\?|\b(?:and (?:how|what|why|then|explain|show|which|whether)|also|then|as well as|next)\b/gi, 4],
  numbers: [/\b\d[\d.,]*/g, 3],
  project: [
    /\b(I(?:'m| am) (?:building|writing|trying|making|creating|preparing)|I want to|I(?:'d| would) like to|my|we (?:have|are|need|run|use)|our)\b/gi,
    3,
  ],
};

const FACT_START =
  /^(?:what(?:'s| is| was)|who|when|where|how (?:many|much|tall|long|old|far|close)|in what|at what|is|are|was|do|does|did|will|can|has|have)\b/i;

export const FEATURE_NAMES = [...Object.keys(CUES), "factQuestion", "words", "sentences"];

const MAX_CHARS = 4000;

/** The request sits at the start or the end of a long paste, and this bounds the regex work per call. */
export function boundText(text: string): string {
  return text.length <= MAX_CHARS ? text : `${text.slice(0, MAX_CHARS / 2)}\n${text.slice(-MAX_CHARS / 2)}`;
}

/** Feature vector in FEATURE_NAMES order, each value roughly between 0 and 1. */
export function extractFeatures(message: string): number[] {
  const text = boundText(message);
  const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => s.trim());
  const words = text.split(/\s+/).filter(Boolean).length;
  return [
    ...Object.values(CUES).map(([pattern, cap]) => Math.min(text.match(pattern)?.length ?? 0, cap) / cap),
    FACT_START.test(sentences.at(-1)?.trim() ?? "") ? 1 : 0,
    Math.min(Math.log2(1 + words) / 6, 1.5),
    Math.min(sentences.length, 6) / 6,
  ];
}
