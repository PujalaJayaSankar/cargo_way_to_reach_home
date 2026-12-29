/**
 * Types for the AI hybrid RAG chatbot (PRD/TRD v1.3).
 *
 * The TRD describes PostgreSQL 16 with pgvector and tsvector. This platform
 * stores data in MongoDB (see README "Deliberate deviations"), so the same
 * pipeline runs on the `rag_chunks` collection:
 * - dense: embeddings are stored in the document and cosine similarity is
 *   computed in the API process (the corpus is small),
 * - sparse: BM25 is computed over the stored terms (replaces tsvector/GIN),
 * - fusion: reciprocal rank fusion with k = 60, top-5 chunks.
 */

/** One hybrid search document. */
export interface RagChunk {
  id: string;
  /** Owner boundary. `null` means a global (policy) row that every user may read. */
  tenant_owner_id: string | null;
  source_type: 'policy' | 'error_code' | 'rate_card' | 'booking' | 'payment' | 'refund' | 'dispute';
  content: string;
  embedding: number[] | null;
  terms: string[];
  metadata_json: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

/** Chunk before it is written to the database. */
export interface ChunkDraft {
  id: string;
  tenant_owner_id: string | null;
  source_type: RagChunk['source_type'];
  content: string;
  metadata_json: Record<string, unknown>;
}

export interface RankedChunk {
  chunk: RagChunk;
  rrf_score: number;
  dense_rank: number | null;
  sparse_rank: number | null;
  dense_score: number | null;
  sparse_score: number | null;
}

export interface Citation {
  sourceType: string;
  referenceId: string;
  snippet: string;
}

export interface ChatSessionDoc {
  id: string;
  user_id: string;
  role: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChatMessageDoc {
  id: string;
  session_id: string;
  sender: 'user' | 'assistant';
  content: string;
  citations_json: Citation[];
  metadata_json: Record<string, unknown>;
  created_at: string;
}

export interface FeedbackDoc {
  id: string;
  message_id: string;
  user_id: string;
  rating: 1 | -1;
  comment: string | null;
  created_at: string;
}

export interface SupportTicketDoc {
  id: string;
  user_id: string;
  role: string;
  session_id: string | null;
  message_id: string | null;
  query: string;
  citations_json: Citation[];
  reason: string;
  status: 'PENDING' | 'PICKED' | 'CLOSED';
  created_at: string;
}

/** Answer modes the API can return. */
export type AnswerMode = 'hybrid_llm' | 'sparse_llm' | 'hybrid_extractive' | 'degraded' | 'clarify';

export interface ChatQueryResult {
  messageId: string;
  sessionId: string;
  response: string;
  citations: Citation[];
  mode: AnswerMode;
  confidence: number;
  degraded: boolean;
  escalated: boolean;
  quickReplies: string[];
  retrieval: {
    dense_used: boolean;
    sparse_used: boolean;
    candidates: number;
    latency_ms: number;
  };
}
