import { describe, expect, it } from 'vitest';
import { makeEnv, createBookingFor, driveToCompletion, estimateFor, rider1, admin } from './helpers';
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

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

describe('FR-20 disputes', () => {
  it('opens a dispute within 48 h of completion and blocks duplicates', async () => {
    const env = await makeEnv('disputeadmin');
    const { booking } = await driveToCompletion(env, rider1, 'cat_appliance', '4w');
    const d = await env.disputes.open(rider1, booking.id, 'fare', 'The waiting charge looks wrong.');
    expect(d.status).toBe('OPEN');
    expect((await env.disputes.listForUser(rider1)).disputes).toHaveLength(1);
    await expectApiError(() => env.disputes.open(rider1, booking.id, 'quality', 'Another issue'), 'DISPUTE_ALREADY_OPEN');
  });

  it('closes the window after 48 hours from completed_at', async () => {
    const env = await makeEnv('disputeadmin');
    const { booking } = await driveToCompletion(env, rider1, 'cat_furniture', '3w');
    await env.db.collection('bookings').updateOne({ _id: booking.id as never }, { $set: { completed_at: hoursAgo(49) } });
    await expectApiError(() => env.disputes.open(rider1, booking.id, 'fare', 'Too late report'), 'DISPUTE_WINDOW_CLOSED');
  });

  it('rejects a dispute before the trip completes', async () => {
    const env = await makeEnv('disputeadmin');
    const { booking } = await createBookingFor(env, rider1, 'cat_furniture', '3w');
    await expectApiError(() => env.disputes.open(rider1, booking.id, 'other', 'Issue before trip end'), 'TRIP_NOT_COMPLETED');
  });

  it('lets staff resolve with a refund and blocks non-staff from resolving', async () => {
    const env = await makeEnv('disputeadmin');
    const { booking } = await driveToCompletion(env, rider1, 'cat_appliance', '4w');
    const dispute = await env.disputes.open(rider1, booking.id, 'fare', 'Overcharged on drop-off.');
    await expectApiError(() => env.disputes.resolve(rider1, dispute.id, 'refund', 'no', '2.00'), 'FORBIDDEN');

    const resolved = await env.disputes.resolve(admin, dispute.id, 'refund', 'Refunded the difference.', '2.00');
    expect(resolved.status).toBe('RESOLVED');
    expect(resolved.refund).toMatchObject({ amount: '2.00', status: 'PROCESSED' });
    expect((await env.payments.listRefunds()).refunds).toHaveLength(1);
    await expectApiError(() => env.disputes.resolve(admin, dispute.id, 'no_action', 'again'), 'INVALID_STATE_TRANSITION');
  });
});

