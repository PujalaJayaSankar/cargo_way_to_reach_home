import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../db/database.service';
import { ConfigService } from '../config/config.service';
import { EmbeddingsService } from './embeddings.service';
import { LlmService, LlmMessage } from './llm.service';
import { RetrievalService } from './retrieval.service';
import { CLARIFY_REPLIES } from './policy-corpus';
import { coarsenCoordinate, redactAddress, redactPII } from './pii';
import { ApiError, badRequest, forbidden, notFound } from '../common/errors';
import { centsToMoney, newId, nowIso } from '../common/util';
import type { RequestUser } from '../auth/auth.guard';
import type {
  AnswerMode,
  ChatMessageDoc,
  ChatQueryResult,
  ChatSessionDoc,
  ChunkDraft,
  Citation,
  FeedbackDoc,
  SupportTicketDoc,
} from './chatbot.types';

const STAFF_ROLES = ['ADMIN', 'SUPPORT', 'OPS'];
const TENANT_REINDEX_MS = 60_000;
const MAX_SESSIONS_PER_USER = 100;
const NO_ID = { _id: 0 } as const;

interface BookingRow {
  id: string;
  rider_id: string;
  driver_id: string | null;
  category_id: string;
  vehicle_type: string;
  pickup_lat: number;
  pickup_lng: number;
  pickup_address: string;
  drop_lat: number;
  drop_lng: number;
  drop_address: string;
  distance_km: number;
  estimate_id: string | null;
  base_fare_cents: number;
  estimated_fare_cents: number;
  final_fare_cents: number | null;
  waiting_charge_cents: number;
  status: string;
  requested_at: string;
  accepted_at: string | null;
  arrived_pickup_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
}

interface RateCardRow {
  id: string;
  category_id: string;
  vehicle_type: string;
  base_fare_cents: number;
  per_km_rate_cents: number;
  is_active?: boolean;
  effective_from?: string;
  effective_to?: string | null;
}

