import { Injectable } from '@nestjs/common';
import { DatabaseService, isDuplicateKeyError } from '../db/database.service';
import { ApiError, conflict, forbidden, notFound, unprocessable } from '../common/errors';
import { centsToMoney, newId, nowIso } from '../common/util';
import type { RequestUser } from '../auth/auth.guard';

interface BookingLite {
  id: string;
  rider_id: string;
  status: string;
  estimated_fare_cents: number;
  final_fare_cents: number | null;
}

interface PaymentDoc {
  id: string;
  booking_id: string;
  payer_user_id: string;
  amount_cents: number;
  method: string;
  gateway: string;
  gateway_ref: string;
  status: string;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
}

interface RefundDoc {
  id: string;
  booking_id: string;
  amount_cents: number;
  reason: string;
  mode: string;
  status: string;
  sla_due_at: string;
  reviewed_by: string | null;
  processed_at: string | null;
  created_at: string;
}

const NO_ID = { _id: 0 } as const;

/**
 * Mock payment gateway adapter. The real Razorpay adapter replaces `charge`
 * and `refund` without changing the service contract (TRD 3.6).
 */
class MockGateway {
  charge(amountCents: number): { gateway_ref: string; status: 'CAPTURED' } {
    return { gateway_ref: `mockpay_${newId('tx').slice(4, 18)}`, status: 'CAPTURED' };
  }
}

@Injectable()
export class PaymentService {
  private readonly gateway = new MockGateway();

  constructor(private readonly db: DatabaseService) {}

  /** FR-13/FR-15: pay the trip once it is complete. Idempotent by Idempotency-Key. */
  async pay(user: RequestUser, bookingId: string, method: string, idempotencyKey?: string) {
    const booking = await this.db.collection('bookings')
      .findOne<BookingLite>({ _id: bookingId as never }, { projection: NO_ID });
    if (!booking) throw notFound('We could not find that booking.');
    if (booking.rider_id !== user.id) throw forbidden('Only the rider who booked the trip can pay for it.');
    if (booking.status !== 'COMPLETED') {
      throw unprocessable('TRIP_NOT_COMPLETED', 'You can pay when the trip is complete.');
    }

    const key = idempotencyKey ?? newId('idem');
    const existing = await this.db.collection('payments').findOne<PaymentDoc>({ idempotency_key: key }, { projection: NO_ID });
    if (existing) {
      if (existing.booking_id !== bookingId || existing.payer_user_id !== user.id) {
        throw conflict('IDEMPOTENCY_CONFLICT', 'This request key was already used for another payment.');
      }
      return this.toPayResponse(existing, booking);
    }

    const paid = await this.paidCents(bookingId);
    const due = (booking.final_fare_cents ?? booking.estimated_fare_cents) - paid;
    if (due <= 0) throw conflict('ALREADY_PAID', 'This trip is already paid.');

    const settled = this.gateway.charge(due);
    const now = nowIso();
    const paymentId = newId('pay');
    const payment: PaymentDoc = {
      id: paymentId,
      booking_id: bookingId,
      payer_user_id: user.id,
      amount_cents: due,
      method,
      gateway: 'mock',
      gateway_ref: settled.gateway_ref,
      status: settled.status,
      idempotency_key: key,
      created_at: now,
      updated_at: now,
    };
    try {
      await this.db.collection('payments').insertOne({ _id: paymentId as never, ...payment });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        // The same Idempotency-Key arrived twice at the same time.
        const again = await this.db.collection('payments').findOne<PaymentDoc>({ idempotency_key: key }, { projection: NO_ID });
        if (again && again.booking_id === bookingId && again.payer_user_id === user.id) {
          return this.toPayResponse(again, booking);
        }
        throw conflict('IDEMPOTENCY_CONFLICT', 'This request key was already used for another payment.');
      }
      throw err;
    }
    return this.toPayResponse(payment, booking);
  }

  private async paidCents(bookingId: string): Promise<number> {
    const rows = await this.db.collection('payments').aggregate<{ total: number }>([
      { $match: { booking_id: bookingId, status: 'CAPTURED' } },
      { $group: { _id: null, total: { $sum: '$amount_cents' } } },
    ]).toArray();
    return rows[0]?.total ?? 0;
  }

  private toPayResponse(payment: PaymentDoc, booking: BookingLite) {
    const date = payment.created_at.slice(0, 10).replace(/-/g, '');
    return {
      payment: {
        id: payment.id,
        booking_id: payment.booking_id,
        amount: centsToMoney(payment.amount_cents),
        method: payment.method,
        status: payment.status,
        gateway_ref: payment.gateway_ref,
        paid_at: payment.created_at,
      },
      invoice: {
        invoice_number: `INV-${date}-${booking.id.slice(-6).toUpperCase()}`,
        amount: centsToMoney(payment.amount_cents),
        issued_at: payment.created_at,
      },
    };
  }

  async listRefunds(status?: string) {
    const rows = await this.db.collection('refunds')
      .find<RefundDoc>(status ? { status } : {}, { projection: NO_ID })
      .sort({ created_at: -1 })
      .toArray();
    return {
      refunds: rows.map((r) => ({
        id: r.id,
        booking_id: r.booking_id,
        amount: centsToMoney(Number(r.amount_cents)),
        reason: r.reason,
        mode: r.mode,
        status: r.status,
        sla_due_at: r.sla_due_at,
        reviewed_by: r.reviewed_by,
        processed_at: r.processed_at,
        created_at: r.created_at,
      })),
    };
  }

  async reviewRefund(actor: RequestUser, refundId: string, action: 'approve' | 'reject', amount?: string) {
    const row = await this.db.collection('refunds').findOne<RefundDoc>({ _id: refundId as never }, { projection: NO_ID });
    if (!row) throw notFound('Refund not found.');
    if (row.status !== 'PENDING') throw conflict('INVALID_STATE_TRANSITION', 'This refund is already decided.');
    const now = nowIso();
    const amountCents = action === 'approve' && amount ? Math.round(Number(amount) * 100) : row.amount_cents;
    if (action === 'approve' && (!Number.isFinite(amountCents) || amountCents < 0)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Enter a valid refund amount.');
    }
    const newStatus = action === 'approve' ? 'PROCESSED' : 'REJECTED';
    await this.db.collection('refunds').updateOne(
      { _id: refundId as never },
      {
        $set: {
          status: newStatus, amount_cents: amountCents, reviewed_by: actor.id, processed_at: now, updated_at: now,
        },
      },
    );
    await this.db.collection('admin_audit_logs').insertOne({
      actor_id: actor.id,
      action: `refund_${action}`,
      entity: 'refund',
      entity_id: refundId,
      before_json: JSON.stringify({ status: row.status, amount_cents: row.amount_cents }),
      after_json: JSON.stringify({ status: newStatus, amount_cents: amountCents }),
      created_at: now,
    });
    return {
      id: refundId,
      status: newStatus,
      amount: centsToMoney(amountCents),
      reviewed_by: actor.id,
      processed_at: now,
    };
  }
}
