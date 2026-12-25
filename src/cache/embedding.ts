import { createHash } from "node:crypto";
import { env } from "../env.js";

export class EmbeddingService {
  private ollamaUrl: string;
  private model: string;

  constructor(ollamaUrl?: string, model = "nomic-embed-text") {
    this.ollamaUrl = ollamaUrl ?? env.OLLAMA_URL;
    this.model = model;
  }

  async embed(text: string): Promise<number[]> {
    try {
      const response = await fetch(`${this.ollamaUrl}/api/embeddings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: this.model, prompt: text }),
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        throw new Error(`Embedding error: ${response.status}`);
      }

      const data = (await response.json()) as { embedding: number[] };
      return data.embedding;
    } catch {
      // Without an embedding model there is no notion of similar meaning, so match exact text only.
      return this.fallbackEmbed(text);
    }
  }

  async isAvailable(): Promise<boolean> {
    try {
      const response = await fetch(`${this.ollamaUrl}/api/tags`, {
        signal: AbortSignal.timeout(3000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  /**
   * A unit vector seeded by a SHA-256 of the trimmed, lower-cased text. Equal text scores 1;
   * different texts score near 0, far below any usable threshold.
   */
  private fallbackEmbed(text: string): number[] {
    const normalized = text.toLowerCase().trim();
    const dim = 384;
    const bytes: number[] = [];
    for (let block = 0; bytes.length < dim / 8; block++) {
      bytes.push(...createHash("sha256").update(`${block}:${normalized}`).digest());
    }
    const unit = 1 / Math.sqrt(dim);
    return Array.from({ length: dim }, (_, i) => ((bytes[i >> 3]! >> (i & 7)) & 1 ? unit : -unit));
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    const valA = a[i] ?? 0;
    const valB = b[i] ?? 0;
    dotProduct += valA * valB;
    normA += valA * valA;
    normB += valB * valB;
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  if (denominator === 0) return 0;

  return dotProduct / denominator;
}
