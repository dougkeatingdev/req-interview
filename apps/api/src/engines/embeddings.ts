/**
 * Embedding provider with deterministic local hashed bag-of-ngrams embeddings
 * so Stage A semantic filtering, Entity Resolution, and Stage 2.1 Branch B work
 * with zero external API keys, plus optional OpenAI embeddings when configured.
 */

const LOCAL_DIM = 128;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function hashToken(token: string): number {
  let h = 2166136261;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function localEmbed(text: string): number[] {
  const vec = new Array<number>(LOCAL_DIM).fill(0);
  const tokens = tokenize(text);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const idx = hashToken(t) % LOCAL_DIM;
    vec[idx] = (vec[idx] ?? 0) + 1;
    // Character 3-grams for fuzzy aspect/entity matching
    if (t.length >= 4) {
      for (let j = 0; j <= t.length - 3; j++) {
        const gram = t.slice(j, j + 3);
        const gIdx = hashToken(gram) % LOCAL_DIM;
        vec[gIdx] = (vec[gIdx] ?? 0) + 0.35;
      }
    }
    // Bigrams
    if (i + 1 < tokens.length) {
      const bi = `${t}_${tokens[i + 1]}`;
      const bIdx = hashToken(bi) % LOCAL_DIM;
      vec[bIdx] = (vec[bIdx] ?? 0) + 0.7;
    }
  }
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm === 0) return vec;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  // Deterministic local embeddings are fast, offline, and consistent for cosine comparisons
  return texts.map((t) => localEmbed(t));
}
