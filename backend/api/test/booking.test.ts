import { describe, expect, it } from 'vitest';
import {
  makeEnv, createBookingFor, driveToCompletion, estimateFor, rider1, rider2, admin,
} from './helpers';
import { ApiError } from '../src/common/errors';

async function expectApiError(fn: () => Promise<unknown>, code: string): Promise<ApiError> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    const apiErr = err as ApiError;
    expect(apiErr.code).toBe(code);
    return apiErr;
  }
  throw new Error(`Expected ApiError ${code}, but nothing was thrown`);
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

describe('booking create + dispatch', () => {
  it('creates a REQUESTED booking and offers it to an eligible online driver', async () => {
    const env = await makeEnv('booking');
    const { booking, offer } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    expect(booking.status).toBe('REQUESTED');
    expect(booking.actions.can_cancel).toBe(true);
    expect(booking.actions.cancel_free).toBe(true);
    expect(offer).toBeTruthy();
  });

  it('only offers an Appliance (4w only) trip to a 4-wheeler driver', async () => {
    const env = await makeEnv('booking');
    const { offer, driverUser } = await createBookingFor(env, rider1, 'cat_appliance', '4w');
    expect(offer).toBeTruthy();
    expect(driverUser).toBe('usr_driver4'); // TR-01, the only online 4w driver
    const vehicle = await env.db.collection('vehicles').findOne<{ vehicle_number: string }>(
      { driver_id: offer!.driver_id }, { projection: { _id: 0, vehicle_number: 1 } },
    );
    expect(vehicle?.vehicle_number).toBe('TR-01');
  });

  it('does not offer to a driver below the rating gate', async () => {
    const env = await makeEnv('booking');
    await env.db.collection('drivers').updateMany(
      { id: 'drv_1' }, { $set: { rating: 3.2, rating_count: 20 } },
    );
    // Take the nearest online 4w driver (drv_4, TR-01) offline so we can see drv_1 is skipped.
    await env.db.collection('drivers').updateMany({ id: 'drv_4' }, { $set: { is_online: 0 } });
    const { offer } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    expect(offer ?? null).toBeNull();
    expect(await env.db.collection('offers').countDocuments({})).toBe(0);
  });

  it('blocks a second open request from the same rider', async () => {
    const env = await makeEnv('booking');
    await createBookingFor(env, rider1, 'cat_furniture', '3w');
    const est = await estimateFor(env, rider1, 'cat_furniture', '3w');
    await expectApiError(() => env.bookings.createBooking(rider1, { estimate_id: est.estimate_id }), 'BOOKING_ALREADY_OPEN');
  });

  it('only riders can book', async () => {
    const env = await makeEnv('booking');
    const est = await estimateFor(env, admin, 'cat_furniture', '3w');
    await expectApiError(() => env.bookings.createBooking(admin, { estimate_id: est.estimate_id }), 'FORBIDDEN');
  });
});

describe('offer accept / reject and driver locking', () => {
  it('accepts an offer and assigns the driver + vehicle', async () => {
    const env = await makeEnv('booking');
    const { booking, offer, driverUser } = await createBookingFor(env, rider1, 'cat_appliance', '4w');
    const accepted = await env.bookings.acceptOffer(driverUser!, offer!.id);
    expect(accepted.status).toBe('ACCEPTED');
    expect(accepted.driver.vehicle_number).toBe('TR-01');
    expect(accepted.timestamps.accepted_at).toBeTruthy();
    const asRider = await env.bookings.getBooking(booking.id, rider1);
    expect(asRider.actions.cancel_free).toBe(true);
    expect(asRider.actions.can_share).toBe(true);

    // Second accept of the same offer fails.
    await expectApiError(() => env.bookings.acceptOffer(driverUser!, offer!.id), 'OFFER_EXPIRED');
    expect((await env.bookings.getBooking(booking.id, rider1)).status).toBe('ACCEPTED');
  });

  it('rejects an offer and does not assign the driver', async () => {
    const env = await makeEnv('booking');
    const { booking, offer, driverUser } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    const res = await env.bookings.rejectOffer(driverUser!, offer!.id);
    expect(res.status).toBe('REJECTED');
    expect((await env.bookings.getBooking(booking.id, rider1)).status).toBe('REQUESTED');
    expect((await env.bookings.listOffers(driverUser!)).offers.some((o) => o.offer_id === offer!.id)).toBe(false);
  });

  it('lists the pending offer to the offered driver with a 20 s expiry', async () => {
    const env = await makeEnv('booking');
    const { booking, driverUser } = await createBookingFor(env, rider1, 'cat_appliance', '4w');
    const { offers } = await env.bookings.listOffers(driverUser!);
    expect(offers).toHaveLength(1);
    expect(offers[0].booking_id).toBe(booking.id);
    const ttl = new Date(offers[0].expires_at).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(15_000);
    expect(ttl).toBeLessThanOrEqual(20_000);
  });

  it('refuses accept after the offer expired', async () => {
    const env = await makeEnv('booking');
    const { offer, driverUser } = await createBookingFor(env, rider1, 'cat_appliance', '4w');
    await env.db.collection('offers').updateOne({ _id: offer!.id as never }, { $set: { expires_at: minutesAgo(1) } });
    await expectApiError(() => env.bookings.acceptOffer(driverUser!, offer!.id), 'OFFER_EXPIRED');
  });

  it('refuses accept from an offline driver', async () => {
    const env = await makeEnv('booking');
    const { offer, driverUser } = await createBookingFor(env, rider1, 'cat_appliance', '4w');
    await env.bookings.driverOffline(driverUser!);
    await expectApiError(() => env.bookings.acceptOffer(driverUser!, offer!.id), 'OFFER_EXPIRED');
  });
});

