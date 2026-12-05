// Embeddings for the memory block (spec §7.8, §13.1): the only caller of Voyage. `EMBEDDINGS_MODE=fake`
// (dev, tests, CI) uses a deterministic 512-dim hash embedding; `live` calls `voyage-4-lite`. Any
// failure (no key, timeout, an error reply) returns null: the caller falls back to full-text search.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

export const EMBEDDING_CONFIG = Symbol('EMBEDDING_CONFIG');
export interface EmbeddingConfig {
  mode: 'fake' | 'live';
  /** Live mode without a key is "not configured": every call returns null. */
  apiKey?: string;
  /** Tests: stands in for the network in live mode. */
  fetch?: typeof fetch;
}

export const DIMENSIONS = 512;
export const VOYAGE_MODEL = 'voyage-4-lite';
const VOYAGE_URL = 'https://api.voyageai.com/v1/embeddings';
// shortcut: one timeout for write-time and per-turn calls; split them if turns ever feel it.
const TIMEOUT_MS = 3000;

const VoyageReply = z.object({
  data: z.array(z.object({ index: z.int(), embedding: z.array(z.number()).length(DIMENSIONS) })),
});

/** Lower-case words, the unit of the fake embedding and of the full-text query. */
export const words = (text: string): string[] =>
  text.toLowerCase().match(/\p{L}[\p{L}\p{N}]*/gu) ?? [];

/**
 * The fake: each word hashed (FNV-1a) to a dimension and a sign, summed and normalised, so texts
 * sharing words are close in cosine distance. Never all zeros (pgvector's cosine needs a norm).
 */
export function fakeEmbedding(text: string): number[] {
  const v = new Array<number>(DIMENSIONS).fill(0);
  for (const w of words(text)) {
    let h = 0x811c9dc5;
    for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 0x01000193) >>> 0;
    v[h % DIMENSIONS]! += h & 0x80000000 ? -1 : 1;
  }
  const norm = Math.hypot(...v);
  if (!norm) v[0] = 1;
  return norm ? v.map((x) => x / norm) : v;
}

@Injectable()
export class EmbeddingService {
  private readonly logger = new Logger(EmbeddingService.name);

  constructor(@Inject(EMBEDDING_CONFIG) private readonly config: EmbeddingConfig) {
    // Mode only, so a production run on the fake (or without a key) is visible in the logs.
    this.logger.log(`Embeddings mode ${config.mode}${config.mode === 'live' && !config.apiKey ? ' (no key: full-text search only)' : ''}`); // prettier-ignore
  }

  /** One vector per text, in order; null when Voyage is unconfigured or unreachable. */
  async embed(texts: string[], type: 'document' | 'query'): Promise<number[][] | null> {
    if (!texts.length) return [];
    if (this.config.mode === 'fake') return texts.map(fakeEmbedding);
    if (!this.config.apiKey) return null;
    try {
      const res = await (this.config.fetch ?? fetch)(VOYAGE_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.config.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          input: texts,
          model: VOYAGE_MODEL,
          input_type: type,
          output_dimension: DIMENSIONS,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const reply = VoyageReply.parse(await res.json());
      if (reply.data.length !== texts.length) throw new Error('wrong count');
      return reply.data.toSorted((a, b) => a.index - b.index).map((d) => d.embedding);
    } catch (e) {
      // A fixed reason only: the texts are player-derived, and an error's message could echo them.
      const err = e as Error;
      const why = err.name === 'TimeoutError' ? 'timeout' : /^status \d+$/.test(err.message) ? err.message : err.name === 'TypeError' ? 'network' : 'unexpected reply'; // prettier-ignore
      this.logger.warn(`Voyage unreachable (${texts.length} texts): ${why}`);
      return null;
    }
  }
}
