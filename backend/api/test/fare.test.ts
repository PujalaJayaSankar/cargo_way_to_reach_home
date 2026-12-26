import { describe, expect, it } from 'vitest';
import { computeFareCents } from '../src/fare/fare.service';
import { makeEnv, estimateFor, rider1, PICKUP, DROPOFF } from './helpers';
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

describe('fare formula — PRD Appendix D fixtures', () => {
  it('Booking A: Furniture, 5 km, 3-wheeler = $10.50 (3.00 + 1.50 × 5)', () => {
    expect(computeFareCents(300, 150, 5).amountCents).toBe(1050);
  });
  it('Booking B: Appliance, 8 km, 4-wheeler = $21.00 (5.00 + 2.00 × 8)', () => {
    expect(computeFareCents(500, 200, 8).amountCents).toBe(2100);
  });
  it('Booking C: Bulk, 3 km, 4-wheeler = $15.50 (8.00 + 2.50 × 3)', () => {
    expect(computeFareCents(800, 250, 3).amountCents).toBe(1550);
  });
  it('Booking D: General, 2 km, 3-wheeler = $4.50 (2.00 + 1.25 × 2)', () => {
    expect(computeFareCents(200, 125, 2).amountCents).toBe(450);
  });
});

describe('categories and FR-05 vehicle rules', () => {
  it('seeds the 4 PRD categories with the FR-05 allowed vehicle types', async () => {
    const env = await makeEnv('fare');
    const cats = await env.fare.listCategories();
    const byId = Object.fromEntries(cats.map((c) => [c.id, c]));
    expect(byId.cat_furniture.allowed_vehicle_types).toEqual(['3w', '4w']);
    expect(byId.cat_general.allowed_vehicle_types).toEqual(['3w', '4w']);
    expect(byId.cat_appliance.allowed_vehicle_types).toEqual(['4w']);
    expect(byId.cat_bulk.allowed_vehicle_types).toEqual(['4w']);
  });

  it('rejects Appliance with a 3-wheeler and lists the allowed types', async () => {
    const env = await makeEnv('fare');
    const err = await expectApiError(() => estimateFor(env, rider1, 'cat_appliance', '3w'), 'VEHICLE_TYPE_NOT_ALLOWED');
    expect(err.status).toBe(422);
    expect(err.details?.required_vehicle_types).toEqual(['4w']);
  });

  it('rejects Bulk with a 3-wheeler', async () => {
    const env = await makeEnv('fare');
    await expectApiError(() => estimateFor(env, rider1, 'cat_bulk', '3w'), 'VEHICLE_TYPE_NOT_ALLOWED');
  });

  it('allows Furniture on 3w and 4w', async () => {
    const env = await makeEnv('fare');
    expect((await estimateFor(env, rider1, 'cat_furniture', '3w')).amount).toBeTruthy();
    expect((await estimateFor(env, rider1, 'cat_furniture', '4w')).amount).toBeTruthy();
  });

  it('rejects an unknown or inactive category', async () => {
    const env = await makeEnv('fare');
    await expectApiError(() => estimateFor(env, rider1, 'cat_unknown', '3w'), 'CATEGORY_INACTIVE');
    await env.db.collection('categories').updateOne({ _id: 'cat_bulk' as never }, { $set: { is_active: 0 } });
    await expectApiError(() => estimateFor(env, rider1, 'cat_bulk', '4w'), 'CATEGORY_INACTIVE');
    await env.db.collection('categories').updateOne({ _id: 'cat_bulk' as never }, { $set: { is_active: 1 } });
  });

  it('rejects a vehicle that cannot carry the category minimum capacity', async () => {
    const env = await makeEnv('fare');
    await env.db.collection('categories').updateOne({ _id: 'cat_general' as never }, { $set: { min_capacity_kg: 2000 } });
    await expectApiError(() => estimateFor(env, rider1, 'cat_general', '3w'), 'VEHICLE_CAPACITY_TOO_LOW');
    await env.db.collection('categories').updateOne({ _id: 'cat_general' as never }, { $set: { min_capacity_kg: 0 } });
  });
});

describe('fare estimate and FR-02 validity', () => {
  it('returns breakdown, distance, ETA and a 5-minute expiry', async () => {
    const env = await makeEnv('fare');
    const est = await estimateFor(env, rider1, 'cat_furniture', '3w');
    expect(est.background).toBeUndefined();
    expect(Number(est.amount)).toBeGreaterThan(3);
    expect(est.currency).toBe('USD');
    expect(est.breakdown[0]).toEqual({ label: 'Base fare', amount: '3.00' });
    expect(est.breakdown[1].label).toMatch(/^Distance \(\d+\.\d km × \$1\.50\)$/);
    expect(est.distance_km).toBeGreaterThan(0);
    expect(est.eta_minutes).toBeGreaterThan(0);
    expect(est.waiting_policy).toEqual({ grace_minutes: 5, rate_per_minute: '0.50' });
    const ttlMs = new Date(est.expires_at).getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(295_000);
    expect(ttlMs).toBeLessThanOrEqual(300_000);
  });

  it('verifies a valid signed estimate token', async () => {
    const env = await makeEnv('fare');
    const est = await estimateFor(env, rider1, 'cat_furniture', '3w');
    const row = await env.fare.verifyEstimateToken(est.estimate_id, rider1.id);
    expect(row.category_id).toBe('cat_furniture');
  });

  it('rejects a tampered token', async () => {
    const env = await makeEnv('fare');
    const est = await estimateFor(env, rider1, 'cat_furniture', '3w');
    await expectApiError(() => env.fare.verifyEstimateToken(`${est.estimate_id}x`, rider1.id), 'ESTIMATE_EXPIRED');
  });

  it('rejects another rider using the estimate', async () => {
    const env = await makeEnv('fare');
    const est = await estimateFor(env, rider1, 'cat_furniture', '3w');
    await expectApiError(() => env.fare.verifyEstimateToken(est.estimate_id, 'usr_rider2'), 'FORBIDDEN');
  });

  it('expires after the configured validity window and returns a fresh estimate', async () => {
    const env = await makeEnv('fare');
    await env.config.set('estimate_validity_seconds', -1);
    const est = await estimateFor(env, rider1, 'cat_furniture', '3w');
    await expectApiError(() => env.fare.verifyEstimateToken(est.estimate_id, rider1.id), 'ESTIMATE_EXPIRED');
    await env.config.set('estimate_validity_seconds', 300);

    // Through the booking flow the 409 carries a fresh estimate in details.
    await env.config.set('estimate_validity_seconds', -1);
    const stale = await estimateFor(env, rider1, 'cat_furniture', '3w');
    const err = await expectApiError(() => env.bookings.createBooking(rider1, { estimate_id: stale.estimate_id }), 'ESTIMATE_EXPIRED');
    await env.config.set('estimate_validity_seconds', 300);
    expect(err.status).toBe(409);
    expect((err.details?.fresh_estimate as { amount: string }).amount).toBeTruthy();
  });
});

describe('estimate uses exact road distance formula', () => {
  it('distance uses the road factor fallback and fare matches base + rate × distance', async () => {
    const env = await makeEnv('fare');
    const est = await estimateFor(env, rider1, 'cat_furniture', '3w', PICKUP, DROPOFF);
    const expected = computeFareCents(300, 150, est.distance_km).amountCents;
    expect(est.amount).toBe((expected / 100).toFixed(2));
  });
});