describe('trip flow: accepted -> en route -> arrived -> in transit -> completed', () => {
  it('runs the happy path and pays the estimated fare', async () => {
    const env = await makeEnv('booking');
    const { booking, estimate, offer, driverUser } = await createBookingFor(env, rider1, 'cat_appliance', '4w');
    const d = driverUser!;
    await env.bookings.acceptOffer(d, offer!.id);

    // Invalid jump: cannot complete before start.
    await expectApiError(() => env.bookings.completeTrip(d, booking.id), 'INVALID_STATE_TRANSITION');

    const enRoute = await env.bookings.enRoute(d, booking.id);
    expect(enRoute.status).toBe('EN_ROUTE_TO_PICKUP');
    expect(enRoute.timestamps.en_route_at).toBeTruthy();

    const arrived = await env.bookings.arrivePickup(d, booking.id);
    expect(arrived.status).toBe('ARRIVED_PICKUP');

    const started = await env.bookings.startTrip(d, booking.id);
    expect(started.status).toBe('IN_TRANSIT');
    expect(started.waiting_charge).toBe('0.00');
    expect(started.actions.can_cancel).toBe(true);

    const completed = await env.bookings.completeTrip(d, booking.id);
    expect(completed.status).toBe('COMPLETED');
    expect(completed.final_fare).toBe(estimate.amount);
    expect(completed.waiting_charge).toBe('0.00');
    const riderView = await env.bookings.getBooking(booking.id, rider1);
    expect(riderView.actions).toMatchObject({ can_cancel: false, can_pay: true, can_rate: true, can_dispute: true, can_share: false });
    const driverView = await env.bookings.getBooking(booking.id, { id: d, role: 'DRIVER' });
    expect(driverView.actions).toMatchObject({ can_cancel: false, can_pay: false, can_rate: true });
  });

  it('charges waiting time after the 5-minute grace at $0.50/min (FR-08)', async () => {
    const env = await makeEnv('booking');
    const { booking, estimate, offer, driverUser } = await createBookingFor(env, rider1, 'cat_appliance', '4w');
    const d = driverUser!;
    await env.bookings.acceptOffer(d, offer!.id);
    await env.bookings.enRoute(d, booking.id);
    await env.bookings.arrivePickup(d, booking.id);
    // Driver waited 10 minutes at pickup.
    await env.db.collection('bookings').updateOne({ _id: booking.id as never }, { $set: { arrived_pickup_at: minutesAgo(10) } });
    const started = await env.bookings.startTrip(d, booking.id);
    expect(started.waiting_charge).toBe('2.50'); // (10 - 5 grace) × $0.50
    const completed = await env.bookings.completeTrip(d, booking.id);
    const expected = (Math.round(Number(estimate.amount) * 100) + 250) / 100;
    expect(completed.final_fare).toBe(expected.toFixed(2));
  });

  it('blocks a driver who is not assigned to the trip', async () => {
    const env = await makeEnv('booking');
    const { booking, offer, driverUser } = await createBookingFor(env, rider1, 'cat_appliance', '4w');
    await env.bookings.acceptOffer(driverUser!, offer!.id);
    await expectApiError(() => env.bookings.enRoute('usr_driver1', booking.id), 'FORBIDDEN');
  });
});

