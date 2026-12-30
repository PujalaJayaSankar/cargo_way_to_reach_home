import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '../config/config.service';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmReply {
  text: string;
  latency_ms: number;
}

type BreakerState = 'closed' | 'open' | 'half_open';

/**
 * Chat model proxy (TRD 1, 7).
 *
 * The model worker runs behind a tunnel (Google Colab + Cloudflare). Clients never
 * call it: the API adds the pre-shared `X-Chatbot-API-Key` header and forwards the
 * request. The base URL can be changed at run time by an admin setting
 * (`chatbot_llm_base_url`), so a new tunnel address needs no restart.
 *
 * Circuit breaker: 3 consecutive failures (timeout or 5xx) open the breaker for a
 * 60 s cooldown; one test request is allowed after that (half-open).
 */
@Injectable()
export class LlmService implements OnModuleInit, OnModuleDestroy {
  private state: BreakerState = 'closed';
  private failures = 0;
  private openedAt = 0;
  private latencies: number[] = [];
  private healthTimer?: NodeJS.Timeout;
  private lastHealth: { ok: boolean; status: number | null; checked_at: string | null } = {
    ok: false,
    status: null,
    checked_at: null,
  };

  constructor(private readonly config: ConfigService) {}

  onModuleInit(): void {
    if (process.env.SCHEDULER_ENABLED === 'false') return;
    this.healthTimer = setInterval(() => {
      this.ping().catch(() => undefined);
    }, 30000);
    this.healthTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.healthTimer) clearInterval(this.healthTimer);
  }

  /** Model endpoint. The admin setting wins over the environment. */
  async baseUrl(): Promise<string> {
    const fromDb = (await this.config.get<string>('chatbot_llm_base_url')) || '';
    const url = fromDb || process.env.CHATBOT_LLM_BASE_URL || '';
    return url.replace(/\/+$/, '');
  }

  model(): string {
    return process.env.CHATBOT_LLM_MODEL || 'gpt-4o-mini';
  }

  /** A model needs a URL and either a bearer key or the tunnel key. */
  async configured(): Promise<boolean> {
    const url = await this.baseUrl();
    return Boolean(url && (process.env.CHATBOT_LLM_API_KEY || process.env.CHATBOT_TUNNEL_KEY));
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (process.env.CHATBOT_LLM_API_KEY) headers.Authorization = `Bearer ${process.env.CHATBOT_LLM_API_KEY}`;
    const tunnelKey = process.env.CHATBOT_TUNNEL_KEY;
    if (tunnelKey) headers['X-Chatbot-API-Key'] = tunnelKey;
    return headers;
  }

  breakerState(): BreakerState {
    if (this.state === 'open' && Date.now() - this.openedAt >= this.cooldownMs()) {
      this.state = 'half_open';
    }
    return this.state;
  }

  private cooldownMs(): number {
    return Number(process.env.CHATBOT_BREAKER_COOLDOWN_MS ?? 60000);
  }

  private failureThreshold(): number {
    return Number(process.env.CHATBOT_BREAKER_THRESHOLD ?? 3);
  }

  private recordFailure(): void {
    this.failures += 1;
    if (this.failures >= this.failureThreshold()) {
      this.state = 'open';
      this.openedAt = Date.now();
    }
  }

  private recordSuccess(latencyMs: number): void {
    this.failures = 0;
    this.state = 'closed';
    this.latencies.push(latencyMs);
    if (this.latencies.length > 50) this.latencies.shift();
  }

  /** One completion call. Throws on timeout, transport error or 5xx. */
  async chat(messages: LlmMessage[], timeoutMs: number): Promise<LlmReply> {
    const state = this.breakerState();
    if (state === 'open') throw new Error('CIRCUIT_OPEN');
    const url = await this.baseUrl();
    if (!url) throw new Error('NOT_CONFIGURED');

    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${url}/chat/completions`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          model: this.model(),
          messages,
          temperature: 0.1,
          max_tokens: 400,
          stream: false,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        this.recordFailure();
        throw new Error(`LLM_HTTP_${res.status}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content?.trim();
      const latency = Date.now() - started;
      if (!text) {
        this.recordFailure();
        throw new Error('LLM_EMPTY');
      }
      this.recordSuccess(latency);
      return { text, latency_ms: latency };
    } catch (err) {
      if ((err as Error).message === 'CIRCUIT_OPEN' || (err as Error).message === 'NOT_CONFIGURED') throw err;
      if ((err as { name?: string }).name === 'AbortError') {
        this.recordFailure();
        throw new Error('LLM_TIMEOUT');
      }
      if (!(err as Error).message.startsWith('LLM_HTTP_') && (err as Error).message !== 'LLM_EMPTY') {
        this.recordFailure();
        throw new Error('LLM_UNREACHABLE');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Tunnel health probe (TRD 7).
   *
   * A plain OpenAI-compatible server (for example Qwen in Colab) has no
   * `/health` route and answers 404. Any HTTP answer below 500 means the
   * endpoint is up, so it must not open the circuit breaker.
   */
  async ping(): Promise<{ ok: boolean; status: number | null; latency_ms: number }> {
    const started = Date.now();
    if (!(await this.configured())) {
      this.lastHealth = { ok: false, status: null, checked_at: new Date().toISOString() };
      return { ok: false, status: null, latency_ms: 0 };
    }
    const url = await this.baseUrl();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(`${url}/health`, { headers: this.headers(), signal: controller.signal });
      const up = res.status < 500;
      if (up) this.recordSuccess(Date.now() - started);
      else this.recordFailure();
      this.lastHealth = { ok: up, status: res.status, checked_at: new Date().toISOString() };
      return { ok: up, status: res.status, latency_ms: Date.now() - started };
    } catch {
      this.recordFailure();
      this.lastHealth = { ok: false, status: null, checked_at: new Date().toISOString() };
      return { ok: false, status: null, latency_ms: Date.now() - started };
    } finally {
      clearTimeout(timer);
    }
  }

  percentile(values: number[], p: number): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[index];
  }

  async health() {
    const url = await this.baseUrl();
    return {
      configured: await this.configured(),
      tunnel_url_set: Boolean(url),
      model: this.model(),
      circuit_breaker: this.breakerState(),
      consecutive_failures: this.failures,
      cooldown_ms: this.cooldownMs(),
      last_health_check: this.lastHealth,
      latency_ms: {
        p50: this.percentile(this.latencies, 50),
        p95: this.percentile(this.latencies, 95),
        samples: this.latencies.length,
      },
    };
  }
}
