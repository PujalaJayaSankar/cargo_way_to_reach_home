import { Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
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

interface OrderDoc {
  id: string;
  booking_id: string;
  payer_user_id: string;
  amount_cents: number;
  currency: string;
  status: string;
  created_at: string;
  updated_at: string;
}

const NO_ID = { _id: 0 } as const;
const CURRENCY = 'USD';

function razorpayKeys(): { keyId: string; keySecret: string } {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    throw new ApiError(503, 'PAYMENTS_NOT_CONFIGURED', 'Online payment is not ready. Please try again later.');
  }
  return { keyId, keySecret };
}

function razorpayAuth(keyId: string, keySecret: string): string {
  return 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
}

@Injectable()
export class PaymentService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Pay the trip once it is complete. Idempotent by Idempotency-Key.
   * In production, online methods go through Razorpay: `createOrder` then `verifyPayment`.
   * Cash is paid to the driver and recorded here.
   */
  async pay(user: RequestUser, bookingId: string, method: string, idempotencyKey?: string) {
    const isProduction = process.env.NODE_ENV === 'production';
    if (isProduction && method !== 'cash') {
      throw conflict('USE_CHECKOUT', 'Open the payment checkout to pay online.');
    }

    const key = idempotencyKey ?? newId('idem');
    const existing = await this.db.collection('payments').findOne<PaymentDoc>({ idempotency_key: key }, { projection: NO_ID });
    if (existing) {
      if (existing.booking_id !== bookingId || existing.payer_user_id !== user.id) {
        throw conflict('IDEMPOTENCY_CONFLICT', 'This request key was already used for another payment.');
      }
      const booked = await this.db.collection('bookings')
        .findOne<BookingLite>({ _id: bookingId as never }, { projection: NO_ID });
      if (!booked) throw notFound('We could not find that booking.');
      return this.toPayResponse(existing, booked);
    }

    const { booking, due } = await this.payable(user, bookingId);

    const now = nowIso();
    const paymentId = newId('pay');
    const cash = method === 'cash';
    const payment: PaymentDoc = {
      id: paymentId,
      booking_id: bookingId,
      payer_user_id: user.id,
      amount_cents: due,
      method,
      gateway: cash ? 'cash' : 'local',
      gateway_ref: cash ? `cash_${newId('tx').slice(4, 18)}` : `local_${newId('tx').slice(4, 18)}`,
      status: 'CAPTURED',
      idempotency_key: key,
      created_at: now,
      updated_at: now,
    };
    try {
      await this.db.collection('payments').insertOne({ _id: paymentId as never, ...payment });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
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

  /** Check the rider, the trip state and the amount still due. */
  private async payable(user: RequestUser, bookingId: string): Promise<{ booking: BookingLite; due: number }> {
    const booking = await this.db.collection('bookings')
      .findOne<BookingLite>({ _id: bookingId as never }, { projection: NO_ID });
    if (!booking) throw notFound('We could not find that booking.');
    if (booking.rider_id !== user.id) throw forbidden('Only the rider who booked the trip can pay for it.');
    if (booking.status !== 'COMPLETED') {
      throw unprocessable('TRIP_NOT_COMPLETED', 'You can pay when the trip is complete.');
    }
    const paid = await this.paidCents(bookingId);
    const due = (booking.final_fare_cents ?? booking.estimated_fare_cents) - paid;
    if (due <= 0) throw conflict('ALREADY_PAID', 'This trip is already paid.');
    return { booking, due };
  }

  /** Create a Razorpay order for the amount due. The app opens Razorpay Checkout with it. */
  async createOrder(user: RequestUser, bookingId: string) {
    const { keyId, keySecret } = razorpayKeys();
    const { booking, due } = await this.payable(user, bookingId);
    let res: Response;
    try {
      res = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: razorpayAuth(keyId, keySecret),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: due,
          currency: CURRENCY,
          receipt: bookingId.slice(0, 40),
          notes: { booking_id: bookingId },
        }),
      });
    } catch {
      throw new ApiError(502, 'PAYMENT_GATEWAY_ERROR', 'We could not reach the payment service. Try again.');
    }
    const data = await res.json().catch(() => ({})) as { id?: string; amount?: number; currency?: string; error?: { description?: string } };
    if (!res.ok || !data.id) {
      // eslint-disable-next-line no-console
      console.error('[payments] Razorpay order failed', res.status, data);
      throw new ApiError(502, 'PAYMENT_GATEWAY_ERROR', 'We could not start the payment. Try again.');
    }
    const now = nowIso();
    const doc: OrderDoc = {
      id: data.id,
      booking_id: bookingId,
      payer_user_id: user.id,
      amount_cents: due,
      currency: CURRENCY,
      status: 'CREATED',
      created_at: now,
      updated_at: now,
    };
    await this.db.collection('checkout_orders').updateOne(
      { _id: data.id as never },
      { $setOnInsert: doc },
      { upsert: true },
    );
    return {
      order_id: data.id,
      amount: due,
      currency: CURRENCY,
      key_id: keyId,
      name: 'Cargo_Way_To_Home',
      description: 'Trip payment',
    };
  }

  /** Check the Razorpay signature and payment, then save the payment as captured. */
  async verifyPayment(
    user: RequestUser,
    bookingId: string,
    input: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string; method: string },
    idempotencyKey?: string,
  ) {
    const { keyId, keySecret } = razorpayKeys();

    // A retry of the same successful payment returns the saved payment.
    const already = await this.db.collection('payments')
      .findOne<PaymentDoc>({ gateway_ref: input.razorpay_payment_id, gateway: 'razorpay' }, { projection: NO_ID });
    if (already) {
      if (already.booking_id !== bookingId || already.payer_user_id !== user.id) {
        throw conflict('IDEMPOTENCY_CONFLICT', 'This payment belongs to another trip.');
      }
      const booked = await this.db.collection('bookings')
        .findOne<BookingLite>({ _id: bookingId as never }, { projection: NO_ID });
      if (!booked) throw notFound('We could not find that booking.');
      return this.toPayResponse(already, booked);
    }

    const { booking, due } = await this.payable(user, bookingId);

    const expected = createHmac('sha256', keySecret)
      .update(`${input.razorpay_order_id}|${input.razorpay_payment_id}`)
      .digest('hex');
    const given = input.razorpay_signature.toLowerCase();
    const ok = expected.length === given.length && timingSafeEqual(Buffer.from(expected), Buffer.from(given));
    if (!ok) throw new ApiError(400, 'PAYMENT_SIGNATURE_INVALID', 'We could not confirm this payment. Contact support if money was taken.');

    const order = await this.db.collection('checkout_orders')
      .findOne<OrderDoc>({ _id: input.razorpay_order_id as never }, { projection: NO_ID });
    if (!order || order.booking_id !== bookingId || order.payer_user_id !== user.id) {
      throw new ApiError(400, 'PAYMENT_SIGNATURE_INVALID', 'We could not confirm this payment. Contact support if money was taken.');
    }

    // Confirm the amount and state with Razorpay.
    let res: Response;
    try {
      res = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(input.razorpay_payment_id)}`, {
        headers: { Authorization: razorpayAuth(keyId, keySecret) },
      });
    } catch {
      throw new ApiError(502, 'PAYMENT_GATEWAY_ERROR', 'We could not reach the payment service. Try again.');
    }
    const info = await res.json().catch(() => ({})) as { order_id?: string; amount?: number; status?: string; method?: string };
    if (!res.ok || info.order_id !== input.razorpay_order_id || info.amount !== order.amount_cents || !['captured', 'authorized'].includes(info.status || '')) {
      // eslint-disable-next-line no-console
      console.error('[payments] Razorpay verify failed', res.status, info);
      throw new ApiError(400, 'PAYMENT_NOT_CONFIRMED', 'We could not confirm this payment. Contact support if money was taken.');
    }

    const key = idempotencyKey ?? `razorpay_${input.razorpay_payment_id}`;
    const existing = await this.db.collection('payments').findOne<PaymentDoc>({ idempotency_key: key }, { projection: NO_ID });
    if (existing) {
      if (existing.booking_id !== bookingId || existing.payer_user_id !== user.id) {
        throw conflict('IDEMPOTENCY_CONFLICT', 'This request key was already used for another payment.');
      }
      return this.toPayResponse(existing, booking);
    }

    const now = nowIso();
    const paymentId = newId('pay');
    const payment: PaymentDoc = {
      id: paymentId,
      booking_id: bookingId,
      payer_user_id: user.id,
      amount_cents: due,
      method: input.method,
      gateway: 'razorpay',
      gateway_ref: input.razorpay_payment_id,
      status: 'CAPTURED',
      idempotency_key: key,
      created_at: now,
      updated_at: now,
    };
    try {
      await this.db.collection('payments').insertOne({ _id: paymentId as never, ...payment });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const again = await this.db.collection('payments').findOne<PaymentDoc>({ idempotency_key: key }, { projection: NO_ID });
        if (again && again.booking_id === bookingId && again.payer_user_id === user.id) {
          return this.toPayResponse(again, booking);
        }
        throw conflict('IDEMPOTENCY_CONFLICT', 'This request key was already used for another payment.');
      }
      throw err;
    }
    await this.db.collection('checkout_orders').updateOne(
      { _id: input.razorpay_order_id as never },
      { $set: { status: 'PAID', payment_id: paymentId, updated_at: now } },
    );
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