describe('FR-04 / FR-16 cancellation and refund rules', () => {
  it('cancels within 5 minutes with an automatic full refund', async () => {
    const env = await makeEnv('booking');
    const { booking, estimate } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    const res = await env.bookings.cancelBooking(rider1, booking.id, 'plans_changed');
    expect(res.status).toBe('CANCELLED');
    expect(res.refund).toMatchObject({ eligible: true, mode: 'AUTO', amount: estimate.amount, status: 'PROCESSED', sla_hours: null });
    expect(res.message).toContain('full refund');
    const row = await env.db.collection('refunds').findOne<{ mode: string; amount_cents: number; status: string }>(
      { booking_id: booking.id }, { projection: { _id: 0, mode: 1, amount_cents: 1, status: 1 } },
    );
    expect(row).toMatchObject({ mode: 'AUTO', status: 'PROCESSED', amount_cents: Math.round(Number(estimate.amount) * 100) });
    // Free the rider: a new request is allowed.
    expect((await estimateFor(env, rider1, 'cat_furniture', '3w')).amount).toBeTruthy();
  });

  it('gives a full automatic refund after acceptance but before en route, even after 5 minutes', async () => {
    const env = await makeEnv('booking');
    const { booking, offer, driverUser } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    await env.bookings.acceptOffer(driverUser!, offer!.id);
    await env.db.collection('bookings').updateOne(
      { _id: booking.id as never },
      { $set: { requested_at: minutesAgo(10), accepted_at: minutesAgo(9), en_route_at: null } },
    );
    const res = await env.bookings.cancelBooking(rider1, booking.id, 'changed_mind');
    expect(res.refund.mode).toBe('AUTO');
    expect(res.refund.status).toBe('PROCESSED');
  });

  it('moves a cancellation after en route to manual review, then auto-refunds 50% of base fare after 48 h SLA', async () => {
    const env = await makeEnv('booking');
    const { booking, offer, driverUser } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    await env.bookings.acceptOffer(driverUser!, offer!.id);
    await env.bookings.enRoute(driverUser!, booking.id);
    // More than 5 minutes have passed since the request, so the free window is over.
    await env.db.collection('bookings').updateOne(
      { _id: booking.id as never },
      { $set: { requested_at: minutesAgo(10), accepted_at: minutesAgo(9), en_route_at: minutesAgo(8) } },
    );
    const res = await env.bookings.cancelBooking(rider1, booking.id, 'driver_too_far');
    expect(res.refund).toMatchObject({ eligible: true, mode: 'MANUAL', status: 'PENDING', sla_hours: 48, auto_partial_amount: '1.50' });

    const refund = (await env.db.collection('refunds').findOne<{ id: string; mode: string; status: string; amount_cents: number; sla_due_at: string }>(
      { booking_id: booking.id },
      { projection: { _id: 0, id: 1, mode: 1, status: 1, amount_cents: 1, sla_due_at: 1 } },
    ))!;
    expect(refund.status).toBe('PENDING');
    expect(refund.mode).toBe('MANUAL');

    // Before SLA due: nothing changes.
    await env.bookings.sweep();
    expect((await env.db.collection('refunds').findOne<{ status: string }>({ _id: refund.id as never }))?.status).toBe('PENDING');

    // After 48 h: automatic partial refund of 50% of base fare ($1.50).
    await env.db.collection('refunds').updateOne({ _id: refund.id as never }, { $set: { sla_due_at: minutesAgo(1) } });
    const swept = await env.bookings.sweep();
    expect(swept.sla_refunds).toBe(1);
    const after = await env.db.collection('refunds').findOne<{ mode: string; status: string; amount_cents: number }>(
      { _id: refund.id as never }, { projection: { _id: 0, mode: 1, status: 1, amount_cents: 1 } },
    );
    expect(after).toEqual({ mode: 'AUTO_SLA_PARTIAL', status: 'PROCESSED', amount_cents: 150 });
  });

  it('gives a full automatic refund when the driver cancels', async () => {
    const env = await makeEnv('booking');
    const { booking, offer, driverUser } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    await env.bookings.acceptOffer(driverUser!, offer!.id);
    const res = await env.bookings.cancelBooking({ id: driverUser!, role: 'DRIVER' }, booking.id, 'vehicle_issue');
    expect(res.refund.mode).toBe('AUTO');
    expect((await env.bookings.getBooking(booking.id, rider1)).status).toBe('CANCELLED');
  });

  it('allows the rider to cancel after the trip started', async () => {
    const env = await makeEnv('booking');
    const { booking, offer, driverUser } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    const d = driverUser!;
    await env.bookings.acceptOffer(d, offer!.id);
    await env.bookings.enRoute(d, booking.id);
    await env.bookings.arrivePickup(d, booking.id);
    const started = await env.bookings.startTrip(d, booking.id);
    expect(started.actions.can_cancel).toBe(true);
    const res = await env.bookings.cancelBooking(rider1, booking.id, 'late');
    expect(res.status).toBe('CANCELLED');
    expect((await env.bookings.getBooking(booking.id, rider1)).status).toBe('CANCELLED');
  });

  it('allows the driver to cancel after the trip started', async () => {
    const env = await makeEnv('booking');
    const { booking, offer, driverUser } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    const d = driverUser!;
    await env.bookings.acceptOffer(d, offer!.id);
    await env.bookings.enRoute(d, booking.id);
    await env.bookings.arrivePickup(d, booking.id);
    const started = await env.bookings.startTrip(d, booking.id);
    expect(started.actions.can_cancel).toBe(true);
    const res = await env.bookings.cancelBooking({ id: d, role: 'DRIVER' }, booking.id, 'late');
    expect(res.status).toBe('CANCELLED');
    expect(res.refund.mode).toBe('AUTO');
    expect((await env.bookings.getBooking(booking.id, rider1)).status).toBe('CANCELLED');
  });
});