describe('admin console services', () => {
  it('returns a dashboard overview with KPI fields', async () => {
    const env = await makeEnv('disputeadmin');
    const { booking } = await driveToCompletion(env, rider1, 'cat_appliance', '4w');
    await env.payments.pay(rider1, booking.id, 'card');
    const o = await env.adminService.overview(admin);
    expect(o.bookings).toBe(1);
    expect(o.completed).toBe(1);
    expect(Number(o.revenue)).toBeGreaterThan(0);
    expect(o.active_drivers).toBe(2);
    expect(o.riders).toBe(2);
    expect(o.match_success_rate).toBe(1);
    expect(o.cancel_rate).toBe(0);
    await expectApiError(() => env.adminService.overview(rider1), 'FORBIDDEN');
  });

  it('creates an effective-dated rate card that changes the next estimate (FR-21)', async () => {
    const env = await makeEnv('disputeadmin');
    const before = await estimateFor(env, rider1, 'cat_furniture', '3w');
    const card = await env.adminService.createRateCard(admin, {
      category_id: 'cat_furniture', vehicle_type: '3w', base_fare: '4.00', per_km_rate: '2.00',
    });
    expect(card.base_fare).toBe('4.00');
    const after = await estimateFor(env, rider1, 'cat_furniture', '3w');
    // Base fare went up $1.00 and per-km went up $0.50 over the same distance.
    expect(Number(after.amount) - Number(before.amount)).toBeCloseTo(1.0 + 0.5 * before.distance_km, 1);
    const fares = await env.fare.getFares('cat_furniture');
    expect(fares.find((f) => f.vehicle_type === '3w')?.base_fare).toBe('4.00');

    // A 4-wheeler rate for an Appliance is allowed; a 3-wheeler rate is not.
    await expectApiError(
      () => env.adminService.createRateCard(admin, { category_id: 'cat_appliance', vehicle_type: '3w', base_fare: '5.00', per_km_rate: '2.00' }),
      'VEHICLE_TYPE_NOT_ALLOWED',
    );
    await expectApiError(
      () => env.adminService.createRateCard(admin, { category_id: 'cat_furniture', vehicle_type: '3w', base_fare: '-1.00', per_km_rate: '2.00' }),
      'VALIDATION_ERROR',
    );
  });

  it('patches config values and validates keys and types (FR-23)', async () => {
    const env = await makeEnv('disputeadmin');
    await env.adminService.patchConfigs(admin, { waiting_grace_minutes: 10, offer_ttl_seconds: 30 });
    expect(await env.config.getNumber('waiting_grace_minutes')).toBe(10);
    expect(await env.config.getNumber('offer_ttl_seconds')).toBe(30);
    await expectApiError(() => env.adminService.patchConfigs(admin, { unknown_key: 1 }), 'VALIDATION_ERROR');
    await expectApiError(() => env.adminService.patchConfigs(admin, { waiting_grace_minutes: 'ten' }), 'VALIDATION_ERROR');
    await expectApiError(() => env.adminService.patchConfigs(rider1, { waiting_grace_minutes: 10 }), 'FORBIDDEN');
  });

  it('verifies drivers: a rejected driver cannot go online until approved (FR-17)', async () => {
    const env = await makeEnv('disputeadmin');
    const rejected = await env.adminService.verifyDriver(admin, 'drv_3', 'reject', 'License photo is blurry.');
    expect(rejected.verification_status).toBe('REJECTED');
    await expectApiError(() => env.bookings.driverOnline('usr_driver3'), 'DRIVER_NOT_VERIFIED');
    expect((await env.adminService.listDrivers(admin, 'REJECTED')).drivers).toHaveLength(1);
    await env.adminService.verifyDriver(admin, 'drv_3', 'approve');
    expect((await env.bookings.driverOnline('usr_driver3')).is_online).toBe(true);
    await expectApiError(() => env.adminService.verifyDriver(admin, 'drv_3', 'reject'), 'VALIDATION_ERROR');
  });

  it('lists drivers, bookings and audits admin actions', async () => {
    const env = await makeEnv('disputeadmin');
    await env.adminService.verifyDriver(admin, 'drv_3', 'approve');
    await env.adminService.patchConfigs(admin, { offer_ttl_seconds: 25 });
    const audits = await env.db.collection('admin_audit_logs').find<{ action: string }>({}).sort({ _id: 1 }).toArray();
    expect(audits.map((a) => a.action)).toEqual(['driver_approve', 'config_patch']);
    expect((await env.adminService.listDrivers(admin)).drivers.length).toBe(6);
  });
});

describe('driver location ingest and earnings', () => {
  it('stores location points during an active trip and reports earnings after completion', async () => {
    const env = await makeEnv('disputeadmin');
    const created = await createBookingFor(env, rider1, 'cat_appliance', '4w');
    const driverUser = created.driverUser!;
    await env.bookings.acceptOffer(driverUser, created.offer!.id);
    await env.bookings.enRoute(driverUser, created.booking.id);

    const res = await env.bookings.updateDriverLocation(driverUser, [
      { lat: 28.61, lng: 77.20, accuracy_m: 10 },
      { lat: 28.62, lng: 77.21, accuracy_m: 80 }, // discarded: too noisy
    ]);
    expect(res.accepted).toBe(1);
    expect(res.booking_id).toBe(created.booking.id);

    await env.bookings.arrivePickup(driverUser, created.booking.id);
    await env.bookings.startTrip(driverUser, created.booking.id);
    await env.bookings.completeTrip(driverUser, created.booking.id);

    const earnings = await env.bookings.driverEarnings(driverUser);
    expect(earnings.trip_count).toBe(1);
    expect(earnings.total_earnings).toBe(created.estimate.amount);
  });
});
