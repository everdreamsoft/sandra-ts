/**
 * Embeddings + semantic search (PHP: Mcp/EmbeddingService).
 * Provider seam so OpenAI is one implementation among others; the cosine
 * scan is brute force in v1 (as in PHP) but batched/chunked, documented
 * for replacement by pgvector or an external index.
 */
import { createHash } from 'node:crypto';
import type { Entity } from '../entity/entity.js';
import { SandraUsageError } from '../errors.js';
import type { Services } from '../services.js';

export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

/** OpenAI text-embedding-3-small provider (matches the PHP implementation). */
export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions = 1536;

  constructor(
    private readonly apiKey: string,
    opts?: { model?: string; baseUrl?: string },
  ) {
    this.model = opts?.model ?? 'text-embedding-3-small';
    this.baseUrl = opts?.baseUrl ?? 'https://api.openai.com/v1';
  }

  private readonly baseUrl: string;

  async embed(texts: string[]): Promise<number[][]> {
    const response = await fetch(`${this.baseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ model: this.model, input: texts }),
    });
    if (!response.ok) {
      throw new SandraUsageError(`Embedding API error ${response.status}: ${await response.text()}`);
    }
    const json = (await response.json()) as { data: Array<{ index: number; embedding: number[] }> };
    return json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
  }
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

const MAX_TEXT_LENGTH = 8000;

export class EmbeddingService {
  constructor(
    private readonly services: Services,
    private readonly provider: EmbeddingProvider,
  ) {}

  /** Text representation of an entity: refs + brother links + storage tail. */
  async buildEntityText(entity: Entity): Promise<string> {
    const parts: string[] = [];
    for (const [key, value] of Object.entries(entity.refs())) {
      if (key === 'creationTimestamp') continue;
      parts.push(`${key}: ${value}`);
    }
    const brothers = await entity.brothers();
    for (const link of brothers) {
      if (link.verb && link.target) parts.push(`${link.verb}: ${link.target}`);
    }
    const storage = await entity.getStorage();
    if (storage) parts.push(storage);
    return parts.join('\n').slice(0, MAX_TEXT_LENGTH);
  }

  private textHash(text: string): string {
    return createHash('sha256').update(text).digest('hex');
  }

  /** Embed one entity; skipped when the text hash is unchanged. Returns true if embedded. */
  async embedEntity(entity: Entity): Promise<boolean> {
    const { ctx } = this.services;
    const t = ctx().tables;
    const text = await this.buildEntityText(entity);
    if (text.length === 0) return false;
    const hash = this.textHash(text);

    const existing = await ctx()
      .q()
      .query<{ textHash: string }>(`SELECT textHash FROM ${t.embedding} WHERE conceptId = ?`, [entity.conceptId]);
    if (existing[0]?.textHash === hash) return false;

    const [vector] = await this.provider.embed([text]);
    const json = JSON.stringify(vector);
    await ctx()
      .q()
      .execute(ctx().driver.sql.upsertEmbedding(t.embedding), [entity.conceptId, json, hash, json, hash]);
    return true;
  }

  /** Backfill embeddings for entities missing/outdated ones. Returns count embedded. */
  async embedAll(
    entities: AsyncIterable<Entity> | Iterable<Entity>,
    opts?: { limit?: number },
  ): Promise<number> {
    let embedded = 0;
    let processed = 0;
    const limit = opts?.limit ?? 100;
    for await (const entity of entities as AsyncIterable<Entity>) {
      if (processed >= limit) break;
      processed++;
      if (await this.embedEntity(entity)) embedded++;
    }
    return embedded;
  }

  /**
   * Brute-force cosine search over stored embeddings, chunked reads.
   * v1 tradeoff (same as PHP): O(n) scan — swap the provider/storage for
   * pgvector or a vector index for large graphs.
   */
  async searchSimilar(
    query: string,
    opts?: { limit?: number; threshold?: number },
  ): Promise<Array<{ conceptId: number; score: number }>> {
    const { ctx } = this.services;
    const t = ctx().tables;
    const limit = opts?.limit ?? 10;
    const threshold = opts?.threshold ?? 0.3;

    const [queryVector] = await this.provider.embed([query.slice(0, MAX_TEXT_LENGTH)]);
    const scored: Array<{ conceptId: number; score: number }> = [];

    const chunkSize = 500;
    let offset = 0;
    for (;;) {
      const rows = await ctx()
        .q()
        .query<{ conceptId: number; embedding: string }>(
          `SELECT conceptId, embedding FROM ${t.embedding} ORDER BY conceptId LIMIT ${chunkSize} OFFSET ${offset}`,
        );
      for (const row of rows) {
        const vector =
          typeof row.embedding === 'string' ? (JSON.parse(row.embedding) as number[]) : (row.embedding as number[]);
        const score = cosineSimilarity(queryVector!, vector);
        if (score >= threshold) scored.push({ conceptId: Number(row.conceptId), score });
      }
      if (rows.length < chunkSize) break;
      offset += chunkSize;
    }

    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
