import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DatabaseService } from '../db/database.service';
import { ConfigService } from '../config/config.service';
import { EmbeddingsService } from './embeddings.service';
import { GLOBAL_CHUNKS } from './policy-corpus';
import { nowIso } from '../common/util';
import type { ChunkDraft, RagChunk, RankedChunk } from './chatbot.types';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can', 'could', 'did', 'do', 'does',
  'for', 'from', 'had', 'has', 'have', 'he', 'her', 'here', 'him', 'his', 'how', 'i', 'if', 'in', 'into',
  'is', 'it', 'its', 'just', 'me', 'my', 'no', 'not', 'of', 'on', 'or', 'our', 'out', 'over', 'please',
  'she', 'should', 'so', 'tell', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they',
  'this', 'to', 'us', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with',
  'would', 'you', 'your', 'about', 'after', 'before', 'also', 'get', 'got', 'lets', 'let', 'hi', 'hello',
]);

const IDENTIFIER_RE = /\b(?:bkg|est|usr|drv|veh|pay|ref|dsp)_[a-z0-9]+\b/gi;
const ERROR_CODE_RE = /\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b/g;

/** Small suffix stemmer: waits -> wait, refunds -> refund, charged -> charg. */
function stem(word: string): string {
  if (word.length > 6 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 5 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

export function tokenize(text: string): string[] {
  const out: string[] = [];
  const raw = text.toLowerCase().match(/[a-z0-9][a-z0-9_.$-]*/g) ?? [];
  for (const token of raw) {
    const clean = token.replace(/^[.$]+|[.$]+$/g, '');
    if (!clean || STOP_WORDS.has(clean)) continue;
    out.push(clean);
    const root = stem(clean);
    if (root !== clean && !STOP_WORDS.has(root)) out.push(root);
    if (clean.includes('_')) {
      for (const part of clean.split('_')) {
        if (part.length > 1 && !STOP_WORDS.has(part)) out.push(part);
      }
    }
  }
  return out;
}

function cosine(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function contentHash(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Hybrid retrieval layer (TRD 2, 3, 6).
 *
 * - Dense: cosine similarity over stored embeddings, top 20.
 * - Sparse: BM25 over stored terms with an exact boost for ids and error codes, top 20.
 * - Fusion: reciprocal rank fusion, k = 60, top `chatbot_top_k` (5).
 *
 * Tenant boundary is applied before ranking: only the caller's rows and global
 * (tenant_owner_id = null) rows are read.
 */
@Injectable()
export class RetrievalService implements OnApplicationBootstrap {
  private embeddingCache = new Map<string, CacheEntry<number[]>>();
  private globalCache: CacheEntry<RagChunk[]> | null = null;
  private tenantCache = new Map<string, CacheEntry<RagChunk[]>>();

  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly embeddings: EmbeddingsService,
  ) {}

  private chunks() {
    return this.db.collection<RagChunk & { _id: string }>('rag_chunks');
  }

  /** Runs after every module is initialised, so the database is connected. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.ensureGlobalIndex();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[chatbot] policy index failed', err);
    }
    // Warm embeddings in the background so the first question is fast.
    if (this.embeddings.configured()) {
      setTimeout(() => {
        this.embedMissingGlobal().catch(() => undefined);
      }, 2000).unref?.();
    }
  }

  private async embedText(text: string, timeoutMs: number): Promise<number[] | null> {
    const key = contentHash(text);
    const hit = this.embeddingCache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
    const result = await this.embeddings.embed(text, timeoutMs);
    if (result.vector) {
      this.embeddingCache.set(key, { value: result.vector, expiresAt: Date.now() + 60_000 });
      if (this.embeddingCache.size > 500) {
        const first = this.embeddingCache.keys().next().value;
        if (first) this.embeddingCache.delete(first);
      }
    }
    return result.vector;
  }

  private globalIndexed = false;

  /** Write the policy and error code chunks, once the database is connected. */
  async ensureGlobalIndex(): Promise<void> {
    if (this.globalIndexed) return;
    await this.indexGlobalChunks();
    this.globalIndexed = true;
  }

  /** Write the policy and error code chunks. Existing embeddings are kept. */
  async indexGlobalChunks(): Promise<void> {
    const now = nowIso();
    const existing = await this.chunks()
      .find<{ id: string; content: string; embedding: number[] | null }>(
        { tenant_owner_id: null, id: { $in: GLOBAL_CHUNKS.map((d) => d.id) } },
        { projection: { id: 1, content: 1, embedding: 1 } },
      )
      .toArray();
    const byId = new Map(existing.map((r) => [r.id, r]));
    await this.writeChunks(
      GLOBAL_CHUNKS.map((draft) => {
        const prev = byId.get(draft.id);
        return { draft, embedding: prev && prev.content === draft.content ? prev.embedding : null };
      }),
    );
    this.globalCache = null;
    this.globalIndexed = true;
  }

  /** Upsert extra global chunks (for example live rate cards) and drop stale ones. */
  async indexGlobalDrafts(drafts: ChunkDraft[], staleSourceType?: RagChunk['source_type']): Promise<void> {
    const existing = await this.chunks()
      .find<{ id: string; content: string; embedding: number[] | null }>(
        { tenant_owner_id: null, id: { $in: drafts.map((d) => d.id) } },
        { projection: { id: 1, content: 1, embedding: 1 } },
      )
      .toArray();
    const byId = new Map(existing.map((r) => [r.id, r]));
    if (staleSourceType) {
      await this.chunks().deleteMany({
        tenant_owner_id: null,
        source_type: staleSourceType,
        id: { $nin: drafts.map((d) => d.id) },
      } as never);
    }
    const timeout = await this.config.getNumber('chatbot_embedding_timeout_ms');
    const ready: Array<{ draft: ChunkDraft; embedding: number[] | null }> = [];
    for (const draft of drafts) {
      const prev = byId.get(draft.id);
      let embedding = prev && prev.content === draft.content ? prev.embedding : null;
      if (!embedding && this.embeddings.configured()) embedding = await this.embedText(draft.content, timeout);
      ready.push({ draft, embedding });
    }
    await this.writeChunks(ready);
    this.globalCache = null;
  }

  /** Bulk upsert helper. Keeps one round trip per batch instead of one per chunk. */
  private async writeChunks(rows: Array<{ draft: ChunkDraft; embedding: number[] | null }>): Promise<void> {
    if (rows.length === 0) return;
    const now = nowIso();
    await this.chunks().bulkWrite(
      rows.map(({ draft, embedding }) => ({
        updateOne: {
          filter: { _id: draft.id },
          update: {
            $set: {
              id: draft.id,
              tenant_owner_id: draft.tenant_owner_id,
              source_type: draft.source_type,
              content: draft.content,
              terms: tokenize(draft.content),
              embedding,
              metadata_json: draft.metadata_json,
              updated_at: now,
            },
            $setOnInsert: { created_at: now },
          },
          upsert: true,
        },
      })) as never,
    );
  }

  /** Embed global chunks that have no vector yet (only called when embeddings are set up). */
  async embedMissingGlobal(): Promise<void> {
    const timeout = await this.config.getNumber('chatbot_embedding_timeout_ms');
    const missing = await this.chunks()
      .find({ tenant_owner_id: null, embedding: null }, { projection: { _id: 1, content: 1 } })
      .limit(60)
      .toArray();
    for (const row of missing) {
      const vector = await this.embedText(row.content, timeout);
      if (!vector) return; // endpoint is down or slow: try again later
      await this.chunks().updateOne({ _id: row._id as never }, { $set: { embedding: vector, updated_at: nowIso() } });
    }
    this.globalCache = null;
  }

  /**
   * Replace the private chunks of one user (booking corpus). Called before a query
   * when the user's index is older than 60 s.
   */
  async indexTenantChunks(tenantId: string, drafts: ChunkDraft[]): Promise<void> {
    const existing = await this.chunks()
      .find<{ id: string; content: string; embedding: number[] | null }>(
        { tenant_owner_id: tenantId },
        { projection: { id: 1, content: 1, embedding: 1 } },
      )
      .toArray();
    const keep = new Set(drafts.map((d) => d.id));
    const stale = existing.filter((r) => !keep.has(r.id)).map((r) => r.id);
    if (stale.length > 0) await this.chunks().deleteMany({ _id: { $in: stale } } as never);

    const byId = new Map(existing.map((r) => [r.id, r]));
    const timeout = await this.config.getNumber('chatbot_embedding_timeout_ms');
    let embedBudget = 30;
    const rows: Array<{ draft: ChunkDraft; embedding: number[] | null }> = [];
    for (const draft of drafts) {
      const prev = byId.get(draft.id);
      let embedding = prev && prev.content === draft.content ? prev.embedding : null;
      if (!embedding && embedBudget > 0 && this.embeddings.configured()) {
        embedding = await this.embedText(draft.content, timeout);
        if (embedding) embedBudget -= 1;
      }
      rows.push({ draft: { ...draft, tenant_owner_id: tenantId }, embedding });
    }
    await this.writeChunks(rows);
    this.tenantCache.delete(tenantId);
  }

  private async loadCandidates(tenantId: string): Promise<RagChunk[]> {
    const now = Date.now();
    if (!this.globalCache || this.globalCache.expiresAt < now) {
      const global = await this.chunks()
        .find<RagChunk & { _id: string }>({ tenant_owner_id: null }, { projection: { _id: 0 } })
        .toArray();
      this.globalCache = { value: global, expiresAt: now + 60_000 };
    }
    const cached = this.tenantCache.get(tenantId);
    if (cached && cached.expiresAt > now) return [...this.globalCache.value, ...cached.value];
    const own = await this.chunks()
      .find<RagChunk & { _id: string }>({ tenant_owner_id: tenantId }, { projection: { _id: 0 } })
      .toArray();
    this.tenantCache.set(tenantId, { value: own, expiresAt: now + 60_000 });
    return [...this.globalCache.value, ...own];
  }

  private sparseRank(query: string, queryTerms: string[], docs: RagChunk[]): Array<{ chunk: RagChunk; score: number }> {
    if (queryTerms.length === 0 || docs.length === 0) return [];
    const k1 = 1.2;
    const b = 0.75;
    const N = docs.length;
    const lengths = docs.map((d) => Math.max(1, d.terms?.length ?? 0));
    const avgdl = lengths.reduce((a, c) => a + c, 0) / N;
    const uniqueTerms = [...new Set(queryTerms)];
    const identifiers = (query.match(IDENTIFIER_RE) ?? []).map((s) => s.toLowerCase());
    const errorCodes = query.match(ERROR_CODE_RE) ?? [];

    const scored = docs.map((chunk, index) => {
      const terms = chunk.terms ?? [];
      const counts = new Map<string, number>();
      for (const t of terms) counts.set(t, (counts.get(t) ?? 0) + 1);
      let score = 0;
      for (const term of uniqueTerms) {
        const tf = counts.get(term) ?? 0;
        if (tf === 0) continue;
        let df = 0;
        for (const d of docs) if (d.terms?.includes(term)) df += 1;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * lengths[index]) / avgdl)));
      }
      const lowerContent = chunk.content.toLowerCase();
      for (const id of identifiers) if (lowerContent.includes(id)) score += 3;
      for (const code of errorCodes) if (chunk.content.includes(code)) score += 5;
      return { chunk, score };
    });

    return scored
      .filter((s) => s.score > 0)
      .sort((a, b2) => b2.score - a.score)
      .slice(0, 20);
  }

  /**
   * Run hybrid retrieval for one question.
   * Returns the top chunks with an RRF score and a 0..1 confidence value.
   */
  async search(params: { tenantId: string; query: string }): Promise<{
    chunks: RankedChunk[];
    confidence: number;
    denseUsed: boolean;
    sparseUsed: boolean;
    candidates: number;
    latencyMs: number;
    spill: string[];
  }> {
    const started = Date.now();
    await this.ensureGlobalIndex();
    const query = params.query;
    const queryTerms = tokenize(query);
    const docs = await this.loadCandidates(params.tenantId);

    const timeout = await this.config.getNumber('chatbot_embedding_timeout_ms');
    const topK = await this.config.getNumber('chatbot_top_k');
    const queryVector = await this.embedText(query, timeout);

    // Dense top 20.
    let dense: Array<{ chunk: RagChunk; score: number }> = [];
    if (queryVector) {
      dense = docs
        .filter((d) => Array.isArray(d.embedding) && d.embedding!.length === queryVector.length)
        .map((chunk) => ({ chunk, score: cosine(queryVector, chunk.embedding!) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 20);
    }

    // Sparse top 20.
    const sparse = this.sparseRank(query, queryTerms, docs);

    // Reciprocal rank fusion, k = 60.
    const K = 60;
    const fused = new Map<string, RankedChunk>();
    dense.forEach((d, i) => {
      fused.set(d.chunk.id, {
        chunk: d.chunk,
        rrf_score: 1 / (K + i + 1),
        dense_rank: i + 1,
        sparse_rank: null,
        dense_score: d.score,
        sparse_score: null,
      });
    });
    sparse.forEach((s, i) => {
      const entry = fused.get(s.chunk.id);
      if (entry) {
        entry.rrf_score += 1 / (K + i + 1);
        entry.sparse_rank = i + 1;
        entry.sparse_score = s.score;
      } else {
        fused.set(s.chunk.id, {
          chunk: s.chunk,
          rrf_score: 1 / (K + i + 1),
          dense_rank: null,
          sparse_rank: i + 1,
          dense_score: null,
          sparse_score: s.score,
        });
      }
    });

    const ranked = [...fused.values()].sort((a, b) => b.rrf_score - a.rrf_score);
    const top = ranked.slice(0, topK);

    // Confidence (PRD 3.4): blend of semantic similarity and the weight of the
    // query terms that the top chunk actually contains. Rare terms (refund, waiting,
    // an error code, a booking id) count more than common words (booking, trip).
    let confidence = 0;
    if (top.length > 0) {
      const best = top[0];
      const bestTerms = new Set(best.chunk.terms ?? []);
      const N = docs.length;
      let matchedIdf = 0;
      for (const term of new Set(queryTerms)) {
        if (!bestTerms.has(term)) continue;
        let df = 0;
        for (const d of docs) if (d.terms?.includes(term)) df += 1;
        matchedIdf += Math.log(1 + (N - df + 0.5) / (df + 0.5));
      }
      const keywordConfidence = 1 - Math.exp(-matchedIdf / 1.2);
      // Cosine similarity mapped to 0..1 (below 0.15 is unrelated, 0.7 and up is a strong match).
      const semanticConfidence = queryVector
        ? Math.min(1, Math.max(0, ((best.dense_score ?? 0) - 0.15) / 0.55))
        : 0;
      // Noisy OR: strong evidence from either channel is enough; both weak -> low.
      const raw = 1 - (1 - 0.85 * keywordConfidence) * (1 - 0.85 * semanticConfidence);
      confidence = Math.round(Math.min(1, Math.max(0, raw)) * 100) / 100;
    }

    return {
      chunks: top,
      confidence,
      denseUsed: dense.length > 0,
      sparseUsed: sparse.length > 0,
      candidates: docs.length,
      latencyMs: Date.now() - started,
      spill: ranked.slice(topK, topK + 10).map((r) => r.chunk.id),
    };
  }

  /** Index counts for the admin health page. */
  async stats(): Promise<{ total: number; global: number; embedded: number; by_source: Record<string, number> }> {
    const collection = this.chunks();
    const [total, global, embedded] = await Promise.all([
      collection.countDocuments({}),
      collection.countDocuments({ tenant_owner_id: null }),
      collection.countDocuments({ embedding: { $ne: null } }),
    ]);
    const grouped = await collection
      .aggregate<{ _id: string; count: number }>([
        { $group: { _id: '$source_type', count: { $sum: 1 } } },
      ])
      .toArray();
    const by_source: Record<string, number> = {};
    for (const row of grouped) by_source[row._id] = row.count;
    return { total, global, embedded, by_source };
  }
}
