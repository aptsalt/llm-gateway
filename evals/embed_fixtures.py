"""Record nomic-embed-text-v1.5 vectors for the cache pairs, so the eval runs offline.

The gateway asks Ollama for `nomic-embed-text`; this records the same published model
through sentence-transformers on CPU, with no task prefix (the gateway sends raw text).

    pip install sentence-transformers && python evals/embed_fixtures.py
"""

import json
from pathlib import Path

from sentence_transformers import SentenceTransformer

DATA = Path(__file__).parent / "data"
MODEL = "nomic-ai/nomic-embed-text-v1.5"

pairs = [json.loads(line) for line in (DATA / "cache_pairs.jsonl").read_text().splitlines()]
texts = sorted({p[side] for p in pairs for side in ("a", "b")})
vectors = SentenceTransformer(MODEL, device="cpu").encode(texts, normalize_embeddings=True)
fixture = {"model": MODEL, "vectors": {t: [round(float(x), 5) for x in v] for t, v in zip(texts, vectors, strict=True)}}
(DATA / "nomic_vectors.json").write_text(json.dumps(fixture, separators=(",", ":")) + "\n")
print(f"Recorded {len(texts)} vectors")
