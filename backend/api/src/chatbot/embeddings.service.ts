import { Injectable } from '@nestjs/common';

export interface EmbeddingResult {
  vector: number[] | null;
  latency_ms: number;
  reason?: string;
}

/**
 * Embedding client (TRD 2, dense layer).
 *
 * Any OpenAI-compatible /embeddings endpoint works: OpenAI, a local model server,
 * or another provider. The key and URL stay on the server. When the call fails or
 * is slower than the 500 ms budget, the retrieval layer falls back to keyword
 * search only (TRD 7 "Embedding Timeout Fallback").
 */
@Injectable()
export class EmbeddingsService {
  private baseUrl(): string {
    return (process.env.CHATBOT_EMBEDDING_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  }

  private apiKey(): string | undefined {
    return process.env.CHATBOT_EMBEDDING_API_KEY || process.env.CHATBOT_LLM_API_KEY;
  }

  model(): string {
    return process.env.CHATBOT_EMBEDDING_MODEL || 'text-embedding-3-small';
  }

  /** True when an embedding endpoint is set on purpose and a key is available. */
  configured(): boolean {
    if (process.env.CHATBOT_EMBEDDING_DISABLE_AUTH === 'true') return true;
    // Do not fall back to the chat model URL or key. A chat-only worker
    // (URL + key, no embeddings) runs keyword search only.
    if (!process.env.CHATBOT_EMBEDDING_BASE_URL) return false;
    return Boolean(this.apiKey());
  }

  async embed(text: string, timeoutMs: number): Promise<EmbeddingResult> {
    if (!this.configured()) return { vector: null, latency_ms: 0, reason: 'not_configured' };
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const key = this.apiKey();
      if (key) headers.Authorization = `Bearer ${key}`;
      const res = await fetch(`${this.baseUrl()}/embeddings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: this.model(), input: text }),
        signal: controller.signal,
      });
      if (!res.ok) {
        return { vector: null, latency_ms: Date.now() - started, reason: `http_${res.status}` };
      }
      const data = (await res.json()) as { data?: Array<{ embedding?: unknown }> };
      const raw = data.data?.[0]?.embedding;
      if (!Array.isArray(raw) || raw.length === 0 || !raw.every((v) => typeof v === 'number')) {
        return { vector: null, latency_ms: Date.now() - started, reason: 'bad_payload' };
      }
      return { vector: raw as number[], latency_ms: Date.now() - started };
    } catch (err) {
      const reason = (err as { name?: string }).name === 'AbortError' ? 'timeout' : 'network_error';
      return { vector: null, latency_ms: Date.now() - started, reason };
    } finally {
      clearTimeout(timer);
    }
  }
}