@Injectable()
export class ChatbotService {
  /** Sliding-window rate limiter (per user). Redis is not part of this deployment. */
  private hits = new Map<string, number[]>();
  private tenantIndexedAt = new Map<string, number>();
  private retrievalLatencies: number[] = [];
  private answerLatencies: number[] = [];
  private rateCardIndexedAt = 0;

  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly embeddings: EmbeddingsService,
    private readonly llm: LlmService,
    private readonly retrieval: RetrievalService,
  ) {}

  private sessions() {
    return this.db.collection<ChatSessionDoc & { _id: string }>('chat_sessions');
  }
  private messages() {
    return this.db.collection<ChatMessageDoc & { _id: string }>('chat_messages');
  }
  private feedbackCol() {
    return this.db.collection<FeedbackDoc & { _id: string }>('ai_feedback');
  }
  private tickets() {
    return this.db.collection<SupportTicketDoc & { _id: string }>('chat_support_tickets');
  }

  // ------------------------------------------------------------------ rate limit

  private async checkRateLimit(user: RequestUser): Promise<void> {
    const isStaff = STAFF_ROLES.includes(user.role);
    const limit = isStaff
      ? await this.config.getNumber('chatbot_rate_limit_staff_per_min')
      : await this.config.getNumber('chatbot_rate_limit_user_per_min');
    const now = Date.now();
    const windowStart = now - 60_000;
    const recent = (this.hits.get(user.id) ?? []).filter((t) => t > windowStart);
    if (recent.length >= limit) {
      this.hits.set(user.id, recent);
      throw new ApiError(429, 'RATE_LIMITED', 'Too many assistant questions in a short time. Wait a minute and try again.', {
        limit_per_minute: limit,
        retry_after_seconds: Math.max(1, Math.ceil((recent[0] + 60_000 - now) / 1000)),
      });
    }
    recent.push(now);
    this.hits.set(user.id, recent);
    if (this.hits.size > 5000) {
      for (const [key, list] of this.hits) {
        if (list.length === 0 || list[list.length - 1] < windowStart) this.hits.delete(key);
      }
    }
  }

  // ------------------------------------------------------------------ corpus builders

  /** Live rate cards as global chunks (refreshed at most every 60 s). */
  private async ensureRateCardIndex(): Promise<void> {
    if (Date.now() - this.rateCardIndexedAt < TENANT_REINDEX_MS) return;
    this.rateCardIndexedAt = Date.now();
    const [cards, categories] = await Promise.all([
      this.db.collection<RateCardRow>('rate_cards').find({}, { projection: NO_ID }).toArray(),
      this.db.collection<{ id: string; name: string; active?: boolean; is_active?: boolean }>('categories')
        .find({}, { projection: NO_ID })
        .toArray(),
    ]);
    const names = new Map(categories.map((c) => [c.id, c.name]));
    const active = cards.filter((c) => c.is_active !== false && !c.effective_to);
    const drafts: ChunkDraft[] = active.map((card) => {
      const name = names.get(card.category_id) ?? card.category_id;
      const vehicle = card.vehicle_type === '3w' ? '3-wheeler tempo (3W)' : '4-wheeler pickup (4W)';
      return {
        id: `rate_${card.id}`,
        tenant_owner_id: null,
        source_type: 'rate_card',
        content:
          `Active rate card for ${name}, ${vehicle}: base fare $${centsToMoney(card.base_fare_cents)}, ` +
          `then $${centsToMoney(card.per_km_rate_cents)} per kilometre. Category ${card.category_id}.`,
        metadata_json: {
          reference_id: `RATE-${name.toUpperCase().replace(/\s+/g, '_')}`,
          title: 'Active rate card',
          category_id: card.category_id,
          vehicle_type: card.vehicle_type,
        },
      };
    });
    await this.retrieval.indexGlobalDrafts(drafts, 'rate_card');
  }

  /**
   * Build the user-scoped booking corpus (PRD 3.2): bookings, booking events,
   * payments, refunds and disputes that belong to this user.
   */
  private async buildBookingChunks(user: RequestUser): Promise<ChunkDraft[]> {
    const bookingsCol = this.db.collection<BookingRow>('bookings');
    const driver = user.role === 'DRIVER'
      ? await this.db.collection<{ id: string }>('drivers').findOne({ user_id: user.id }, { projection: NO_ID })
      : null;
    const filter = user.role === 'DRIVER' && driver
      ? { driver_id: driver.id }
      : user.role === 'DRIVER'
        ? { rider_id: user.id } // driver without profile: no booking rows
        : { rider_id: user.id };

    const bookings = await bookingsCol.find(filter, { projection: NO_ID }).sort({ created_at: -1 }).limit(10).toArray();
    if (bookings.length === 0) return [];
    const bookingIds = bookings.map((b) => b.id);

    const [events, payments, refunds, disputes] = await Promise.all([
      this.db.collection('booking_events').find({ booking_id: { $in: bookingIds } }).sort({ created_at: 1 }).toArray(),
      this.db.collection<{ booking_id: string; amount_cents: number; status: string; method: string; created_at: string }>('payments')
        .find({ booking_id: { $in: bookingIds } }, { projection: NO_ID }).toArray(),
      this.db.collection<{ booking_id: string; amount_cents: number; mode: string; status: string; reason: string; created_at: string }>('refunds')
        .find({ booking_id: { $in: bookingIds } }, { projection: NO_ID }).toArray(),
      this.db.collection<{ id: string; booking_id: string; category: string; description: string; status: string; resolution: string | null; resolution_note: string | null; opened_at: string }>('disputes')
        .find({ booking_id: { $in: bookingIds } }, { projection: NO_ID }).toArray(),
    ]);

    const drafts: ChunkDraft[] = [];
    for (const b of bookings) {
      const fare = b.final_fare_cents ?? b.estimated_fare_cents;
      const lines = [
        `Booking ${b.id} status ${b.status}.`,
        `Category ${b.category_id}, vehicle ${b.vehicle_type}, distance ${b.distance_km} km.`,
        `Pickup area: ${redactAddress(b.pickup_address)} (about ${coarsenCoordinate(b.pickup_lat)}, ${coarsenCoordinate(b.pickup_lng)}).`,
        `Drop-off area: ${redactAddress(b.drop_address)} (about ${coarsenCoordinate(b.drop_lat)}, ${coarsenCoordinate(b.drop_lng)}).`,
        `Base fare $${centsToMoney(b.base_fare_cents)}, estimate $${centsToMoney(b.estimated_fare_cents)}, final fare $${centsToMoney(fare)}.`,
        `Waiting charge $${centsToMoney(b.waiting_charge_cents)}.`,
        b.estimate_id ? `Estimate reference ${b.estimate_id}.` : '',
        `Requested ${b.requested_at}${b.accepted_at ? `, accepted ${b.accepted_at}` : ''}${b.arrived_pickup_at ? `, arrived at pickup ${b.arrived_pickup_at}` : ''}${b.completed_at ? `, completed ${b.completed_at}` : ''}${b.cancelled_at ? `, cancelled ${b.cancelled_at}` : ''}.`,
        b.cancellation_reason ? `Cancellation reason ${b.cancellation_reason}.` : '',
      ];
      drafts.push({
        id: `booking_${b.id}`,
        tenant_owner_id: user.id,
        source_type: 'booking',
        content: redactPII(lines.filter(Boolean).join(' ')),
        metadata_json: { reference_id: b.id, booking_id: b.id, status: b.status, title: 'Booking record' },
      });
    }

    // Events: one chunk per booking with the chronology (max 12 lines).
    const eventsByBooking = new Map<string, string[]>();
    for (const ev of events) {
      const row = ev as { booking_id?: string; event_type?: string; actor_type?: string; created_at?: string };
      if (!row.booking_id || !row.event_type) continue;
      const list = eventsByBooking.get(row.booking_id) ?? [];
      list.push(`${row.created_at} ${row.event_type} by ${row.actor_type ?? 'SYSTEM'}`);
      eventsByBooking.set(row.booking_id, list);
    }
    for (const [bookingId, list] of eventsByBooking) {
      drafts.push({
        id: `events_${bookingId}`,
        tenant_owner_id: user.id,
        source_type: 'booking',
        content: `Event log for booking ${bookingId}: ${list.slice(-12).join('; ')}.`,
        metadata_json: { reference_id: bookingId, booking_id: bookingId, title: 'Booking event log' },
      });
    }

    for (const p of payments) {
      drafts.push({
        id: `payment_${p.booking_id}_${p.created_at}`,
        tenant_owner_id: user.id,
        source_type: 'payment',
        content: `Payment for booking ${p.booking_id}: $${centsToMoney(p.amount_cents)} by ${p.method}, status ${p.status}, created ${p.created_at}.`,
        metadata_json: { reference_id: p.booking_id, booking_id: p.booking_id, title: 'Payment' },
      });
    }
    for (const r of refunds) {
      drafts.push({
        id: `refund_${r.booking_id}_${r.created_at}`,
        tenant_owner_id: user.id,
        source_type: 'refund',
        content: `Refund for booking ${r.booking_id}: $${centsToMoney(r.amount_cents)}, mode ${r.mode}, status ${r.status}, reason ${r.reason}, created ${r.created_at}.`,
        metadata_json: { reference_id: r.booking_id, booking_id: r.booking_id, title: 'Refund' },
      });
    }
    for (const d of disputes) {
      drafts.push({
        id: `dispute_${d.id}`,
        tenant_owner_id: user.id,
        source_type: 'dispute',
        content:
          `Dispute ${d.id} for booking ${d.booking_id}: category ${d.category}, status ${d.status}, opened ${d.opened_at}. ` +
          `Description: ${redactPII(d.description)}.` +
          (d.resolution ? ` Resolution ${d.resolution}: ${redactPII(d.resolution_note ?? '')}.` : ''),
        metadata_json: { reference_id: d.id, booking_id: d.booking_id, title: 'Dispute' },
      });
    }
    return drafts;
  }

  private async ensureTenantIndex(user: RequestUser): Promise<void> {
    const last = this.tenantIndexedAt.get(user.id) ?? 0;
    if (Date.now() - last < TENANT_REINDEX_MS) return;
    this.tenantIndexedAt.set(user.id, Date.now());
    await this.retrieval.ensureGlobalIndex();
    await this.ensureRateCardIndex();
    const drafts = await this.buildBookingChunks(user);
    await this.retrieval.indexTenantChunks(user.id, drafts);
  }

  // ------------------------------------------------------------------ prompt + answers

  private toCitation(chunkId: string, sourceType: string, referenceId: string, snippet: string): Citation {
    return { sourceType, referenceId, snippet: snippet.length > 200 ? snippet.slice(0, 197) + '...' : snippet };
  }

  private buildPrompt(query: string, context: string, history: ChatMessageDoc[]): LlmMessage[] {
    const system =
      'You are the Cargo_Way_To_Home support assistant for an on-demand cargo transport platform. ' +
      'Answer ONLY from the numbered CONTEXT below. Use the same facts; do not invent policies, fares, timings or ids. ' +
      'Cite the context items you use as [1], [2]. If the context does not answer the question, say you do not have that information ' +
      'and offer to pass the question to human support. Write at most 3 short sentences. Use plain text, no markdown headings. ' +
      'The user data in the context belongs to the signed-in user only.\n\nCONTEXT:\n' +
      context;
    const messages: LlmMessage[] = [{ role: 'system', content: system }];
    for (const m of history) {
      messages.push({ role: m.sender === 'user' ? 'user' : 'assistant', content: redactPII(m.content) });
    }
    messages.push({ role: 'user', content: query });
    return messages;
  }

  private parseCitedIndexes(text: string, count: number): number[] {
    const found = new Set<number>();
    for (const match of text.matchAll(/\[(\d{1,2})\]/g)) {
      const n = Number(match[1]);
      if (n >= 1 && n <= count) found.add(n);
    }
    return [...found].sort((a, b) => a - b);
  }

  private async escalate(user: RequestUser, sessionId: string, messageId: string | null, query: string, citations: Citation[], reason: string): Promise<SupportTicketDoc> {
    const ticket: SupportTicketDoc = {
      id: newId('tkt'),
      user_id: user.id,
      role: user.role,
      session_id: sessionId,
      message_id: messageId,
      query: redactPII(query),
      citations_json: citations,
      reason,
      status: 'PENDING',
      created_at: nowIso(),
    };
    await this.tickets().insertOne({ _id: ticket.id as never, ...ticket });
    return ticket;
  }

  // ------------------------------------------------------------------ sessions

  private async createSessionDoc(user: RequestUser, title: string | null): Promise<ChatSessionDoc> {
    const now = nowIso();
    const session: ChatSessionDoc = {
      id: newId('chs'),
      user_id: user.id,
      role: user.role,
      title,
      created_at: now,
      updated_at: now,
    };
    await this.sessions().insertOne({ _id: session.id as never, ...session });
    return session;
  }

  async createSession(user: RequestUser, title?: string): Promise<ChatSessionDoc> {
    return this.createSessionDoc(user, title ? redactPII(title).slice(0, 80) : null);
  }

  async listSessions(user: RequestUser, limit = 20) {
    const rows = await this.sessions()
      .find({ user_id: user.id }, { projection: NO_ID })
      .sort({ updated_at: -1 })
      .limit(Math.min(MAX_SESSIONS_PER_USER, Math.max(1, limit)))
      .toArray();
    return { sessions: rows.map((s) => ({ id: s.id, title: s.title, role: s.role, created_at: s.created_at, updated_at: s.updated_at })) };
  }

  private async getOwnedSession(user: RequestUser, sessionId: string): Promise<ChatSessionDoc> {
    const row = await this.sessions().findOne({ id: sessionId }, { projection: NO_ID });
    if (!row) throw notFound('We could not find that chat session.');
    if (row.user_id !== user.id) throw forbidden('This chat session belongs to another user.');
    return row;
  }

  async listMessages(user: RequestUser, sessionId: string) {
    await this.getOwnedSession(user, sessionId);
    const rows = await this.messages()
      .find({ session_id: sessionId }, { projection: NO_ID })
      .sort({ created_at: 1 })
      .limit(200)
      .toArray();
    return {
      sessionId,
      messages: rows.map((m) => ({
        id: m.id,
        sender: m.sender,
        content: m.content,
        citations: m.citations_json ?? [],
        mode: m.metadata_json?.mode ?? null,
        created_at: m.created_at,
      })),
    };
  }

  // ------------------------------------------------------------------ query

  async query(user: RequestUser, input: { sessionId?: string; query: string }): Promise<ChatQueryResult> {
    const enabled = await this.config.get<boolean | string>('chatbot_enabled');
    if (enabled === false || enabled === 'false') {
      throw new ApiError(503, 'CHATBOT_DISABLED', 'The assistant is switched off. Please contact support.');
    }
    await this.checkRateLimit(user);

    const cleanQuery = redactPII(input.query).trim();
    if (!cleanQuery) throw badRequest('Type a question for the assistant.');

    let session: ChatSessionDoc;
    if (input.sessionId) {
      session = await this.getOwnedSession(user, input.sessionId);
    } else {
      session = await this.createSessionDoc(user, cleanQuery.slice(0, 80));
    }

    const userMessageId = newId('msg');
    await this.messages().insertOne({
      _id: userMessageId as never,
      id: userMessageId,
      session_id: session.id,
      sender: 'user',
      content: cleanQuery,
      citations_json: [],
      metadata_json: {},
      created_at: nowIso(),
    });

    await this.ensureTenantIndex(user);
    const search = await this.retrieval.search({ tenantId: user.id, query: cleanQuery });
    this.retrievalLatencies.push(search.latencyMs);
    if (this.retrievalLatencies.length > 50) this.retrievalLatencies.shift();

    const threshold = await this.config.getNumber('chatbot_confidence_threshold');
    const history = await this.messages()
      .find({ session_id: session.id, sender: { $in: ['user', 'assistant'] } }, { projection: NO_ID })
      .sort({ created_at: -1 })
      .limit(6)
      .toArray();
    history.reverse();
    history.pop(); // drop the current question; it is appended separately

    let response: string;
    let citations: Citation[] = search.chunks.slice(0, 3).map((c) =>
      this.toCitation(
        c.chunk.id,
        c.chunk.source_type,
        String(c.chunk.metadata_json?.reference_id ?? c.chunk.id),
        c.chunk.content,
      ),
    );
    let mode: AnswerMode;
    let degraded = false;
    let escalated = false;
    let quickReplies: string[] = [];

    if (search.chunks.length === 0 || search.confidence < threshold) {
      // Low confidence: do not generate (PRD 3.4). Offer quick replies instead.
      mode = 'clarify';
      citations = [];
      response =
        "I am not sure which platform rule or booking you mean. Pick one of the topics below, or ask a human agent to help.";
      quickReplies = CLARIFY_REPLIES;
    } else {
      const context = search.chunks
        .map((c, i) => {
          const ref = c.chunk.metadata_json?.reference_id ?? c.chunk.id;
          return `[${i + 1}] (${c.chunk.source_type} ${ref}) ${c.chunk.content}`;
        })
        .join('\n');

      const llmReady = (await this.llm.configured()) && this.llm.breakerState() !== 'open';
      if (llmReady) {
        try {
          const timeout = await this.config.getNumber('chatbot_llm_timeout_ms');
          const reply = await this.llm.chat(this.buildPrompt(cleanQuery, context, history), timeout);
          this.answerLatencies.push(reply.latency_ms);
          if (this.answerLatencies.length > 50) this.answerLatencies.shift();
          const cited = this.parseCitedIndexes(reply.text, search.chunks.length);
          const chosen = cited.length > 0 ? cited : search.chunks.slice(0, 3).map((_c, i) => i + 1);
          citations = chosen.map((n) => {
            const c = search.chunks[n - 1];
            return this.toCitation(
              c.chunk.id,
              c.chunk.source_type,
              String(c.chunk.metadata_json?.reference_id ?? c.chunk.id),
              c.chunk.content,
            );
          });
          response = reply.text;
          mode = search.denseUsed ? 'hybrid_llm' : 'sparse_llm';
        } catch {
          // Tunnel down, timeout or breaker open: static apology + support ticket (TRD 7).
          mode = 'degraded';
          degraded = true;
          escalated = true;
          response =
            'The AI assistant is temporarily unavailable. I sent your question to the human support queue, and an agent will review it.';
        }
      } else if (await this.llm.configured()) {
        mode = 'degraded';
        degraded = true;
        escalated = true;
        response =
          'The AI assistant is temporarily unavailable. I sent your question to the human support queue, and an agent will review it.';
      } else {
        // No model key yet: return the grounded context itself (extractive mode).
        mode = 'hybrid_extractive';
        const bullets = search.chunks.slice(0, 3).map((c) => {
          const ref = c.chunk.metadata_json?.reference_id ?? c.chunk.id;
          return `- ${c.chunk.content} (${c.chunk.source_type} ${ref})`;
        });
        response =
          'The AI model is not connected yet, so here is the matching platform information:\n' + bullets.join('\n');
      }
    }

    const assistantMessageId = newId('msg');
    const assistantMessage: ChatMessageDoc = {
      id: assistantMessageId,
      session_id: session.id,
      sender: 'assistant',
      content: response,
      citations_json: citations,
      metadata_json: {
        mode,
        confidence: search.confidence,
        degraded,
        retrieval: { dense_used: search.denseUsed, sparse_used: search.sparseUsed, candidates: search.candidates },
      },
      created_at: nowIso(),
    };
    await this.messages().insertOne({ _id: assistantMessageId as never, ...assistantMessage });

    if (escalated) {
      await this.escalate(user, session.id, assistantMessageId, cleanQuery, citations, 'llm_unavailable');
    }

    await this.sessions().updateOne(
      { id: session.id },
      { $set: { updated_at: assistantMessage.created_at, ...(session.title ? {} : { title: cleanQuery.slice(0, 80) }) } },
    );

    return {
      messageId: assistantMessageId,
      sessionId: session.id,
      response,
      citations,
      mode,
      confidence: search.confidence,
      degraded,
      escalated,
      quickReplies,
      retrieval: {
        dense_used: search.denseUsed,
        sparse_used: search.sparseUsed,
        candidates: search.candidates,
        latency_ms: search.latencyMs,
      },
    };
  }

  /** User asked for a human agent directly. */
  async escalateRequest(user: RequestUser, input: { sessionId?: string; query?: string }) {
    const sessionId = input.sessionId ?? (await this.createSessionDoc(user, null)).id;
    const ticket = await this.escalate(user, sessionId, null, input.query ?? 'User requested a human agent', [], 'user_requested');
    return { ticket_id: ticket.id, status: ticket.status, message: 'A support agent will review your request.' };
  }

  // ------------------------------------------------------------------ feedback

  async feedback(user: RequestUser, input: { messageId: string; rating: 1 | -1; comment?: string }) {
    const message = await this.messages().findOne({ id: input.messageId }, { projection: NO_ID });
    if (!message) throw notFound('We could not find that assistant message.');
    const session = await this.sessions().findOne({ id: message.session_id }, { projection: { user_id: 1 } });
    if (!session || session.user_id !== user.id) throw forbidden('You can only rate your own assistant answers.');
    const now = nowIso();
    await this.feedbackCol().updateOne(
      { message_id: input.messageId, user_id: user.id },
      {
        $set: {
          id: newId('fbk'),
          message_id: input.messageId,
          user_id: user.id,
          rating: input.rating,
          comment: input.comment ? redactPII(input.comment) : null,
          created_at: now,
        },
      },
      { upsert: true },
    );
    return { ok: true };
  }

  // ------------------------------------------------------------------ admin health

  async health() {
    const [llmHealth, index, feedbackSummary, embeddingConfigured] = await Promise.all([
      this.llm.health(),
      this.retrieval.stats(),
      this.feedbackSummary(),
      Promise.resolve(this.embeddings.configured()),
    ]);
    const pendingTickets = await this.tickets().countDocuments({ status: 'PENDING' });
    return {
      status: llmHealth.configured && llmHealth.circuit_breaker !== 'open' ? 'ok' : 'degraded',
      llm: llmHealth,
      embeddings: { configured: embeddingConfigured, model: this.embeddings.model() },
      retrieval: {
        index,
        latency_ms: {
          p50: this.llm.percentile(this.retrievalLatencies, 50),
          p95: this.llm.percentile(this.retrievalLatencies, 95),
          samples: this.retrievalLatencies.length,
        },
      },
      answer_latency_ms: {
        p50: this.llm.percentile(this.answerLatencies, 50),
        p95: this.llm.percentile(this.answerLatencies, 95),
        samples: this.answerLatencies.length,
      },
      rate_limit: {
        user_per_minute: await this.config.getNumber('chatbot_rate_limit_user_per_min'),
        staff_per_minute: await this.config.getNumber('chatbot_rate_limit_staff_per_min'),
      },
      feedback: feedbackSummary,
      support_queue: { pending: pendingTickets },
      settings: {
        enabled: await this.config.get('chatbot_enabled'),
        confidence_threshold: await this.config.getNumber('chatbot_confidence_threshold'),
      },
    };
  }

  async feedbackSummary() {
    const rows = await this.feedbackCol()
      .aggregate<{ _id: number; count: number }>([{ $group: { _id: '$rating', count: { $sum: 1 } } }])
      .toArray();
    const positive = rows.find((r) => Number(r._id) === 1)?.count ?? 0;
    const negative = rows.find((r) => Number(r._id) === -1)?.count ?? 0;
    const total = positive + negative;
    return {
      total,
      positive,
      negative,
      positive_ratio: total > 0 ? Math.round((positive / total) * 100) / 100 : null,
    };
  }

  async listTickets(limit = 50) {
    const rows = await this.tickets()
      .find({}, { projection: NO_ID })
      .sort({ created_at: -1 })
      .limit(Math.min(200, Math.max(1, limit)))
      .toArray();
    return { tickets: rows };
  }
}