describe('request expiry sweep', () => {
  it('expires an unmatched request after the 15-minute match window', async () => {
    const env = await makeEnv('booking');
    const { booking } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    await env.db.collection('bookings').updateOne({ _id: booking.id as never }, { $set: { match_deadline_at: minutesAgo(1) } });
    const res = await env.bookings.sweep();
    expect(res.expired_bookings).toBe(1);
    expect((await env.bookings.getBooking(booking.id, rider1)).status).toBe('EXPIRED');
    // Rider can book again.
    const est = await estimateFor(env, rider1, 'cat_furniture', '3w');
    expect((await env.bookings.createBooking(rider1, { estimate_id: est.estimate_id })).status).toBe('REQUESTED');
  });
});

describe('payment, invoice and two-way ratings', () => {
  it('pays once, honors Idempotency-Key, and issues an invoice number', async () => {
    const env = await makeEnv('booking');
    const { booking, driverUser, estimate } = await driveToCompletion(env, rider1, 'cat_appliance', '4w');
    const paid = await env.payments.pay(rider1, booking.id, 'upi', 'idem-key-1');
    expect(paid.payment.status).toBe('CAPTURED');
    expect(paid.payment.amount).toBe(estimate.amount);
    expect(paid.invoice.invoice_number).toMatch(/^INV-\d{8}-/);
    expect(paid.invoice.amount).toBe(estimate.amount);

    // Same key returns the same payment.
    const again = await env.payments.pay(rider1, booking.id, 'upi', 'idem-key-1');
    expect(again.payment.id).toBe(paid.payment.id);

    // New key: already paid.
    await expectApiError(() => env.payments.pay(rider1, booking.id, 'upi', 'idem-key-2'), 'ALREADY_PAID');
    // Other rider cannot pay.
    await expectApiError(() => env.payments.pay(rider2, booking.id, 'upi', 'idem-key-3'), 'FORBIDDEN');
    // can_pay flips to false after payment.
    expect((await env.bookings.getBooking(booking.id, rider1)).actions.can_pay).toBe(false);
    void driverUser;
  });

  it('rejects payment before the trip is complete', async () => {
    const env = await makeEnv('booking');
    const { booking } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    await expectApiError(() => env.payments.pay(rider1, booking.id, 'upi'), 'TRIP_NOT_COMPLETED');
  });

  it('rates both ways, once each, and updates the driver average', async () => {
    const env = await makeEnv('booking');
    const { booking, driver } = await driveToCompletion(env, rider1, 'cat_furniture', '3w');
    const before = (await env.db.collection('drivers').findOne<{ rating: number; rating_count: number }>(
      { user_id: driver.id }, { projection: { _id: 0, rating: 1, rating_count: 1 } },
    ))!;

    const r1 = await env.ratings.rate(rider1, booking.id, 5, 'Fast and careful');
    expect(r1.rater_role).toBe('RIDER');
    const after = (await env.db.collection('drivers').findOne<{ rating: number; rating_count: number }>(
      { user_id: driver.id }, { projection: { _id: 0, rating: 1, rating_count: 1 } },
    ))!;
    expect(after.rating_count).toBe(before.rating_count + 1);
    expect(after.rating).toBeCloseTo((before.rating * before.rating_count + 5) / (before.rating_count + 1), 5);

    await expectApiError(() => env.ratings.rate(rider1, booking.id, 4), 'RATING_EXISTS');

    const r2 = await env.ratings.rate(driver, booking.id, 4, 'Good loading help');
    expect(r2.rater_role).toBe('DRIVER');
    await expectApiError(() => env.ratings.rate(driver, booking.id, 5), 'RATING_EXISTS');

    // Unrelated driver cannot rate.
    await expectApiError(() => env.ratings.rate({ id: 'usr_driver2', role: 'DRIVER' }, booking.id, 5), 'FORBIDDEN');
  });

  it('rejects rating before trip completion', async () => {
    const env = await makeEnv('booking');
    const { booking } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    await expectApiError(() => env.ratings.rate(rider1, booking.id, 5), 'TRIP_NOT_COMPLETED');
  });
});
